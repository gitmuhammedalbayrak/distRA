// Where furniture may stand. The rules are those of spatial_layout.py, worked out here too so that the picture can
// answer at once; the server has the last word. Pure geometry in room coordinates: metres from the middle of the
// room, y from its floor. Items have the form in which the server sends them.
import { pretty } from "./hud.js";
import { INNER_T, itemBox } from "./layout.js";

const MARGIN = 0.22;             // free space between furniture and walls
const TOUCH = 0.02;              // so much may overlap
const CLEAR = 0.003;             // so much more stays free where walls move, because the server rounds what it adds up
const DESK_GAP = 0.3;            // between desks that the server has put side by side
const AISLE = 0.7;               // way past them
const AT_WALL = 0.6;             // what is nearer to a wall goes with it
const LOWEST = 0.4;              // middle of a picture above the floor
const HIGHEST = 3.25;
const PASSAGE = 0.7;             // depth of the free space at the door to the street or to the stairs
// A door between two rooms goes where nothing is in its way (doors.py of the server). With all of its place kept free, and a
// little more because numbers are rounded, it never has to move.
const DOORWAY = 0.805 - INNER_T / 2;
const FRAME = 0.105;             // between a door and what hangs beside it
const MODEL_NAMES = {
  "gorev-panosu": "Görev panosu", "tablo-manzara": "Tablo", "tablo-teknoloji": "Tablo", "tablo-arma": "Arma", "lamba-masa": "Masa lambası",
  "koltuk-tekli": "Koltuk", "koltuk-ikili": "Kanepe", "koltuk-kose": "Köşe koltuk", "yatak-tek": "Yatak", "yatak-cift": "Yatak", raf: "Raf",
  "raf-genis": "Kitaplık", "sandalye-ofis": "Ofis sandalyesi", "sandalye-ahsap": "Sandalye", lamba: "Lambader", bitki: "Saksı bitkisi", kahve: "Kahve köşesi",
};

const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));
const mm = (v) => Math.round(v * 1000) / 1000;
/** On the grid of 10 cm. */
export const onGrid = (v) => Math.round(v * 10) / 10;
export const turned = (degrees) => ((Math.round(degrees) % 360) + 360) % 360;
export const overlap = (a, b) => a.minX < b.maxX - TOUCH && a.maxX > b.minX + TOUCH && a.minZ < b.maxZ - TOUCH && a.maxZ > b.minZ + TOUCH;

/** What people call a thing: desks and cabinets have names of their own, the rest and the first desk of a room are called by their kind. */
export function nameOf(it) {
  if (it.kind === "masa") return pretty(/^main$/i.test(it.name) ? it.model_id || "masa-calisma-kucuk" : it.name);
  return MODEL_NAMES[it.model_id] || pretty(it.name || it.model_id);
}

/** Half the size of a turned thing along x and z. */
export function half(it) {
  const b = itemBox({ ...it, x: 0, z: 0 });
  return { x: b.maxX, z: b.maxZ };
}

/** Everything that stands, lies or hangs in a room. */
export const thingsIn = (room) => ["masas", "dolaps", "evraks", "decor"].flatMap(k => room.data[k] || []);

/**
 * The room as the functions below want it: size and the four walls seen from its middle. A wall is
 * {axis: "x"|"z" along which it runs, sign: on which side, face: distance of its surface from the middle, half: half its
 * length, rot: turn of a picture on it, inner: is the next room behind it?, gaps: [{type: "door"|"arch"|"window", from, to}]}.
 */
export function roomSpace(building, room) {
  const walls = building.walls.filter(w => w.floorIndex === room.floorIndex && w.rooms.includes(room.id)).map((w) => {
    const along = w.axis === "x";
    const off = w.at - (along ? room.z : room.x);
    const middle = along ? room.x : room.z;
    const length = (along ? room.width : room.depth) / 2;
    return {
      axis: w.axis, sign: Math.sign(off), face: Math.abs(off) - w.thickness / 2, half: length, rot: along ? (off < 0 ? 0 : 180) : (off < 0 ? 90 : 270), inner: w.kind === "inner",
      gaps: w.openings.map(o => ({ type: o.type, from: o.at - o.width / 2 - middle, to: o.at + o.width / 2 - middle })).filter(g => g.to > -length && g.from < length),
    };
  });
  return { width: room.width, depth: room.depth, height: room.height, walls };
}

/** Nearest place between the walls for a thing on the floor. */
export function intoRoom(it, space) {
  const h = half(it);
  const fit = (v, size, r) => mm(clamp(v, -size / 2 + MARGIN + r, size / 2 - MARGIN - r));
  return { ...it, x: fit(it.x, space.width, h.x), z: fit(it.z, space.depth, h.z) };
}

/** A thing that overlaps its neighbours only a little slides out of them, so nobody has to aim to put two side by side. */
export function slideOut(it, others, space, most = 0.35) {
  const boxes = others.map(o => itemBox(o));
  let at = it;
  for (let round = 0; round < 4; round += 1) {
    const a = itemBox(at);
    const b = boxes.find(box => overlap(a, box));
    if (!b) return at;
    const ways = [[b.minX - a.maxX, 0], [b.maxX - a.minX, 0], [0, b.minZ - a.maxZ], [0, b.maxZ - a.minZ]]
      .sort((p, q) => Math.abs(p[0] + p[1]) - Math.abs(q[0] + q[1]));
    // The nearest side that is not behind the wall.
    const way = ways.map(([dx, dz]) => ({ dx, dz, to: intoRoom({ ...at, x: at.x + dx, z: at.z + dz }, space) }))
      .find(w => Math.abs(w.dx + w.dz) <= most && Math.hypot(w.to.x - at.x - w.dx, w.to.z - at.z - w.dz) < 0.002);
    if (!way) return it;
    at = way.to;
  }
  return boxes.some(box => overlap(itemBox(at), box)) ? it : at;
}

/** Hangs a picture on a wall; along: metres from the middle of the wall, y: height of the middle of the picture. */
export function hang(it, wall, along, y, space) {
  const a = mm(clamp(along, -wall.half + it.width / 2 + 0.05, wall.half - it.width / 2 - 0.05));
  const b = mm(wall.sign * (wall.face - it.depth / 2 - 0.005));
  const h = mm(clamp(y, Math.max(LOWEST, it.height / 2 + 0.2), Math.min(HIGHEST, space.height - it.height / 2 - 0.1)));
  return { ...it, x: wall.axis === "x" ? a : b, z: wall.axis === "x" ? b : a, y: h, rot_y: wall.rot, support_id: null };
}

/** Does the wall have a piece without door and window that is as wide as this? */
function hasRoom(wall, width) {
  let from = -wall.half;
  for (const g of [...wall.gaps].sort((a, b) => a.from - b.from)) {
    if (g.from - from >= width) return true;
    from = Math.max(from, g.to);
  }
  return wall.half - from >= width;
}

/** A picture that has no place where one points at moves along the wall to the nearest free piece. */
export function slideAlong(it, wall, space, others, most = 1.2) {
  const along = wall.axis === "x" ? it.x : it.z;
  for (let step = 0; step <= most * 10; step += 1) {
    for (const side of step ? [1, -1] : [1]) {
      const at = hang(it, wall, along + side * step * 0.1, it.y, space);
      if (!problem(at, space, others)) return at;
    }
  }
  return it;
}

/** The wall that somebody at o who looks along d sees, and the point on it: {wall, along, y}. */
export function wallInSight(space, o, d) {
  let best = null;
  for (const wall of space.walls) {
    const [at, dir, side, run] = wall.axis === "x" ? [o.z, d.z, o.x, d.x] : [o.x, d.x, o.z, d.z];
    if (dir * wall.sign <= 1e-4) continue;
    const t = (wall.sign * wall.face - at) / dir;
    if (t > 0 && (!best || t < best.t)) best = { t, wall, along: side + run * t, y: o.y + d.y * t };
  }
  return best;
}

/** The wall nearest to a point on the floor. */
export function wallNear(space, p) {
  const far = (w) => w.face - w.sign * (w.axis === "x" ? p.z : p.x);
  const wall = [...space.walls].sort((a, b) => far(a) - far(b))[0];
  return wall && { wall, along: wall.axis === "x" ? p.x : p.z };
}

/** Coordinates of a point on a table, seen from the middle of the table top. */
function fromTable(table, p) {
  const a = (table.rot_y * Math.PI) / 180;
  const dx = p.x - table.x;
  const dz = p.z - table.z;
  return { x: dx * Math.cos(a) - dz * Math.sin(a), z: dx * Math.sin(a) + dz * Math.cos(a) };
}
/** Point in the room for one on the table top. */
export function toRoom(table, p) {
  const a = (table.rot_y * Math.PI) / 180;
  return { x: mm(table.x + p.x * Math.cos(a) + p.z * Math.sin(a)), z: mm(table.z - p.x * Math.sin(a) + p.z * Math.cos(a)) };
}

/** Puts a thing on a table, inside the edges of the table top. */
export function onTable(it, table) {
  const h = half({ ...it, rot_y: it.rot_y - table.rot_y });
  const p = fromTable(table, it);
  const at = toRoom(table, { x: clamp(p.x, -table.width / 2 + h.x, table.width / 2 - h.x), z: clamp(p.z, -table.depth / 2 + h.z, table.depth / 2 - h.z) });
  return { ...it, ...at, y: table.height, support_id: table.id };
}

/** The table top that the ray from o along d meets first: {table, x, z}; `pad` metres beside it still count. */
export function tableInSight(tables, o, d, pad = 0.12) {
  let best = null;
  for (const table of tables) {
    const t = (table.height - o.y) / d.y;
    if (!(t > 0) || (best && t > best.t)) continue;
    const p = { x: o.x + d.x * t, z: o.z + d.z * t };
    const q = fromTable(table, p);
    if (Math.abs(q.x) <= table.width / 2 + pad && Math.abs(q.z) <= table.depth / 2 + pad) best = { t, table, ...p };
  }
  return best;
}

/** Why a thing cannot stay where it is, for people to read; null if it can. others: everything else in the room. */
export function problem(it, space, others) {
  const box = itemBox(it);
  const meets = (list) => list.find(o => o.id !== it.id && overlap(box, itemBox(o)));
  if (it.surface === "wall") {
    const wall = space.walls.find(w => w.rot === it.rot_y);
    const along = wall?.axis === "x" ? it.x : it.z;
    if (!wall || it.width > wall.half * 2) return "Duvara sığmıyor.";
    const beside = (g) => (g.type === "window" ? -TOUCH : FRAME);
    const behind = wall.gaps.filter(g => g.from - beside(g) < along + it.width / 2 && g.to + beside(g) > along - it.width / 2);
    if (behind.some(g => g.type !== "window")) return "Burada kapı var.";
    // Rooms with windows on all sides have no other place for a picture; there it may cover one.
    if (behind.length && space.walls.some(w => hasRoom(w, it.width))) return "Burada pencere var.";
    const other = meets(others.filter(o => o.surface === "wall" && Math.abs(o.y - it.y) < Math.max(o.height, it.height) * 0.7));
    return other ? `Burada ${nameOf(other).toLocaleLowerCase("tr")} asılı.` : null;
  }
  if (it.surface === "tabletop") {
    const table = others.find(o => o.id === it.support_id);
    if (!table) return "Bu, bir masanın üstüne konur.";
    if (!holds(table, it)) return "Belgeler bir çalışma masasının üstüne konur.";
    // As seen from the table: what has a place there keeps it however the table is turned.
    const onTop = (t) => itemBox({ ...t, ...fromTable(table, t), rot_y: t.rot_y - table.rot_y });
    const me = onTop(it);
    if (Math.max(-me.minX, me.maxX) > table.width / 2 + TOUCH || Math.max(-me.minZ, me.maxZ) > table.depth / 2 + TOUCH) return "Masaya sığmıyor.";
    const other = others.find(o => o.id !== it.id && o.surface === "tabletop" && o.support_id === it.support_id && overlap(me, onTop(o)));
    return other ? `Burada ${nameOf(other).toLocaleLowerCase("tr")} duruyor.` : null;
  }
  const w = space.width / 2 - MARGIN + 1e-4;
  const d = space.depth / 2 - MARGIN + 1e-4;
  if (box.minX < -w || box.maxX > w || box.minZ < -d || box.maxZ > d) return "Odaya sığmıyor.";
  const other = meets(others.filter(o => o.surface === "floor"));
  if (other) return `Burada ${nameOf(other).toLocaleLowerCase("tr")} duruyor.`;
  return space.walls.some(wall => wall.gaps.some(g => g.type !== "window" && overlap(box, doorway(wall, g)))) ? "Kapının önü açık kalmalı." : null;
}

/** Papers belong to the desk on which they lie, and tables that are only decoration are none. */
export const holds = (table, it) => table.supports_tabletop && table.surface === "floor" && (it.kind !== "evrak" || table.kind === "masa");

/** Free space that a doorway needs on the inside: between two rooms all of its width, else the middle 90 cm. */
function doorway(wall, gap) {
  const between = wall.inner && gap.type === "door";
  const middle = (gap.from + gap.to) / 2;
  const [a, c] = between ? [gap.from - 0.005, gap.to + 0.005] : [middle - 0.45, middle + 0.45];
  const deep = between ? DOORWAY : PASSAGE;
  const [near, far] = wall.sign > 0 ? [wall.face - deep, wall.face] : [-wall.face, -wall.face + deep];
  return wall.axis === "x" ? { minX: a, maxX: c, minZ: near, maxZ: far } : { minX: near, maxX: far, minZ: a, maxZ: c };
}

/** Free way from a thing on the floor to the next one or to the wall in the four directions: [{from, to, length}]. */
export function clearances(it, space, others) {
  const a = itemBox(it);
  const boxes = others.filter(o => o.id !== it.id && o.surface === "floor").map(o => itemBox(o));
  const face = (axis, sign) => space.walls.find(w => w.axis === axis && w.sign === sign)?.face ?? (axis === "x" ? space.depth : space.width) / 2;
  const inX = boxes.filter(b => b.minZ < a.maxZ - TOUCH && b.maxZ > a.minZ + TOUCH);
  const inZ = boxes.filter(b => b.minX < a.maxX - TOUCH && b.maxX > a.minX + TOUCH);
  const west = Math.max(-face("z", -1), ...inX.filter(b => b.maxX <= a.minX + TOUCH).map(b => b.maxX));
  const east = Math.min(face("z", 1), ...inX.filter(b => b.minX >= a.maxX - TOUCH).map(b => b.minX));
  const north = Math.max(-face("x", -1), ...inZ.filter(b => b.maxZ <= a.minZ + TOUCH).map(b => b.maxZ));
  const south = Math.min(face("x", 1), ...inZ.filter(b => b.minZ >= a.maxZ - TOUCH).map(b => b.minZ));
  const line = (x0, z0, x1, z1) => ({ from: { x: x0, z: z0 }, to: { x: x1, z: z1 }, length: Math.max(0, Math.abs(x1 - x0) + Math.abs(z1 - z0)) });
  return [line(a.minX, it.z, west, it.z), line(a.maxX, it.z, east, it.z), line(it.x, a.minZ, it.x, north), line(it.x, a.maxZ, it.x, south)];
}

/**
 * First place without a problem for a new thing: around the point `near` on the floor, on the tables next to it, or
 * along `wall` = {wall, along, y}. Returns the thing at that place, or null.
 */
export function freePlace(it, space, others, near, wall) {
  const good = (at) => (problem(at, space, others) ? null : at);
  if (it.surface === "wall") {
    for (let i = 0; i < 80 && wall; i += 1) {
      const found = good(hang(it, wall.wall, wall.along + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.2, wall.y, space));
      if (found) return found;
    }
    return null;
  }
  if (it.surface === "tabletop") {
    const far = (t) => Math.hypot(t.x - near.x, t.z - near.z);
    for (const table of others.filter(o => holds(o, it)).sort((a, b) => far(a) - far(b))) {
      for (const z of [-0.3, 0, 0.3]) {
        for (const x of [0.38, -0.38, 0]) {
          const found = good(onTable({ ...it, ...toRoom(table, { x: x * table.width, z: z * table.depth }) }, table));
          if (found) return found;
        }
      }
    }
    return null;
  }
  for (let ring = 0; ring < 14; ring += 1) {
    const steps = Math.max(1, ring * 6);
    for (let i = 0; i < steps; i += 1) {
      const a = (i / steps) * Math.PI * 2;
      const found = good(intoRoom({ ...it, x: onGrid(near.x + Math.cos(a) * ring * 0.4), z: onGrid(near.z + Math.sin(a) * ring * 0.4) }, space));
      if (found) return found;
    }
  }
  return null;
}

/** Place for one more thing like `it`: in a row with it, else in the next row. People can pass between desks. Or null. */
export function nextTo(it, space, others) {
  const desk = it.kind === "masa";
  const across = it.width + (desk ? 0.9 : 0.1);
  const along = it.depth + (desk ? 1.5 : 0.9);
  for (const row of [0, 1, -1, 2, -2]) {
    for (const side of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
      const want = toRoom(it, { x: side * across, z: row * along });
      const at = intoRoom({ ...it, ...want }, space);
      if (Math.hypot(at.x - want.x, at.z - want.z) < 0.4 && !problem(at, space, others)) return at;
    }
  }
  return freePlace(it, space, others, it);
}

/** Corners of a building: which edges they move. */
export const CORNERS = { nw: [-1, -1], ne: [1, -1], se: [1, 1], sw: [-1, 1] };

/** Which part of the width of its floor each room has: [{room, from, share}] from left to right. The rooms keep it when a building gets another size. */
export function shares(building, floorIndex) {
  const rooms = building.rooms.filter(r => r.floorIndex === floorIndex);
  const all = rooms.reduce((sum, r) => sum + r.width, 0);
  let from = 0;
  return rooms.map((room) => {
    const share = room.width / all;
    from += share;
    return { room, from: from - share, share };
  });
}
/** The smallest of these parts in the whole building. */
export const narrowest = (building) => Math.min(1, ...building.floors.flatMap(f => shares(building, f.index).map(s => s.share)));

/**
 * Floor plan {min_x, max_x, min_z, max_z} after pulling a corner to (x, z); half metres, within the sizes that the server allows.
 * share: of the narrowest room, which stays 3.2 m wide.
 */
export function stretched(plan, corner, x, z, share = 1) {
  const [sx, sz] = CORNERS[corner];
  const step = (v) => Math.round(v * 2) / 2;
  const least = Math.max(6, Math.ceil((3.2 / share) * 2 - 1e-6) / 2);
  const out = { min_x: plan.min_x, max_x: plan.max_x, min_z: plan.min_z, max_z: plan.max_z };
  if (sx > 0) out.max_x = clamp(step(x), plan.min_x + least, plan.min_x + 40);
  else out.min_x = clamp(step(x), plan.max_x - 40, plan.max_x - least);
  if (sz > 0) out.max_z = clamp(step(z), plan.min_z + 5, plan.min_z + 32);
  else out.min_z = clamp(step(z), plan.max_z - 32, plan.max_z - 5);
  return out;
}

/** Where the server puts so many desks in a room, seen from its middle; w, d: half its size. The rule of _desk_spots() in spatial_layout.py. */
function deskSpots(count, w, d) {
  const free = 2 * (w - MARGIN);
  const step = 1.8 + DESK_GAP;
  let fitting = 1;
  while ((fitting + 1) * 1.8 + (fitting - 1) * DESK_GAP + AISLE <= free) fitting += 1;
  const rows = Math.max(1, Math.ceil(count / fitting));
  const row = Math.max(1, Math.ceil(count / rows));
  const first = rows > 1 ? -Math.max(0.3, d - 2.5) : -Math.min(1.4, Math.max(0.3, d - 1 - MARGIN));
  const pitch = rows > 1 ? Math.max(0, Math.min(2.3, (d - 1.8 - first) / (rows - 1))) : 0;
  return Array.from({ length: count }, (_, i) => {
    const nth = Math.floor(i / row);
    const many = Math.min(row, count - nth * row);
    const k = i % row;
    let x = (k - (many - 1) / 2) * step;
    // Nobody could pass at the ends of the row: both halves go to the walls, with the way between them.
    if (w - (many * 1.8 + (many - 1) * DESK_GAP) / 2 < AISLE) x = k < Math.ceil(many / 2) ? 0.9 - free / 2 + k * step : free / 2 - 0.9 - (many - 1 - k) * step;
    return { x: mm(x), z: mm(first + nth * pitch) };
  });
}

/**
 * The desks and cabinets in `loose` at the places that the server gives them between walls {minX, maxX, minZ, maxZ}: the rule
 * of _own_spot() in spatial_layout.py. The others stay where they are; whatever comes later in the list gives way.
 */
function laidOut(things, loose, walls) {
  const w = mm((walls.maxX - walls.minX) / 2);
  const d = mm((walls.maxZ - walls.minZ) / 2);
  const mid = { x: (walls.minX + walls.maxX) / 2, z: (walls.minZ + walls.maxZ) / 2 };
  const desks = things.filter(it => it.kind === "masa");
  const cabinets = things.filter(it => it.kind === "dolap");
  const spots = [
    ...deskSpots(desks.length, w, d),
    ...cabinets.map((it, i) => ({ x: desks.length ? 1.4 : (i - (cabinets.length - 1) / 2) * 1.6, z: it.depth / 2 + MARGIN + 0.1 - d })),
  ];
  const all = [...desks, ...cabinets];
  const done = [];
  all.forEach((it, i) => {
    if (!loose.includes(it)) { done.push(it); return; }
    const [x, z] = [w - MARGIN - it.width / 2, d - MARGIN - it.depth / 2];
    const put = (at) => ({ x: mm(clamp(at.x, -x, x)), z: mm(clamp(at.z, -z, z)) });
    const best = put(spots[i]);
    const near = [0, 0.9, -0.9, 1.8, -1.8].flatMap(dz => [0, 0.8, -0.8, 1.5, -1.5, 2.2, -2.2].map(dx => put({ x: best.x + dx, z: best.z + dz })))
      .map(at => ({ ...it, x: mid.x + at.x, z: mid.z + at.z }));
    done.push(near.find(at => !done.some(o => overlap(itemBox(at), itemBox(o)))) || near[0]);
  });
  return done.filter((_, i) => loose.includes(all[i]));
}

/** makeWay() for one room; then: its walls after that, seen from the middle that it has now. */
function clearRoom(room, space, then) {
  const now = { minX: -room.width / 2, maxX: room.width / 2, minZ: -room.depth / 2, maxZ: room.depth / 2 };
  const all = thingsIn(room);
  const things = all.filter(it => it.surface === "floor");
  /** How far a thing reaches into the space that stays free along these walls. */
  const into = (it, walls) => {
    const b = itemBox(it, MARGIN);
    return Math.max(walls.minX - b.minX, b.maxX - walls.maxX, walls.minZ - b.minZ, b.maxZ - walls.maxZ);
  };
  /** Does a wall come too close to it? What stands right at a wall that does not move may stay. */
  const inWall = (it) => into(it, then) > Math.max(into(it, now), -CLEAR) + 0.001;
  /** The place between the old and between the new walls that is nearest to v. */
  const inside = (it, v = it) => {
    const h = half(it);
    const gap = MARGIN + CLEAR;
    const x = clamp(v.x, Math.max(now.minX, then.minX) + gap + h.x, Math.min(now.maxX, then.maxX) - gap - h.x);
    const z = clamp(v.z, Math.max(now.minZ, then.minZ) + gap + h.z, Math.min(now.maxZ, then.maxZ) - gap - h.z);
    return { ...it, x: mm(x), z: mm(z) };
  };
  const far = (it) => { const at = inside(it); return Math.hypot(at.x - it.x, at.z - it.z); };

  // Desks and cabinets that nobody has placed: if a wall comes to one of them, the server finds new places for them. Those that
  // had to stay before stay again, unless a wall comes to one of these.
  const own = things.filter(it => it.kind !== "decor" && !it.explicit_placement && !all.some(t => t.support_id === it.id && t.explicit_placement));
  const loose = own.some(inWall) ? own.filter(it => !it.kept || own.some(o => o.kept && inWall(o))) : [];
  const desksIn = (list) => (loose.length ? laidOut(list, loose, then) : []);
  const meets = (it, desks) => desks.some(o => overlap(itemBox(it, CLEAR), itemBox(o)));

  // What hangs on a wall goes with it, but the wall beside it must not come past its middle.
  const passed = (v, end, lo, hi) => Math.abs(v) < end - AT_WALL && (v < lo || v > hi);
  const moves = all.filter(it => it.surface === "wall" && (passed(it.x, now.maxX, then.minX, then.maxX) || passed(it.z, now.maxZ, then.minZ, then.maxZ)))
    .map(it => ({ room, it, to: null }));
  const around = [{ x: 0, z: 0 }, ...[0.2, 0.4, 0.6, 0.8, 1, 1.3, 1.6].flatMap(r => [0, 1, 2, 3, 4, 5, 6, 7].map((k) => {
    const a = (k * Math.PI) / 4;
    return { x: Math.cos(a) * r, z: Math.sin(a) * r };
  }))];
  let others = things;
  for (;;) {
    const desks = desksIn(others);
    const [it] = others.filter(t => !own.includes(t) && !moves.some(m => m.it.id === t.id) && (inWall(t) || meets(t, desks))).sort((a, b) => far(a) - far(b));
    if (!it) return moves;
    const withIt = (at) => others.map(t => (t === it ? at : t));
    const good = (at) => {
      if (inWall(at) || problem(at, space, others)) return false;
      const next = desksIn(withIt(at));
      return [at, ...moves.map(m => m.to)].every(t => !t || !meets(t, next));
    };
    const best = inside(it);
    const to = around.map(o => inside(it, { x: best.x + o.x, z: best.z + o.z })).find(good) || null;
    if (to) others = withIt(to);
    moves.push({ room, it, to });
  }
}

/**
 * New places for furniture that would stand in a wall of the new floor plan, or where the server puts a desk then:
 * [{room, it, to}], in the order in which it can move; `to` is null where the room has no place left. The rooms of a floor
 * keep their shares of its width, so the inner walls move as well, while the furniture stays where it is.
 */
export function makeWay(building, plan) {
  const all = plan.max_x - plan.min_x;
  return building.floors.flatMap(floor => shares(building, floor.index).flatMap(({ room, from, share }) => {
    const x = building.x + plan.min_x + from * all - room.x;
    const z = building.z - room.z;
    return clearRoom(room, roomSpace(building, room), { minX: x, maxX: x + share * all, minZ: z + plan.min_z, maxZ: z + plan.max_z });
  }));
}

/** 2.5 -> "2,5 m" */
export const metres = (v, digits = 1) => `${v.toLocaleString("tr-TR", { minimumFractionDigits: digits, maximumFractionDigits: digits })} m`;
