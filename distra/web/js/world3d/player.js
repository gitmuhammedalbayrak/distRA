// Me: walking, sitting, entering rooms and the three cameras (first person, over the shoulder, from above).
import { createBody, turnTo, unmoved, wrap, yawTo } from "./body.js";
import { el } from "./hud.js";
import { buildingAt, freeSpots, roomAt, wayThrough } from "./layout.js";
import { personName } from "./names.js";
import { BODY_R, pathLength } from "./physics.js";

const EYE = 1.62;
const PITCH = [-1.3, 1.25];
const ZOOM = { near: 1.2, far: 6.5 };           // third person distance
const TOP_ZOOM = { near: 7, far: 75 };
const STICK = 56;                              // radius of the touch stick, px
const TURN = 1.9;                              // radians per second with the arrow keys
const SETTINGS = "distra.player";
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const ease = (rate, dt) => 1 - Math.exp(-rate * dt);

function loadSettings() {
  try { return JSON.parse(localStorage.getItem(SETTINGS)) || {}; } catch (_) { return {}; }
}

const inside = (room, p) => p.x > room.minX && p.x < room.maxX && p.z > room.minZ && p.z < room.maxZ;
/** How far one can go from p in direction d before leaving the room. */
function exitOf(room, p, d) {
  const along = (o, v, lo, hi) => (Math.abs(v) < 1e-6 ? Infinity : ((v > 0 ? hi : lo) - o) / v);
  return Math.min(along(p.x, d.x, room.minX + 0.1, room.maxX - 0.1), along(p.z, d.z, room.minZ + 0.1, room.maxZ - 0.1));
}

const ARRIVE = 3.5;                            // metres from the doorway to where one appears in a room
const BEHIND = 2.9;                            // the camera behind the person
const SIDE = 0.42;                             // and to the right
const SHOULDERS = [1, 0.5, 0, -0.5, -1];       // or nearer to the head, or over the left shoulder: shares of that
const LAG = 16;                                // 1/s, how quickly the camera follows
const PULL = 9;                                // m/s, how fast it comes closer
const FORESEEN = 3;                            // m/s, the same for the choice of the shoulder: that one is made early
/** Where a wall may soon come between the camera and me: [seconds from now, radians to the side]. */
const GLIMPSES = [[0, 0], [0.1, 0], [0.2, 0], [0.3, 0], [0, 0.1], [0, -0.1], [0, 0.25], [0, -0.25]];
const LEAF = 1.6;                              // open door leaves cover the picture of a camera that is nearer

/** Free place in a room for somebody who comes in: near the doorway, not inside anybody, with a free view. */
export function arrivalSpot(plan, room, others = []) {
  const doors = plan.buildings.find(b => b.id === room.buildingId).walls
    .filter(w => w.floorIndex === room.floorIndex && w.rooms.includes(room.id))
    .flatMap(w => w.openings.filter(o => o.type !== "window" && !o.locked && (o.street || w.kind === "inner")).map((o) => {
      const [from, to] = wayThrough(o);
      const at = (from + to) / 2;
      return w.axis === "x" ? { x: at, z: w.at } : { x: w.at, z: at };
    }))
    .filter(d => d.x > room.minX - 0.5 && d.x < room.maxX + 0.5);
  const door = doors[0] || { x: room.x, z: room.maxZ };
  let best = null;
  let score = Infinity;
  for (const s of freeSpots(room)) {
    const x = room.x + s.x;
    const z = room.z + s.z;
    const crowd = others.filter(o => Math.abs(o.y - room.y) < 1 && Math.hypot(o.x - x, o.z - z) < 0.9).length;
    const yaw = yawTo(room.x - x || 0.001, room.z - z);
    const eye = { x: x + Math.sin(yaw) * BEHIND + Math.cos(yaw) * SIDE, z: z + Math.cos(yaw) * BEHIND - Math.sin(yaw) * SIDE };
    const outside = Math.max(0, room.minX - eye.x, eye.x - room.maxX, room.minZ - eye.z, eye.z - room.maxZ);
    const covered = Math.max(0, ...doors.map(d => LEAF - Math.hypot(d.x - eye.x, d.z - eye.z)));
    const cost = Math.abs(Math.hypot(door.x - x, door.z - z) - ARRIVE) + crowd * 4 + outside * 1.5 + covered * 8;
    if (cost < score) { score = cost; best = { x, y: room.y, z }; }
  }
  best = best || { x: room.x, y: room.y, z: room.maxZ - 0.8 };
  return { ...best, yaw: yawTo(room.x - best.x || 0.001, room.z - best.z) };
}

export function createPlayer(world) {
  const { camera, dom, input, bus, plan, solids, nav, sync } = world;
  const view = (window.__distraTwinView = window.__distraTwinView || {});
  const settings = { camera: "tps", sensitivity: 1, look: null, ...loadSettings() };
  const save = () => { try { localStorage.setItem(SETTINGS, JSON.stringify(settings)); } catch (_) { /* private mode */ } };
  const body = createBody({ plan, solids, terrain: world.terrain });
  const position = new THREE.Vector3();
  const offs = [];

  let human = null;
  let roomId = null;
  let lastGood = null;          // last place in a room that let me in
  let seat = null;
  let seated = null;            // "down" | "up" while the body moves between standing and sitting
  let hold = null;              // pose kept while standing still ("fish")
  let errand = 0;               // number of the latest walk; older ones know that they are outdated

  // --- cameras ------------------------------------------------------------------------------------------------
  const cam = { yaw: 0, pitch: -0.14, dist: settings.dist || BEHIND, open: BEHIND, away: BEHIND, side: SIDE, share: 1, over: SIDE, late: 0, x: 0, y: EYE, z: 0, h: EYE };
  const top = {
    x: view.topdownTarget?.x ?? 0, z: view.topdownTarget?.z ?? 0, yaw: view.topYaw || 0, pitch: view.topPitch || 0.98,
    dist: view.topdownZoom || 22, follow: !view.topdownTarget,
  };
  let camMode = view.camMode || settings.camera;
  const look = new THREE.Vector3();
  const pivot = new THREE.Vector3();
  const spot = new THREE.Vector3();

  function setCamMode(mode) {
    if (mode === camMode) return;
    if (mode === "topdown" && top.follow) { top.x = body.x; top.z = body.z; }
    if (camMode === "topdown") top.follow = true;
    camMode = mode;
    view.camMode = mode;
    if (mode !== "topdown") { settings.camera = mode; save(); }
    if (mode === "topdown" && locked()) document.exitPointerLock();
    bus.emit("cam", { mode });
    window.updateViewCycleButton?.();
  }

  function turn(dx, dy) {
    const k = 0.0026 * settings.sensitivity;
    cam.yaw -= dx * k;
    cam.pitch = clamp(cam.pitch - dy * k, PITCH[0], PITCH[1]);
  }
  function zoom(delta) {
    if (camMode === "topdown") {
      top.dist = clamp(top.dist * Math.exp(delta), TOP_ZOOM.near, TOP_ZOOM.far);
      view.topdownZoom = top.dist;
    } else if (camMode === "fps") {
      if (delta > 0) { cam.dist = ZOOM.near + 0.4; setCamMode("tps"); }
    } else {
      cam.dist = cam.dist * Math.exp(delta);
      if (cam.dist < ZOOM.near) { cam.dist = ZOOM.near; setCamMode("fps"); }
      cam.dist = Math.min(ZOOM.far, cam.dist);
      settings.dist = cam.dist;
    }
  }

  // --- mouse and touch: drag looks around, a click acts, the wheel or two fingers zoom -------------------------
  // On a touch screen the left part is a stick to walk with; it appears under the finger.
  const pointers = new Map();
  const knob = el("i");
  const ring = el("div", { class: "w3-stick", hidden: true }, knob);
  world.hud.root.append(ring);
  let travelled = 0;
  const locked = () => document.pointerLockElement === dom;
  function onDown(e) {
    if (e.defaultPrevented) return;
    dom.focus({ preventScroll: true });
    if (locked()) {
      if (e.button === 0) world.interact?.click(null);
      return;
    }
    if (!pointers.size) travelled = 0;
    const stick = e.pointerType === "touch" && camMode !== "topdown" && !player.stick && e.clientX < dom.clientWidth * 0.4;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button, stick: stick ? { x: e.clientX, y: e.clientY } : null });
    try { dom.setPointerCapture(e.pointerId); } catch (_) { /* synthetic event */ }
  }
  function moveStick(from, e) {
    const dx = (e.clientX - from.x) / STICK;
    const dy = (e.clientY - from.y) / STICK;
    const n = Math.hypot(dx, dy);
    if (!player.stick && n < 0.15) return;  // still a tap
    const k = 1 / Math.max(1, n);
    player.stick = { x: dx * k, y: -dy * k, run: n > 1.5 };
    ring.hidden = false;
    ring.style.transform = `translate(${from.x}px, ${from.y}px)`;
    knob.style.transform = `translate(${dx * k * STICK}px, ${dy * k * STICK}px)`;
  }
  function onMove(e) {
    const p = pointers.get(e.pointerId);
    if (!p || locked()) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    const other = [...pointers].find(([id, q]) => id !== e.pointerId && !q.stick)?.[1];
    if (p.stick) {
      moveStick(p.stick, e);
    } else if (other) {
      const before = Math.hypot(p.x - other.x, p.y - other.y);
      const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      if (before > 10 && after > 10) zoom(Math.log(before / after) * 1.2);
      travelled += 20;
    } else if (camMode === "topdown" && p.button === 0) {
      pan(-dx, -dy);
    } else if (camMode === "topdown") {
      top.yaw -= dx * 0.005;
      top.pitch = clamp(top.pitch + dy * 0.004, 0.45, 1.5);
      view.topYaw = top.yaw;
      view.topPitch = top.pitch;
    } else turn(dx * 1.5, dy * 1.5);
    travelled += Math.hypot(dx, dy);
    p.x = e.clientX;
    p.y = e.clientY;
  }
  function onUp(e) {
    const p = pointers.get(e.pointerId);
    pointers.delete(e.pointerId);
    if (p?.stick) {
      player.stick = null;
      ring.hidden = true;
    }
    if (p && !pointers.size && travelled < 6 && p.button === 0 && e.type === "pointerup") world.interact?.click(e);
  }
  const onLockedMove = (e) => { if (locked()) turn(e.movementX, e.movementY); };
  function onWheel(e) {
    e.preventDefault();
    zoom(clamp(e.deltaY, -240, 240) * 0.0014);
  }
  function pan(dx, dy) {
    const k = (top.dist / Math.max(300, dom.clientHeight)) * 1.25;
    const s = Math.sin(top.yaw);
    const c = Math.cos(top.yaw);
    const b = plan.bounds;
    top.x = clamp(top.x + (dx * c + dy * s) * k, b.minX, b.maxX);
    top.z = clamp(top.z + (dy * c - dx * s) * k, b.minZ, b.maxZ);
    top.follow = false;
    view.topdownTarget = { x: top.x, z: top.z };
  }
  const stopMenu = (e) => e.preventDefault();
  dom.tabIndex = -1;
  dom.style.touchAction = "none";
  window.addEventListener("mousemove", onLockedMove);
  dom.addEventListener("pointerdown", onDown);
  dom.addEventListener("pointermove", onMove);
  dom.addEventListener("pointerup", onUp);
  dom.addEventListener("pointercancel", onUp);
  dom.addEventListener("wheel", onWheel, { passive: false });
  dom.addEventListener("contextmenu", stopMenu);

  // --- rooms ---------------------------------------------------------------------------------------------------
  const contains = (r, pad) => r && Math.abs(body.y - r.y) < 1.7 && body.x > r.minX - pad && body.x < r.maxX + pad
    && body.z > r.minZ - pad && body.z < r.maxZ + pad;
  function checkRoom() {
    if (contains(plan.rooms[roomId], 0.3)) return;  // a person in a doorway does not flicker between two rooms
    const id = roomAt(plan, body.x, body.y, body.z)?.id ?? null;
    if (id === roomId) return;
    const previous = roomId;
    roomId = id;
    bus.emit("room", { roomId, previous });
  }
  offs.push(bus.on("refused", ({ roomId: closed, text }) => {
    if (closed !== roomId) return;
    world.toast(text || "Bu odaya girme yetkiniz yok.", "error");
    errand += 1;
    if (lastGood) body.place(lastGood);
    checkRoom();
  }));

  // --- sitting -------------------------------------------------------------------------------------------------
  let reserved = null;          // id of the seat that the city keeps for me
  /** Who else has this seat, by the last word of the city? */
  const takenBy = (seatId) => { const by = sync.seats.get(seatId); return by && by !== sync.you ? by : null; };
  /** Reserves a seat; says why if that does not work. */
  function reserve(target) {
    reserved = target.id;
    return sync.takeSeat(target.id, target.roomId).catch((error) => {
      world.toast(error.status ? error.message : "Sunucuya ulaşılamadı.", "error");
      return false;
    }).then((free) => {
      if (!free && reserved === target.id) reserved = null;
      return free;
    });
  }
  /** Gives a seat back, unless I have reserved another one in the meantime. */
  function release(target) {
    if (reserved !== target.id) return;
    reserved = null;
    sync.leaveSeat(target.roomId);
  }

  let waits = null;             // {seatId, mine, left, done}: whoever gives me this chair gets up first
  const occupied = (seatId) => [world.people, world.companion].some(them => them?.sitsOn(seatId));
  /** Resolves when the chair is empty, after some seconds in any case, and at once when I want something else. */
  function untilEmpty(seatId, mine) {
    waits?.done();
    return new Promise((done) => { waits = { seatId, mine, left: 4, done }; });
  }
  function checkWait(dt) {
    if (!waits) return;
    waits.left -= dt;
    if (waits.mine === errand && waits.left > 0 && occupied(waits.seatId)) return;
    waits.done();
    waits = null;
  }

  /** Goes to a chair and sits down. False if it is taken or gone, or if I changed my mind on the way. */
  async function sit(seatId) {
    let target = world.items.seats.get(seatId);
    if (!target) return false;
    if (seat?.id === seatId) return true;
    if (seat && !(await stand())) return false;
    const mine = ++errand;
    const spot = { x: target.approach.x, y: target.y, z: target.approach.z };
    const near = (chair) => Math.hypot(body.x - chair.approach.x, body.z - chair.approach.z) < 0.7 && Math.abs(body.y - chair.y) < 1;
    // In this room I reserve the chair before I set off, in another one as soon as I have come in.
    const isHere = () => roomId === (target.roomId ?? null);
    let claim = isHere() ? reserve(target) : null;
    if (claim && !(await claim)) return false;
    if (claim && occupied(seatId)) await untilEmpty(seatId, mine);     // staff give their chair to people
    let there = near(target);
    if (!there && mine === errand) {
      const offRoom = bus.on("room", () => {
        if (claim || !isHere() || mine !== errand) return;
        claim = reserve(target);
        claim.then((free) => { if (!free && mine === errand) body.stop(); });
      });
      const way = nav.path(body, spot, { reach: 0.7 });
      if (way) {
        there = await body.follow(way, { run: pathLength(body, way) > 12 });
        target = world.items.seats.get(seatId) || target;        // the walls and the chair may have moved meanwhile
        there ||= near(target);
      } else {  // furniture leaves no way to this chair: there with a short fade, as into a far away room
        await world.hud.curtain(true);
        if (mine === errand) {
          body.place({ ...spot, yaw: target.yaw });
          checkRoom();
          there = true;
        }
        world.hud.curtain(false);
      }
      offRoom();
    }
    if (there && mine === errand) claim ||= reserve(target);
    const free = claim && await claim;
    const by = free && mine === errand && takenBy(seatId);
    if (by) {
      reserved = null;
      world.toast(`Bu yere ${personName(by)} oturdu.`);
      return false;
    }
    const chair = world.items.seats.get(seatId);
    if (!free || !there || mine !== errand || !chair) {
      if (free) release(target);
      return false;
    }
    if (!near(chair)) return sit(seatId);                       // somebody has moved it meanwhile: on to its new place
    seat = chair;
    seated = "down";
    hold = null;
    faceRoom(chair);
    bus.emit("player:seat", { seat });
    await human?.sit(chair);
    if (seat?.id === seatId && seated === "down") seated = null;
    return true;
  }

  let gaze = null;              // {from, by, t, last}: my view turns by itself
  /** Whoever sits down with a wall before their eyes sees where the chair faces instead, if there is more to see. */
  function faceRoom(chair) {
    const eyes = { x: chair.x, y: chair.y + 1.3, z: chair.z };
    const sight = (yaw) => solids.ray(eyes, { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) }, 4);
    const now = sight(cam.yaw);
    gaze = now < 2 && sight(chair.yaw) > now + 1 ? { from: cam.yaw, by: wrap(chair.yaw - cam.yaw), t: -1, last: cam.yaw } : null;
  }
  function keepGazing(dt) {
    if (!seat || cam.yaw !== gaze.last) { gaze = null; return; }       // somebody else turns the view: I do, or whoever shows me my neighbours
    if (gaze.t < 0) { gaze.t = 0; return; }                            // they go first
    gaze.t = Math.min(1, gaze.t + dt / 0.5);
    cam.yaw = gaze.last = gaze.from + gaze.by * gaze.t * gaze.t * (3 - 2 * gaze.t);
    if (gaze.t === 1) gaze = null;
  }

  /** Stands up; lost: because the chair is gone or somebody else's now. Resolves true once the person stands next to the seat. */
  async function stand({ lost = false } = {}) {
    if (!seat) return true;
    if (seated === "up") return false;
    const from = seat;
    errand += 1;
    seated = "up";
    release(from);
    bus.emit("player:seat", { seat: null, lost });
    await human?.sit(null);
    if (seat !== from) return false;
    seat = null;
    seated = null;
    body.place({ x: from.approach.x, y: from.y, z: from.approach.z, yaw: from.yaw });
    return true;
  }

  /** Off the chair without getting up. */
  function leaveChair({ lost = false } = {}) {
    if (!seat) return;
    release(seat);
    seat = null;
    seated = null;
    human?.sit(null, { instant: true });
    bus.emit("player:seat", { seat: null, lost });
  }

  /** My chair stands somewhere else now, with me on it. */
  function goAlong(chair) {
    seat = chair;
    seated = null;
    Object.assign(body, { x: chair.x, y: chair.y, z: chair.z, yaw: chair.yaw });
    human?.sit(chair, { instant: true });
  }
  /** Where I stand there is a wall or furniture now: to the nearest free place. */
  function makeRoom() {
    if (seat || body.following || !solids.blocked(body.x, body.z, body.y, BODY_R - 0.02)) return;
    const free = nav.standing(body, 3) || (plan.rooms[roomId] && arrivalSpot(plan, plan.rooms[roomId]));
    if (free) Object.assign(body, free);
  }
  /** Somebody has furnished: I go along with my chair, and get up if it is gone. */
  function refurnished() {
    if (!seat || seated === "up") { makeRoom(); return; }
    const chair = world.items.seats.get(seat.id);
    if (!chair || (chair.roomId ?? null) !== (seat.roomId ?? null)) {
      world.toast("Oturduğunuz yer kaldırıldı.");
      stand({ lost: true }).then(makeRoom);
    } else if (unmoved(chair, seat)) {
      seat = chair;
      human?.sit(chair);              // the table in front of it may be another one
    } else goAlong(chair);
  }
  offs.push(bus.on("items", refurnished));

  /** Two people can sit down at the same moment; the city decides who keeps the chair. */
  function checkSeat() {
    const by = takenBy(seat?.id ?? reserved);
    if (!by) return;
    if (!seat) { body.stop(); return; }                          // sit() says why
    world.toast(`Bu yere ${personName(by)} oturdu.`);
    stand({ lost: true });
  }
  offs.push(bus.on("seat", checkSeat), bus.on("hello", checkSeat));

  // --- going places --------------------------------------------------------------------------------------------
  async function walkTo(point, { run, reach = 1.4 } = {}) {
    if (seat && !(await stand())) return false;
    errand += 1;
    hold = null;
    const way = nav.path(body, point, { reach });
    if (!way) return false;
    return body.follow(way, { run: run ?? pathLength(body, way) > 9 });
  }

  function teleport(p) {
    errand += 1;
    leaveChair();
    body.place(p);
    if (Number.isFinite(p.yaw)) { cam.yaw = cam.late = p.yaw; cam.pitch = -0.14; }
    cam.x = body.x;
    cam.y = body.y;
    cam.z = body.z;
    if (top.follow) { top.x = body.x; top.z = body.z; }
    checkRoom();
  }

  /** Walks into a room nearby; far away rooms are reached with a short fade. */
  async function goToRoom(id) {
    const room = plan.rooms[id];
    if (!room) return false;
    const goal = arrivalSpot(plan, room, world.people?.list() || []);
    if (roomId === id) return true;
    if (!seat && nav.path(body, goal, { farthest: 32 })) return walkTo(goal, { run: true });
    await world.hud.curtain(true);
    teleport({ ...goal, ...nav.standing(goal, 1.5) });     // a chair may stand there
    await world.hud.curtain(false);
    return true;
  }

  // --- somebody has built --------------------------------------------------------------------------------------
  /** A place in the street from which one sees the door of a house. */
  function inFrontOf({ door, maxZ }) {
    return nav.standing({ x: door.x, y: world.terrain(door.x, maxZ + 3), z: maxZ + 3 }, 6) || plan.spawn;
  }
  /** The room I was in is gone: the next one in the house takes me in, or the street. */
  function moveOut(before) {
    leaveChair({ lost: true });
    const old = before.rooms[roomId] || roomAt(before, body.x, body.y, body.z);
    const house = plan.buildings.find(b => b.id === old.buildingId);
    const rooms = house?.rooms.filter(r => r.floorIndex === Math.min(old.floorIndex, house.floors.length - 1)) || [];
    if (rooms.length) {
      const far = (r) => Math.abs(r.x - old.x);
      teleport(arrivalSpot(plan, rooms.reduce((a, b) => (far(b) < far(a) ? b : a)), world.people?.list() || []));
    } else {
      teleport({ ...inFrontOf(before.buildings.find(b => b.id === old.buildingId)), yaw: 0 });
    }
    bus.emit("evicted", { whole: !rooms.length });
  }

  /** The walls have moved: I stay beside the same things, with my goal, my chair and my look. */
  function carry({ before, move }) {
    const was = { x: body.x, y: body.y, z: body.z };
    const middle = move({ x: top.x, y: 0.5, z: top.z });
    lastGood = lastGood && move(lastGood);
    const over = !roomId && !buildingAt(before, body.x, body.z, 0.5) && buildingAt(plan, body.x, body.z);
    if (over) body.place({ ...inFrontOf(over), yaw: body.yaw });     // a house stands now where I was outdoors
    if (!body.carry(move, nav.path)) { moveOut(before); return; }
    const chair = seat && world.items.seats.get(seat.id);
    if (chair && seated !== "up") goAlong(chair); else leaveChair({ lost: true });
    makeRoom();
    position.set(body.x, body.y, body.z);
    if (!seat) human?.place(body, { carried: true });
    cam.x += body.x - was.x;
    cam.y += body.y - was.y;
    cam.z += body.z - was.z;
    if (top.follow) Object.assign(top, { x: top.x + body.x - was.x, z: top.z + body.z - was.z });
    else if (middle) {
      Object.assign(top, { x: middle.x, z: middle.z });
      view.topdownTarget = { x: top.x, z: top.z };
    }
    checkRoom();
  }
  offs.push(bus.on("plan", carry));

  // --- every frame ---------------------------------------------------------------------------------------------
  /** The arrows to the left and right turn the view, unless a mouse does that at the moment: then they walk sideways like A and D. */
  const keysTurn = () => camMode !== "topdown" && !locked() && !pointers.size;
  function wish() {
    const [left, right] = keysTurn() ? [["KeyA"], ["KeyD"]] : [["KeyA", "ArrowLeft"], ["KeyD", "ArrowRight"]];
    const f = (input.down("KeyW", "ArrowUp") ? 1 : 0) - (input.down("KeyS", "ArrowDown") ? 1 : 0) + (player.stick?.y || 0);
    const r = (input.down(...right) ? 1 : 0) - (input.down(...left) ? 1 : 0) + (player.stick?.x || 0);
    const n = Math.max(1, Math.hypot(f, r));
    return { f: f / n, r: r / n, any: f !== 0 || r !== 0, run: input.down("ShiftLeft", "ShiftRight") || !!player.stick?.run };
  }

  /**
   * How far back the camera could stand, `over` metres to the right of my head, if I went on walking and turning like this for t
   * seconds and looked `aside`. spot: the place beside my head, look: the direction back.
   */
  function wayBack(over, t = 0, aside = 0) {
    const yaw = cam.yaw + clamp(wrap(cam.yaw - cam.late) * LAG, -6, 6) * t + aside;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    look.set(s * Math.cos(cam.pitch), -Math.sin(cam.pitch), c * Math.cos(cam.pitch));
    // Along the walls, not into them; what is lower than my shoulders does not count.
    const beside = solids.slide({ x: pivot.x, y: pivot.y - 0.5, z: pivot.z },
      (position.x - cam.x) * LAG * t + c * over, (position.z - cam.z) * LAG * t - s * over, 0.23);
    spot.set(beside.x, pivot.y, beside.z);
    const free = solids.ray(spot, look, cam.dist, 0.16);
    return world.buildings?.ray(spot, look, free) ?? free;     // not behind an open door leaf either
  }
  /** The same, but so near that the camera need not jump when a wall comes between: it is on its way already. */
  const foresee = (over, pull = PULL) => Math.min(...GLIMPSES.map(([t, aside]) => wayBack(over, t, aside) + pull * t + PULL * Math.abs(aside) / 2));
  /** Beside a wall the usual shoulder leaves no way back: the next one that does, and only one that is clearly better. */
  function shoulder() {
    const good = Math.min(2, cam.dist * 0.9);
    const now = foresee(cam.share * cam.side, FORESEEN);
    let best = cam.share;
    let most = now;
    for (const share of SHOULDERS) {
      if (share === cam.share) {
        if (now > good) break;
        continue;
      }
      const free = foresee(share * cam.side, FORESEEN);
      if (free > good + 0.3) return share;
      if (free > most + 0.3) { most = free; best = share; }
    }
    return best;
  }

  function moveCamera(dt) {
    const height = seat ? seat.height + (camMode === "fps" ? 0.8 : 0.72) : camMode === "fps" ? EYE : 1.5;
    cam.h += (height - cam.h) * ease(6, dt);
    const follow = camMode === "fps" && !seat ? ease(60, dt) : ease(LAG, dt);
    cam.x += (position.x - cam.x) * follow;
    cam.z += (position.z - cam.z) * follow;
    cam.y += (position.y - cam.y) * ease(13, dt);
    cam.late += wrap(cam.yaw - cam.late) * ease(LAG, dt);

    if (world.xr?.active) return;  // the headset leads
    if (camMode === "topdown") {
      if (top.follow) { top.x += (position.x - top.x) * ease(6, dt); top.z += (position.z - top.z) * ease(6, dt); }
      const c = Math.cos(top.pitch) * top.dist;
      const base = plan.rooms[roomId]?.y || 0;
      camera.position.set(top.x + Math.sin(top.yaw) * c, base + Math.sin(top.pitch) * top.dist, top.z + Math.cos(top.yaw) * c);
      camera.rotation.set(-top.pitch, top.yaw, 0, "YXZ");
      return;
    }
    camera.rotation.set(cam.pitch, cam.yaw, 0, "YXZ");
    pivot.set(cam.x, cam.y + cam.h, cam.z);
    if (camMode === "fps") {
      camera.position.copy(pivot);
      return;
    }
    // Over the right shoulder, as far back as walls, floor and ceiling allow.
    cam.share = seat ? 1 : shoulder();
    cam.over += (cam.share * cam.side - cam.over) * ease(13, dt);
    const soon = seat ? cam.dist : foresee(cam.over);
    let free = wayBack(cam.over);
    pivot.copy(spot);
    const level = body.y;
    const room = plan.rooms[roomId];
    const indoors = room && inside(room, pivot);
    const ceiling = room ? (indoors ? room.y : level) + room.height - 0.22 : Infinity;      // on the stairs it rises with me
    if (look.y > 0.01) free = Math.min(free, (ceiling - pivot.y) / look.y);
    if (look.y < -0.01) free = Math.min(free, (pivot.y - level - 0.18) / -look.y);
    free = Math.max(0.12, free);
    // Through an open door the camera stays close behind, so that the door frame does not fill the picture.
    const goal = Math.max(0.12, Math.min(free, soon, indoors ? Math.max(1, exitOf(room, pivot, look)) : cam.dist));
    cam.open = goal < cam.open ? Math.max(goal, cam.open - PULL * dt) : cam.open + (goal - cam.open) * ease(4, dt);
    cam.away = Math.min(cam.open, free);
    camera.position.copy(pivot).addScaledVector(look, cam.away);
  }

  function update(dt) {
    const w = wish();
    if (keysTurn()) cam.yaw += ((input.down("ArrowLeft") ? 1 : 0) - (input.down("ArrowRight") ? 1 : 0)) * TURN * dt;
    if (gaze) keepGazing(dt);
    checkWait(dt);
    // Also those in the next room: people meet in doorways.
    const others = (world.people?.list() || []).filter(p => p.distance < 8 && !p.seat);
    if (camMode === "topdown") {
      if (w.any) pan(w.r * dt * 760 * (w.run ? 2 : 1), -w.f * dt * 760 * (w.run ? 2 : 1));
      if (!seat) body.step(dt, { others, me: world.me });
    } else if (seat) {
      // On the way down only the space bar changes one's mind; a walking key may still be held from before.
      if (seated !== "up" && (input.down("Space") || (!seated && w.any))) stand();
    } else {
      const s = Math.sin(cam.yaw);
      const c = Math.cos(cam.yaw);
      if (w.any) { errand += body.following || waits ? 1 : 0; hold = null; }
      body.step(dt, {
        x: -s * w.f + c * w.r, z: -c * w.f - s * w.r, run: w.run, jump: input.down("Space"),
        face: camMode === "fps" && !body.following ? cam.yaw : null, others, me: world.me,
      });
    }
    if (seat) {
      const t = ease(seated ? 3.2 : 12, dt);
      const goal = seated === "up" ? seat.approach : seat;
      body.x += (goal.x - body.x) * t;
      body.z += (goal.z - body.z) * t;
      body.y = seat.y;
      body.yaw = turnTo(body.yaw, seat.yaw, 8, dt);
      body.speed = 0;
    }
    position.set(body.x, body.y, body.z);
    checkRoom();
    if (sync.room === roomId && !seat && !body.airborne) lastGood = { x: body.x, y: body.y, z: body.z, yaw: body.yaw };

    if (human) {
      if (!seat) {
        human.place(body);
        human.move({ speed: body.speed, mode: player.mode });
      }
      human.setVisible(!!player.scene || !world.xr?.active && (camMode === "topdown" ? world.topview.shows(roomId) : camMode === "tps" && cam.away > 0.62));
    }
    moveCamera(dt);
    player.scene?.lead?.(camera, dt);

    const r = plan.rooms[roomId];
    sync.pose({
      room_id: roomId, x: +(body.x - (r?.x || 0)).toFixed(3), y: +(body.y - (r?.y || 0)).toFixed(3), z: +(body.z - (r?.z || 0)).toFixed(3),
      w: r ? +(r.maxX - r.minX).toFixed(3) : null, yaw: +body.yaw.toFixed(3), mode: player.mode, seat: seat && seated !== "up" ? seat.id : null, look: player.look,
    });
  }

  const player = {
    position, body, settings,
    stick: null,                                  // {x, y, run} of a stick (touch screen, headset)
    scene: null,                                  // {lead(camera, dt), end()}: something is played with me (journey3d.js)
    entry: null,                                  // set by people3d.js: my own person in the form of the people list
    get yaw() { return cam.yaw; },
    set yaw(v) { cam.yaw = v; },
    get pitch() { return cam.pitch; },
    set pitch(v) { cam.pitch = clamp(v, PITCH[0], PITCH[1]); },
    get roomId() { return roomId; },
    get seat() { return seat; },
    get camMode() { return camMode; },
    get look() { return settings.look; },
    get mode() { return seat ? "sit" : hold && body.speed === 0 ? hold : body.mode; },
    set mode(v) { hold = v === "stand" ? null : v; },
    get walking() { return body.following; },
    /** Middle of the view from above: {x, z, yaw, pitch, dist}. */
    top,
    setCamMode, teleport, goToRoom, walkTo, sit, stand, update,
    act(name) {
      human?.act(name);
      sync.act(name);
    },
    setLook(id) {
      settings.look = id;
      save();
      human?.setLook(id);
    },
    setSensitivity(v) { settings.sensitivity = clamp(v, 0.2, 4); save(); },
    /** Keeps something in this browser, next to the camera and the look. */
    remember(change) { Object.assign(settings, change); save(); },
    setHuman(h) {
      human = h;
      if (seat) human.sit(seat, { instant: true });
    },
    dispose() {
      waits?.done();
      offs.forEach(off => off());
      body.stop();
      if (locked()) document.exitPointerLock();
      ring.remove();
      window.removeEventListener("mousemove", onLockedMove);
      dom.removeEventListener("pointerdown", onDown);
      dom.removeEventListener("pointermove", onMove);
      dom.removeEventListener("pointerup", onUp);
      dom.removeEventListener("pointercancel", onUp);
      dom.removeEventListener("wheel", onWheel);
      dom.removeEventListener("contextmenu", stopMenu);
    },
  };

  offs.push(input.bind("KeyV", () => setCamMode(camMode === "fps" ? "tps" : "fps"), { label: "Birinci / üçüncü şahıs" }));
  offs.push(input.bind("KeyU", () => setCamMode(camMode === "topdown" ? settings.camera : "topdown"), { label: "Kuşbakışı" }));
  return player;
}
