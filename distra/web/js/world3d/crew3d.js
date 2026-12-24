// The AI staff of my city: hiring somebody for an empty desk, giving them a task and starting it, dismissing them, and
// the program that thinks for them. On a visit all of this is up to the host.
import { turnTo, yawTo } from "./body.js";
import { placesNextTo, whyNoAnswer } from "./companion3d.js";
import { docName, finePointer, fold, glyph, onEscape, segment } from "./glyphs.js";
import { el } from "./hud.js";
import { personName } from "./labels.js";
import { roomAt } from "./layout.js";
import { SIGNS } from "./social3d.js";

/** What somebody can do with the papers on the desk and the reports of the others: [name, title, task]. */
export const EXAMPLES = [
  ["Günlük özet", "Sekreter", "Masandaki belgeleri ve ekip arkadaşlarının son raporlarını oku. Günün kısa bir özetini yaz: ne yapıldı, ne bekliyor, yarın ilk iş ne olmalı?"],
  ["İş listesi", "Planlama sorumlusu", "Masandaki belgelerden yapılacak işleri çıkar. Her işi bir satıra yaz, önemli olanları başa koy, belgede varsa son tarihini ekle."],
  ["Belge kontrolü", "Kalite sorumlusu", "Masandaki en yeni belgeyi dikkatle oku. Eksik, çelişkili ya da anlaşılmayan yerleri sırala ve her biri için bir düzeltme öner."],
];
/** Names that suit men and women alike, so that everybody can look like either. */
const NAMES = ["Bilge", "İlkay", "Devrim", "Derya", "Evren", "Özgür", "Güneş", "Toprak", "Deniz", "Olcay", "Görkem", "Umut"];
const PROVIDERS = [["ollama", "Ollama"], ["openai", "OpenAI"], ["gemini", "Gemini"]];
const nameOf = (provider) => PROVIDERS.find(([id]) => id === provider)[1];
/** Who reads along when the models run elsewhere, and where one gets a key. */
const ELSEWHERE = { openai: ["OpenAI", "platform.openai.com"], gemini: ["Google", "aistudio.google.com"] };
const HOME = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/;

// ---------------------------------------------------------------------------------------------- pure helpers

/** A name for somebody new that nobody has yet, if possible of somebody who is nobody's double; "" when all are taken. */
export function freshName(taken, isDouble = () => false) {
  const free = NAMES.filter(n => !taken.some(t => fold(t) === fold(n)));
  return free.find(n => !isDouble(n)) || free[0] || "";
}

/** Choices of a model: [[value, text], ...]. own: that of the person, "": the one that the whole city uses. */
export function modelChoices({ model, models }, own = "") {
  const list = models.map(m => [m, m]);
  if (models.includes(model)) list.unshift(["", `Şehrin modeli (${model})`]);
  if (own && !models.includes(own)) list.push([own, `${own} (kurulu değil)`]);
  return list;
}

/** Whether the staff has something to think with, and what: {ready, text}. mind: see askMind(). */
export function stateOfMind({ provider, model, models, error, configured }) {
  if (provider !== "ollama") return configured ? { ready: true, text: `${nameOf(provider)}, ${model}` } : { ready: false, text: `${nameOf(provider)} için anahtar girilmemiş.` };
  if (models.length) return { ready: true, text: `Ollama, ${model}` };
  return { ready: false, text: error ? "Ollama yanıt vermiyor. Program açık mı?" : "Ollama açık, ama kurulu bir model yok." };
}

/** Where a way (its corners, beginning at `from`) comes into a room: the first point there, or null. inside(p): is it in there? */
export function threshold(from, way, inside) {
  let a = from;
  for (const b of way) {
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.2));
    for (let i = 0; i <= n; i += 1) {
      const p = { x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n, z: a.z + ((b.z - a.z) * i) / n };
      if (inside(p)) return p;
    }
    a = b;
  }
  return null;
}

/** How near a way (its corners, beginning at `from`) comes to a point, in metres on the floor. */
export function clearance(p, from, way) {
  let nearest = Infinity;
  let a = from;
  for (const b of way) {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    nearest = Math.min(nearest, Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z));
    a = b;
  }
  return nearest;
}

const field = (label, control, ...more) => el("label", { class: "w3-field" }, el("span", {}, label), control, ...more);
const input = (props) => el("input", { type: "text", autocomplete: "off", ...props });
const choice = (list, value) => {
  const box = el("select", {}, ...list.map(([v, text]) => el("option", { value: v }, text)));
  box.value = list.some(([v]) => v === value) ? value : list[0][0];
  return box;
};
const problem = (text = "") => el("p", { class: "w3-problem", role: "alert", hidden: !text }, text);
const say = (node, text) => { node.textContent = text; node.hidden = !text; };

export function createCrew(world) {
  const { hud, bus } = world;
  const offs = [];
  let roster = new Map();        // name -> what the city knows about them, see /api/gui/staff
  let known = "";                // the staff as the stream described them when I asked the last time
  let asking = 0;
  const starting = new Set();    // whose task I am starting right now
  const waiting = new Set();     // whose task I have started and do not know the end of
  const refused = new Map();     // name -> why the city has not let them begin

  const inPerson = (name) => world.people.list().find(p => p.kind === "agent" && p.actor === name) || null;
  const busy = (name) => starting.has(name) || !!inPerson(name)?.working || !!roster.get(name)?.working;

  // --- what the city knows about them --------------------------------------------------------------------------
  async function load() {
    const mine = ++asking;
    const { staff } = await world.api("/api/gui/staff");
    if (mine !== asking) return;
    roster = new Map(staff.map(s => [s.name, s]));
    refused.clear();
    waiting.forEach(tellTheEnd);
    drawDesk();
  }
  /** Somebody has come, has gone, has begun or has finished (perhaps between two pictures): then there is something new to ask for. */
  function notice() {
    const now = world.people.list().filter(p => p.kind === "agent").map(p => `${p.key}|${p.masaId}|${p.working}`).sort().join();
    if (now === known && ![...roster.values()].some(s => s.working)) { drawDesk(); return; }
    known = now;
    load().catch((error) => { known = ""; console.warn("staff", error.message); });
  }
  if (!world.remote) offs.push(bus.on("people", notice));

  /** What somebody has been hired as; "" if nothing was written, and on a visit. */
  function titleOf(name) {
    const title = roster.get(name)?.title;
    return title && title !== name ? title : "";
  }
  /** The task that I have started is over. In the room they say it themselves. */
  function tellTheEnd(name) {
    const staff = roster.get(name);
    if (staff?.working) return;
    waiting.delete(name);
    if (!staff?.last || inPerson(name)?.roomId === world.player.roomId) return;
    if (staff.last.ok) world.toast(`${personName(name)}: “${docName(staff.last.document.name)}” hazır.`, "ok", 8000);
    else world.toast(`${personName(name)} görevini yapamadı. ${whyNoAnswer(staff.last.reason)}`, "error", 9000);
  }
  /** Why the last task came to nothing, for their menu and their desk; "" if it did not. */
  function trouble(name) {
    if (busy(name)) return "";
    const last = roster.get(name)?.last;
    return refused.get(name) || (last && !last.ok ? `Son görev yapılamadı. ${whyNoAnswer(last.reason)}` : "");
  }

  async function start(name) {
    if (busy(name)) return;
    starting.add(name);
    drawDesk();
    try {
      await world.api("/api/gui/staff/run", { name, background: true });
      waiting.add(name);
      await load();                                     // it may be over already
    } catch (error) {
      refused.set(name, error.message);
      if (!world.desk.isOpen || inPerson(name)?.masaId !== desk?.id) world.toast(error.message, "error");
    } finally {
      starting.delete(name);
      drawDesk();
    }
  }
  async function dismiss(name) {
    try {
      await world.api("/api/gui/staff/delete", { name });
      world.toast(`${personName(name)} işten çıkarıldı.`);
    } catch (error) {
      world.toast(error.message, "error");
    }
  }

  /**
   * What I can do with somebody of the staff, for their menu: [drawing, text, action or null, it goes on with the
   * keyboard, the menu stays open]. ask(question, answer, run): asks once more in the menu.
   */
  function offers(name, ask) {
    if (world.remote) return [];                         // they work for somebody else
    const has = roster.has(name);
    return [
      has && [SIGNS.start, busy(name) ? "Çalışıyor" : "Göreve başlat", busy(name) ? null : () => start(name)],
      [SIGNS.task, has ? "Görevi değiştir" : "Görev ver", () => openForm({ name }), true],
      [SIGNS.report, "Raporlar", () => world.companion.openAgent(name, "files"), true],
      [SIGNS.leave, "İşten çıkar", () => ask(`${personName(name)} işten çıkarılsın mı? Yazdığı belgeler masasında kalır.`, "İşten çıkar", () => dismiss(name)), true, true],
    ].filter(Boolean);
  }

  // --- at a desk -----------------------------------------------------------------------------------------------
  const place = el("div", { class: "w3-crew" });
  let desk = null;               // {id, label, roomId} of the desk on show
  let drawn = "";

  /** Shows at the top of the window of a desk who works there. */
  function atDesk(body, target) {
    if (world.remote) return;
    desk = target;
    if (place.parentNode !== body) body.prepend(place);
    drawn = "";
    drawDesk();
  }
  /** A table with places for several people is nobody's desk, and mine stays mine. */
  const forSomebody = (id) => id !== world.state.current?.id && [...world.items.seats.values()].filter(s => s.desk && s.deskId === id).length === 1;
  function drawDesk() {
    if (!desk) return;
    const there = world.people.list().filter(p => p.masaId === desk.id);
    const name = there.find(p => p.kind === "agent")?.actor;
    const has = roster.get(name);
    const now = [desk.id, there.length, name, has?.title, busy(name), trouble(name)].join("|");
    if (now === drawn) return;                    // a button that has the focus keeps it
    drawn = now;
    place.hidden = !name && (there.length > 0 || !forSomebody(desk.id));
    if (place.hidden) return;
    const inUse = place.contains(document.activeElement);
    const action = (text, run) => el("button", { type: "button", class: "w3-btn", onclick: run }, text);
    if (!name) place.replaceChildren(el("span", { class: "w3-muted" }, "Bu masada kimse çalışmıyor"), action("Personel al", () => openForm({ desk })));
    else place.replaceChildren(
      el("span", {}, el("strong", {}, personName(name)), el("small", { class: "w3-muted" }, titleOf(name))),
      busy(name) ? el("span", { class: "w3-status w3-on" }, "Çalışıyor") : has ? action("Göreve başlat", () => start(name)) : action("Görev ver", () => openForm({ name })),
      ...(trouble(name) ? [problem(trouble(name))] : []));
    if (inUse) (place.querySelector("button") || place.closest("[role=dialog]")).focus({ preventScroll: true });   // the keyboard stays here
  }

  // --- what they think with ------------------------------------------------------------------------------------
  /** The provider of the city: {provider, model, models, error, configured, providers}. */
  async function askMind() {
    // Not with world.api: there an `error` in the answer is a failure, here it tells that Ollama is not running.
    const [providers, now] = await Promise.all([world.api("/api/gui/ai-providers"), fetch("/api/gui/models").then(r => r.json())]);
    return { ...now, providers, configured: !!providers[now.provider].configured };
  }

  /** Choice of the program that thinks for the staff and answers for them. */
  function mindForm() {
    const rest = el("div");
    const box = el("div", { class: "w3-mind" }, rest);
    let mind = null;

    async function look() {
      rest.replaceChildren(el("p", { class: "w3-muted" }, "Modeller aranıyor…"));
      try {
        mind = await askMind();
      } catch (error) {
        rest.replaceChildren(problem(error.message), el("button", { type: "button", class: "w3-btn", onclick: look }, "Yeniden dene"));
        return;
      }
      box.replaceChildren(segment("Sağlayıcı", PROVIDERS, mind.provider, p => show(p)), rest);
      show(mind.provider);
    }

    function show(provider, note = "") {
      const config = mind.providers[provider];
      const own = provider === "ollama";
      const model = own && mind.models.length ? choice(mind.models.map(m => [m, m]), config.model) : input({ value: config.model, maxlength: 120, spellcheck: "false" });
      const address = own && (!mind.models.length || !HOME.test(config.url)) && input({ value: config.url, maxlength: 200, spellcheck: "false" });
      const key = !own && input({ type: "password", maxlength: 400, placeholder: config.configured ? "Kayıtlı bir anahtar var" : "Anahtarınızı yapıştırın" });
      const status = el("span", { class: "w3-muted", role: "status" }, note || (provider !== mind.provider && `Şu an ${nameOf(mind.provider)} kullanılıyor`));
      const wrong = problem();
      const ok = el("button", { type: "submit", class: "w3-btn w3-primary" }, "Kaydet");

      async function save(change, done) {
        ok.disabled = true;
        say(wrong, "");
        status.textContent = "Kaydediliyor…";
        try {
          await world.api("/api/gui/ai-providers", change);
          mind = await askMind();
        } catch (error) {
          status.textContent = "";
          say(wrong, error.message);
          ok.disabled = false;
          return;
        }
        show(provider, done);
        rest.querySelector("[type=submit]").focus({ preventScroll: true });
      }
      let sure = false;
      const forget = config.configured && el("button", { type: "button", class: "w3-link", onclick: () => {
        if (sure) { save({ [provider]: { api_key: "" } }, "Anahtar silindi"); return; }
        sure = true;
        forget.textContent = "Emin misiniz? Anahtarı sil";
      } }, "Kayıtlı anahtarı sil");
      const small = (text) => el("small", { class: "w3-muted" }, text);
      const nothing = own && !mind.models.length && stateOfMind({ ...mind, provider }).text;
      rest.replaceChildren(
        small(!own ? `Personelin okuduğu belgeler ve sorularınız internet üzerinden ${ELSEWHERE[provider][0]} şirketine gönderilir.`
          : HOME.test(config.url) ? "Modeller bu bilgisayarda çalışır, belgeleriniz dışarı çıkmaz." : "Modeller aşağıdaki adreste çalışır."),
        ...(nothing ? [
          el("p", { class: "w3-problem" }, `${nothing} `, el("button", { type: "button", class: "w3-link", onclick: look }, "Yeniden dene")),
          small(mind.error ? "Ollama kurulu değilse ollama.com adresinden indirebilirsiniz." : `Terminalde “ollama pull ${config.model}” komutu bir model kurar.`),
        ] : []),
        el("form", { onsubmit: (e) => {
          e.preventDefault();
          const change = { model: model.value.trim() };
          if (address) change.url = address.value.trim();
          if (key?.value?.trim()) change.api_key = key.value.trim();     // an empty field leaves the stored key as it is
          save({ active_provider: provider, [provider]: change }, "Kaydedildi");
        } },
        key && field("API anahtarı", key, !config.configured && small(`Anahtarı ${ELSEWHERE[provider][1]} adresinden alabilirsiniz.`)),
        forget,
        address && field("Adres", address),
        field("Model", model),
        el("div", { class: "w3-row" }, ok, status), wrong));
    }

    look();
    return box;
  }

  // --- hiring, and another task --------------------------------------------------------------------------------
  const panel = hud.panel({ id: "twin3d-crew", title: "Personel al", side: "center", width: 470 });
  onEscape(panel);
  const fill = (title, ...content) => {
    panel.heading.textContent = title;
    panel.body.replaceChildren(...content);
  };
  let draft = null;              // what I have written about somebody new, until they are there

  /** who: {desk} for somebody new at that desk, or {name} of somebody who gets another task. */
  function openForm(who) {
    const old = who.name ? roster.get(who.name) : draft;
    const there = world.people.list();
    const worn = new Set([world.player.look, ...there.filter(p => p.roomId === world.player.roomId).map(p => p.look)]);
    const taken = [world.me, world.localActor, ...roster.keys(), ...there.map(p => p.actor)];
    const name = who.desk && input({ value: old?.name ?? freshName(taken, n => worn.has(world.humans.defaultLook(n))), maxlength: 40 });
    const title = input({ value: old?.title || "", maxlength: 80, placeholder: "Örneğin sekreter" });
    const task = el("textarea", { rows: 5, maxlength: 4000, placeholder: "Ne yapmasını istediğinizi yazın" });
    task.value = old?.task_prompt || "";
    const thinks = el("div", { class: "w3-field" });
    let model = null;
    const wrong = problem();
    const ok = el("button", { type: "submit", class: "w3-btn w3-primary" }, who.desk ? "İşe al" : "Kaydet");
    const values = () => ({ title: title.value.trim(), task_prompt: task.value.trim(), model: model ? model.value : old?.model || "" });

    async function showModels() {
      thinks.replaceChildren(el("span", {}, "Model"), el("small", { class: "w3-muted" }, "Modeller aranıyor…"));
      const settings = (text) => el("button", { type: "button", class: "w3-link", onclick: openMind }, text);
      model = null;
      try {
        const mind = await askMind();
        const { ready, text } = stateOfMind(mind);
        if (ready && mind.provider === "ollama") {
          model = choice(modelChoices(mind, old?.model), old?.model || "");
          thinks.replaceChildren(field("Model", model));
        } else if (ready) thinks.replaceChildren(el("span", {}, "Model"), el("p", {}, `${text} `, settings("Değiştir")));
        else thinks.replaceChildren(el("span", {}, "Model"), el("p", { class: "w3-problem" }, `${text} Personeliniz gelir, ama görev yapamaz. `, settings("Yapay zekâ ayarları")));
      } catch (error) {
        thinks.replaceChildren(el("span", {}, "Model"), problem(error.message));
      }
    }
    function openMind() {
      const back = el("button", { type: "button", class: "w3-btn", onclick: () => { show(); showModels(); } }, glyph("back"), "Geri");
      fill("Yapay zekâ", el("div", { class: "w3-row w3-back" }, back), mindForm());
      back.focus();
    }
    async function send(e) {
      e.preventDefault();
      if (ok.disabled) return;
      ok.disabled = true;
      say(wrong, "");
      try {
        const known = who.name || name.value.trim();
        const staff = await world.api("/api/gui/staff", { name: known, ...values(), ...(who.desk ? { masa_id: who.desk.id } : {}) });
        draft = null;
        panel.close();
        await load().catch(() => {});
        if (who.desk) welcome(staff.name, who.desk);
        else world.toast(`${personName(known)} yeni görevini aldı.`, "ok");
      } catch (error) {
        say(wrong, error.message);
      } finally {
        ok.disabled = false;
      }
    }

    const form = el("form", { class: "w3-hire", onsubmit: send, oninput: () => { if (who.desk) draft = { name: name.value, ...values() }; } },
      el("div", { class: "w3-pair" }, name && field("Ad", name), field("Unvan", title)),
      field("Görev", task),
      el("div", { class: "w3-row w3-asks" }, el("small", { class: "w3-muted" }, "Örnekler"), ...EXAMPLES.map(([label, role, text]) => el("button", { type: "button", class: "w3-chip", onclick: () => {
        if (!title.value.trim() || EXAMPLES.some(([, r]) => r === title.value)) title.value = role;
        task.value = text;
        form.oninput();
      } }, el("span", {}, label)))),
      thinks,
      el("div", { class: "w3-row" }, ok, wrong));
    const show = () => fill(who.desk ? "Personel al" : `${old ? "Görevi değiştir" : "Görev ver"}: ${personName(who.name)}`, form);
    show();
    showModels();
    panel.open();
    if (!finePointer()) return;
    (name || task).focus();
    if (name) name.select();
    else task.setSelectionRange(task.value.length, task.value.length);
  }

  // --- somebody new comes in -----------------------------------------------------------------------------------
  let watching = null;           // {name, yaw, door, until}: I follow somebody with my eyes; yaw: where I looked a moment ago
  const isHere = (p) => roomAt(world.plan, p.x, p.y, p.z)?.id === world.player.roomId;

  /** I give them the chair, step to the other side of the desk, out of their way, and see them come in. */
  async function welcome(name, { id, roomId }) {
    const { player, nav } = world;
    world.toast(`${personName(name)} işe alındı ve yolda. Göreve başlatmak için ona ${finePointer() ? "tıklayın" : "dokunun"}.`, "ok", 9000);
    world.desk.close();
    const chair = [...world.items.seats.values()].find(s => s.desk && s.deskId === id);
    if (!chair || player.roomId !== roomId) return;
    const inTheWay = player.seat ? player.seat.id === chair.id : Math.hypot(player.position.x - chair.x, player.position.z - chair.z) < 1.3;
    if (inTheWay) {
      if (!(await player.stand())) return;
      const places = [2.3, 1.9, 2.8].flatMap(r => placesNextTo(chair, chair.yaw, r, [0, 0.5, -0.5, 0.9, -0.9])).filter(p => nav.free(p.x, p.y, p.z) && isHere(p));
      const them = inPerson(name);
      const way = them && nav.path(them, { ...chair.approach, y: chair.y }, { reach: 0.8 });
      const aside = places.find(p => !way || clearance(p, them, way) > 0.8) || places[0];
      if (aside && !(await player.walkTo(aside, { reach: 0.5 }))) return;
    }
    if (player.camMode !== "topdown") watching = { name, yaw: player.yaw, door: null, until: performance.now() + 25000 };
  }
  /** First the door, then the person until they sit, unless I look or walk elsewhere. */
  function watch(dt, now) {
    const { player, nav } = world;
    const them = inPerson(watching.name);
    if (player.yaw !== watching.yaw || player.body.speed > 0.9 || now > watching.until) { watching = null; return; }
    if (!them?.human) return;
    if (!watching.door) watching.door = threshold(them, nav.path(them, player.position) || [], isHere) || them;
    const to = isHere(them) ? them : watching.door;
    const dx = to.x - player.position.x;
    const dz = to.z - player.position.z;
    const aside = player.camMode === "tps" ? Math.asin(Math.min(0.7, 0.42 / Math.max(0.6, Math.hypot(dx, dz)))) : 0;   // past my own head
    player.yaw = watching.yaw = turnTo(player.yaw, yawTo(dx, dz) + aside, 3, dt);
    if (them.seat && Math.cos(player.yaw - yawTo(dx, dz) - aside) > 0.999) watching = null;
  }

  return {
    atDesk, offers, trouble, titleOf, start,
    /** Part of the settings window; null on a visit. */
    settings: () => (world.remote ? null : el("section", {}, el("h4", {}, "Yapay zekâ"), mindForm())),
    update(dt, now) { if (watching) watch(dt, now); },
    dispose() {
      offs.forEach(off => off());
      panel.close();
      panel.el.remove();
      place.remove();
    },
  };
}
