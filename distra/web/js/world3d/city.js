// What the server's state says about the city: where I start in it, what has changed since the last look and how people
// keep their place when walls move. No drawing.
import { roomAt } from "./layout.js";
import { pretty } from "./names.js";
import { arrivalSpot } from "./player.js";

/** The city on screen: my own ("home") or a visited one. */
export const cityOf = (state) => (state.remote_visit?.active ? `${state.remote_visit.endpoint} ${state.viewer_actor}` : "home");

/** Tells one visit from the next; "" at home. It goes on while its city cannot be shown, and then a state shows home. */
const visitOf = ({ remote_visit: visit }) => (visit ? `${visit.endpoint} ${visit.arrived_at}` : "");

/** Have I travelled between two states? That a city cannot be shown for a while, or can be shown again, is no journey. */
export function travelled(was, is) {
  if (is.remote_visit?.active) return cityOf(is) !== cityOf(was);
  return visitOf(is) !== visitOf(was) && !!(is.remote_visit || was.remote_visit.active);
}

/**
 * Where I start: in the room in which the city already knows me, else where I left the view, else at the entrance.
 * before: {city, roomId, x, y, z, yaw} of the last time.
 */
export function startPlace(state, plan, before = null) {
  const rooms = Object.values(plan.rooms);
  const mine = rooms.find(r => (r.data.agents || []).some(a => a.actor === state.viewer_actor && a.actor_kind !== "agent"));
  const again = before?.city === cityOf(state) && (!before.roomId || plan.rooms[before.roomId]);
  if (again && (!mine || mine.id === before.roomId)) return before;
  const room = mine || (state.remote_visit?.active ? plan.rooms[state.remote_visit.remote_oda?.id] || rooms[0]
    : rooms.find(r => r.name === "giris") || plan.rooms[state.active_oda?.id]);
  return room ? arrivalSpot(plan, room) : plan.spawn;
}

const roomsOf = (building) => building.floors.flatMap(f => f.rooms);
const structure = (state) => JSON.stringify([state.terrain, (state.world_map || []).map(b =>
  [b.id, b.name, b.site, b.floorplan, b.venue, b.style, b.look, b.street_door, b.floors.map(f => [f.id, f.closed, f.rooms.map(r => [r.id, r.name, r.bounds, r.door])])])]);
const contents = (room) => JSON.stringify([room.masas, room.dolaps, room.decor, room.evraks, room.main_masa_id]);

/** Are all walls and floors where they were? Then only furniture can have changed. */
export const sameStructure = (a, b) => structure(a) === structure(b);
const openings = (plan) => JSON.stringify(plan.buildings.map(b => b.walls.map(w => [w.openings, w.blinds || []].map(list => list.map(o => [o.type, o.at, o.width])))));
/** Do two plans of the same houses have the same windows and doors? Tall furniture closes the window behind it. */
export const sameOpenings = (a, b) => openings(a) === openings(b);

/** Takes the new room data over into the plan and returns the data of those rooms whose furniture has changed. */
export function changedRooms(plan, state) {
  return state.world_map.flatMap(roomsOf).filter(data => {
    const room = plan.rooms[data.id];
    const same = contents(room.data) === contents(data);
    room.data = data;
    return !same;
  });
}

// --- news ------------------------------------------------------------------------------------------------------------
/** Everything with a name, by its id: houses, floors (called like their first room) and rooms. `look` tells houses apart from outside. */
function placesOf(worldMap) {
  const all = new Map();
  for (const b of worldMap || []) {
    const house = { buildingId: b.id, building: b.name, floors: b.floors.length };
    all.set(b.id, { kind: "bina", id: b.id, name: b.name, within: null, ...house, floor: 0, roomId: roomsOf(b)[0]?.id, look: b.look });
    b.floors.forEach((f, floor) => {
      const at = { ...house, floor };
      all.set(f.id, { kind: "kat", id: f.id, name: f.rooms[0]?.name || `Kat ${floor + 1}`, within: b.id, ...at, roomId: f.rooms[0]?.id });
      f.rooms.forEach(r => all.set(r.id, { kind: "oda", id: r.id, name: r.name, within: f.id, ...at, roomId: r.id, bounds: r.bounds }));
    });
  }
  return all;
}

/** Is a place that a state does not tell of there all the same, but closed to me? */
function behindDoor(state, { kind, within, look, bounds }) {
  if (kind === "bina") return (state.terrain?.closed || []).some(c => c.look === look);
  const floor = kind === "oda" && state.world_map.flatMap(b => b.floors).find(f => f.id === within);
  const near = (a, b) => Math.abs(a - b) < 0.02;
  return !!floor && (floor.closed || []).some(([from, to]) => near(from, bounds.center_x - bounds.width / 2) && near(to, bounds.center_x + bounds.width / 2));
}

/**
 * What is different between two states: [{change, kind: "bina" | "kat" | "oda", id, name, building, floor, roomId}].
 * change: "new" or "gone", "open" or "shut" if it is only now or no longer open to me, "name" (then `was` is the old one),
 * and "walls" if nothing but walls has moved. What is inside of such a place is not told apart from it.
 */
export function news(was, is) {
  const [before, after] = [was.world_map || [], is.world_map || []];
  const [old, now] = [placesOf(before), placesOf(after)];
  const missing = (places, others, state, [change, door]) => [...places.values()].filter(p => !others.has(p.id) && (!p.within || others.has(p.within)))
    .map(p => ({ change: behindDoor(state, p) ? door : change, ...p }));
  const list = [...missing(now, old, was, ["new", "open"]), ...missing(old, now, is, ["gone", "shut"])];
  for (const p of now.values()) if (p.kind !== "kat" && old.has(p.id) && old.get(p.id).name !== p.name) list.push({ change: "name", ...p, was: old.get(p.id).name });
  if (list.length) return list;
  const walls = (b) => JSON.stringify([b.floorplan, roomsOf(b).map(r => r.bounds)]);
  const moved = after.find(b => old.has(b.id) && walls(b) !== walls(before.find(a => a.id === b.id)));
  return moved ? [{ change: "walls", ...now.get(moved.id) }] : [];
}

const quote = (name) => `“${pretty(name)}”`;
const MOST = 3;                  // names in one sentence
function names(list) {
  const shown = list.slice(0, list.length > MOST ? MOST - 1 : MOST).map(p => quote(p.name));
  if (list.length > MOST) shown.push(`${list.length - MOST + 1} yer daha`);
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} ve ${shown[shown.length - 1]}` : shown[0];
}
const DOING = { new: "kuruluyor", gone: "kaldırılıyor", open: "açılıyor", shut: "kapanıyor", name: "yeni adını alıyor", walls: "yeni boyutunu alıyor" };
/** The first kind of news in words: while the picture is made ready ... */
export const doing = ([first, ...more]) => (first ? `${names([first, ...more.filter(p => p.change === first.change)])} ${DOING[first.change]}` : "Şehir yenileniyor");
/** ... and afterwards; null if it speaks for itself. */
export function done(list) {
  const [first] = list;
  const all = list.filter(p => p.change === first?.change);
  if (first?.change === "new") return `${names(all)} kuruldu.`;
  if (first?.change === "gone") return `${names(all)} kaldırıldı.`;
  if (first?.change === "open") return `${names(all)} artık size açık.`;
  if (first?.change === "shut") return `${names(all)} artık size kapalı.`;
  if (first?.change === "name") return all.length > 1 ? `${all.length} yerin adı değişti.` : `${quote(first.was)} artık ${quote(first.name)}.`;
  return null;
}
/** Where a new room or floor is: "Merkez, Kat 2", or "Merkez" if there is only one floor. */
export const whereabouts = ({ kind, building, floor, floors }) => (kind === "bina" ? "" : `${pretty(building)}${floors > 1 ? `, Kat ${floor + 1}` : ""}`);

// --- people keep their place -----------------------------------------------------------------------------------------
/**
 * How far a room has moved with everything in it: (x, z) -> {x, y, z} in metres. If only one of its walls has moved, some
 * things went along and others did not; then the nearest one tells. An empty room keeps to the wall that has moved less.
 */
function shiftsOf(was, is) {
  const y = is.y - was.y;
  const walls = { x: [is.minX - was.minX, is.maxX - was.maxX], z: [is.minZ - was.minZ, is.maxZ - was.maxZ] };
  const less = ([a, b]) => (Math.abs(a) <= Math.abs(b) ? a : b);
  const likeWalls = (by, [a, b]) => by > Math.min(a, b) - 0.01 && by < Math.max(a, b) + 0.01;    // else somebody has moved it by hand
  const things = ({ data }) => [...(data.masas || []), ...(data.dolaps || []), ...(data.decor || [])].filter(it => it.surface !== "wall");
  const now = new Map(things(is).map(it => [it.id, it]));
  const marks = things(was).filter(it => now.has(it.id)).map((it) => {
    const at = now.get(it.id);
    const [x, z] = [was.x + it.x, was.z + it.z];
    return { x, z, by: { x: is.x + at.x - x, y, z: is.z + at.z - z } };
  }).filter(({ by }) => likeWalls(by.x, walls.x) && likeWalls(by.z, walls.z));
  const still = { x: less(walls.x), y, z: less(walls.z) };
  return (x, z) => {
    let best = null;
    for (const mark of marks) {
      const far = Math.hypot(mark.x - x, mark.z - z);
      if (!best || far < best.far) best = { far, by: mark.by };
    }
    return best ? best.by : still;
  };
}

/**
 * How people keep their place beside the same things when a plan ({buildings, rooms}) takes the place of another one:
 * (point, roomId) -> the point where one stands now, or null if that room is gone. Outdoors nothing moves. Without a
 * roomId it is the room at that point.
 */
export function mover(before, after) {
  const shifts = new Map();
  const houseOf = (plan, room) => plan.buildings.find(b => b.id === room.buildingId);
  function shift(roomId, x, z) {
    if (!shifts.has(roomId)) shifts.set(roomId, shiftsOf(before.rooms[roomId], after.rooms[roomId]));
    return shifts.get(roomId)(x, z);
  }
  return ({ x, y, z }, roomId = roomAt(before, x, y, z)?.id) => {
    const was = before.rooms[roomId];
    const is = after.rooms[roomId];
    if (!was) return { x, y, z };
    if (!is) return null;
    let by = shift(roomId, x, z);
    const [old, now] = [houseOf(before, was), houseOf(after, is)];
    if (old.stairs && x > old.maxX) {                 // the stairs belong to the last room but stand behind the end of the house
      if (!now.stairs) return null;
      by = { x: now.stairs.minX - old.stairs.minX, y: by.y, z: now.stairs.maxZ - old.stairs.maxZ };
    }
    return { x: x + by.x, y: y + by.y, z: z + by.z };
  };
}
