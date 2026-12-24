// Edit mode: pull things to another place, turn them, give them another finish, add new ones from the catalogue, take them
// away, build rooms and houses and change them. Works in every camera. What one sees follows the hand at once; the server
// checks and keeps it, and after its answer the room is drawn from the server's data.
import { createBareOffer, isBare } from "./bare.js";
import { turnTo, yawTo } from "./body.js";
import { createCatalog, fillSwatches } from "./catalog3d.js";
import { createHouse } from "./edit-house.js";
import { createFootprint, createMeasures } from "./edit-marks.js";
import { createResizer } from "./edit-resize.js";
import { API, forget, moveBack, moveTo, placeBack, pullWalls, strike, takeAway, takeBack, told, unfurnish, unplace } from "./edit-undo.js";
import { createFirstHouse, createFound, readable } from "./found3d.js";
import { finePointer, glyph } from "./glyphs.js";
import { el, pretty } from "./hud.js";
import { isTyping, keyOf } from "./input.js";
import { buildingAt, itemBox, roomAt } from "./layout.js";
import { personName } from "./names.js";
import {
  clearances, freePlace, hang, holds, intoRoom, nameOf, nextTo, onGrid, onTable, problem, roomSpace, slideAlong, slideOut, tableInSight, thingsIn, turned, wallInSight, wallNear,
} from "./placement.js";

const STILL = 6;                 // px that a click may wander
const LOWEST_LOOK = -0.055;      // the hand never points above this, or the thing would fly to the horizon
const REACH = 16;                // metres
const HOLD = 0.4;                // where a new thing starts when the look is fixed to the crosshair: below the middle
const PAUSE = 600;               // ms after the last key until a thing that was moved with the keys is put down

// What can be taken back; it is still there when the view is closed and opened again.
const history = [];

export function createEdit(world) {
  const { scene, camera, dom, hud, input, bus, plan, furniture } = world;
  const container = dom.parentElement;
  const offs = [];               // for good
  let keys = [];                 // only while furnishing
  let active = false;
  let chosen = null;             // id of the selected thing
  let asking = null;             // what the bar wants to know before it does it: {text(), yes, sign, kind, run}
  let held = null;               // the thing in the hand
  let press = null;              // pointer that is down: {id, x, y, thing, far}
  let mouse = null;              // {x, y} last seen, null on touch screens
  let rests = null;              // where the mouse was when a new thing appeared; the thing waits until it moves
  let lookTo = null;             // yaw to which I turn, because the new thing is not in the picture
  let pause = 0;                 // timer: when no more key follows, the thing is put down
  let blocked = null;            // why the last key did nothing; one hears it once
  const pending = new Set();     // what I have put down and the server has not confirmed yet
  let hover = null;
  let nextHover = 0;
  let barRoom;                   // id of the room for which the bar was drawn
  let working = Promise.resolve();

  const spaces = new Map();
  const spaceOf = (room) => {
    if (!spaces.has(room.id)) spaces.set(room.id, roomSpace(plan.buildings.find(b => b.id === room.buildingId), room));
    return spaces.get(room.id);
  };
  const above = () => world.player.camMode === "topdown";
  /** The room in which I stand, or that I see from above. */
  const here = () => (above() ? roomBelow() : plan.rooms[world.player.roomId]);
  const locked = () => document.pointerLockElement === dom;

  /** Everything in a room, at the place where I have put it even if the server does not know it yet. */
  const inside = (room) => thingsIn({ data: world.items.dataOf(room.id) });
  /** A thing by its id: {it, room}. */
  function thing(id) {
    const item = world.items.byId.get(id);
    return item ? { it: item.data, room: plan.rooms[item.roomId] } : null;
  }

  // --- pointing ------------------------------------------------------------------------------------------------
  const caster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const o = new THREE.Vector3();
  const d = new THREE.Vector3();
  function pointAt(p) {
    if (p && !locked()) {
      const box = dom.getBoundingClientRect();
      ndc.set(((p.x - box.left) / box.width) * 2 - 1, 1 - ((p.y - box.top) / box.height) * 2);
    } else ndc.set(0, 0);
    caster.setFromCamera(ndc, camera);
    return caster.ray;
  }
  /** What lies under the pointer: {it, room, point} or null. */
  function pick(p) {
    const ray = pointAt(p);
    const hits = caster.intersectObjects(world.items.hitTargets, true);
    if (!hits.length) return null;
    const clear = above() ? Infinity : world.walls.ray(ray.origin, ray.direction, 40, 0) + 0.3;
    for (const hit of hits) {
      if (hit.distance > clear) return null;
      let node = hit.object;
      while (node && !node.userData.target) node = node.parent;
      const found = node && thing(node.userData.target.id);
      if (!found || (above() && found.room.floorIndex !== world.topview.floor)) continue;
      return { ...found, point: hit.point };
    }
    return null;
  }

  // --- the thing in the hand -----------------------------------------------------------------------------------
  const wrong = world.materials.plain({ color: 0xd9412c, roughness: 0.7, transparent: true, opacity: 0.55, variant: "misplaced" });
  const footprint = createFootprint(scene);
  const hint = createFootprint(scene);
  const measures = createMeasures(world);

  /** A new thing to carry around; it does what a copy of a thing in a room does, see copyOf() in items.js. */
  function newThing(it) {
    const group = furniture.build(it.model_id, it.material, { data: it });
    return {
      group, loaded: group.userData.loaded, carry() {}, leaveOut() {},
      dispose() {
        group.userData.gone = true;
        furniture.wipe(group);
      },
    };
  }
  /** Shows what is carried around. From then on its room leaves out the thing itself. */
  function makeCopy(h) {
    h.copy = h.from ? world.items.copyOf(h.from.id) : newThing(h.it);
    h.view = h.copy.group;
    scene.add(h.view);
    show(h);
    h.copy.loaded.then(() => {
      if (held !== h) return;
      showOriginal(partsOf(h), false);
      clearOlder(h);
      if (h.bad) tint(h);
    });
  }
  function dropCopy(h) {
    h.copy.dispose();
    scene.remove(h.view);
  }
  /** Brings the copy nearer to its place, along with whoever sits there; k = 1: all the way. */
  function show({ copy, view, it, room }, k = 1) {
    const turn = (it.rot_y * Math.PI) / 180;
    const more = Math.atan2(Math.sin(turn - view.rotation.y), Math.cos(turn - view.rotation.y));
    // From one wall to the next there is no way in between.
    const part = it.surface === "wall" && Math.abs(more) > 0.01 ? 1 : k;
    view.position.lerp(o.set(room.x + it.x, room.y + it.y, room.z + it.z), part);
    view.rotation.y += more * part;
    copy.carry();
  }
  const partsOf = (h) => (h?.from ? [h.from, ...h.load].map(t => t.id) : []);
  /** While one carries the copy of a thing, the items leave the thing itself out of the picture. */
  const showOriginal = (ids, on) => ids.forEach((id) => { const item = world.items.byId.get(id); if (item) item.group.visible = on; });

  /** spec: catalogue entry for a new thing; else the thing `from` leaves its place. */
  function hold({ it, room, from = null, spec = null, grip, drag = null }) {
    asking = null;
    held = { it, room, from, fromRoom: from && room, load: loadOf(room, from), spec, grip, drag, turned: !!from, facing: it.rot_y, copy: null, view: null, refused: null, own: null, reason: null, bad: false };
    makeCopy(held);
    hint.hide();
    judge();
    showBar();
    showCursor();
  }
  /** With the keys one changes a thing without taking it in the hand: the bar and the pointer stay as they are. */
  const byKeys = () => held?.drag === "keys";
  const inHand = () => !!held && !byKeys();

  /** Everything else that is in the room of the thing in the hand. */
  const rest = (h) => inside(h.room).filter(t => t.id !== h.it.id);

  /** Who stands where the thing would be. Staff and people whom only the routine has put there step aside. */
  function underIt({ it, room }) {
    if (it.surface !== "floor") return null;
    const box = itemBox(it);
    const under = ({ x, z }) => x > room.x + box.minX - 0.2 && x < room.x + box.maxX + 0.2 && z > room.z + box.minZ - 0.2 && z < room.z + box.maxZ + 0.2;
    if (world.player.roomId === room.id && under(world.player.position)) return "Burada siz duruyorsunuz.";
    const other = world.people.list().find(p => p.roomId === room.id && (p.live || p.lost) && !p.seat && under(p));
    return other ? `Burada ${personName(other.actor)} duruyor.` : null;
  }
  /** Says whether the thing may stay here: own rules at once, the server's a moment later. */
  function judge() {
    const h = held;
    const others = rest(h);
    h.refused = null;
    h.under = underIt(h);
    h.own = problem(h.it, spaceOf(h.room), others) || h.under;
    if (h.it.surface === "floor" && !h.own) measures.show(clearances(h.it, spaceOf(h.room), others), h.room);
    else measures.hide();
    verdict();
    askServer();
  }
  function verdict() {
    const h = held;
    const reason = h.own || h.refused;
    if (reason !== h.reason) { h.reason = reason; showBar(); }
    if (!!reason !== h.bad) { h.bad = !!reason; tint(h); }
  }
  function tint(h) {
    h.view.traverse((m) => {
      if (!m.isMesh || !m.visible || m.name === "golge") return;
      m.userData.finish = m.userData.finish || m.material;
      m.material = h.bad ? wrong : m.userData.finish;
    });
  }

  const payload = (h) => ({ item_kind: h.it.kind, target_room_id: h.room.id, x: h.it.x, y: h.it.y, z: h.it.z, rot_y: h.it.rot_y, support_id: h.it.support_id || null });
  let asked = 0;
  let timer = 0;
  function askServer() {
    clearTimeout(timer);
    const mine = ++asked;
    const h = held;
    if (h.own) return;
    timer = setTimeout(async () => {
      const answer = await world.api(`${API}item/validate`, { ...payload(h), item_id: h.from?.id ?? null, model_id: h.it.model_id })
        .catch(error => ({ valid: false, reason: error.message }));
      if (mine !== asked || held !== h) return;
      h.refused = answer.valid ? null : readable(answer.reason);
      verdict();
    }, 55);
  }

  // --- the hand moves ------------------------------------------------------------------------------------------
  /** Remembers where on the thing the hand is, so that it does not jump under the pointer. */
  function gripOf({ it, room, point }) {
    const ray = pointAt(press);
    if (it.surface === "wall") {
      const s = wallInSight(spaceOf(room), inRoom(ray.origin, room), ray.direction);
      return s && s.wall.rot === it.rot_y ? { along: (s.wall.axis === "x" ? it.x : it.z) - s.along, y: it.y - s.y } : { along: 0, y: 0 };
    }
    const foot = room.y + (it.surface === "floor" ? 0 : it.y);
    const flat = Math.hypot(point.x - ray.origin.x, point.z - ray.origin.z);
    return {
      x: room.x + it.x - point.x, z: room.z + it.z - point.z, plane: point.y,
      tilt: Math.atan2(foot - ray.origin.y, flat) - Math.asin(THREE.MathUtils.clamp(ray.direction.y, -1, 1)),
    };
  }
  const inRoom = (p, room) => ({ x: p.x - room.x, y: p.y - room.y, z: p.z - room.z });

  /** Point on the floor (or at the height of the hand, from above) that the pointer means, with its room. */
  function floorUnder(ray, foot) {
    const { grip } = held;
    o.copy(ray.origin);
    d.copy(ray.direction);
    if (above()) {
      if (d.y > -0.02) return null;
      o.addScaledVector(d, ((grip?.plane ?? foot) - o.y) / d.y);
    } else {
      const tilt = grip?.tilt ?? (locked() ? -HOLD : 0);
      const pitch = THREE.MathUtils.clamp(Math.asin(d.y) + tilt, -1.5, LOWEST_LOOK);
      const yaw = Math.atan2(d.x, d.z);
      d.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
      const wall = world.walls.ray(o, d, REACH, 0);
      o.addScaledVector(d, Math.min((foot - o.y) / d.y, REACH, wall - 0.03));
    }
    const p = { x: o.x + (grip?.x || 0), z: o.z + (grip?.z || 0) };
    const floor = above() ? plan.buildings.flatMap(b => b.rooms).find(r => r.floorIndex === world.topview.floor && o.x > r.minX && o.x < r.maxX && o.z > r.minZ && o.z < r.maxZ)
      : roomAt(plan, o.x, foot + 0.1, o.z);
    return { ...p, room: floor || held.room };
  }

  /** New place of the thing for where the pointer is now; null if it means nothing. */
  function aimed(ray) {
    const { it, grip, spec } = held;
    if (it.surface === "wall") {
      let room = held.room;
      let s;
      if (above()) {
        const p = floorUnder(ray, held.room.y);
        if (!p) return null;
        room = p.room;
        s = { ...wallNear(spaceOf(room), inRoom({ x: p.x, y: 0, z: p.z }, room)), y: it.y };
      } else {
        room = plan.rooms[world.player.roomId] || room;
        s = wallInSight(spaceOf(room), inRoom(ray.origin, room), ray.direction);
        if (!s) return null;
        s.y += grip?.y || 0;
      }
      const at = hang({ ...it, rot_y: 0 }, s.wall, onGrid(s.along + (above() ? 0 : grip?.along || 0)), onGrid(s.y), spaceOf(room));
      return { room, it: slideAlong(at, s.wall, spaceOf(room), rest({ ...held, room })) };
    }
    if (it.surface === "tabletop") {
      const p = floorUnder(ray, held.room.y + it.y);
      if (!p) return null;
      const { room } = p;
      const tables = rest({ ...held, room }).filter(t => t.supports_tabletop && t.surface === "floor");
      const right = tables.filter(t => holds(t, it));
      const eye = inRoom(ray.origin, room);
      const tip = { x: p.x - room.x, y: 0, z: p.z - room.z };
      const way = above() ? { x: 0, y: -1, z: 0 } : { x: tip.x - eye.x, y: (held.room.y + it.y - ray.origin.y) || -0.1, z: tip.z - eye.z };
      // The table under the pointer; if it is not the right one for this, problem() says so. Else one close by: the thing then stands at its edge.
      const s = [[tables, 0.05], [right, 0.5], [right, 1.6]].reduce((found, [some, pad]) => found || tableInSight(some, above() ? { ...tip, y: 9 } : eye, way, pad), null);
      if (s) return { room, it: onTable({ ...it, x: Math.round(s.x * 20) / 20, z: Math.round(s.z * 20) / 20 }, s.table) };
      return { room, it: { ...intoRoom({ ...it, x: onGrid(tip.x), z: onGrid(tip.z) }, spaceOf(room)), y: it.y, support_id: null } };
    }
    const p = floorUnder(ray, held.room.y);
    if (!p) return null;
    const { room } = p;
    const space = spaceOf(room);
    const at = { ...it, x: onGrid(p.x - room.x), z: onGrid(p.z - room.z) };
    if (spec && !held.turned) {
      // Until somebody turns it by hand, a new thing stands with its back to a wall that is close.
      const w = wallNear(space, at);
      const gap = w ? w.wall.face - w.wall.sign * (w.wall.axis === "x" ? at.z : at.x) : 9;
      at.rot_y = gap < it.depth / 2 + 0.55 ? w.wall.rot : held.facing;
    }
    return { room, it: slideOut(intoRoom(at, space), rest({ ...held, room }).filter(t => t.surface === "floor"), space) };
  }

  const same = (a, b) => ["x", "y", "z", "rot_y", "support_id"].every(k => (a[k] ?? null) === (b[k] ?? null));
  function put(next, room) {
    const h = held;
    if (room === h.room && same(next, h.it)) return;
    h.it = next;
    h.room = room;
    judge();
  }
  function follow() {
    const next = aimed(pointAt(mouse));
    if (next) put(next.it, next.room);
  }
  function turnHeld(degrees) {
    if (!held || held.it.surface === "wall") return;
    held.turned = true;
    const space = spaceOf(held.room);
    let next = { ...held.it, rot_y: turned(held.it.rot_y + degrees) };
    if (next.surface === "floor") next = slideOut(intoRoom(next, space), rest(held).filter(t => t.surface === "floor"), space);
    else if (next.support_id) next = onTable(next, rest(held).find(t => t.id === next.support_id));
    put(next, held.room);
  }

  /** Takes the copy out of the picture and shows the thing itself again, unless I have it in the hand once more. */
  function letGo(h) {
    dropCopy(h);
    const away = [held, ...pending].filter(other => other !== h).flatMap(partsOf);
    showOriginal(partsOf(h).filter(id => !away.includes(id)), true);
  }
  /** What I move again before the server has confirmed the first time is not shown at that place any more. */
  function clearOlder(h) {
    const mine = partsOf(h);
    pending.forEach((other) => {
      if (other === h) return;
      if (mine.includes(other.from?.id)) letGo(other); else other.copy.leaveOut(mine);
    });
  }
  function endHold() {
    const h = held;
    held = rests = null;
    asked += 1;
    clearTimeout(timer);
    clearTimeout(pause);
    measures.hide();
    footprint.hide();
    showCursor();
    return h;
  }
  /** Puts the thing back to where it was; true if there was one in the hand. */
  function cancel() {
    if (!held) return false;
    letGo(endHold());
    showBar();
    return true;
  }
  /** Before something else begins: what I have moved with the keys stays there, what I carry goes back. */
  function finish() {
    if (byKeys()) drop(); else cancel();
  }

  /** Changes run one after another, and what they changed is then drawn from the server's data. */
  function change(run) {
    const job = working.then(run);
    working = job.catch(() => {});
    return job;
  }

  /** What somebody has put on a table. Papers that nobody has touched are laid out by the city itself. */
  const loadOf = (room, table) => (table?.supports_tabletop ? inside(room).filter(t => t.support_id === table.id && (t.kind === "decor" || t.explicit_placement)) : []);

  const request = ({ url, body }) => world.api(url, body);

  /** A room that was just drawn from the server's data gets the things back that I have put down since. */
  const showPending = () => pending.forEach(({ after, room }) => {
    if (after) world.items.moveVisual(after.id, { x: after.x, y: after.y, z: after.z, rotY: after.rot_y, roomId: room.id, supportId: after.support_id || null });
  });

  /** Leaves the thing where it is. */
  async function drop() {
    if (!held) return;
    if (held.reason) {
      world.toast(held.reason, "error");
      if (byKeys()) cancel();
      return;
    }
    const h = endHold();
    const { it, from, spec } = h;
    if (from && h.room === h.fromRoom && same(it, from)) {
      letGo(h);
      select(from.id);
      return;
    }
    // The copy stays until the room is drawn with the thing at its new place.
    show(h);
    h.after = from && it;
    pending.add(h);
    clearOlder(h);
    showPending();
    const mine = chosen = from?.id ?? null;
    showBar();
    try {
      let id = mine;
      await change(async () => {
        if (from) {
          await request(moveTo(it, h.room.id));
          history.push(moveBack(from, h.fromRoom.id));
        } else {
          const { item } = await world.api(`${API}item/place`, {
            room_id: h.room.id, model_id: spec.model_id, material: it.material, x: it.x, y: it.y, z: it.z, rot_y: it.rot_y, support_id: it.support_id || null, create_node: it.kind !== "decor",
          });
          id = item.id;
          history.push(unplace({ ...it, ...item }));
        }
        await world.reload();
        h.after = null;                    // the room has it there now, and the next change does not wait for the picture
      });
      await world.items.byId.get(id)?.group.userData.loaded;
      pending.delete(h);
      letGo(h);
      if (active && !held && chosen === mine) select(id);
    } catch (error) {
      pending.delete(h);
      if (from) new Set([h.fromRoom.id, h.room.id]).forEach((roomId) => { if (plan.rooms[roomId]) world.items.rebuildRoom(roomId, plan.rooms[roomId].data); });
      showPending();
      letGo(h);
      world.toast(readable(error.message), "error", 6000);
      showBar();
    }
  }

  /** The rooms were just drawn from the server's data: somebody has changed something, or an own change has arrived. */
  function refresh() {
    showPending();
    if (held?.from && !thing(held.from.id)) {
      world.toast(`${nameOf(held.from)} artık burada değil.`);
      cancel();
    } else if (held) judge();
    const t = chosen && thing(chosen);
    if (chosen && !t) select(null);
    else showBar();
  }
  offs.push(bus.on("items", refresh));

  // --- the selected thing --------------------------------------------------------------------------------------
  function select(id) {
    if (byKeys()) drop();
    chosen = id && thing(id) ? id : null;
    asking = null;
    hint.hide();
    hover = null;
    showBar();
    showChosen();
  }
  function showChosen() {
    if (held) return;
    const item = chosen && world.items.byId.get(chosen);
    if (item) footprint.show(item, item.group, "warm", camera.position.distanceTo(item.group.position));
    else footprint.hide();
  }
  /** Takes a thing off its place, unless somebody has taken it away since I pointed at it. */
  function lift(t, { drag = null } = {}) {
    if (!thing(t.it.id)) return;
    hold({ it: { ...t.it }, from: { ...t.it }, room: t.room, grip: gripOf(t), drag });
  }
  /** A quick change of a thing that stays in the room: turning and small steps. What follows soon belongs to the same change. */
  function adjust(move) {
    if (!held) {
      const t = thing(chosen);
      if (!t) return;
      hold({ it: { ...t.it }, from: { ...t.it }, room: t.room, grip: null, drag: "keys" });
      blocked = null;
    }
    const { it, room, own } = held;
    move();
    if (held.own && !own) {
      if (held.own !== blocked) world.toast(held.own, "error");
      blocked = held.own;
      put(it, room);
    }
    clearTimeout(pause);
    pause = setTimeout(drop, PAUSE);
  }
  function turn(degrees) {
    if (inHand()) turnHeld(degrees);
    else if (thing(chosen)?.it.surface === "wall") world.toast("Duvardaki eşya duvarın yönünde durur.");
    else adjust(() => turnHeld(degrees));
  }
  /** One step of 10 cm as seen on screen. */
  function step(right, up) {
    adjust(() => {
      const { it, room } = held;
      const space = spaceOf(room);
      if (it.surface === "wall") {
        const wall = space.walls.find(w => w.rot === it.rot_y);
        const along = (wall.axis === "x" ? it.x : it.z) + right * 0.1 * (it.rot_y === 0 || it.rot_y === 270 ? 1 : -1);
        put(hang(it, wall, along, it.y + up * 0.1, space), room);
        return;
      }
      const quarter = Math.round((above() ? world.player.top.yaw : world.player.yaw) / (Math.PI / 2)) * (Math.PI / 2);
      const x = Math.round(right * Math.cos(quarter) - up * Math.sin(quarter)) * 0.1;
      const z = Math.round(-right * Math.sin(quarter) - up * Math.cos(quarter)) * 0.1;
      const next = { ...it, x: it.x + x, z: it.z + z };
      put(it.surface === "tabletop" ? onTable(next, rest(held).find(t => t.id === it.support_id)) : intoRoom(next, space), room);
    });
  }

  async function dress(material) {
    finish();
    const t = thing(chosen);
    if (!t || t.it.material === material) return;
    const { it, room } = t;
    try {
      await change(async () => {
        await world.api(`${API}item/style`, { item_kind: it.kind, item_id: it.id, material, room_id: room.id });
        history.push({ text: "Renk geri alındı.", steps: [{ url: `${API}item/style`, body: { item_kind: it.kind, item_id: it.id, material: it.material, room_id: room.id } }] });
        await world.reload();
      });
    } catch (error) {
      world.toast(readable(error.message), "error", 6000);
    }
    showBar();
  }

  // --- taking away ---------------------------------------------------------------------------------------------
  /** What one is asked before something is gone for good. */
  function question({ it, room }) {
    const papers = inside(room).filter(x => x.kind === "evrak" && x.support_id === it.id).length;
    const text = it.kind === "evrak" ? `"${pretty(it.name)}" belgesi silinsin mi?`
      : it.kind === "dolap" ? `${nameOf(it)} içindeki belgelerle birlikte silinsin mi?`
        : it.kind === "masa" ? (papers ? `${nameOf(it)} ve üzerindeki ${papers} belge silinsin mi?` : `${nameOf(it)} silinsin mi?`)
          : `${nameOf(it)} üzerindeki görevlerle birlikte kaldırılsın mı?`;
    const staff = world.people.list().filter(p => p.kind === "agent" && p.masaId === it.id).map(p => personName(p.actor));
    return `${text} ${staff.length ? `Burada çalışan ${new Intl.ListFormat("tr").format(staff)} masasız kalır. ` : ""}Bu geri alınamaz.`;
  }
  function remove() {
    finish();
    const t = thing(chosen);
    if (!t) return;
    if (t.it.kind === "decor" && t.it.model_id !== "gorev-panosu") { takeOut(t); return; }
    asking = { text: () => question(thing(chosen)), yes: "Sil", sign: "trash", kind: "w3-danger", run: () => takeOut(thing(chosen)) };
    showBar();
  }
  /** With a table goes what stands on it. */
  async function takeOut({ it, room }) {
    const all = [it, ...loadOf(room, it)];
    const { url, body } = takeAway(it);
    asking = null;
    select(null);
    showOriginal(all.map(t => t.id), false);
    try {
      await change(async () => {
        await world.api(url, body);
        if (it.kind === "decor" && it.model_id !== "gorev-panosu") history.push(placeBack(all, room.id));
        else forget(history, all.map(t => t.id));
        await world.reload();
      });
      world.toast(`${nameOf(it)} kaldırıldı.`, "ok");
    } catch (error) {
      showOriginal(all.map(t => t.id), true);
      world.toast(readable(error.message), "error", 6000);
    }
    showBar();
  }

  async function undo() {
    if (cancel()) return;
    asking = null;
    let entry = null;
    try {
      await change(async () => {
        entry = history.at(-1) || null;    // by now a change that was still being saved is on the list too
        if (!entry) return;
        await takeBack(entry, request, history);
        strike(history, entry);
        await world.reload();
      });
      const said = entry ? told(entry) : "Geri alınacak bir şey yok.";
      if (said) world.toast(said, entry ? "ok" : undefined);
    } catch (error) {
      const why = `Geri alınamadı: ${readable(error.message)}`;
      if (error.status && active && !held) skip(entry, why); else world.toast(why, "error", 6000);
    }
    showBar();
  }
  /** What the city refuses to take back stands in the way of older changes. Nobody goes past it without knowing. */
  function skip(entry, why) {
    select(null);
    const run = () => {
      const ids = entry.steps.flatMap(({ body }) => [body.item_id, body.room_id, body.target_room_id]);
      strike(history, entry);
      forget(history, ids.filter(id => id && !world.items.byId.has(id) && !plan.rooms[id]));     // one answer for all changes of what is gone
      asking = null;
      showBar();
    };
    asking = { text: () => `${why} Bu adım atlansın mı?`, yes: "Atla", run };
  }

  // --- new places ----------------------------------------------------------------------------------------------
  /** Builds a place. As long as nobody has changed anything in it, it can be taken down again. */
  async function erect(wish) {
    const made = await change(() => world.api(`${API}build`, wish));
    if (wish.bare) offer.settle(made.building_id);         // whoever wants it empty is not asked about furniture
    history.push({ steps: [{ url: `${API}take-down`, body: made.undo }] });
    catalog.panel.close();
    showBar();
    world.reload();
  }
  /** One change of a house. back: what takes it back, else gone: ids of what is gone for good. */
  async function save({ url, body }, back, gone) {
    await change(() => world.api(url, body));
    if (back) history.push(back); else forget(history, gone);
    showBar();
    world.reload();
  }
  const first = createFirstHouse(world, { build: erect });
  const house = createHouse(world, { save, add: (kind, parentId) => catalog.ask(kind, parentId), resize: (id) => resize(id) });

  // --- new things ----------------------------------------------------------------------------------------------
  const catalog = createCatalog(world, { onPick: (spec, material) => place(spec, material), found: createFound(world, { build: erect }) });

  /** Takes a new thing in the hand. like: {it, room}, the thing beside which it shall stand, else it comes in front of me. */
  function place(spec, material, like) {
    if (!enter()) return;
    if (sizer.building) sizer.close();
    finish();
    select(null);
    const { player } = world;
    const room = like?.room || (above() ? roomBelow() : plan.rooms[player.roomId]);
    if (!room) { world.toast("Eşya yerleştirmek için bir odaya girin."); return; }
    const quarter = Math.round((above() ? player.top.yaw : player.yaw) / (Math.PI / 2)) * 90;
    const it = {
      id: "yeni", kind: like?.it.kind || spec.node_type || "decor", name: spec.label, model_id: spec.model_id, material: material || spec.default_material, surface: spec.surface,
      supports_tabletop: !!spec.supports_tabletop, support_id: null, x: 0, y: 0, z: 0, rot_y: like?.it.rot_y ?? turned(quarter), width: spec.width, depth: spec.depth, height: spec.height,
    };
    const space = spaceOf(room);
    const ahead = like ? { x: like.it.x, z: like.it.z } : above() ? { x: player.top.x - room.x, z: player.top.z - room.z }
      : { x: player.position.x - Math.sin(player.yaw) * 2.6 - room.x, z: player.position.z - Math.cos(player.yaw) * 2.6 - room.z };
    const eye = { x: player.position.x - room.x, y: 1.6, z: player.position.z - room.z };
    const wall = like || above() ? { ...wallNear(space, ahead), y: like ? like.it.y : eye.y }
      : wallInSight(space, eye, { x: -Math.sin(player.yaw), y: 0, z: -Math.cos(player.yaw) });
    const others = inside(room);
    const start = like && it.surface === "floor" ? nextTo({ ...it, ...ahead }, space, others) : freePlace(it, space, others, ahead, wall);
    if (!start && it.surface === "tabletop" && !others.some(t => t.supports_tabletop)) { world.toast("Bu eşya bir masanın üstüne konur; odada masa yok."); return; }
    hold({ it: start || (it.surface === "wall" ? hang(it, wall.wall, wall.along, wall.y, space) : intoRoom({ ...it, ...ahead }, space)), room, spec, grip: null });
    rests = mouse && { ...mouse };
    lookTo = above() ? null : outOfPicture(held);
  }
  /** Takes one more thing like the chosen one in the hand. */
  function more() {
    finish();
    const like = thing(chosen);
    const spec = catalog.data?.items.find(s => s.model_id === like?.it.model_id);
    if (spec) place(spec, like.it.material, like);
  }
  /** Lets the server put suitable furniture where a room {room_id}, or a whole building {building_id}, is empty. */
  async function furnish(where) {
    finish();
    select(null);
    try {
      const { items } = await change(async () => {
        const answer = await world.api(`${API}furnish`, where);
        if (answer.items.length || answer.moved.length) history.push(unfurnish(answer, where));
        await world.reload();
        return answer;
      });
      if (items.length) world.toast(`${items.length} eşya yerleştirildi. Düzenleme sırasında geri alabilirsiniz.`, "ok", 6000);
      else world.toast("Burada yeni eşyaya yer yok.");
    } catch (error) {
      world.toast(readable(error.message), "error", 6000);
    }
    showBar();
  }
  const offer = createBareOffer(world, { furnish, busy: () => active || above() || world.news.shown });

  /** Yaw toward a thing if I do not see it (a phone shows only a narrow part of the room), else null. */
  function outOfPicture({ it, room }) {
    const { position, yaw } = world.player;
    const to = yawTo(room.x + it.x - position.x, room.z + it.z - position.z);
    const half = Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect);
    return Math.cos(to - yaw) < Math.cos(half * 0.6) ? to : null;
  }
  function roomBelow() {
    const { top } = world.player;
    const rooms = plan.buildings.flatMap(b => b.rooms).filter(r => r.floorIndex === world.topview.floor);
    const far = (r) => Math.hypot(Math.max(r.minX - top.x, 0, top.x - r.maxX), Math.max(r.minZ - top.z, 0, top.z - r.maxZ));
    return rooms.sort((a, b) => far(a) - far(b))[0];
  }

  // --- size of a building --------------------------------------------------------------------------------------
  const sizer = createResizer(world, {
    onChange: () => showBar(),
    save: async (building, before, after, moves) => {
      const aside = { text: "Taşıma geri alındı.", steps: [] };     // brings the furniture back that has made room
      await change(async () => {
        try {
          for (const { room, it, to } of moves) {
            await request(moveTo(to, room.id));
            aside.steps.unshift(...moveBack(it, room.id).steps);
          }
          await request(pullWalls(building.id, before, after));
        } catch (error) {
          await takeBack(aside, request, history).catch(() => history.push(aside));
          await world.reload();
          throw error;
        }
        history.push({ text: "Bina eski boyutuna döndü.", steps: [pullWalls(building.id, after, before), ...aside.steps] });
        await world.reload();
      });
    },
  });
  function resize(id) {
    if (!enter()) return;
    finish();
    select(null);
    const { player } = world;
    const at = above() ? { x: player.top.x, z: player.top.z } : player.position;
    const far = (b) => Math.hypot(Math.max(b.minX - at.x, 0, at.x - b.maxX), Math.max(b.minZ - at.z, 0, at.z - b.maxZ));
    const building = plan.buildings.find(b => b.id === id) || [...plan.buildings].sort((a, b) => far(a) - far(b))[0];
    if (building) sizer.open(building);
  }

  // --- somebody has built --------------------------------------------------------------------------------------
  /** The walls have moved. What is in the hand stays there if its rooms are as wide as before, else it goes back. */
  function renew() {
    spaces.clear();
    hover = press = null;
    hint.hide();
    const stays = (room) => !room || (room.width === plan.rooms[room.id]?.width && room.depth === plan.rooms[room.id].depth);
    pending.forEach((h) => { if (!stays(h.room)) h.after = null; });
    showPending();
    if (held && !(stays(held.room) && stays(held.fromRoom) && (held.spec || thing(held.from.id)))) cancel();
    for (const h of [...(held ? [held] : []), ...pending]) {
      h.room = plan.rooms[h.room.id] || h.room;
      h.fromRoom = h.fromRoom && (plan.rooms[h.fromRoom.id] || h.fromRoom);
      if (!h.from || !thing(h.from.id)) continue;
      dropCopy(h);                         // the picture from which it was cut goes
      makeCopy(h);
      showOriginal(partsOf(h), false);
    }
    if (held) judge();
    if (chosen && !thing(chosen)) chosen = asking = null;
    if (sizer.building) sizer.renew(plan.buildings.find(b => b.id === sizer.building.id));
    showBar();
  }
  offs.push(bus.on("plan", renew));

  // --- the bar -------------------------------------------------------------------------------------------------
  const bar = el("div", { class: "w3-furnish", id: "twin3d-edit-bar", role: "toolbar", "aria-label": "Düzenleme", hidden: true });
  hud.slots["bottom-center"].append(bar);
  const buttons = el("div", { class: "w3-furnish-row" });
  const action = (id, sign, text, run, { key, kind = "", off } = {}) => el("button", {
    type: "button", class: `w3-btn ${kind}`, id, title: key ? `${text} (${key})` : text, "aria-label": text, disabled: off, onclick: (e) => { e.currentTarget.blur(); run(); },
  }, sign ? glyph(sign) : null, el("span", {}, text));
  const line = (title, text, kind = "") => el("p", { class: `w3-furnish-line ${kind}` }, title ? el("strong", {}, title) : null, text ? el("span", {}, text) : null);

  /** What looks the same as before stays in its place: a finger may be on a button while the rest changes. */
  function fill(box, nodes) {
    nodes.forEach((node, i) => {
      const old = box.children[i];
      if (!old) box.append(node); else if (!old.isEqualNode(node)) old.replaceWith(node);
    });
    while (box.children.length > nodes.length) box.lastElementChild.remove();
  }
  /** The buttons work on what is chosen or in the hand when they are pressed, not when they were made. */
  function showBar() {
    bar.hidden = !active;
    if (!active) return;
    barRoom = here()?.id;
    const mouseHere = finePointer();
    let top;
    let row;
    if (asking) {
      top = line("", asking.text());
      if (!top.isEqualNode(bar.firstChild)) buttons.replaceChildren();     // who has pressed "yes" has read another question
      row = [action("btn-edit-no", "", "Vazgeç", () => { asking = null; showBar(); }), action("btn-edit-yes", asking.sign, asking.yes, () => asking.run(), { kind: asking.kind })];
    } else if (inHand()) {
      const pulled = held.drag !== null;
      const how = locked() ? "R ya da tekerlekle döndürün, tıklayıp bırakın" : !mouseHere ? (pulled ? "" : "Yerini parmağınızla ayarlayın")
        : pulled ? "R ya da tekerlekle döndürün, Esc ile vazgeçin" : "Yerini seçip tıklayın";
      top = line(nameOf(held.it), held.reason || how, held.reason ? "w3-problem" : "");
      row = locked() || (pulled && mouseHere) ? [] : [
        held.it.surface === "wall" ? null : action("btn-edit-turn", "rotate", "Döndür", () => turn(90), { key: "R" }),
        action("btn-edit-cancel", "", "Vazgeç", cancel, { key: "Esc" }),
        action("btn-edit-drop", "check", "Bırak", drop, { key: "Enter", kind: "w3-primary", off: !!held.reason }),
      ];
    } else if (sizer.building) {
      top = line(sizer.name, sizer.problem || (sizer.busy ? "Kaydediliyor" : `${sizer.size}, ${sizer.moving ? `${sizer.moving} eşya kenara çekilecek` : "köşelerinden çekin"}`), sizer.problem ? "w3-problem" : "");
      row = [history.length ? action("btn-edit-undo", "undo", "Geri al", undo, { key: "Ctrl Z" }) : null, action("btn-edit-size-done", "check", "Tamam", () => { sizer.close(); showBar(); }, { kind: "w3-primary" })];
    } else if (chosen && thing(chosen)) {
      const { it } = thing(chosen);
      top = line(nameOf(it), "");
      if (catalog.data) {
        const spec = catalog.data.items.find(s => s.model_id === it.model_id);
        const swatches = el("div", { class: "w3-swatches", role: "radiogroup", "aria-label": "Renk ve malzeme" });
        if (spec) { fillSwatches(swatches, spec, catalog.data.materials, it.material, dress); top.append(swatches); }
      }
      row = [
        it.surface === "wall" ? null : action("btn-edit-turn", "rotate", "Döndür", () => turn(90), { key: "R" }),
        action("btn-edit-more", "plus", "Bir tane daha", more, { key: "C" }),
        action("btn-edit-remove", "trash", "Kaldır", remove, { key: "Delete" }),
        action("btn-edit-ok", "check", "Tamam", () => select(null), { kind: "w3-primary" }),
      ];
    } else {
      top = line("", mouseHere ? (locked() ? "Eşyaya bakıp tıklayın ve taşıyın" : "Eşyayı çekerek taşıyın, tıklayarak seçin") : "Eşyaya dokunun, sonra çekerek taşıyın");
      row = [
        action("btn-catalog-3d", "plus", "Ekle", () => catalog.open(), { key: "B" }),
        here() && isBare(inside(here())) ? action("btn-furnish-3d", "sofa", "Odayı döşe", () => furnish({ room_id: here().id })) : null,
        action("btn-house-3d", "building", "Bina", () => house.panel.open()),
        history.length ? action("btn-edit-undo", "undo", "Geri al", undo, { key: "Ctrl Z" }) : null,
        action("btn-edit-done", "check", "Bitti", leave, { key: "X", kind: "w3-primary" }),
      ];
    }
    row = row.filter(Boolean);
    fill(buttons, row);
    fill(bar, row.length ? [top, buttons] : [top]);
  }
  function showCursor() {
    container.classList.toggle("w3-grab", active && !!hover && !held);
    container.classList.toggle("w3-grabbing", active && inHand());
  }

  // --- pointer: a pull on a thing moves it, a click selects it; everywhere else the camera listens ---------------
  const mine = (e) => active && e.target === dom && !sizer.busy;
  const swallow = (e) => { e.preventDefault(); e.stopPropagation(); };
  function onDown(e) {
    if (!mine(e)) return;
    mouse = e.pointerType === "mouse" ? { x: e.clientX, y: e.clientY } : null;
    lookTo = null;
    if (byKeys()) drop();
    if (e.button === 2 && held) { swallow(e); cancel(); return; }
    if (e.button !== 0) return;
    if (locked()) {
      swallow(e);
      if (held) { drop(); return; }
      const t = pick(null);
      if (t) lift(t);
      return;
    }
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, thing: null, far: false };
    if (sizer.building) return;
    if (held) {
      // On a touch screen a finger on the thing takes it along; elsewhere it turns the camera.
      if (e.pointerType === "mouse" || held.drag !== null) return;
      const { it, room } = held;
      const { minX, maxX, minZ, maxZ } = itemBox(it, 0.12);
      const foot = room.y + it.y - (it.surface === "wall" ? it.height / 2 : 0);
      const box = new THREE.Box3(new THREE.Vector3(room.x + minX, foot - 0.12, room.z + minZ), new THREE.Vector3(room.x + maxX, foot + it.height + 0.12, room.z + maxZ));
      const point = pointAt(press).intersectBox(box, new THREE.Vector3());
      if (!point) return;
      swallow(e);
      held.grip = gripOf({ it, room, point });
      held.drag = e.pointerId;
      return;
    }
    const t = pick(press);
    if (!t || (e.pointerType !== "mouse" && t.it.id !== chosen)) return;
    swallow(e);
    press.thing = t;
    try { dom.setPointerCapture(e.pointerId); } catch (_) { /* synthetic event */ }
  }
  function onMove(e) {
    if (!active) return;
    if (e.pointerType === "mouse") mouse = { x: e.clientX, y: e.clientY };
    if (rests && Math.hypot(e.clientX - rests.x, e.clientY - rests.y) > 2 * STILL) rests = null;
    if (!press || press.id !== e.pointerId) return;
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > STILL) press.far = true;
    if (press.thing && press.far && !held) lift(press.thing, { drag: e.pointerId });
    if (held && held.drag === e.pointerId) {
      swallow(e);
      mouse = { x: e.clientX, y: e.clientY };
    } else if (press.thing) swallow(e);
  }
  function onUp(e) {
    if (!active || !press || press.id !== e.pointerId) return;
    const p = press;
    press = null;
    if (held && held.drag === e.pointerId) {
      swallow(e);
      if (e.pointerType !== "mouse") mouse = null;
      if (held.spec || e.type === "pointercancel") {
        held.drag = null;        // a new thing stays in the hand until it is put down for good
        if (e.type === "pointercancel" && held.from) cancel();
        else showBar();
      } else if (held.reason) {
        world.toast(held.reason, "error");
        const { id } = held.from;
        cancel();
        select(id);
      } else drop();
      return;
    }
    if (e.type !== "pointerup" || p.far || e.target !== dom) return;
    if (p.thing) { swallow(e); select(p.thing.it.id); return; }
    if (held) {
      if (e.pointerType === "mouse") { drop(); return; }
      const next = aimed(pointAt(p));     // a tap on the floor brings it there
      if (next) put(next.it, next.room);
      return;
    }
    if (sizer.building) {
      const ray = pointAt(p);
      const t = -ray.origin.y / ray.direction.y;
      const b = t > 0 && buildingAt(plan, ray.origin.x + ray.direction.x * t, ray.origin.z + ray.direction.z * t, 0.5);
      if (b && !b.closed && b !== sizer.building) sizer.open(b);
      return;
    }
    const t = e.pointerType === "mouse" ? null : pick(p);
    select(t?.it.id || null);
  }
  let spin = 0;                  // px; a trackpad sends many small steps for one of a mouse wheel
  function onWheel(e) {
    if (!mine(e) || !inHand() || held.it.surface === "wall") return;
    swallow(e);
    const by = e.deltaMode ? e.deltaY * 33 : e.deltaY;
    spin = spin * by > 0 ? spin + by : by;
    if (Math.abs(spin) < 50) return;
    spin = 0;
    turnHeld(by > 0 ? 15 : -15);
  }
  const onMenu = (e) => { if (active && e.target === dom) e.preventDefault(); };
  const listeners = [["pointerdown", onDown], ["pointermove", onMove], ["pointerup", onUp], ["pointercancel", onUp], ["wheel", onWheel, { passive: false }], ["contextmenu", onMenu]];
  listeners.forEach(([type, run, more]) => container.addEventListener(type, run, { capture: true, ...more }));
  const onUndoKey = (e) => {
    if (!active || keyOf(e) !== "KeyZ" || !(e.ctrlKey || e.metaKey) || e.shiftKey || isTyping(e.target)) return;
    e.preventDefault();
    undo();
  };
  window.addEventListener("keydown", onUndoKey);
  const onLock = () => {
    if (held && !locked()) rests = mouse && { ...mouse };   // where the pointer is again is known when it moves
    showBar();
  };
  document.addEventListener("pointerlockchange", onLock);

  // --- on and off ----------------------------------------------------------------------------------------------
  function enter() {
    if (active) return true;
    if (world.remote) {
      world.toast("Başka bir şehirdesiniz; yalnızca kendi şehrinizi düzenleyebilirsiniz.");
      return false;
    }
    if (first.focus()) return false;      // nothing stands here yet
    active = true;
    offer.hide();
    if (world.player.seat) world.player.stand();
    const bind = (code, run, options) => keys.push(input.bind(code, run, options));
    bind("Escape", () => {
      if ((inHand() && cancel()) || hud.closeTop()) return;
      if (asking) { asking = null; showBar(); } else if (sizer.building) { sizer.close(); showBar(); } else if (chosen) select(null); else leave();
    });
    bind("KeyE", () => { const t = pick(mouse); if (t) select(t.it.id); }, { when: () => !inHand() && !sizer.building, label: "Eşya seç" });
    bind("KeyR", (e) => turn(e.shiftKey ? 15 : 90), { when: () => !!(held || chosen) });
    bind("KeyC", more, { when: () => !!chosen && !inHand() });
    bind("Delete", remove, { when: () => !!chosen && !inHand() });
    bind("Backspace", remove, { when: () => !!chosen && !inHand() });
    bind("Enter", drop, { when: () => !!held });
    [["ArrowLeft", -1, 0], ["ArrowRight", 1, 0], ["ArrowUp", 0, 1], ["ArrowDown", 0, -1]].forEach(([code, x, y]) => bind(code, () => step(x, y), { when: () => !!chosen && !inHand(), repeat: true }));
    button.setPressed(true);
    catalog.load().then(() => { if (chosen) showBar(); }, () => {});   // the panel tells what went wrong
    showBar();
    return true;
  }
  function leave() {
    if (!active) return;
    finish();
    sizer.close();
    catalog.panel.close();
    house.panel.close();
    active = false;
    chosen = asking = hover = press = null;
    keys.forEach(off => off());
    keys = [];
    footprint.hide();
    hint.hide();
    showBar();
    showCursor();
    button.setPressed(false);
  }
  const toggle = () => (active ? leave() : enter());
  const button = hud.button({ id: "btn-edit-3d", icon: "sofa", title: "Düzenle", key: "X", onClick: toggle });
  offs.push(
    input.bind("KeyX", toggle, { label: "Şehri düzenle" }),
    input.bind("KeyB", () => { if (enter()) catalog.toggle(); }, { label: "Eşya ya da yapı ekle" }),
    // In another camera the hand is somewhere else.
    bus.on("cam", () => { if (held) held.grip = null; hover = null; hint.hide(); if (sizer.building && !above()) { sizer.close(); showBar(); } }),
  );

  return {
    get active() { return active; },
    /** The thing in the hand: {it, room, reason} */
    get held() { return held; },
    get chosen() { return chosen; },
    catalog, enter, leave, toggle, place, furnish, resize, cancel, undo, drop, select,
    update(dt, now) {
      catalog.update(dt, now);
      pending.forEach(h => show(h));
      if (!active) return;
      sizer.update();
      if (lookTo !== null) {
        const { player } = world;
        player.yaw = turnTo(player.yaw, lookTo, 6, dt);
        if (!held || Math.cos(player.yaw - lookTo) > 0.9998) lookTo = null;
      }
      if (held) {
        // A new thing on a touch screen waits where it is until a finger takes it.
        if (held.drag !== "keys" && !rests && (mouse || locked())) follow();
        if (underIt(held) !== held.under) judge();                 // somebody has come or gone
        show(held, 1 - Math.exp(-24 * dt));
        footprint.show(held.it, held.view, held.bad ? "bad" : "ok", camera.position.distanceTo(held.view.position));
        measures.update();
        return;
      }
      if (now < nextHover) return;
      nextHover = now + 70;
      if (here()?.id !== barRoom) showBar();
      showChosen();
      const t = (mouse || locked()) && !press && !sizer.building && !hud.root.querySelector(":scope .w3-btn:hover") ? pick(mouse) : null;
      hover = t && t.it.id !== chosen ? t : null;
      const item = hover && world.items.byId.get(t.it.id);
      if (item) hint.show(item, item.group, "calm", camera.position.distanceTo(t.point));
      else hint.hide();
      showCursor();
    },
    dispose() {
      leave();
      offs.forEach(off => off());
      listeners.forEach(([type, run]) => container.removeEventListener(type, run, { capture: true }));
      window.removeEventListener("keydown", onUndoKey);
      document.removeEventListener("pointerlockchange", onLock);
      container.classList.remove("w3-grab", "w3-grabbing");
      catalog.dispose();
      house.dispose();
      first.dispose();
      offer.dispose();
      sizer.dispose();
      footprint.dispose();
      hint.dispose();
      measures.dispose();
      bar.remove();
      button.remove();
    },
  };
}
