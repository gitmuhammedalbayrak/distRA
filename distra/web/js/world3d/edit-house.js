// The window of a house in edit mode: its name, who may come in, its floors and rooms, and taking them down. The city knows
// what is inside, and its answer decides.
import { attempt, guestRule, here, nameInput, nameProblem, noAnswer, problemLine } from "./found3d.js";
import { finePointer, glyph, onEscape } from "./glyphs.js";
import { el, pretty } from "./hud.js";
import { personName } from "./names.js";

const list = (words) => new Intl.ListFormat("tr").format(words);

/** The question before a place goes. inside: what the city counts in it; me: my own name. */
export function lastQuestion({ name, inside }, me) {
  const people = inside.people.filter(person => person !== me);
  const counted = [[inside.rooms > 1 ? inside.rooms : 0, "oda"], [inside.documents, "belge"], [inside.tasks, "görev"], [inside.furniture, "eşya"]]
    .filter(([n]) => n).map(([n, what]) => `${n}\u00a0${what}`);
  return [
    `“${pretty(name)}” kaldırılsın mı?`,
    counted.length ? `İçindekiler de silinir: ${list(counted)}.` : "",
    inside.staff.length ? `Burada çalışan ${list(inside.staff.map(personName))} işten ayrılır.` : "",
    people.length ? `Şu an içeride: ${list(people.map(personName))}.` : "",
    "Bu geri alınamaz.",
  ].filter(Boolean).join(" ");
}

/**
 * save({url, body}, back, gone): one change of the city; back: the entry that takes it back, else gone: ids of what is gone
 * for good. add(kind, id of the floor or house): opens the form for a new place there. resize(id): pulls at the walls.
 */
export function createHouse(world, { save, add, resize }) {
  const { hud, plan, bus } = world;
  const panel = hud.panel({ id: "twin3d-house", title: "Bina", side: "right", width: 392, onOpen: () => load(here(world).building?.id), onClose: () => { asked += 1; } });
  panel.el.classList.add("w3-tall", "w3-house");
  let facts = null;              // what the city says about the house on show
  let open = null;               // {id, what: "name" | "remove"}: the line that is being worked on
  let rule = null;               // the choice who may come in
  let stale = false;             // somebody else has changed something while I was working on a line
  let asked = 0;
  panel.body.addEventListener("keydown", (e) => {      // from a line back to the list, and only from there out of the window
    if (e.key !== "Escape" || !open) return;
    e.preventDefault();
    e.stopPropagation();
    turnTo(null);
  });
  onEscape(panel);

  async function load(id = facts?.building_id) {
    const mine = ++asked;
    open = rule = null;
    stale = false;
    try {
      if (!plan.buildings.some(b => b.id === id)) id = here(world).building?.id;
      if (!id) { panel.close(); return; }
      if (!panel.body.firstChild) panel.body.append(el("p", { class: "w3-muted" }, "Bina açılıyor"));
      const answer = await world.api(`/api/gui/layout/building?building_id=${encodeURIComponent(id)}&actor=${encodeURIComponent(world.localActor)}`);
      if (mine !== asked) return;
      facts = answer;
      draw();
    } catch (error) {
      if (mine === asked) panel.body.replaceChildren(...noAnswer(error, () => load(id).then(() => panel.body.querySelector("button")?.focus({ preventScroll: true }))));
    }
  }

  const focusOn = (id, what = "button") => (panel.body.querySelector(`[data-id="${id}"] ${what}`) || panel.el).focus({ preventScroll: true });

  /** Opens a line for a new name or for the last question, or closes it. */
  async function turnTo(next) {
    const { id } = next || open;
    open = next;
    if (stale && !next) await load(); else draw();
    if (next?.what === "name" && finePointer()) panel.body.querySelector(`[data-id="${id}"] input`).select();
    else focusOn(id);
  }

  const button = (sign, title, run) => el("button", { type: "button", class: "w3-x", title, "aria-label": title, onclick: run }, glyph(sign));

  /** A house or a room with what one can do with it. others: names beside it. */
  function lineOf(place, shown, { others, last }) {
    const { id } = place;
    if (open?.id !== id) {
      return el("div", { class: "w3-place-line", dataset: { id } }, shown,
        button("pen", `${pretty(place.name)}: yeniden adlandır`, () => turnTo({ id, what: "name" })),
        last ? null : button("trash", `${pretty(place.name)}: kaldır`, () => turnTo({ id, what: "remove" })));
    }
    const problem = problemLine();
    const no = el("button", { type: "button", class: "w3-btn", onclick: () => turnTo(null) }, "Vazgeç");
    const run = (ok, request, back, gone) => attempt(world, ok, problem, async () => {
      await save(request, back, gone);
      open = null;
      if (panel.isOpen) await load();
      if (panel.isOpen) focusOn(id);
    });
    if (open.what === "remove") {
      const yes = el("button", { type: "button", class: "w3-btn w3-danger", onclick: () => run(yes, { url: "/api/gui/layout/take-down", body: { node_id: id } }, null, idsIn(id)) }, "Kaldır");
      return el("div", { class: "w3-place-form", dataset: { id } }, el("p", {}, lastQuestion(place, world.me)), problem, el("div", { class: "w3-row" }, no, yes));
    }
    const name = nameInput({ value: pretty(place.name), "aria-label": "Yeni adı" });
    const ok = el("button", { type: "submit", class: "w3-btn w3-primary" }, "Kaydet");
    return el("form", { class: "w3-place-form", dataset: { id }, onsubmit: (e) => {
      e.preventDefault();
      if (name.value.trim() === pretty(place.name)) { turnTo(null); return; }
      problem.say(nameProblem(name.value, others));
      if (!problem.hidden) { name.focus(); return; }
      const request = (text) => ({ url: "/api/gui/layout/rename", body: { node_id: id, name: text } });
      run(ok, request(name.value.trim()), { steps: [request(place.name)] });
    } }, name, problem, el("div", { class: "w3-row" }, no, ok));
  }
  /** A house or a room with everything in it. */
  function idsIn(id) {
    const house = plan.buildings.find(b => b.id === id);
    const rooms = house ? house.rooms : [plan.rooms[id]].filter(Boolean);       // a room so new that it is not drawn yet
    return [id, ...rooms.flatMap(r => [r.id, ...["masas", "dolaps", "decor", "evraks"].flatMap(kind => (r.data[kind] || []).map(it => it.id))])];
  }

  /** Who may come in: with a button as soon as something has changed. */
  function venue({ access, invited }) {
    const problem = problemLine();
    const ok = el("button", { type: "button", class: "w3-btn w3-primary", hidden: true, onclick: () => {
      problem.say(rule.problem);
      if (!problem.hidden) return;
      const request = (to) => ({ url: "/api/gui/venues/access", body: { building_id: facts.building_id, access: to.access, invited_actors: to.invited } });
      attempt(world, ok, problem, async () => {
        await save(request(rule.value), { text: "Giriş kuralı geri alındı.", steps: [request({ access, invited })] });
        world.toast("Giriş kuralı değişti.", "ok");
        if (panel.isOpen) await load();
      });
    } }, "Kaydet");
    const same = ({ value }) => value.access === access && (access !== "invited" || value.invited.join() === invited.join());
    rule = guestRule(world, { access, invited, onChange: () => { ok.hidden = same(rule); problem.say(""); } });
    rule.unsaved = () => !ok.hidden;
    return el("section", {}, rule.el, problem, el("div", { class: "w3-row" }, ok));
  }

  function draw() {
    const { body } = panel;
    const top = body.scrollTop;
    const mine = plan.buildings.length;
    const now = body.contains(document.activeElement) && document.activeElement;       // the keyboard stays where it is
    const at = now && { id: now.closest("[data-id]")?.dataset.id, what: now.localName };
    const choose = el("select", { "aria-label": "Bina", onchange: () => load(choose.value) },
      plan.buildings.map(b => el("option", { value: b.id, selected: b.id === facts.building_id }, pretty(b.name))));
    const name = mine > 1 ? choose : el("strong", {}, pretty(facts.name));
    if (!facts.may_change) {
      body.replaceChildren(el("div", { class: "w3-place-line" }, name), el("p", { class: "w3-muted" }, "Bu binayı yalnızca sahibi değiştirebilir."));
      return;
    }
    const house = { id: facts.building_id, name: facts.name, inside: facts.inside };
    const beside = plan.buildings.filter(b => b.id !== house.id && b.data.beylik_id === plan.buildings.find(a => a.id === house.id)?.data.beylik_id).map(b => b.name);
    const several = facts.floors.length > 1;
    const alone = !several && facts.floors[0]?.rooms.length === 1;
    body.replaceChildren(
      lineOf(house, name, { others: beside }),
      ...(facts.venue && facts.venue.kind !== "public" ? [venue(facts.venue)] : []),
      ...facts.floors.map((f, i) => el("section", {},
        el("h4", {}, el("span", {}, several ? `Kat ${i + 1}` : "Odalar"), el("button", { type: "button", class: "w3-btn", onclick: () => add("oda", f.id) }, glyph("plus"), "Oda ekle")),
        ...f.rooms.map(r => lineOf(r, el("span", {}, pretty(r.name)), { others: f.rooms.filter(o => o !== r).map(o => o.name), last: alone })))),
      el("div", { class: "w3-row" },
        el("button", { type: "button", class: "w3-btn", onclick: () => add("kat", house.id) }, glyph("plus"), "Kat ekle"),
        el("button", { type: "button", class: "w3-btn", onclick: () => { panel.close(); resize(house.id); } }, glyph("resize"), "Boyutunu değiştir")));
    body.scrollTop = top;
    if (at) focusOn(at.what === "select" ? house.id : at.id, at.what);
  }

  // What somebody else changes shows at once, unless I am just typing.
  const again = () => {
    if (!panel.isOpen) return;
    stale = true;
    if (!open && !rule?.unsaved()) load();
  };
  const offs = [bus.on("plan", again), bus.on("layout", again)];
  return {
    panel,
    dispose() { offs.forEach(off => off()); panel.close(); panel.el.remove(); },
  };
}
