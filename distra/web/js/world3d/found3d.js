// Building from inside: the page "Yapı" of the catalogue with a short form for each kind of place, the rule who may come
// in, the first house of a city in which nothing stands yet, and the news about what has been built.
import { doing, done, whereabouts } from "./city.js";
import { finePointer, glyph, segment } from "./glyphs.js";
import { el, pretty } from "./hud.js";

const LONGEST_NAME = 60;
const NEWS = 15000;              // ms that one can go to a new place with a click

export const KINDS = [
  {
    kind: "oda", title: "Oda", about: "Bir kata yeni bir oda ekler.", heading: "Yeni oda", where: "Nerede",
    label: "Odanın adı", example: "Toplantı odası", note: "Katın sonuna eklenir. Yer gerekirse geniş bir oda daralır ya da bina büyür; eşyalarınız korunur.",
  },
  {
    kind: "kat", title: "Kat", about: "Bir binanın üstüne yeni bir kat çıkar.", heading: "Yeni kat", where: "Hangi binada",
    label: "Kattaki ilk odanın adı", example: "Yönetici odası", note: "En üste eklenir, merdiveni de yapılır.",
  },
  {
    kind: "bina", title: "Bina", about: "Girişi ve çalışma odası hazır, yeni bir bina.", heading: "Yeni bina", where: "Bölge",
    label: "Binanın adı", example: "Satış ofisi", note: "Sokaktaki ilk boş arsaya kurulur.",
  },
  {
    kind: "kafe", title: "Kafe", about: "Buluşup sohbet etmek için, masaları hazır.", heading: "Yeni kafe", where: "Bölge", guests: true,
    label: "Kafenin adı", example: "Köşe kafe", note: "Sokaktaki ilk boş arsaya kurulur.",
  },
  {
    kind: "kutuphane", title: "Kütüphane", about: "Belgelerinizi başkalarına da açtığınız raflar.", heading: "Yeni kütüphane", where: "Bölge", guests: true,
    label: "Kütüphanenin adı", example: "Şehir kütüphanesi", note: "Sokaktaki ilk boş arsaya kurulur.",
  },
];

const RULES = [
  { access: "open", title: "Herkes", about: "Bu şehre gelen herkes girebilir." },
  { access: "invited", title: "Davetliler", about: "Yalnızca adını yazdığınız kişiler girebilir." },
  { access: "closed", title: "Kapalı", about: "Sizden başka kimse giremez." },
];

const onSign = (name) => pretty(name).toLocaleLowerCase("tr");
/** What is wrong with a name, in words, or "". others: names of the places beside it. The server has the last word. */
export function nameProblem(name, others = []) {
  const text = name.trim();
  if (!onSign(text)) return "Bir ad yazın.";
  if (text.includes("/")) return "Adın içinde “/” işareti olamaz.";
  return others.some(other => onSign(other) === onSign(text)) ? `“${text}” adı burada zaten kullanılıyor.` : "";
}

/** Names from a text with commas, without gaps and repetitions. */
export const namesIn = (text) => [...new Set(text.split(/[,;\n]/).map(name => name.trim()).filter(Boolean))];

/**
 * Where a place of this kind can be built. land: answer of /api/gui/layout/land. Returns [{id, name, taken: names that are
 * there already}] with buildingId and floor, or with landId.
 */
export function sitesFor(kind, { buildings }, land) {
  const mine = buildings.filter(b => land.buildings.includes(b.id));
  if (kind === "oda") {
    return mine.flatMap(b => b.floors.filter(f => f.id).map(f => ({       // a house that has only been begun has none yet
      id: f.id, buildingId: b.id, floor: f.index, name: b.floors.length > 1 ? `${pretty(b.name)}, Kat ${f.index + 1}` : pretty(b.name),
      taken: b.rooms.filter(r => r.floorIndex === f.index).map(r => r.name),
    })));
  }
  if (kind === "kat") return mine.map(b => ({ id: b.id, buildingId: b.id, name: pretty(b.name), taken: [] }));
  return land.lands.map(l => ({ id: l.id, landId: l.land_id, name: pretty(l.name), taken: buildings.filter(b => b.data.beylik_id === l.id).map(b => b.name) }));
}

/** The house at or nearest to a point: {x, z}. */
export function houseNear({ buildings }, { x, z }) {
  const far = (b) => Math.hypot(Math.max(b.minX - x, 0, x - b.maxX), Math.max(b.minZ - z, 0, z - b.maxZ));
  return buildings.reduce((best, b) => (best && far(best) <= far(b) ? best : b), null);
}
/** The house and the floor that I mean by "here"; seen from above it is what lies in the middle of the picture. */
export function here({ plan, player, topview }) {
  const above = player.camMode === "topdown";
  const building = houseNear(plan, above ? player.top : player.position);
  return { building, floor: (above ? topview.floor : plan.rooms[player.roomId]?.floorIndex) || 0 };
}

// --- parts of forms --------------------------------------------------------------------------------------------------
export const field = (label, ...controls) => el("label", { class: "w3-field" }, el("span", {}, label), ...controls);
export const nameInput = (props) => el("input", { type: "text", maxlength: LONGEST_NAME, autocomplete: "off", spellcheck: "false", ...props });
/** A message of the server with the names in it written as on the signs. */
export const readable = (text) => text.replace(/“([^”]+)”/g, (_, name) => `“${pretty(name)}”`);
/** A line for what went wrong; `say("")` hides it. */
export function problemLine() {
  const line = el("p", { class: "w3-problem", role: "alert", hidden: true });
  line.say = (text) => { line.textContent = readable(text); line.hidden = !text; };
  return line;
}
/** What a window shows if the city did not answer: why, and a button that asks again. */
export const noAnswer = (error, again) => [
  el("p", { class: "w3-problem", role: "alert" }, error.message),
  el("div", { class: "w3-row" }, el("button", { type: "button", class: "w3-btn", onclick: again }, "Yeniden dene")),
];
/**
 * Runs what a button asks of the city. If the city says no, one reads why beside the button, or as a message if its window has
 * been closed in the meantime, and the keyboard is on the button again.
 */
export async function attempt(world, button, problem, run, meanwhile = button.textContent) {
  const before = button.textContent;
  const focused = document.activeElement === button;
  problem.say("");
  button.disabled = true;
  button.textContent = meanwhile;
  try {
    await run();
  } catch (error) {
    problem.say(error.message);
    if (!button.getClientRects().length) world.toast(readable(error.message), "error", 6000);
  }
  button.disabled = false;
  button.textContent = before;
  if (focused && !problem.hidden) button.focus({ preventScroll: true });
}

/** Choice who may come into a café or a library. Returns {el, value: {access, invited}, problem}. */
export function guestRule(world, { access = "open", invited = [], onChange = () => {} } = {}) {
  const about = el("p", { class: "w3-muted" });
  const names = el("input", {
    type: "text", value: invited.join(", "), placeholder: "Adlar, aralarında virgülle", "aria-label": "Davetlilerin adları", autocomplete: "off", spellcheck: "false",
    oninput: () => { showPeople(); onChange(); },
  });
  const people = el("div", { class: "w3-row" });
  const guests = el("div", { class: "w3-guests" }, names, people);
  const choice = segment("Kimler girebilir", RULES.map(r => [r.access, r.title]), access, () => { show(); onChange(); if (!guests.hidden && finePointer()) names.focus(); });
  /** Whoever is in the city can be invited with a click. */
  function showPeople() {
    const known = namesIn(names.value);
    const near = [...new Set(world.people.list().filter(p => p.kind !== "agent").map(p => p.actor))].filter(name => !known.includes(name)).slice(0, 6);
    people.replaceChildren(...near.map(name => el("button", { type: "button", class: "w3-chip", title: `${name} adını ekle`, onclick: () => {
      names.value = [...namesIn(names.value), name].join(", ");
      showPeople();
      onChange();
    } }, glyph("plus"), el("span", {}, name))));
  }
  function show() {
    about.textContent = RULES.find(r => r.access === choice.value).about;
    guests.hidden = choice.value !== "invited";
    if (!guests.hidden) showPeople();
  }
  show();
  return {
    el: el("div", { class: "w3-field" }, el("span", {}, "Kimler girebilir"), choice, about, guests),
    get value() { return { access: choice.value, invited: namesIn(names.value) }; },
    get problem() { return choice.value === "invited" && !namesIn(names.value).length ? "En az bir davetli adı yazın." : ""; },
  };
}

// --- the page ----------------------------------------------------------------------------------------------------------
/** build(wish) sends the wish to the city and rejects with its answer if that does not work. */
export function createFound(world, { build }) {
  const box = el("div", { class: "w3-build" });
  let land = null;                 // what the city says about where I may build
  let sites = null;                // redraws the choice of places in the form on show
  let sent = 0;

  const askLand = async () => { land = await world.api(`/api/gui/layout/land?actor=${encodeURIComponent(world.localActor)}`); };
  const wait = () => box.replaceChildren(el("p", { class: "w3-muted" }, "Katalog açılıyor"));

  /** What can be built here. */
  async function show() {
    sites = null;
    const mine = ++sent;
    if (!box.firstChild) wait();
    try {
      await askLand();
    } catch (error) {
      if (mine === sent) box.replaceChildren(...noAnswer(error, showAgain));
      return;
    }
    if (mine !== sent) return;
    const kinds = KINDS.filter(k => sitesFor(k.kind, world.plan, land).length);
    box.replaceChildren(...(kinds.length ? kinds.map(card) : [el("p", { class: "w3-muted" }, "Bu şehirde yapı kurma yetkiniz yok.")]));
  }
  const showAgain = () => show().then(() => box.querySelector("button")?.focus({ preventScroll: true }));
  const card = (k) => el("button", { type: "button", class: "w3-structure", dataset: { kind: k.kind }, onclick: () => fill(k) },
    el("img", { src: `/web/assets/places/${k.kind}.webp`, alt: "", width: 168, height: 124 }),
    el("span", {}, el("strong", {}, k.title), el("small", {}, k.about)));

  /** Opens the form for this kind of place at once; parentId: the floor or the building it belongs to. */
  async function ask(kind, parentId) {
    const mine = ++sent;
    wait();
    try {
      await askLand();
    } catch (error) {
      if (mine === sent) box.replaceChildren(...noAnswer(error, () => ask(kind, parentId)));
      return;
    }
    if (mine === sent) fill(KINDS.find(k => k.kind === kind), parentId);
  }

  function fill(k, parentId) {
    sent += 1;                       // a list that is still on its way must not take the place of the form
    const name = nameInput({ placeholder: `Örneğin ${k.example}` });
    const where = el("select", {});
    const place = field(k.where, where);
    const rule = k.guests ? guestRule(world) : null;
    const furnished = k.kind === "oda" || k.kind === "kat" ? el("input", { type: "checkbox", checked: true }) : null;
    const problem = problemLine();
    const ok = el("button", { type: "submit", class: "w3-btn w3-primary" }, "Kur");
    let choices = [];
    sites = () => {
      const now = here(world);
      choices = sitesFor(k.kind, world.plan, land);
      const chosen = choices.find(s => s.id === (where.value || parentId)) || choices.find(s => s.buildingId && s.buildingId === now.building?.id && (s.floor ?? now.floor) === now.floor)
        || choices.find(s => s.landId && s.landId === now.building?.data.arazi_id) || choices[0];
      where.replaceChildren(...choices.map(s => el("option", { value: s.id, selected: s === chosen }, s.name)));
      place.hidden = !k.kind.match(/^(oda|kat)$/) && choices.length < 2;
    };
    sites();

    function send(e) {
      e.preventDefault();
      const wrong = nameProblem(name.value, choices.find(s => s.id === where.value)?.taken) || rule?.problem || "";
      problem.say(wrong);
      if (wrong) { (nameProblem(name.value) ? name : box.querySelector(".w3-guests:not([hidden]) input") || name).focus(); return; }
      const wish = { kind: k.kind, name: name.value.trim(), parent_id: where.value, ...rule?.value, ...(furnished && !furnished.checked ? { bare: true } : {}) };
      attempt(world, ok, problem, () => build(wish), "Kuruluyor");
    }
    box.replaceChildren(
      el("div", { class: "w3-row w3-build-head" }, el("button", { type: "button", class: "w3-btn", title: "Geri", "aria-label": "Geri", onclick: back }, glyph("back")), el("strong", {}, k.heading)),
      el("form", { onsubmit: send },
        field(k.label, name), place, rule?.el,
        furnished && el("label", { class: "w3-check" }, furnished, el("span", {}, "Uygun eşyalarla döşenmiş olsun")),
        el("p", { class: "w3-muted" }, k.note), problem,
        el("div", { class: "w3-row w3-build-foot" }, el("button", { type: "button", class: "w3-btn", onclick: back }, "Vazgeç"), ok)));
    if (finePointer()) name.focus({ preventScroll: true });
    else box.querySelector(".w3-build-head button").focus({ preventScroll: true });
  }

  /** From a form back to the list; false if the list is on show already. */
  function back() {
    if (!sites) return false;
    showAgain();
    return true;
  }
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !back()) return;
    e.preventDefault();
    e.stopPropagation();
  });
  // What others build changes where one can build. A closed window asks anew when it opens.
  const off = world.bus.on("plan", () => {
    if (!box.getClientRects().length) return;
    if (sites) askLand().then(() => sites?.(), () => {}); else show();
  });

  return { el: box, show, ask, dispose: off };
}

// --- a city without houses -----------------------------------------------------------------------------------------------
/** Says that nothing has been built here yet and builds the first house; only a name is needed. */
export function createFirstHouse(world, { build }) {
  const { hud, plan, bus } = world;
  const name = nameInput({ placeholder: "Binanın adı", "aria-label": "Binanın adı", value: "Merkez" });
  const problem = problemLine();
  const ok = el("button", { type: "submit", class: "w3-btn w3-primary", id: "btn-first-house" }, "İlk binayı kur");
  const card = el("form", { class: "w3-furnish w3-first", hidden: true, onsubmit: send },
    el("p", { class: "w3-furnish-line" }, el("strong", {}, "Burada henüz hiçbir şey kurulmamış.")),
    el("div", { class: "w3-furnish-row" }, name, ok), problem);
  hud.slots["bottom-center"].append(card);

  function send(e) {
    e.preventDefault();
    problem.say(nameProblem(name.value));
    if (!problem.hidden) { name.focus(); return; }
    name.blur();
    attempt(world, ok, problem, async () => {
      await build({ kind: "ilk-bina", name: name.value.trim() });
      card.hidden = true;            // from here on the news tell about it
    }, "Kuruluyor");
  }
  const show = () => { card.hidden = world.remote || plan.houses.length > 0; };
  const off = bus.on("plan", show);
  show();
  return {
    /** Leads to the name of the first house, if there is none yet. */
    focus() { if (!card.hidden) name.focus(); return !card.hidden; },
    dispose() { off(); card.remove(); },
  };
}

// --- news ------------------------------------------------------------------------------------------------------------------
/** Tells everybody in the city what is being built, and afterwards offers to go there. list: see news() in city.js. */
export function createNews(world) {
  const { hud, bus } = world;
  const card = el("div", { class: "w3-news", role: "status", hidden: true });
  hud.slots["top-center"].append(card);
  let timer = 0;
  let evicted = "";                       // the place in which I was: "bina" or "oda", if I cannot be there any more
  const off = bus.on("evicted", ({ whole }) => { evicted = whole ? "bina" : "oda"; });
  const hide = () => { clearTimeout(timer); card.hidden = true; };
  /** Goes by itself, but not under a hand that is about to press the button. */
  const pass = () => { if (card.matches(":hover, :focus-within")) timer = setTimeout(pass, 1000); else hide(); };

  async function visit(place) {
    hide();
    world.player.top.follow = true;       // whoever looks from above sees where he goes
    const house = place.kind === "bina" && world.plan.buildings.find(b => b.id === place.id);
    // From here one sees the front with its sign. Further back the camera would stand between the columns of the well house.
    if (house) world.places.goOut({ x: house.door.x, z: house.maxZ + 4.6, yaw: 0 });
    else if (world.plan.rooms[place.roomId]) world.places.goIn(place.roomId);
  }

  return {
    /** The new walls are being made ready. */
    working(list) {
      clearTimeout(timer);
      card.replaceChildren(el("i", { class: "w3-wheel" }), el("span", {}, doing(list)));
      card.hidden = false;
    },
    /** They stand. */
    finished(list) {
      hide();
      const text = done(list);
      const [first] = list;
      const lost = evicted && list.find(p => p.change === "gone" || p.change === "shut");
      if (lost) world.toast(`Bulunduğunuz ${evicted} ${lost.change === "shut" ? "artık size kapalı" : "kaldırıldı"}.`, "info", 6000);
      evicted = "";
      if (!text || lost === first) return;
      if (first.change !== "new" && first.change !== "open") { world.toast(text, "ok", 5000); return; }
      const at = whereabouts(first);
      card.replaceChildren(
        el("span", {}, text, at && el("small", {}, at)),
        el("button", { type: "button", class: "w3-btn w3-primary", onclick: () => visit(first) }, "Oraya git"),
        el("button", { type: "button", class: "w3-x", title: "Kapat", "aria-label": "Kapat", icon: "close", onclick: hide }));
      card.hidden = false;
      timer = setTimeout(pass, NEWS);
    },
    hide,
    get shown() { return !card.hidden; },
    dispose() { off(); hide(); card.remove(); },
  };
}
