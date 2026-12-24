// The people around me: who is in the city and where, what I can do with somebody (a small menu next to them),
// gestures, my looks, and the settings of the view.
import { turnTo, yawTo } from "./body.js";
import { segment } from "./glyphs.js";
import { createGuide } from "./guide.js";
import { el, pretty } from "./hud.js";
import { ROLE_COLOR, personName } from "./labels.js";

const HEAD = "M12 6.9a2.2 2.2 0 100-4.4 2.2 2.2 0 000 4.4z";
const BODY = `${HEAD}M12 9.4v5.4M12 14.8l-2.8 6M12 14.8l2.8 6`;
/** Everything a body can say. act: name for humans.js, command: word after "/" in the chat, d: drawing; the first ten have the keys 1-9 and 0. */
export const ACTS = [
  { act: "wave", command: "el", label: "El salla", d: `${BODY}M12 10.2l4-.6 1.4-4.4M12 10.2l-3.4 3.4M19.6 6.4c.5-1 .5-2.1 0-3.1` },
  { act: "greet", command: "selam", label: "Selam ver", d: "M8 7.2a2.2 2.2 0 100-4.4 2.2 2.2 0 000 4.4zM9.8 9.4c2 .4 4 1.8 5 4.2M14.8 13.6l-1.3 7.2M14.8 13.6l2.2 7.2M9.8 9.4l.2 4 3-1.2" },
  { act: "clap", command: "alkış", label: "Alkışla", d: `${BODY}M12 10.4l-4.2 1.4 2.6 1.8M12 10.4l4.2 1.4-2.6 1.8M7 7.4l-1.3-1.2M17 7.4l1.3-1.2` },
  { act: "cheer", command: "sevin", label: "Sevin", d: `${BODY}M12 10.4L7.6 7.8 6.8 3.6M12 10.4l4.4-2.6.8-4.2` },
  { act: "laugh", command: "gül", label: "Gül", d: "M12 20.5a8.5 8.5 0 100-17 8.5 8.5 0 000 17zM7.6 10.4c.5-1 1.9-1 2.4 0M14 10.4c.5-1 1.9-1 2.4 0M7.8 13.3h8.4c-.3 2.6-2 4-4.2 4s-3.9-1.4-4.2-4z" },
  { act: "nod", command: "evet", label: "Onayla", d: "M12 20.5a8.5 8.5 0 100-17 8.5 8.5 0 000 17zM8.3 12.3l2.6 2.6 4.9-5.3" },
  { act: "shake", command: "hayır", label: "Hayır de", d: "M12 20.5a8.5 8.5 0 100-17 8.5 8.5 0 000 17zM9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6" },
  { act: "shrug", command: "omuz", label: "Omuz silk", d: `${BODY}M12 10.2l-3.6 2.6-2.6-2.4M12 10.2l3.6 2.6 2.6-2.4` },
  { act: "point", command: "göster", label: "Göster", d: `${BODY}M12 10.2h8.2M12 10.2l-3.4 3.4M18 8l2.2 2.2L18 12.4` },
  { act: "think", command: "düşün", label: "Düşün", d: "M8 15.5a4 4 0 01-1-7.8 4.7 4.7 0 018.9-1.5 4.2 4.2 0 012 8.1c-.6.7-1.5 1.2-2.6 1.2zM8.2 18.8a.9.9 0 100-1.8.9.9 0 000 1.8zM5.9 21.3h.1M9 10.9h.1M12.2 10.9h.1M15.4 10.9h.1" },
  { act: "drink", command: "iç", label: "Çay iç", d: "M8.2 4.5h7.6c0 2.7-1.7 3.7-1.7 5.6 0 2 1.9 2.8 1.9 4.9 0 1.7-1.4 2.7-4 2.7s-4-1-4-2.7c0-2.1 1.9-2.9 1.9-4.9 0-1.9-1.7-2.9-1.7-5.6zM9.1 7.7h5.8M5 20.7h14" },
  { act: "dance", command: "dans", label: "Dans et", d: `${HEAD}M12 9.4l-.8 5.2M11.2 14.6l-4 2 .8 4.2M11.2 14.6l3.6 2.2-.2 4M12 10l4.2-1.6.6-4.2M12 10l-4 1.6-2.4-2.8` },
];
export const SIGNS = {
  talk: "M4 5h16v11H9l-5 4z",
  shout: "M4 10v4h3l7 4V6l-7 4zM17.3 9.3a4 4 0 010 5.4M19.8 7a7.2 7.2 0 010 10",
  lock: "M6.5 11h11v8.5h-11zM8.8 11V8.2a3.2 3.2 0 016.4 0V11M12 14.5v1.8",
  look: "M2.8 12S6 6 12 6s9.2 6 9.2 6-3.2 6-9.2 6-9.2-6-9.2-6zM12 14.6a2.6 2.6 0 100-5.2 2.6 2.6 0 000 5.2z",
  walk: "M13 5.9a1.8 1.8 0 100-3.6 1.8 1.8 0 000 3.6zM12.2 8.4l-1 5.8M11.2 14.2l3.2 2.6.8 4.6M11.2 14.2l-1.4 3.4-3 3.2M12.2 8.4l-3.2 1.8-.9 3M12.2 8.4l2.4 2.8 2.8.6",
  chair: "M7 3.5l1.3 9.8h8.7M8.3 13.3L7 20.5M17 13.3v7.2M7.7 8.5h2.3",
  report: "M6.5 3.5H14l4 4v13H6.5zM14 3.5v4h4M9.5 16.5v-3M12.2 16.5v-5M15 16.5v-2",
  person: "M12 12a4 4 0 100-8 4 4 0 000 8zM4.5 20.5c.8-4.3 3.5-6.5 7.5-6.5s6.7 2.2 7.5 6.5",
  start: "M8.5 5.5v13l10-6.5z",
  task: "M7 5.5h10v15H7zM9.8 5.5V3.6h4.4v1.9M9.8 10.5h4.4M9.8 14h4.4M9.8 17.3h2.4",
  leave: "M13.5 4H19v16h-5.5M4.5 12h9.5M10.5 8.5L14 12l-3.5 3.5",
  hush: "M8.2 5H20v11h-1.2M15 16H9l-5 4V5.6M3.5 3.5l17 17",
};
const DIGITS = "1234567890";
const SHOULDER = 0.42;             // metres from me to the line on which the camera behind me looks
const STORE = "distra.view";       // localStorage: {volume, names}

/** Drawing as an element. */
export function line(d) {
  const box = document.createElement("template");
  box.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  return box.content.firstChild;
}

let wasLocked = false;             // the mouse steered the view before the page needed it
/** Gives the mouse to the page, for a menu or a text field. */
export function freeMouse(dom) {
  if (document.pointerLockElement !== dom) return;
  wasLocked = true;
  document.exitPointerLock();
}
/** Keyboard and mouse belong to the scene again, as they did before freeMouse(). */
export function backToScene(dom) {
  dom.focus({ preventScroll: true });
  if (wasLocked) Promise.resolve(dom.requestPointerLock()).catch(() => {});
  wasLocked = false;
}

// ---------------------------------------------------------------------------------------------- pure helpers

/**
 * People by place: my own place first, then the rest of my building, then by distance. me: {roomId, x, z}.
 * In a place people come before AI staff, each in alphabetical order. Returns [{roomId, people}].
 */
export function groupPeople(people, me, plan) {
  const here = me.roomId ?? null;
  const building = (id) => plan.rooms[id]?.buildingId;
  const groups = new Map();
  for (const p of people) {
    const id = p.roomId ?? null;
    if (!groups.has(id)) groups.set(id, { roomId: id, people: [], far: Infinity, rank: id === here ? 0 : id && here && building(id) === building(here) ? 1 : 2 });
    const g = groups.get(id);
    g.people.push(p);
    g.far = Math.min(g.far, Math.hypot(p.x - me.x, p.z - me.z));
  }
  const byName = new Intl.Collator("tr").compare;
  for (const g of groups.values()) g.people.sort((a, b) => (a.kind === "agent") - (b.kind === "agent") || byName(a.actor, b.actor));
  return [...groups.values()].sort((a, b) => a.rank - b.rank || a.far - b.far).map(({ roomId, people: list }) => ({ roomId, people: list }));
}

/** The point in front of somebody who sits: the table, or the place where one looks at each other. */
const inFront = (s) => ({ x: s.x - Math.sin(s.yaw) * 0.7, z: s.z - Math.cos(s.yaw) * 0.7 });

/**
 * The free seat from which one talks best to somebody who sits, {roomId, seat}, or null: at the same table, not back
 * to back at the next one. Somebody's work chair is only the second choice.
 */
export function seatBeside({ roomId, seat }, seats, taken, most = 2.8) {
  const table = inFront(seat);
  let best = null;
  let score = Infinity;
  for (const s of seats) {
    if (s.roomId !== roomId || s.kind === "bed" || s.id === seat.id || taken(s.id)) continue;
    const mine = inFront(s);
    const far = Math.hypot(s.x - seat.x, s.z - seat.z);
    const d = Math.hypot(mine.x - table.x, mine.z - table.z) + far * 0.3 + (s.desk ? 1 : 0);
    if (far < most && d < score) { score = d; best = s; }
  }
  return best;
}
/** Whether somebody on seat `a` looks at somebody on seat `b`. */
export const faces = (a, b) => Math.cos(a.yaw - b.yaw) < -0.5;

function loadSettings() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (_) { return {}; }
}

export function createSocial(world) {
  const { bus, hud, input, plan, sync, player } = world;
  const offs = [];
  const settings = world.settings = { volume: 1, names: true, ...loadSettings() };
  const change = (part) => {
    Object.assign(settings, part);
    try { localStorage.setItem(STORE, JSON.stringify(settings)); } catch (_) { /* private mode */ }
  };
  const bind = (...args) => offs.push(input.bind(...args));

  const button = ({ title, d, ...props }, ...children) => el("button", { type: "button", title, "aria-label": title, ...props }, d ? line(d) : null, ...children);
  const hereToo = (e) => (e.roomId ?? null) === (player.roomId ?? null);
  const placeOf = (roomId) => {
    const room = plan.rooms[roomId];
    return room ? { name: pretty(room.name), building: pretty(plan.buildings.find(b => b.id === room.buildingId)?.name) } : { name: "Açık hava", building: "" };
  };

  /** Round picture of somebody, framed in the colour of their role. */
  function portrait(entry) {
    const look = entry.look || (entry.key === "me" && player.look) || world.humans.defaultLook(entry.actor);
    const thumb = world.humans.looks().find(l => l.id === look)?.thumb;
    return el("span", { class: "w3-face", style: { borderColor: ROLE_COLOR[entry.kind] || ROLE_COLOR.human } }, thumb ? el("img", { src: thumb, alt: "" }) : line(SIGNS.person));
  }

  function doing(e) {
    if (world.voice?.isSpeaking(e.actor)) return "konuşuyor";
    if (world.chat.typists.includes(e.actor)) return "yazıyor…";
    if (isSilenced(e)) return "susturuldu";
    if (e.kind === "agent") return e.working ? "YZ ekip · çalışıyor" : "YZ ekip";
    if (e.lost) return "bağlantısı koptu";
    if (e.coming) return "geliyor";
    if (!e.live) return "2B masaüstünde";
    return e.seat ? "oturuyor" : e.kind === "visitor" ? "ziyaretçi" : "ayakta";
  }

  // --- small boxes of choices above the scene ------------------------------------------------------------------
  /**
   * Digits choose directly, arrows and Enter (or E) go through the buttons; Esc and a click elsewhere close.
   * columns: buttons in a row, for the up and down arrows.
   */
  function choices(box, { columns = 1, onClose } = {}) {
    let unbind = [];
    let from = null;                             // where the keyboard was before, if that was a button of a panel
    const buttons = () => [...box.querySelectorAll("button:not(:disabled)")];
    const step = (d) => () => { const all = buttons(); all[(Math.max(0, all.indexOf(document.activeElement)) + d + all.length) % all.length]?.focus(); };
    const press = () => (box.contains(document.activeElement) ? document.activeElement : buttons()[0])?.click();
    const outside = (e) => {
      if (box.contains(e.target) || e.target.closest?.(`[aria-controls="${box.id}"]`)) return;
      if (e.target === world.dom) e.preventDefault();   // this click only closes, nobody walks there
      api.close({ back: e.target === world.dom });
    };
    const api = {
      get isOpen() { return !box.hidden; },
      open() {
        if (!box.hidden) return;
        from = document.activeElement?.closest?.(".w3-panel") ? document.activeElement : null;
        freeMouse(world.dom);
        box.hidden = false;
        unbind = [
          ["Escape", () => { api.close({ back: !from?.isConnected }); if (from?.isConnected) from.focus({ preventScroll: true }); }], ["Enter", press], ["NumpadEnter", press], ["Space", press], ["KeyE", press],
          ["ArrowRight", step(1)], ["ArrowLeft", step(-1)], ["ArrowDown", step(columns)], ["ArrowUp", step(-columns)],
          ...[...DIGITS].map(d => [`Digit${d}`, () => box.querySelector(`[data-key="${d}"]`)?.click()]),
        ].map(([code, fn]) => input.bind(code, fn));
        window.addEventListener("pointerdown", outside, true);
        buttons()[0]?.focus({ preventScroll: true });
      },
      /** back: false if something else takes over the keyboard now. */
      close({ back = true } = {}) {
        if (box.hidden) return;
        box.hidden = true;
        unbind.forEach(off => off());
        unbind = [];
        window.removeEventListener("pointerdown", outside, true);
        if (back) backToScene(world.dom);
        onClose?.();
      },
    };
    offs.push(() => { api.close({ back: false }); box.remove(); });
    return api;
  }

  // --- gestures ------------------------------------------------------------------------------------------------
  const tray = el("div", { class: "w3-acts", id: "w3-acts", role: "menu", "aria-label": "Hareketler", hidden: true },
    ...ACTS.map((a, i) => el("button", { type: "button", role: "menuitem", title: a.label, dataset: i < 10 ? { key: DIGITS[i] } : {}, onclick: () => { acts.close(); player.act(a.act); } },
      line(a.d), el("span", {}, a.label), i < 10 ? el("kbd", {}, DIGITS[i]) : null)));
  const opener = button({ class: "w3-btn", title: "Hareketler (Z)", d: ACTS[0].d, "aria-controls": tray.id, "aria-expanded": "false", onclick: () => toggleActs() });
  const acts = choices(tray, { columns: 6, onClose: () => opener.setAttribute("aria-expanded", "false") });
  function toggleActs() {
    if (acts.isOpen) { acts.close(); return; }
    who.close({ back: false });
    acts.open();
    opener.setAttribute("aria-expanded", "true");
  }
  hud.slots["bottom-center"].prepend(tray);
  world.chat.tools.append(opener);
  bind("KeyZ", toggleActs, { label: "Hareketler" });

  // --- what I can do with somebody -----------------------------------------------------------------------------
  const card = el("div", { class: "w3-person", id: "w3-person", role: "menu", hidden: true });
  hud.root.append(card);
  let shown = null;                              // {entry, beside}: whose menu is open; beside: {left, right, top} of what it stands next to
  const who = choices(card, { onClose: () => { shown = null; } });
  const head = new THREE.Vector3();

  let swing = null;                              // {from, by, t, last}: the camera turns by itself
  function swingTo(yaw) {
    const from = player.yaw;
    swing = { from, by: Math.atan2(Math.sin(yaw - from), Math.cos(yaw - from)), t: 0, last: from };
  }
  function keepSwinging(dt) {
    if (Math.abs(player.yaw - swing.last) > 1e-6) { swing = null; return; }   // the user has turned it: it is theirs
    swing.t = Math.min(1, swing.t + dt / 0.7);
    player.yaw = swing.last = swing.from + swing.by * swing.t * swing.t * (3 - 2 * swing.t);
    if (swing.t === 1) swing = null;
  }
  /** Turns the camera until this point is in the middle of the picture, past my own head. from: where I will be then. */
  function lookAt({ x, z }, from = player.position) {
    const dx = x - from.x;
    const dz = z - from.z;
    swingTo(yawTo(dx, dz) + (player.camMode === "tps" ? Math.asin(Math.min(0.7, SHOULDER / Math.hypot(dx, dz))) : 0));
  }
  /** The view nearest to `yaw` in which nobody and no wall stands between the camera and me. */
  function freeView(yaw) {
    const me = player.position;
    const assistant = world.companion?.entry;
    const others = [...world.people.list(), ...(assistant?.human ? [assistant] : [])].filter(hereToo);
    const inTheWay = (a) => {
      const toCamera = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
      const people = others.filter((p) => {
        const dx = p.x - me.x;
        const dz = p.z - me.z;
        const along = dx * toCamera.x + dz * toCamera.z;
        return along > 0 && along < 3 && Math.abs(dx * toCamera.z - dz * toCamera.x - SHOULDER * along / 3) < 0.6;
      }).length;
      return people + (world.solids.ray(head.copy(me).setY(me.y + 1.5), toCamera, 3, 0.16) < 2 ? 1 : 0);
    };
    return [0, 0.5, -0.5, 1, -1, 1.5, -1.5, 2, -2, 2.6, -2.6].map(d => yaw + d).sort((a, b) => inTheWay(a) - inTheWay(b))[0];
  }
  // Whoever sits down with others wants to see them.
  offs.push(bus.on("player:seat", ({ seat }) => {
    if (!seat) return;
    const middle = inFront(seat);
    const them = world.people.list().filter(p => p.seat && hereToo(p)
      && (seat.deskId ? p.seat.deskId === seat.deskId : Math.hypot(p.x - middle.x, p.z - middle.z) < 1.7));
    if (them.length) lookAt({ x: them.reduce((sum, p) => sum + p.x, 0) / them.length, z: them.reduce((sum, p) => sum + p.z, 0) / them.length }, seat);
  }));

  let facing = null;                             // direction to which my body turns
  function keepTurning(dt) {
    const { body } = player;
    if (player.seat || player.camMode === "fps" || body.speed > 0.1) { facing = null; return; }
    body.yaw = turnTo(body.yaw, facing, 9, dt);
    if (Math.cos(facing - body.yaw) > 0.9999) facing = null;
  }
  const face = (e) => { facing = yawTo(e.x - player.position.x, e.z - player.position.z); };
  /** Waves to somebody. */
  function greet(e) {
    face(e);
    player.act("wave");
  }
  const guide = createGuide(world);
  /** Goes to somebody, wherever they are in the city. */
  async function visit(e) {
    // face: I turn to them myself, so that they are not hidden behind my own head.
    if (!(await guide.go({ ...guide.personGoal(e), face: null }))) return;
    face(e);
    lookAt(e);
  }

  // --- guests of a public place, whom its owner can silence and show out ------------------------------------------
  const venues = new Map();                      // house -> {silent, out}: names of those who may not speak, not come in
  const venueOf = (house) => venues.get(house) || venues.set(house, { silent: new Set(), out: new Set() }).get(house);
  const houseOf = (roomId) => plan.rooms[roomId]?.buildingId;
  /** Whether somebody, or else I, may not speak in the house where they are. */
  const isSilenced = (e = { actor: world.me, roomId: player.roomId }) => !!venues.get(houseOf(e.roomId))?.silent.has(e.actor);
  async function loadVenues() {
    const { places } = await world.api("/api/gui/public/places?include_closed=1");
    venues.clear();                              // a house can have stopped being a public place
    for (const p of places) venues.set(p.id, { silent: new Set(p.muted_actors), out: new Set(p.banned_actors) });
    showOut();
  }
  // Without this list the choices of a host are missing, nothing else.
  const askVenues = () => loadVenues().catch(error => console.warn("venues", error.message));
  async function moderate(house, actor, action) {
    try {
      await world.api("/api/gui/venues/moderate", { building_id: house, target_actor: actor, action });
      if (action === "kick") world.toast(`${personName(actor)} çıkarıldı. Bu mekâna yeniden girmesine Şehirdekiler bölümünden izin verebilirsiniz.`, "info", 7000);
    } catch (error) { world.toast(error.message, "error", 6000); }
  }
  function asHost({ actor, roomId }) {
    const house = houseOf(roomId);
    const silent = venues.get(house).silent.has(actor);
    return [
      silent ? [SIGNS.talk, "Konuşmasına izin ver", () => moderate(house, actor, "unmute")] : [SIGNS.hush, "Sustur", () => moderate(house, actor, "mute")],
      [SIGNS.leave, "Mekândan çıkar", () => ask(`${personName(actor)} çıkarılsın mı? Siz izin verene kadar bu mekâna giremez.`, "Çıkar", () => moderate(house, actor, "kick")), true, true],
    ];
  }
  offs.push(bus.on("moderation", ({ action, target_actor: who, room_id: roomId }) => {
    const house = houseOf(roomId);
    if (!house) return;
    const { silent, out } = venueOf(house);
    if (action === "mute") silent.add(who);
    if (action === "unmute") silent.delete(who);
    if (action === "kick") out.add(who);
    if (action === "unban") out.delete(who);
    showOut();
  }));
  // A page that has been loaded again learns where I may not speak; older hosts do not tell.
  if (world.remote) offs.push(bus.on("hello", ({ silenced = [] }) => {
    for (const { silent } of venues.values()) silent.delete(world.me);
    for (const house of silenced) venueOf(house).silent.add(world.me);
  }));

  /** Opens the menu of a person, next to `element` of the page or else next to the person. */
  function menu(actor, element) {
    const e = world.people.find(actor);
    const name = personName(actor);
    if (!e) { world.toast(`${name} ${world.people.coming().some(p => p.actor === actor) ? "geliyor, birazdan burada olur" : "şu anda bu şehirde değil"}.`); return; }
    const near = hereToo(e);
    const agent = e.kind === "agent";
    const beside = player.seat && Math.hypot(player.seat.x - e.x, player.seat.z - e.z) < 1.8;
    const seat = near && e.seat && !beside && seatBeside(e, world.items.seats.values(), id => sync.seats.has(id));
    const place = placeOf(e.roomId);
    const inList = !!element && people.el.contains(element);
    const items = [                              // [drawing, text, action (null: not now), it goes on with the keyboard, the menu stays open]
      near && [SIGNS.talk, "Konuş", () => { face(e); world.chat.speak(agent ? `${name}, ` : ""); }, true],
      [SIGNS.lock, "Fısılda", () => { if (near) face(e); world.chat.whisper(actor); }, true],
      near && [ACTS[0].d, "El salla", () => greet(e)],
      seat && [SIGNS.chair, faces(seat, e.seat) ? "Karşısına otur" : "Yanına otur", () => player.sit(seat.id)],
      (!near || e.distance > 2.5) && [SIGNS.walk, "Yanına git", () => visit(e)],
      element && near && [SIGNS.look, "Ona bak", () => lookAt(e)],
    ].filter(Boolean);
    const work = items.length;
    if (agent) items.push(...world.crew.offers(actor, ask));
    const house = houseOf(e.roomId);
    if (!world.remote && e.kind === "visitor" && house) {
      if (venues.has(house)) items.push(...asHost(e));
      else askVenues().then(() => { if (venues.has(house) && who.isOpen && shown.entry === e) menu(actor, element); });
    }
    const trouble = agent && world.crew.trouble(actor);
    who.close({ back: false });
    acts.close({ back: false });
    card.setAttribute("aria-label", name);
    const about = [!near && place.name, doing(e), agent && !e.working && world.crew.titleOf(actor)].filter(Boolean).join(" · ");
    card.replaceChildren(
      el("div", { class: "w3-person-head" }, portrait(e), el("div", {}, el("strong", {}, name), el("small", {}, about))),
      trouble ? el("p", { class: "w3-problem" }, trouble) : "",
      ...items.map(([d, label, run, writes, stays], i) => el("button", { type: "button", role: "menuitem", class: i === work && "w3-apart", disabled: !run, dataset: { key: DIGITS[i] },
        onclick: () => {
          if (!stays) {
            who.close({ back: !writes });
            if (inList) people.close();
          }
          run();
        } }, line(d), el("span", {}, label), el("kbd", {}, DIGITS[i]))));
    const at = element?.getBoundingClientRect();
    const { left, right } = element?.closest(".w3-panel")?.getBoundingClientRect() || at || {};      // not over the list
    shown = { entry: e, beside: at && { left, right, top: at.top } };
    who.open();
    follow();
    if (inList && world.core.size.x < 760) people.close();   // a phone has room for one of the two
  }
  /** Asks once more, in the menu that is open. */
  function ask(question, answer, run) {
    const no = el("button", { type: "button", class: "w3-btn", onclick: () => who.close() }, "Vazgeç");
    card.replaceChildren(card.firstChild, el("p", {}, question),
      el("div", { class: "w3-row" }, no, el("button", { type: "button", class: "w3-btn w3-danger", onclick: () => { who.close(); run(); } }, answer)));
    no.focus({ preventScroll: true });
  }
  /** Keeps the menu next to the person and inside the page. */
  function follow() {
    const { entry: e, beside } = shown;
    const w = hud.root.clientWidth;
    const h = hud.root.clientHeight;
    let x;
    let y;
    if (beside) {
      x = beside.right + 10 + card.offsetWidth < w ? beside.right + 10 : beside.left - card.offsetWidth - 10;
      y = beside.top - 30;
    } else {
      if (!e.human) { who.close(); return; }
      e.human.head(head).project(world.camera);
      x = (head.x * 0.5 + 0.5) * w + 46;
      y = (0.5 - head.y * 0.5) * h + 4;
      if (head.z > 1) x = w / 2;
      else if (x + card.offsetWidth > w - 8) x -= card.offsetWidth + 92;
    }
    card.style.setProperty("--x", `${Math.round(Math.max(8, Math.min(w - card.offsetWidth - 8, x)))}px`);
    card.style.setProperty("--y", `${Math.round(Math.max(8, Math.min(h - card.offsetHeight - 8, y)))}px`);
  }
  // One can talk across a table or a room, so nobody walks (or gets up) for the menu.
  const talkTo = { goes: true, label: (t, e) => (e && !who.isOpen ? `${personName(e.actor)} ile konuş` : null), run: (t, e) => { if (e) menu(e.actor); } };
  offs.push(world.interact.on("person", talkTo), world.interact.on("agent", talkTo));

  // --- everybody in the city -----------------------------------------------------------------------------------
  const list = el("div", { class: "w3-people" });
  const people = hud.panel({ id: "twin3d-people", title: "Şehirdekiler", side: "right", width: 340, onOpen: () => fill() });
  const shut = el("div", { class: "w3-people" });
  people.body.append(list, shut);
  if (!world.remote) people.body.append(el("p", { class: "w3-muted" }, "Yapay zekâ personeli almak için boş bir masaya oturun."));
  const rows = new Map();                        // key -> {node, update(entry)}

  function row(key) {
    let e = null;
    let face = null;
    let looks = "";
    const name = el("strong");
    const state = el("small");
    const go = (fn) => () => { people.close(); fn(); };
    const buttons = key === "me" ? [button({ class: "w3-btn w3-small", title: "Görünümü değiştir", onclick: () => wardrobe.open() }, "Görünüm")] : [
      button({ class: "w3-x", title: "Ona bak", d: SIGNS.look, onclick: () => lookAt(e) }),
      button({ class: "w3-x", title: "Yanına git", d: SIGNS.walk, onclick: go(() => visit(e)) }),
      button({ class: "w3-x", title: "Fısılda", d: SIGNS.lock, onclick: go(() => world.chat.whisper(e.actor)) }),
    ];
    const text = key === "me" ? el("div", {}, name, state) : el("button", { type: "button", class: "w3-one-name", title: "Seçenekler", onclick: () => menu(e.actor, node) }, name, state);
    const node = el("li", { class: "w3-one" }, text, ...buttons);
    return {
      node,
      update(entry) {
        e = entry;
        const now = `${e.look}|${player.look}|${world.humans.looks().length}`;
        if (looks !== now) {
          looks = now;
          face?.remove();
          face = portrait(e);
          node.prepend(face);
        }
        name.textContent = personName(e.actor);
        state.textContent = key === "me" ? "siz" : `${doing(e)}${hereToo(e) && !e.coming ? ` · ${Math.max(1, Math.round(e.distance))} m` : ""}`;
        node.classList.toggle("w3-live", !!e.live);
        node.classList.toggle("w3-busy", !!e.working);
        if (key !== "me") {
          buttons[0].hidden = !hereToo(e) || !!e.coming;
          buttons[1].hidden = !!e.coming || (hereToo(e) && e.distance < 1.8);
          node.querySelectorAll("button").forEach((b) => { b.setAttribute("aria-label", `${name.textContent}: ${b.title}`); });
        }
      },
    };
  }
  const everybody = () => [...world.people.list(), ...world.people.coming()];
  function fill() {
    const mine = player.entry ? [player.entry] : [];
    const groups = groupPeople(everybody(), { roomId: player.roomId, x: player.position.x, z: player.position.z }, plan);
    if (groups[0]?.roomId !== (player.roomId ?? null)) groups.unshift({ roomId: player.roomId ?? null, people: [] });
    groups[0].people = [...mine, ...groups[0].people];
    const seen = new Set();
    const parts = groups.map(({ roomId, people: them }) => {
      const id = `place|${roomId}`;
      if (!rows.has(id)) {
        const place = placeOf(roomId);
        rows.set(id, { node: el("section", {}, el("h4", {}, place.name, el("span", {}, place.building)), el("ul", { class: "w3-list" })) });
      }
      seen.add(id);
      const { node } = rows.get(id);
      const items = them.map((e) => {
        seen.add(e.key);
        if (!rows.has(e.key)) rows.set(e.key, row(e.key));
        rows.get(e.key).update(e);
        return rows.get(e.key).node;
      });
      arrange(node.lastChild, items);
      return node;
    });
    arrange(list, parts);
    for (const key of rows.keys()) if (!seen.has(key)) rows.delete(key);
  }
  /** Those who were shown out, so that the owner can let them in again. */
  function showOut() {
    const them = world.remote ? [] : [...venues].flatMap(([house, { out }]) => [...out].map(actor => ({ house, actor })));
    shut.replaceChildren(...(them.length ? [el("section", {}, el("h4", {}, "İçeri alınmayanlar"), el("ul", { class: "w3-list" },
      ...them.map(({ house, actor }) => el("li", { class: "w3-one" },
        el("div", {}, el("strong", {}, personName(actor)), el("small", {}, pretty(plan.buildings.find(b => b.id === house)?.name))),
        button({ class: "w3-btn w3-small", title: `${personName(actor)} yeniden girebilsin`, onclick: () => moderate(house, actor, "unban") }, "İzin ver")))))] : []));
  }
  /** Puts the children in order without touching those that are right already, so that a focused button keeps the focus. */
  function arrange(box, nodes) {
    nodes.forEach((node, i) => { if (box.children[i] !== node) box.insertBefore(node, box.children[i] || null); });
    while (box.children.length > nodes.length) box.lastChild.remove();
  }
  const crowd = hud.button({ id: "btn-people", icon: "people", title: "Şehirdekiler", key: "P", onClick: () => people.toggle() });
  const number = el("span");
  crowd.append(number);
  const count = () => {
    const n = everybody().filter(p => p.kind !== "agent").length;
    number.textContent = n || "";
    number.hidden = !n;
    crowd.setAttribute("aria-label", n ? `Şehirdekiler, sizden başka ${n} kişi` : "Şehirdekiler");
  };
  bind("KeyP", () => people.toggle(), { label: "Şehirdekiler" });
  offs.push(bus.on("people", () => { count(); if (people.isOpen) fill(); }));
  if (!world.remote) { askVenues(); offs.push(bus.on("plan", askVenues)); }      // a new café comes with a new plan
  count();

  // --- my looks ------------------------------------------------------------------------------------------------
  let before = null;                             // camera and body before the wardrobe was opened: {mode, yaw, body}
  let shift = null;                              // {x, y}: so many pixels the picture is moved, so that I stand in the middle
  const mirror = el("div", { class: "w3-looks", role: "radiogroup", "aria-label": "Görünüm" });
  const wardrobe = hud.panel({ id: "twin3d-looks", title: "Görünümünüz", side: "right", width: 340,
    onOpen() {
      drawLooks();
      shift = { x: 0, y: 0 };
      before = { mode: player.camMode, yaw: player.yaw, body: player.body.yaw };
      if (player.camMode !== "tps") player.setCamMode("tps");
      const view = freeView(before.body + Math.PI);
      facing = view + Math.PI;                   // I see myself from the front
      swingTo(view);
    },
    onClose() {
      swing = shift = null;
      world.camera.clearViewOffset();
      if (before.mode !== "tps") player.setCamMode(before.mode);
      player.yaw = before.yaw;
      facing = before.body;
    } });
  wardrobe.body.append(mirror);
  /** I stand in the middle of what the panel leaves free: beside it, on a phone above it. */
  function centreMe(dt) {
    const { camera, core } = world;
    const { x: w, y: h } = core.size;
    const { left, top } = wardrobe.el.getBoundingClientRect();
    const above = top > h / 3;
    camera.clearViewOffset();
    const onPage = (height) => { head.copy(player.position).setY(player.position.y + height).project(camera); return { x: (head.x + 1) * w / 2, y: (1 - head.y) * h / 2 }; };
    const middle = onPage(1);
    const ease = 1 - Math.exp(-7 * dt);
    shift.x += (middle.x - (above ? w : left) / 2 - shift.x) * ease;
    // 60: below the buttons, where the head stays even if the camera is close.
    shift.y += (Math.min(middle.y - (60 + (above ? top : h)) / 2, onPage(1.9).y - 60) - shift.y) * ease;
    camera.setViewOffset(w, h, shift.x, shift.y, w, h);
  }
  function drawLooks() {
    mirror.replaceChildren(...world.humans.looks().map(l => el("button", { type: "button", role: "radio", "aria-checked": String(l.id === player.look), title: l.label,
      onclick: (e) => {
        player.setLook(l.id);
        for (const b of mirror.children) b.setAttribute("aria-checked", String(b === e.currentTarget));
      } }, l.thumb ? el("img", { src: l.thumb, alt: "" }) : line(SIGNS.person), el("span", {}, l.label))));
  }

  // --- settings ------------------------------------------------------------------------------------------------
  const touch = matchMedia("(pointer: coarse)").matches;
  const STEERING = touch ? [
    { keys: "Solda sürükle", label: "Yürü, daha uzağa çekince koş" }, { keys: "Sağda sürükle", label: "Bak" }, { keys: "İki parmak", label: "Yaklaş, uzaklaş" },
    { keys: "Dokun", label: "Oraya git, otur, aç; kişiye dokununca konuş" },
  ] : [
    { keys: "W A S D", label: "Yürü" }, { keys: "Oklar", label: "Yürü, sağa sola dön" }, { keys: "Shift", label: "Koş" }, { keys: "Boşluk", label: "Zıpla, otururken kalk" },
    { keys: "Fare", label: "Sürükle: bak; tıkla: git, otur, konuş; tekerlek: yaklaş" },
  ];
  const options = hud.panel({ id: "twin3d-settings", title: "Ayarlar", side: "right", width: 360, onOpen: () => drawSettings() });
  const slider = (label, value, [min, max, step], show, onInput) => {
    const out = el("output", {}, show(value));
    return el("label", { class: "w3-slide" }, el("span", {}, label), out,
      el("input", { type: "range", min, max, step, value, oninput: (e) => { out.textContent = show(+e.target.value); onInput(+e.target.value); } }));
  };
  const percent = (v) => `%${Math.round(v * 100)}`;
  const speed = el("small", { class: "w3-muted" });
  const showSpeed = () => {
    const { quality } = world;
    speed.textContent = `Şu an: ${quality.settings.label}${quality.fps ? `, saniyede ${Math.round(quality.fps)} kare` : ""}`;
  };
  function chooseQuality(name) {
    world.quality.choose(name);
    const url = new URL(location.href);          // a choice in the address would win over the saved one
    url.searchParams.delete("quality");
    history.replaceState(history.state, "", url);
    window.render3DTwin();
  }
  function drawSettings() {
    showSpeed();
    const names = el("input", { type: "checkbox", role: "switch", onchange: (e) => change({ names: e.target.checked }) });
    names.checked = settings.names;
    options.body.replaceChildren(
      el("section", {}, el("h4", {}, "Görüntü"), segment("Görüntü kalitesi", [["auto", "Otomatik"], ["low", "Düşük"], ["medium", "Orta"], ["high", "Yüksek"]], world.quality.auto ? "auto" : world.quality.tier, chooseQuality), speed,
        el("label", { class: "w3-switch" }, el("span", {}, "İsimleri göster"), names)),
      el("section", {}, el("h4", {}, touch ? "Ses ve bakış" : "Ses ve fare"),
        slider("Ses düzeyi", settings.volume, [0, 1, 0.05], percent, v => change({ volume: v })),
        slider(touch ? "Bakış hassasiyeti" : "Fare hassasiyeti", player.settings.sensitivity, [0.2, 3, 0.1], percent, v => player.setSensitivity(v))),
      world.crew.settings() || "",
      el("section", {}, el("h4", {}, touch ? "Hareket" : "Kısayollar"), el("dl", { class: "w3-keys" },
        ...[...STEERING, ...(touch ? [] : input.help())].flatMap(({ keys, label }) => [el("dt", {}, el("kbd", {}, keys)), el("dd", {}, label)]))),
    );
  }
  hud.button({ id: "btn-settings-3d", icon: "settings", title: "Ayarlar", key: "O", onClick: () => options.toggle() }).style.order = 9;
  bind("KeyO", () => options.toggle(), { label: "Ayarlar" });
  bind("KeyI", () => options.toggle());            // the list of keys, as it was called in earlier versions

  world.humans.ready.then(() => { if (people.isOpen) fill(); });

  let nextFill = 0;
  return {
    menu,
    greet,
    /** Whether the owner of the place where this person is has silenced them. */
    isSilenced,
    update(dt, now = performance.now()) {
      if (shown) {
        if (!world.people.list().includes(shown.entry) || input.down("KeyW", "KeyA", "KeyS", "KeyD")) who.close();
        else follow();
      }
      if (swing) keepSwinging(dt);
      if (facing !== null) keepTurning(dt);
      if (shift) centreMe(dt);
      if (now < nextFill) return;
      nextFill = now + 500;
      if (people.isOpen) fill();
      if (options.isOpen) showSpeed();
    },
    dispose() {
      if (shift) world.camera.clearViewOffset();
      offs.reverse().forEach(off => off());
    },
  };
}
