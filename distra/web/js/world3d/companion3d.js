// The assistant: a person who walks with me through the city, sits down when I sit, answers questions and shows what
// the AI staff has written. Only I see it. The same panel talks to any other member of the AI staff.
import { createBody, turnTo, yawTo } from "./body.js";
import { onScreen } from "./edit-marks.js";
import { docName, finePointer, fold, glyph, onEscape, segment } from "./glyphs.js";
import { el, pretty } from "./hud.js";
import { roomAt } from "./layout.js";
import { personName } from "./names.js";

const NAME = "Asistan Ajan";
const STORE = "distra.assistant";
const FAR = 2.7;                 // metres at which it follows
const CLOSE = 0.85;              // metres at which it makes room
const LOST = 24;                 // it appears next to me instead of running after me
const QUESTIONS = ["Diğer ajanlar şu an ne iş yapıyor?", "Son raporları özetle", "Bugün neye bakmalıyım?"];

const BESIDE = [1.2, -1.2, 1.8, -1.8, 2.5, -2.5, Math.PI];   // a little ahead, where one sees whom one talks to
const BEHIND = [2.1, -2.1, 2.7, -2.7, Math.PI, 1.7, -1.7];   // out of the picture while I work on the room
const LEFT = [-1.6, -2.1, -2.6, Math.PI, 2.6];                // clear of the rod while I fish
const FACING = { tps: [-0.7, -1.1, 0.5, 0.8, 0.25, -1.6, 1.2], fps: [-0.3, 0.1, -0.6, 0.4, -1, 1] };   // where one looks at while we talk
const AROUND = Array.from({ length: 16 }, (_, i) => (i * Math.PI) / 8);
const LIFT = 0.19;               // share of its height by which the picture moves up at most while the panel covers the lower part of a phone
const HEADROOM = 0.11;           // share of the height that the buttons at the top and the name above a head need
/** How far the picture moves up if the head of whom I talk to is at `top`, both as shares of its height; in steps, so that it comes to rest. */
export const liftFor = (top) => Math.round(1000 * Math.min(LIFT, Math.max(0, top - HEADROOM))) / 1000;

/** Places next to somebody at p who faces yaw, the best first. */
export function placesNextTo(p, yaw, r = 1.5, angles = BESIDE) {
  return angles.map((a, rank) => ({ x: p.x - Math.sin(yaw - a) * r, y: p.y, z: p.z - Math.cos(yaw - a) * r, rank }));
}

/** Free seat nearest to where I sit, at most 3.4 m away; never a bed or the chair at somebody else's desk. */
export function seatNear(seats, mine, taken) {
  const atMine = (s) => mine.deskId && s.deskId === mine.deskId;       // chairs around the table at which I sit
  let best = null;
  let score = 3.4;
  for (const s of seats) {
    if (s.roomId !== mine.roomId || s.id === mine.id || (s.desk && !atMine(s)) || s.kind === "bed" || taken(s.id)) continue;
    const d = Math.hypot(s.x - mine.x, s.z - mine.z);
    if (d < score) { score = d; best = s; }
  }
  return best;
}

/** Names and rooms of the AI staff with their newest report: [{name, title, roomId, report}]. */
export function teamOf(people, staff, reports) {
  const known = new Map((staff || []).map(s => [s.name, { name: s.name, title: s.title || "", roomId: null }]));
  for (const p of people) if (p.kind === "agent") known.set(p.actor, { title: "", ...known.get(p.actor), name: p.actor, roomId: p.roomId });
  return [...known.values()].map(m => ({ ...m, report: reports.find(r => r.owner === m.name) || null }))
    .sort((a, b) => (fold(a.name) < fold(b.name) ? -1 : 1));
}

/** Why there is no answer, for somebody who does not know the server. */
export function whyNoAnswer(message) {
  const text = String(message || "").trim();
  const service = ["Ollama", "OpenAI", "Gemini"].find(s => text.includes(s));
  if (!service || text.includes("gerekli")) return text || "Şu an yanıt veremiyorum.";
  const local = service === "Ollama";
  if (/\b404\b/.test(text)) return local ? "Ollama açık, ama seçili model kurulu değil." : `${service} seçili modeli tanımıyor.`;
  if (/\b40[13]\b/.test(text)) return `${service} API anahtarını kabul etmedi.`;
  if (/\b429\b/.test(text)) return `${service} kullanım sınırına ulaşıldı. Birazdan yeniden deneyin.`;
  if (local && /timed out/.test(text)) return "Model çok uzun süre yanıt vermedi. Daha küçük bir model seçebilirsiniz.";
  return local ? "Yapay zekâ modeline ulaşılamıyor. Ollama bu bilgisayarda açık mı?" : `${service} yanıt vermiyor. İnternet bağlantısı var mı?`;
}

/** What a language model answers, without its Markdown and its thoughts: pieces of text, every second one is bold. */
export function plainPieces(answer) {
  return String(answer).replace(/<think>[^]*?<\/think>/g, "")
    .replace(/^ *(```.*|([-*_] *){3,})$/gm, "")
    .replace(/^ *#{1,6} +(.+)$/gm, (_, title) => `**${title.replace(/\*\*/g, "").trim()}**`)
    .replace(/^([ \t]*)[-*+] +/gm, "$1• ")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\[([^\]\n]+)\]\(https?:[^)\s]+\)/g, "$1")
    .replace(/(^|[\s(])\*([^\s*][^*\n]*)\*(?!\*)/gm, "$1$2")
    .replace(/\n{3,}/g, "\n\n").trim()
    .split(/\*\*([^*\n]+)\*\*/);
}
/** How somebody says it: the beginning, in one line in which every line of the text is a sentence. */
export function spoken(text, most = 150) {
  const line = text.replace(/• /g, "").replace(/([^\s.,:;!?…])\s*\n\s*/g, "$1. ").replace(/\s+/g, " ").trim();
  return line.length > most ? `${line.slice(0, most).replace(/[\s.,:;]+\S*$/, "")}…` : line;
}

const read = () => { try { return localStorage.getItem(STORE) !== "off"; } catch (_) { return true; } };
const keep = (on) => { try { localStorage.setItem(STORE, on ? "on" : "off"); } catch (_) { /* private mode */ } };

export function createCompanion(world) {
  const { hud, input, bus, plan, nav } = world;
  const offs = [];
  let wanted = read();
  let ready = false;
  let human = null;
  let label = null;
  let body = null;
  let seat = null;
  let rising = false;
  let leaving = 0;               // time at which it is gone at the latest
  let goal = null;
  let nextThought = 0;
  let lost = 0;                  // places to which it has found no way, one after the other
  let nextGlance = 0;
  let glancing = false;
  let turning = false;
  let sitAgain = 0;
  let hiding = 0;                // since when it has been standing between the camera and me
  let meeting = 0;               // until then it looks for a place where I see it: I have just called it or opened its panel
  let view = null;               // {yaw, last}: I turn to it, last: where I was looking a moment ago
  let last = { x: 0, z: 0, at: 0 };
  let closed = false;

  const entry = {
    key: "companion", actor: "Asistan", kind: "agent", live: false, distance: 0,
    get human() { return human; },
    get roomId() { return body ? roomAt(plan, body.x, body.y, body.z)?.id ?? null : null; },
    get x() { return body?.x ?? 0; },
    get y() { return body?.y ?? 0; },
    get z() { return body?.z ?? 0; },
    get yaw() { return body?.yaw ?? 0; },
  };
  const me = () => world.player.position;
  const away = (p) => Math.hypot(p.x - me().x, p.z - me().z);
  const taken = (id) => world.sync.seats.has(id) || world.people.list().some(p => p.seat?.id === id);

  // --- body ----------------------------------------------------------------------------------------------------
  const working = () => !!world.edit?.active && world.player.camMode !== "topdown";
  const fishing = () => !!world.fishing?.active;
  const talking = () => panel.isOpen && agent === NAME;
  /** Would somebody at p stand between the camera behind me and me, where the back of a head fills the picture? */
  function hidesMe(p) {
    if (world.player.camMode !== "tps") return false;
    const eye = world.camera.position;
    const far = Math.hypot(me().x - eye.x, me().z - eye.z);
    const near = Math.hypot(p.x - eye.x, p.z - eye.z);
    if (near > far - 0.4) return false;
    const off = yawTo(p.x - eye.x, p.z - eye.z) - yawTo(me().x - eye.x, me().z - eye.z);
    return near < 0.5 || Math.cos(off) > 0.8;
  }
  /** Must this place stay free, like the lane of the bus that brings me home? */
  const needed = (p) => !!world.places?.needs(p);
  /** Does it stand between me and the furniture that I am moving, where I swing my rod or in front of the camera? */
  function inTheWay(now) {
    if (needed(body)) return true;
    hiding = hidesMe(body) ? hiding || now : 0;
    if (hiding && now - hiding > 900) return true;      // not at every turn of the camera
    if (!(working() || fishing()) || away(body) > 5) return false;
    const off = yawTo(body.x - me().x, body.z - me().z) - (working() ? world.player.yaw : world.player.body.yaw);
    const left = Math.atan2(Math.sin(off), Math.cos(off));
    return working() ? Math.abs(left) < 1 : left < 0.9 && left > -2;
  }
  /** Best free place next to me: on the side where the assistant already is, in my room, not in a doorway. */
  function besideMe(r = 1.5) {
    const { player } = world;
    const p = me();
    const room = player.roomId;
    const chair = player.seat;
    const from = chair ? { x: chair.approach.x, y: chair.y, z: chair.approach.z } : p;       // between chair and table there is no way
    const facing = talking() || performance.now() < meeting;
    let best = null;
    let cost = Infinity;
    const places = working() ? placesNextTo(p, player.yaw, r, BEHIND) : fishing() ? placesNextTo(p, player.body.yaw, r, LEFT)
      : facing ? placesNextTo(p, player.yaw, r, FACING[player.camMode] || BESIDE) : placesNextTo(p, player.body.yaw, r);
    for (const c of places) {
      if (needed(c) || !nav.free(c.x, c.y, c.z) || (roomAt(plan, c.x, c.y, c.z)?.id ?? null) !== room || !nav.straight(from, c)) continue;
      const s = c.rank * 0.35 + (body ? Math.hypot(c.x - body.x, c.z - body.z) * 0.45 : 0) + (atDoor(c) ? 2 : 0) + (hidesMe(c) ? 2 : 0)
        + (facing && !inPicture(c) ? 3 : 0);
      if (s < cost) { cost = s; best = c; }
    }
    return best;
  }
  /** Where nobody has room beside me, as at a desk in a corner: other places in my room that leave the view to me free, the nearest first. */
  function outOfView() {
    const room = world.player.roomId;
    const far = (c) => Math.hypot(c.x - body.x, c.z - body.z);
    return [1.5, 2.3, 3.2].flatMap(r => placesNextTo(me(), world.player.yaw, r, AROUND))
      .filter(c => !needed(c) && !hidesMe(c) && !atDoor(c) && nav.free(c.x, c.y, c.z) && (roomAt(plan, c.x, c.y, c.z)?.id ?? null) === room)
      .sort((a, b) => far(a) - far(b)).slice(0, 5);
  }
  function atDoor(p) {
    const room = plan.rooms[world.player.roomId];
    if (!room) return false;
    return plan.buildings.find(b => b.id === room.buildingId).walls.some(w => w.rooms.includes(room.id) && w.floorIndex === room.floorIndex
      && w.openings.some(o => o.type !== "window" && Math.hypot(p.x - (w.axis === "x" ? o.at : w.at), p.z - (w.axis === "x" ? w.at : o.at)) < 1));
  }

  function appear(at) {
    if (!human) {
      body = createBody({ plan, solids: world.solids, terrain: world.terrain });
      human = world.humans.spawn({ actor: NAME, kind: "agent", look: world.people.freeLook(NAME) });
      human.hit.userData.target = { kind: "companion", id: "companion", label: "Asistan", get roomId() { return entry.roomId; } };
      label = world.labels.attach(entry);
      label.setName("Asistan");
    }
    body.place({ ...at, yaw: yawTo(me().x - at.x || 0.01, me().z - at.z) });
    seat = null;
    rising = false;
    goal = null;
    human.sit(null, { instant: true });
    human.place(body);
  }
  function vanish() {
    label?.dispose();
    human?.dispose();
    human = label = body = seat = null;
    leaving = 0;
    rising = false;
  }

  /** Somewhere I do not look at, a few steps away; next to me if there is no such place. */
  function outOfSight() {
    const p = me();
    const yaw = world.player.yaw;
    for (const r of [5, 3.6, 2.4]) {
      for (const c of placesNextTo(p, yaw, r).slice(0, 5)) {
        if (!needed(c) && nav.free(c.x, c.y, c.z) && nav.path(c, p, { reach: 1.8, limit: 4000 })) return c;
      }
    }
    return besideMe() || { x: p.x, y: p.y, z: p.z };
  }
  function seen() {
    const eye = world.camera.position;
    const d = { x: body.x - eye.x, y: body.y + 1.2 - eye.y, z: body.z - eye.z };
    const far = Math.hypot(d.x, d.y, d.z) || 1;
    const dir = { x: d.x / far, y: d.y / far, z: d.z / far };
    const ahead = -Math.sin(world.player.yaw) * dir.x - Math.cos(world.player.yaw) * dir.z;
    return ahead > 0.35 && world.walls.ray(eye, dir, far, 0.02) > far - 0.3;
  }

  const chest = new THREE.Vector3();
  /** Is somebody at p in the picture, and not under the panel? */
  function inPicture(p) {
    const at = onScreen(world, chest.set(p.x, p.y + 1.3, p.z), chest);
    const right = panel.isOpen && !covers.matches ? panel.el.getBoundingClientRect().left : world.core.size.x;
    return !!at && at.x > 50 && at.x < right - 50;
  }
  /** There is no room for it in the picture: I turn until it stands beside me and beside the panel. */
  function lookAtIt(at) {
    const { yaw, camMode } = world.player;
    if (camMode === "topdown") return;
    const aside = camMode === "tps" ? (covers.matches ? 0.4 : -0.7) : (covers.matches ? 0 : -0.3);
    view = { yaw: yawTo(at.x - me().x, at.z - me().z) + aside, last: yaw };
  }
  function keepTurning(dt) {
    const { player } = world;
    if (player.yaw !== view.last || Math.cos(player.yaw - view.yaw) > 0.9999) { view = null; return; }   // there, or the user looks elsewhere
    player.yaw = view.last = turnTo(player.yaw, view.yaw, 6, dt);
  }

  function walk(to, run = false) {
    const way = nav.path(body, to, { reach: 0.6, limit: 8000 });    // enough for a house; without a way the search must not stop the picture
    if (!way) return false;
    goal = to;
    body.follow(way, { run }).then((ok) => { if (goal === to) goal = ok ? null : undefined; });
    return true;
  }

  function standUp() {
    if (!seat || rising) return;
    const from = seat;
    rising = true;
    Promise.resolve(human.sit(null)).then(() => {
      if (seat !== from || !human) return;
      body.place({ x: from.approach.x, y: from.y, z: from.approach.z, yaw: from.yaw });
      seat = null;
      rising = false;
    });
  }
  /** I sit: it takes a seat close by. */
  function sitNear(mine) {
    const free = seatNear(world.items.seats.values(), mine, taken);
    if (!free) return false;
    const spot = { x: free.approach.x, y: free.y, z: free.approach.z };
    if (Math.hypot(body.x - spot.x, body.z - spot.z) > 0.7) return walk(spot) && "walking";
    body.stop();
    goal = null;
    seat = free;
    human.sit(free);
    return true;
  }

  /** The walls have moved: it stays beside the same ones, on its chair if there still is one. */
  function carry({ move }) {
    if (!body) return;
    const chair = seat && !rising && world.items.seats.get(seat.id);
    const at = move(body);
    seat = chair || null;
    rising = false;
    goal = null;
    if (chair) body.place({ x: chair.approach.x, y: chair.y, z: chair.approach.z, yaw: chair.yaw });
    else body.place((at && nav.standing(at, 1.5)) || besideMe() || me());
    human.sit(chair || null, { instant: true });
    human.place(body, { carried: true });
    Object.assign(last, { x: me().x, z: me().z });
  }

  /** Five times a second: where to go now. */
  function think(now) {
    const p = me();
    const { player } = world;
    if (seat) {
      const still = world.items.seats.get(seat.id);
      const moved = !still || Math.hypot(still.x - seat.x, still.z - seat.z) > 0.02;
      if (!player.seat || moved || taken(seat.id)) standUp();
      return;
    }
    if (leaving) {
      if (now > leaving || !seen()) vanish();
      else if (!body.following) walk(plan.spawn);
      return;
    }
    const d = Math.hypot(body.x - p.x, body.z - p.z);
    const otherFloor = Math.abs(body.y - p.y) > 1.7;
    if (d > LOST) { appear(outOfSight()); return; }
    if (player.seat && !otherFloor && d < 7) {
      if (now > sitAgain && !player.walking) {
        const done = sitNear(player.seat);
        sitAgain = now + (done === "walking" ? 400 : 2500);
        if (done) return;
      } else if (body.following) return;
    }
    if (body.following) {
      // On the way: plan anew when I have moved on.
      if (goal && Math.hypot(goal.x - p.x, goal.z - p.z) < 2.6 && !otherFloor) return;
    } else if (d < FAR && !otherFloor && d > CLOSE && goal !== undefined && !inTheWay(now)) return;
    if (d <= CLOSE && player.body.speed < 0.1 && body.following) return;
    const to = besideMe() || besideMe(1);
    if (now < meeting && talking() && !inPicture(to || body)) lookAtIt(to || body);
    meeting = 0;
    const hurry = needed(body) || d > 5 || player.body.speed > 3.6;
    const others = hidesMe(body) || entry.roomId !== player.roomId ? outOfView() : [];
    const goes = (to && walk(to, hurry)) || (others.length > 0 && walk(others[lost % others.length], hurry));
    lost = goes ? 0 : lost + 1;
    if (goes) return;
    goal = null;
    if (d > 6 || otherFloor) appear(outOfSight());
    else nextThought = now + 700;        // no way there: another place a little later, because every search costs time
  }

  /** On a phone the panel lies over the lower half of the picture; the people in it move up to where one sees them. */
  let lifted = 0;
  function liftPicture(dt) {
    let goal = 0;
    if (panel.isOpen && covers.matches && world.player.camMode !== "topdown") {
      const who = agent === NAME ? human : world.people.find(agent)?.human;
      const at = who && onScreen(world, who.head(chest), chest);
      goal = at && at.x > 0 && at.x < world.core.size.x ? liftFor(at.y / world.core.size.y + lifted) : LIFT;
    }
    if (lifted === goal && (!goal || world.camera.view?.enabled)) return;    // the chat has its own shift and ends it for both
    lifted = Math.abs(goal - lifted) < 0.002 ? goal : lifted + (goal - lifted) * (1 - Math.exp(-9 * dt));
    const { x, y } = world.core.size;
    if (lifted) world.camera.setViewOffset(x, y, 0, lifted * y, x, y);
    else world.camera.clearViewOffset();
  }

  function glance(now) {
    if (now < nextGlance || !human.lookAt) return;
    glancing = !glancing && away(body) < 4;
    nextGlance = now + (glancing ? 2600 : 5000 + Math.random() * 6000);
    const head = glancing && world.player.entry?.human?.head(new THREE.Vector3());
    human.lookAt(head ? head.setY(head.y - 0.14) : null);
  }

  function say(text) {
    if (!human) return;
    label.say(text);
    human.talk?.(Math.min(6000, 900 + text.length * 55));
  }

  function call() {
    wanted = true;
    keep(true);
    leaving = 0;
    if (!human) appear(outOfSight());
    nextThought = 0;
    goal = undefined;
    meeting = performance.now() + 2000;
    say("Yanınıza geliyorum.");
    showSwitch();
  }
  function sendAway() {
    wanted = false;
    keep(false);
    say("Tamam, gidiyorum. İhtiyacınız olursa beni çağırın.");
    if (human) {
      if (seat) standUp();
      leaving = performance.now() + 14000;
      body.stop();
      nextThought = performance.now() + 1400;
    }
    showSwitch();
  }
  const toggle = () => (wanted ? sendAway() : call());

  // --- panel ---------------------------------------------------------------------------------------------------
  let agent = NAME;
  let reports = [];
  let staff = [];
  let asking = 0;
  const list = el("div", { class: "w3-talk", role: "log", "aria-live": "polite" });
  const chips = el("div", { class: "w3-row w3-asks" });
  const field = el("input", { type: "text", placeholder: "Sorunuzu yazın", "aria-label": "Soru", maxlength: 600, autocomplete: "off" });
  const send = el("button", { type: "submit", class: "w3-btn w3-primary" }, "Sor");
  const form = el("form", { class: "w3-ask", onsubmit: (e) => { e.preventDefault(); ask(field.value); } }, field, send);
  const files = el("div", { class: "w3-shelf" });
  const team = el("div", { class: "w3-shelf" });
  const talk = el("div", { class: "w3-page" }, list, chips, form);
  const views = { talk, files, team };
  const tabs = segment("Bölüm", [["talk", "Sohbet"], ["files", "Raporlar"], ["team", "Ekip"]], "talk", showTab);
  const follow = el("button", { type: "button", class: "w3-link", onclick: () => toggle() });
  const foot = el("div", { class: "w3-foot" }, follow);
  const panel = hud.panel({ id: "twin3d-companion-modal", title: "Asistan", side: "right", width: 390, onOpen: load });
  panel.el.classList.add("w3-tall", "w3-assistant");
  const covers = matchMedia("(max-width: 760px) and (min-height: 561px)");      // see world3d-build.css
  panel.body.append(tabs, talk, files, team, foot);
  onEscape(panel);
  const button = hud.button({ id: "btn-companion-3d", icon: "bot", title: "Asistan", onClick: () => (panel.isOpen && agent === NAME ? panel.close() : openPanel(NAME)) });

  function showSwitch() {
    follow.textContent = `${wanted ? "Beni yalnız bırak" : "Yanıma gel"}${finePointer() ? " (G)" : ""}`;
    foot.hidden = agent !== NAME;
    button.setPressed(wanted);
  }
  function showTab(name) {
    tabs.set(name);
    for (const [k, view] of Object.entries(views)) view.hidden = k !== name;
    foot.hidden = agent !== NAME || name !== "talk";
    if (name === "talk" && finePointer() && panel.isOpen) field.focus({ preventScroll: true });
  }
  function line(who, text, kind = "") {
    const row = el("p", { class: `w3-say w3-${who} ${kind}` }, text);
    list.append(row);
    row.scrollIntoView?.({ block: "nearest" });
    return row;
  }
  function openPanel(name, tab = "talk") {
    if (name !== agent || !list.children.length) {
      agent = name;
      asking += 1;
      list.replaceChildren();
      panel.heading.textContent = name === NAME ? "Asistan" : personName(name);
      line("them", name === NAME ? "Merhaba. Raporlara bakabilir, ekibin ne yaptığını anlatabilirim." : `Merhaba, ben ${personName(name)}. Görev başındayım; raporlarıma bakabilir ya da bana soru sorabilirsiniz.`);
      chips.replaceChildren(...(name === NAME ? QUESTIONS : ["Şu an ne yapıyorsun?", "Son raporunu özetle"]).map(q => el("button", { type: "button", class: "w3-chip", onclick: () => ask(q) }, el("span", {}, q))));
      chips.hidden = false;
      send.disabled = false;
    }
    if (panel.isOpen) load(); else panel.open();
    tabs.children[1].hidden = world.remote && name !== NAME;        // what the staff of another city has written is its own business
    showTab(tab);
    showSwitch();
    if (name !== NAME || !human || body.following || (seen() && inPicture(body))) return;
    if (seat) { lookAtIt(seat); return; }
    meeting = performance.now() + 2000;
    goal = undefined;            // it comes where I can see it
  }

  async function ask(text) {
    const question = text.trim();
    if (!question || send.disabled) return;
    const mine = ++asking;
    const who = agent;
    field.value = "";
    chips.hidden = true;
    send.disabled = true;
    line("me", question);
    const wait = line("them", "", "w3-waiting");
    wait.setAttribute("aria-label", "Yanıt hazırlanıyor");
    wait.append(el("i"), el("i"), el("i"));
    try {
      // My assistant comes along on journeys, the staff belongs to the city in which I am.
      const { reply } = await world.api("/api/gui/agent-chat", { agent: who, question, ...(who === NAME ? { remote: false } : {}) });
      if (mine !== asking || closed) return;
      const pieces = plainPieces(reply || "Şu an söyleyecek bir şeyim yok.");
      wait.classList.remove("w3-waiting");
      wait.replaceChildren(...pieces.map((text, i) => (i % 2 ? el("strong", {}, text) : text)));
      const short = spoken(pieces.join(""));
      if (who === NAME) say(short);
      else {
        const them = world.people.find(who);
        them?.label?.say(short);
        them?.human?.talk?.(Math.min(6000, 900 + short.length * 55));
      }
    } catch (error) {
      if (mine !== asking || closed) return;
      wait.classList.remove("w3-waiting");
      wait.classList.add("w3-problem");
      wait.textContent = whyNoAnswer(error.message) + (who === NAME ? " Raporlar ve Ekip bölümleri yine de açık." : "");
    }
    send.disabled = false;
    if (panel.isOpen && finePointer()) field.focus({ preventScroll: true });
    wait.scrollIntoView?.({ block: "nearest" });
  }

  const note = (text) => el("p", { class: "w3-muted" }, text);
  async function load() {
    showLists();
    try {
      // The reports lie at home, also during a visit: the other computer need not answer for that.
      const [state, crew] = await Promise.all([world.api("/api/gui/state?home=1"), world.remote ? { staff: [] } : world.api("/api/gui/staff")]);
      reports = state.recent_agent_outputs || [];
      staff = crew.staff || [];
    } catch (error) {
      if (!closed) files.replaceChildren(el("p", { class: "w3-problem" }, error.message));
      return;
    }
    if (!closed) showLists();
  }
  function showLists() {
    const mine = agent === NAME ? reports.slice(0, 12) : reports.filter(r => r.owner === agent);
    files.replaceChildren(...(mine.length ? mine.map(r => el("button", { type: "button", class: "w3-item w3-report", onclick: () => world.archive.read({ id: r.id, label: r.name, own: true }) },
      glyph("file"), el("span", {}, el("strong", {}, docName(r.name)), el("small", {}, agent === NAME ? personName(r.owner) : ""), el("em", {}, plainPieces(r.preview || r.content || "").join("").replace(/\s+/g, " ").slice(0, 130)))))
      : [note(agent === NAME ? "Henüz kaydedilmiş rapor yok." : `${personName(agent)} henüz rapor kaydetmedi.`)]));
    const crew = teamOf(world.people.list(), staff, world.remote ? [] : reports);
    team.replaceChildren(...(crew.length ? crew.map((m) => {
      const room = plan.rooms[m.roomId];
      return el("div", { class: "w3-item w3-member" }, el("button", { type: "button", class: "w3-who", title: `${personName(m.name)} ile konuş`, onclick: () => openPanel(m.name) },
        el("strong", {}, personName(m.name)), el("small", {}, [m.title && m.title !== m.name ? m.title : "", room ? pretty(room.name) : "", m.report ? docName(m.report.name) : ""].filter(Boolean).join(" · ") || "YZ ekip")),
        room ? el("button", { type: "button", class: "w3-btn", title: `Odasına git: ${pretty(room.name)}`, onclick: () => { panel.close(); world.player.goToRoom(room.id); } }, "Git") : null);
    }) : [note(`Şehirde görevli yapay zekâ personeli yok.${world.remote ? "" : " Almak için boş bir masaya oturun."}`)]));
  }

  offs.push(
    world.interact.on("companion", { label: () => "Asistanla konuş", run: () => openPanel(NAME) }),
    input.bind("KeyG", toggle, { label: "Asistanı çağır / gönder" }),
    bus.on("room", () => { nextThought = Math.min(nextThought, performance.now() + 150); }),
    bus.on("plan", carry),
  );
  world.humans.ready.then(() => { ready = true; });
  showSwitch();

  return {
    panel, entry,
    get following() { return wanted; },
    sitsOn: (seatId) => seat?.id === seatId,
    /** Its body for clicks, like the ones of other people. */
    get hitTargets() { return human ? [human.hit] : []; },
    open: () => openPanel(NAME),
    /** Panel of a member of the AI staff. */
    openAgent: openPanel,
    call, sendAway, toggle, say,
    /** A scene begins, in which I go to the place `at`: whoever is in its way stands beside that place at once. True if so. */
    giveWay(at) {
      const free = human && !leaving && needed(body) && [1.5, 2.3].flatMap(r => placesNextTo(at, 0, r, AROUND)).find(c => !needed(c) && nav.free(c.x, c.y, c.z));
      if (free) appear(free);
      return !!free;
    },
    update(dt, now) {
      const p = me();
      dt = Math.min(1.5, (now - last.at) / 1000);   // as quick as I am, also on a slow computer
      const jumped = Math.hypot(p.x - last.x, p.z - last.z) > 4 + 6 * dt;
      last = { x: p.x, z: p.z, at: now };
      liftPicture(dt);
      if (view) keepTurning(dt);
      if (!human) {
        if (wanted && ready && world.player.entry) appear(besideMe() || outOfSight());
        return;
      }
      if (jumped && !leaving) {   // I was taken somewhere else
        if (seat) { human.sit(null, { instant: true }); seat = null; rising = false; }
        appear(besideMe() || outOfSight());
      }
      if (now > nextThought) {
        nextThought = now + 200;
        think(now);
        if (!human) return;
        human.setIndoor(entry.roomId !== null);
        human.setVisible(world.topview.shows(entry.roomId));
      }
      entry.distance = away(body);
      if (seat) return;
      let face = null;
      if (!body.following && body.speed < 0.1 && entry.distance < 5) {
        const at = fishing() ? world.fishing.spot : p;
        const to = yawTo(at.x - body.x, at.z - body.z);
        const off = Math.abs(Math.atan2(Math.sin(to - body.yaw), Math.cos(to - body.yaw)));
        turning = off > (turning ? 0.12 : 0.9);
        if (turning) face = turnTo(body.yaw, to, 5, dt);
      }
      body.step(dt, { face, others: [p, ...world.people.list().filter(o => o.distance < 8 && !o.seat)] });
      human.place(body);
      human.move({ speed: body.speed, mode: body.mode });
      glance(now);
    },
    dispose() {
      closed = true;
      offs.forEach(off => off());
      if (lifted) world.camera.clearViewOffset();
      vanish();
      panel.close();
      panel.el.remove();
      button.remove();
    },
  };
}
