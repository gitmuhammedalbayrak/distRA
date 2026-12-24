// Where everything outdoors stands: the shape of the land, streets, paths, beds, trees, lamps, benches. Pure
// geometry worked out from the plan (no three.js), with all variety taken from the position itself: every client
// and every quality tier gets the same town, and a new building moves only what stands in its way. Only the grid of
// the land is finer or coarser.
import { OUTER_T } from "../layout.js";

export const WATER_Y = -0.35;
export const BED_Y = -1.05;
export const LAND = 96;     // the land goes on this far beyond the bounds of the plan
const BANK = 4.7;           // distance from the middle of the river where the land is level again
const STREET = 5;           // cobbles between the kerbs of a side street

export const clamp01 = (v) => Math.min(1, Math.max(0, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };

/** 0..1 from two whole numbers, always the same. */
export function hash(x, y, salt = 0) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(salt + 7, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** Smooth noise 0..1 with one bump per unit. */
export function noise(x, y, salt = 0) {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = (x - i) * (x - i) * (3 - 2 * (x - i));
  const v = (y - j) * (y - j) * (3 - 2 * (y - j));
  return lerp(lerp(hash(i, j, salt), hash(i + 1, j, salt), u), lerp(hash(i, j + 1, salt), hash(i + 1, j + 1, salt), u), v);
}

export const rect = (minX, maxX, minZ, maxZ) => ({ minX, maxX, minZ, maxZ });
const grown = (r, p) => rect(r.minX - p, r.maxX + p, r.minZ - p, r.maxZ + p);
const inside = (r, x, z, p = 0) => x > r.minX - p && x < r.maxX + p && z > r.minZ - p && z < r.maxZ + p;
export const distance = (r, x, z) => Math.hypot(Math.max(r.minX - x, 0, x - r.maxX), Math.max(r.minZ - z, 0, z - r.maxZ));
/** Distance to the edge of a rectangle, negative inside. */
export const edgeDistance = (r, x, z) => distance(r, x, z) || -Math.min(x - r.minX, r.maxX - x, z - r.minZ, r.maxZ - z);

/**
 * Sizes of the tree models at scale 1: crown radius, height, trunk radius. leaves[h]: how far from the trunk the outermost
 * leaf below a height of h metres is; the last number is the one for all above.
 */
export const TREES = {
  cinar: { r: 5.2, h: 10.9, trunk: 0.42, leaves: [0, 0, 0, 4.1, 5.3, 6.2, 6.5] },
  cam: { r: 4.9, h: 10.4, trunk: 0.27, leaves: [0, 0, 0, 0, 0, 0, 4, 5.7, 6.1, 6.5] },
  zeytin: { r: 3.0, h: 4.9, trunk: 0.27, leaves: [0, 1.5, 2.9, 3.4, 3.45] },
  erguvan: { r: 2.9, h: 5.3, trunk: 0.2, leaves: [0, 0, 3.1, 3.2, 3.5] },
  servi: { r: 0.95, h: 10.2, trunk: 0.2, leaves: [0, 1.05, 1.2, 1.35] },
};
export const WIDEST = 1.06;    // a tree may be that much wider than its scale (trees.js widthOf)

function streetRows(plan) {
  const rows = new Map([[0, { index: 0, landName: "", minX: 0, maxX: 0, front: plan.frontZ + OUTER_T, back: plan.frontZ - 9, list: [] }]]);
  for (const b of plan.houses) {
    if (!rows.has(b.landIndex)) rows.set(b.landIndex, { index: b.landIndex, minX: 0, maxX: 0, front: -Infinity, back: Infinity, list: [] });
    const r = rows.get(b.landIndex);
    r.landName ||= b.landName;
    r.minX = Math.min(r.minX, b.minX);
    r.maxX = Math.max(r.maxX, (b.stairs || b).maxX);
    r.front = Math.max(r.front, b.maxZ + OUTER_T);
    r.back = Math.min(r.back, b.minZ - OUTER_T);
    r.list.push(b);
  }
  return [...rows.values()].sort((a, b) => a.index - b.index);
}

/** Lines of a grid: `step` apart inside [a, b], growing steps outside until the ends. */
function lines(from, a, b, to, step) {
  const out = [];
  const n = Math.max(1, Math.round((b - a) / step));
  for (let i = 0; i <= n; i += 1) out.push(a + ((b - a) * i) / n);
  for (let more = step * 1.25, v = b; v < to; more *= 1.22) { v = Math.min(to, v + Math.min(more, 13)); out.push(v); }
  for (let more = step * 1.25, v = a; v > from; more *= 1.22) { v = Math.max(from, v - Math.min(more, 13)); out.unshift(v); }
  return out;
}

/**
 * The land as the grid of points that ground.js draws. Everything that stands on it asks the same grid, so nothing
 * hovers or sinks in where the grid is coarse. shape(x, z): the exact height.
 * Points are counted along x first; those of one column have the same x.
 */
function landGrid({ bounds, river }, riverZ, shape, step) {
  const xs = lines(bounds.minX - LAND, bounds.minX, bounds.maxX, bounds.maxX + LAND, step);
  const bank = 5.6;
  const near = Math.max(0.36, step * 0.16);
  const rows = [
    ...lines(bounds.minZ - LAND, bounds.minZ, river.z - bank, river.z - bank, step).slice(0, -1),
    ...lines(river.z - bank, river.z - bank, river.z + bank, river.z + bank, near),
    ...lines(river.z + bank, river.z + bank, bounds.maxZ, bounds.maxZ + LAND, step).slice(1),
  ];
  const n = xs.length;
  const zs = new Float32Array(n * rows.length);
  const ys = new Float32Array(n * rows.length);
  rows.forEach((row, j) => xs.forEach((x, i) => {
    // Rows follow the bends of the river (up to 37 m), so its banks stay smooth. Fading out faster, they would overtake each other.
    zs[j * n + i] = row + (riverZ(x) - river.z) * (1 - smooth(12, 100, Math.abs(row - river.z)));
    ys[j * n + i] = shape(x, zs[j * n + i]);
  }));

  /** Height of the drawn triangle at a place. Each cell of the grid is divided from its first row to the next column. */
  function heightAt(x, z) {
    let i = 0;
    for (let end = n - 1; end - i > 1;) { const mid = (i + end) >> 1; if (xs[mid] <= x) i = mid; else end = mid; }
    const t = clamp01((x - xs[i]) / (xs[i + 1] - xs[i]));
    let j = 0;
    for (let end = rows.length - 1; end - j > 1;) { const mid = (j + end) >> 1; if (lerp(zs[mid * n + i], zs[mid * n + i + 1], t) <= z) j = mid; else end = mid; }
    const [a, c] = [j * n + i, (j + 1) * n + i];
    const middle = lerp(zs[c], zs[a + 1], t);
    const p = z < middle ? a : c;
    const edge = lerp(zs[p], zs[p + 1], t);
    return lerp(lerp(ys[p], ys[p + 1], t), lerp(ys[c], ys[a + 1], t), clamp01((z - edge) / (middle - edge || 1)));
  }
  return { xs, zs, ys, rows: rows.length, shape, heightAt };
}

/** step: distance between the points of the land's grid in metres. */
export function createSite(plan, step = 3) {
  const { river, bridge, road, spawn, bounds } = plan;
  const rows = streetRows(plan);
  const footprints = plan.houses.map(b => ({ ...rect(b.minX - OUTER_T, (b.stairs || b).maxX + OUTER_T, b.minZ - OUTER_T, b.maxZ + OUTER_T), top: b.height }));

  // ---- paving ----
  const half = road.width / 2;
  const paved = { cobble: [], slab: [], plaza: null };
  const kerbs = [];         // {x0, z0, x1, z1, side, flat}: stones with a gutter on the street side (+1: greater x or z)
  const gravel = [];        // {r, soft}: rectangles of gravel with a soft edge
  const beds = [];          // planted strips below the windows
  const doors = [];         // free ground in front of the doors
  const F0 = rows[0].front;
  const plaza = rect(-17, 17, F0 + 3 + STREET, F0 + 3 + STREET + 11.8);
  paved.plaza = plaza;

  /** Kerb along a street edge, with gaps [from, to]. Flat ones only divide two pavings. */
  const kerb = (axis, at, from, to, side, gaps = [], flat = false) => {
    let a = from;
    for (const [g0, g1] of [...gaps, [to, to]]) {
      if (g0 - a > 0.3) kerbs.push(axis === "x" ? { x0: a, z0: at, x1: g0, z1: at, side, flat } : { x0: at, z0: a, x1: at, z1: g0, side, flat });
      a = Math.max(a, g1);
    }
  };

  for (const r of rows) {
    r.x0 = Math.min(r.minX - 6, r.index ? -10 : -21);
    r.x1 = Math.max(r.maxX + 6, r.index ? 10 : 21);
    r.street = rect(r.x0, r.x1, r.front + 3, r.front + 3 + STREET);
    paved.cobble.push(r.street);
    for (const [a, b] of [[r.x0 + 1.5, -half - 0.16], [half + 0.16, r.x1 - 1.5]]) paved.slab.push(rect(a, b, r.front + 1.3, r.front + 3 - 0.16));
    const through = r !== rows[rows.length - 1] || r.front + 1 > road.minZ;
    kerb("x", r.street.minZ - 0.08, r.x0, r.x1, 1, through ? [[-half, half]] : []);
    if (r.index) kerb("x", r.street.maxZ + 0.08, r.x0, r.x1, -1, [[-half, half]]);
    else kerb("x", r.street.maxZ + 0.08, r.x0, r.x1, -1, [[plaza.minX, plaza.maxX]]);
    for (const x of [r.x0 - 0.08, r.x1 + 0.08]) kerb("z", x, r.street.minZ, r.street.maxZ, 1, [], true);
    for (const b of r.list) {
      const w = b.door.width / 2 + 0.35;
      paved.slab.push(rect(b.door.x - w, b.door.x + w, b.step.maxZ, r.front + 1.3));
      doors.push(rect(b.door.x - w - 0.4, b.door.x + w + 0.4, b.door.z, r.front + 3));
      for (const [a, c] of [[b.minX + 0.2, b.door.x - w - 0.25], [b.door.x + w + 0.25, b.maxX - 0.2]]) {
        if (c - a > 1) beds.push({ ...rect(a, c, b.maxZ + OUTER_T + 0.12, r.front + 1.18), style: b.style });
      }
    }
  }
  kerb("x", plaza.minZ - 0.08, plaza.minX, plaza.maxX, -1, [], true);
  kerb("x", plaza.maxZ + 0.08, plaza.minX, plaza.maxX, -1);
  kerb("z", plaza.minX - 0.08, plaza.minZ, plaza.maxZ, 1);
  kerb("z", plaza.maxX + 0.08, plaza.minZ, plaza.maxZ, -1);

  // Main street between the rows, interrupted by the bridge.
  const crossings = rows.map(r => [r.street.minZ - 0.16, r.street.maxZ + 0.16]).sort((a, b) => a[0] - b[0]);
  const bridgeZ = [bridge.z - bridge.length / 2, bridge.z + bridge.length / 2];
  const top = rows[0].street.minZ;
  for (const [a, b] of [[road.minZ, bridgeZ[0]], [bridgeZ[1], top]]) {
    paved.cobble.push(rect(-half, half, a, b));
    for (const side of [-1, 1]) kerb("z", side * (half + 0.08), a, b, -side, crossings.filter(c => c[1] > a && c[0] < b));
  }
  kerb("x", road.minZ - 0.08, -half, half, 1, [], true);

  // ---- gravel paths: along the river, and the country road on both sides of the town ----
  const far = 400;
  gravel.push({ ...rect(bounds.minX - 6, bounds.maxX + 6, river.z + 5.5, river.z + 7.1), soft: 0.35 });
  if (rows.length > 1) gravel.push({ ...rect(bounds.minX - 6, bounds.maxX + 6, river.z - 7.1, river.z - 5.5), soft: 0.35 });
  const lane = (rows[0].street.minZ + rows[0].street.maxZ) / 2;
  // tracks: worn by wheels, with grass between the two ruts.
  gravel.push({ ...rect(-far, rows[0].x0, lane - 1.7, lane + 1.7), soft: 0.6, tracks: "z" }, { ...rect(rows[0].x1, far, lane - 1.7, lane + 1.7), soft: 0.6, tracks: "z" });
  const last = rows[rows.length - 1];
  gravel.push({ ...rect(-1.5, 1.5, last.back - 16, road.minZ), soft: 0.5, tracks: "x" });
  // The streets beyond the river run out into trodden ground instead of stopping in the grass.
  for (const { x0, x1, street } of rows.slice(1)) {
    for (const [a, b] of [[x0 - 3.6, x0], [x1, x1 + 3.6]]) gravel.push({ ...rect(a, b, street.minZ + 1.4, street.maxZ + 0.7), soft: 0.9 });
  }
  footprints.forEach(f => gravel.push({ ...grown(f, 0.42), soft: 0.18 }));

  // ---- shape of the land ----
  const level = [
    ...footprints.map(f => grown(f, 4)), ...rows.map(r => rect(r.x0 - 2, r.x1 + 2, r.front - 1, r.street.maxZ + 2)),
    grown(plaza, 3), rect(-half - 2.5, half + 2.5, road.minZ - 2, spawn.z + 6),
  ];
  const outer = rect(bounds.minX + 14, bounds.maxX - 14, bounds.minZ + 14, bounds.maxZ - 8);
  /** Middle of the river; outside the town it winds away between the hills, off the country road. */
  const riverZ = (x) => {
    const out = Math.max(bounds.minX + 4 - x, x - bounds.maxX + 4, 0);
    return river.z - 34 * smooth(0, 120, out) + Math.sin(x * 0.05) * 5 * smooth(20, 70, out);
  };
  const water = river.width / 2;
  function shape(x, z) {
    let near = Infinity;
    for (const r of level) {
      near = Math.min(near, distance(r, x, z));
      if (near === 0) break;
    }
    const out = distance(outer, x, z);
    let y = 0;
    if (near > 0) {
      y = smooth(0, 15, near) * (noise(x / 17, z / 17, 1) * 0.95 + noise(x / 6.5, z / 6.5, 2) * 0.22 - 0.28);
      if (out > 0) {
        const hills = 2 + 11 * noise(x / 62 + 3.3, z / 62, 3) + 3.5 * noise(x / 24, z / 24, 4);
        const valley = smooth(4, 44, Math.abs(z - lane)) * 0.8 + 0.2;  // the country road leaves through a dip
        y += hills * smooth(0, 78, out) * (Math.abs(x) > bounds.maxX - 14 || x < outer.minX ? valley : 1);
      }
    }
    // The river cuts through; its banks are uneven except beside the bridge.
    const wide = 1 + smooth(4, 40, out) * 0.3;
    const uneven = smooth(5, 10, Math.abs(x - bridge.x)) * (noise(x / 3.1, z > riverZ(x) ? 5 : 9, 5) - 0.5) * 1.1;
    const d = Math.abs(z - riverZ(x)) / wide - uneven;
    if (d < BANK + 10) {
      if (d < water) return lerp(BED_Y, WATER_Y, Math.max(0, d / water) ** 2.6);
      const bank = d < BANK ? lerp(WATER_Y, 0, smooth(water - 0.9, BANK, d) * 1.16 - 0.16) : 0;
      return lerp(bank, y, smooth(BANK - 0.6, BANK + 10, d));
    }
    return y;
  }
  const land = landGrid(plan, riverZ, shape, step);
  const { heightAt } = land;

  // ---- what stands on it ----
  const trees = [];
  const solidRects = [...paved.cobble, ...paved.slab, plaza, ...doors];
  const fountain = { x: 9.5, z: F0 + 10.6, r: 2.35 };
  const stop = plan.busStop;
  const signpost = { x: half + 0.75, z: bridgeZ[1] + 1.5 };
  // A rowing boat lies along the near bank, its bow 2.5 m away from the post that holds it (props.py: MOORED).
  const boat = { x: bridge.x + 8.6, y: WATER_Y, z: river.z + 2.05, turn: -Math.PI / 2 };
  const post = { x: boat.x - 1.8 - 1.19, z: boat.z + 2.2, turn: Math.atan2(-1.19, 2.2) };
  gravel.push({ ...rect(boat.x - 3.6, boat.x - 0.6, river.z + 3, river.z + 5.7), soft: 0.5 });
  const riverside = (x, z) => Math.abs(z - riverZ(x));

  /** Crowns reach over the roofs of low houses, but below the eaves no leaf comes through a wall. */
  const keepsOut = ({ leaves }, x, z, s) => footprints.every(f => distance(f, x, z) >= WIDEST * s * leaves[Math.min(leaves.length - 1, Math.ceil(f.top / s))]);

  function treeAt(kind, x, z, scale = 1, { onPlaza = false, sure = false } = {}) {
    const t = TREES[kind];
    let s = scale * (0.88 + 0.24 * hash(x * 10, z * 10, 11));
    const wall = Math.min(...footprints.map(f => distance(f, x, z)), 1e3);
    if (wall < 2.5) return false;
    s = Math.min(s, (wall + (kind === "servi" ? 0 : 0.7)) / t.r);
    while (s >= scale * 0.55 && !keepsOut(t, x, z, s)) s -= 0.03;
    if (s < scale * 0.55) return false;
    const trunk = t.trunk * s;
    if (!onPlaza && solidRects.some(r => inside(r, x, z, trunk + 0.75))) return false;
    if (riverside(x, z) < BANK - 0.5 || Math.hypot(x - spawn.x, z - spawn.z) < 4.5) return false;
    if (Math.hypot(x - stop.x, z - stop.z) < 4 || Math.hypot(x - fountain.x, z - fountain.z) < fountain.r + 1.2 + trunk) return false;
    if (gravel.some(g => inside(g, x, z, 0.3)) || Math.hypot(x - signpost.x, z - signpost.z) < 1.5) return false;
    for (const o of trees) {
      const min = sure ? 0.42 : 0.72;
      if (Math.hypot(o.x - x, o.z - z) < (o.r + t.r * s) * (o.kind === kind ? min : min * 0.9)) return false;
    }
    trees.push({ kind, x, z, y: heightAt(x, z) - 0.04, s, r: t.r * s, h: t.h * s, trunk, turn: hash(x * 10, z * 10, 12) * Math.PI * 2, tint: hash(x * 10, z * 10, 13) });
    return true;
  }

  // The old plane trees of the square, an avenue down to the river and beyond it, cypresses at the palaces.
  treeAt("cinar", 14.2, F0 - 0.9, 1.22, { sure: true });
  treeAt("cinar", -13.6, plaza.maxZ - 2.2, 1.08, { onPlaza: true, sure: true });
  treeAt("cinar", 7, plaza.maxZ - 1.9, 0.98, { onPlaza: true, sure: true });     // its shade lies where people arrive
  treeAt("erguvan", plaza.maxX - 1.9, plaza.maxZ - 1.9, 1, { onPlaza: true, sure: true });
  for (const side of [-1, 1]) {
    for (let z = top - 5.2; z > road.minZ + 1; z -= 6.9) treeAt("cinar", side * (half + 1.75), z, 0.74, { sure: true });
  }
  for (const b of plan.houses.filter(p => p.type === "saray")) {
    const f = rows.find(r => r.index === b.landIndex);
    for (const x of [b.minX - 3.1, (b.stairs || b).maxX + 3.2]) {
      for (let z = f.front - 0.4; z > b.minZ - 3; z -= 2.3) treeAt("servi", x, z, 0.98, { sure: true });
    }
    for (const side of [-1, 1]) for (const k of [2.4, 5.2, 8]) treeAt("servi", b.door.x + side * k, f.street.maxZ + 1.5, 0.72, { sure: true });
  }
  // Two judas trees where the avenue meets the bank, olives behind the first row, then the free ground by noise.
  for (const [x, z] of [[-7.6, river.z + 8.3], [8.8, river.z + 8.6], [7.9, river.z - 8.6], [-9.4, river.z - 8.4]]) treeAt("erguvan", x, z, 0.95);
  const CELL = 6.2;
  const spots = [];
  for (let i = Math.floor(bounds.minX / CELL); i <= bounds.maxX / CELL; i += 1) {
    for (let j = Math.floor(bounds.minZ / CELL); j <= bounds.maxZ / CELL; j += 1) {
      const x = (i + 0.15 + 0.7 * hash(i, j, 21)) * CELL;
      const z = (j + 0.15 + 0.7 * hash(i, j, 22)) * CELL;
      if (!inside(bounds, x, z, -1)) continue;
      const edge = Math.min(x - bounds.minX, bounds.maxX - x, z - bounds.minZ, bounds.maxZ - z);
      const wood = noise(x / 21, z / 21, 23);
      const chance = edge < 15 ? 0.45 + 0.4 * wood : Math.max(0, wood - 0.46) * 1.7;
      if (hash(i, j, 24) < chance) spots.push([x, z, noise(x / 30, z / 30, 25) + 0.22 * (hash(i, j, 26) - 0.5), hash(i, j, 27), edge]);
    }
  }
  for (const [x, z, type, pick, edge] of spots) {
    const kind = pick > 0.93 ? "erguvan" : type < 0.36 ? "cam" : type < 0.57 ? "zeytin" : type < 0.64 ? "servi" : "cinar";
    if (kind === "servi") for (const [dx, dz] of [[0, 0], [1.9, 0.7], [-0.8, 2.0]]) treeAt("servi", x + dx, z + dz, 0.8 + 0.3 * hash(x * 7 + dx, z * 7, 28), { sure: true });
    else treeAt(kind, x, z, edge < 15 ? 1.08 : 0.92);
  }

  // Woods on the hills around. Nobody walks among them, but the first ones stand close to the edge of the town: they are
  // trees like those in the streets. The ones behind are only ever seen from afar.
  const forest = [];
  const CLOSE = 25;         // metres beyond the edge
  const WOOD = 7.4;
  for (let i = Math.floor((bounds.minX - LAND) / WOOD); i * WOOD < bounds.maxX + LAND; i += 1) {
    for (let j = Math.floor((bounds.minZ - LAND) / WOOD); j * WOOD < bounds.maxZ + LAND; j += 1) {
      const x = (i + hash(i, j, 31)) * WOOD;
      const z = (j + hash(i, j, 32)) * WOOD;
      const out = distance(bounds, x, z);
      if (out < 3 || out > LAND - 4 || riverside(x, z) < 9 || (Math.abs(z - lane) < 4.5)) continue;
      const wood = noise(x / 26, z / 26, 33) + 0.25 * smooth(20, 80, out);
      if (hash(i, j, 34) > (wood - 0.36) * 2.1) continue;
      const type = noise(x / 40, z / 40, 35) + 0.3 * (hash(i, j, 36) - 0.5);
      const pick = hash(i, j, 40);
      const kind = pick > 0.8 ? "cinar" : pick > 0.7 ? "servi" : type < 0.4 ? "cam" : type < 0.5 ? "servi" : type < 0.62 ? "zeytin" : "cinar";
      const s = 0.62 + 0.72 * hash(i, j, 37);
      const { r, h, trunk } = TREES[kind];
      (out < CLOSE ? trees : forest).push({ kind, x, z, y: heightAt(x, z) - 0.15, s, r: r * s, h: h * s, trunk: trunk * s, turn: hash(i, j, 38) * 6.28, tint: hash(i, j, 39) });
    }
  }

  // ---- bushes, hedges, furniture ----
  const clear = (x, z, pad) => !solidRects.some(r => inside(r, x, z, pad)) && !gravel.some(g => inside(g, x, z, pad * 0.6))
    && footprints.every(f => distance(f, x, z) > pad) && riverside(x, z) > BANK - 0.3 && !trees.some(t => Math.hypot(t.x - x, t.z - z) < t.trunk + pad);
  const hedges = [];        // one metre pieces {x, z, turn}
  const bushes = [];
  const flowers = [];       // {x, z, kind, s, up}: clumps in the beds
  for (const b of beds) {
    const formal = b.style === "saray" || b.style === "kutuphane";
    const n = Math.floor(b.maxX - b.minX);
    for (let i = 0; i < n; i += 1) {
      const x = b.minX + ((i + 0.5) * (b.maxX - b.minX)) / n;
      const z = b.minZ + 0.36;
      if (formal || Math.floor(i / 3) % 2 === 0) hedges.push({ x, z, turn: 0 });
      else bushes.push({ x, z: z + 0.08, s: 0.5 + 0.16 * hash(i, b.minX, 41), turn: hash(i, b.minX, 42) * 6.28 });
    }
    for (let x = b.minX + 0.2; x < b.maxX - 0.1; x += 0.3) {
      const kind = formal ? "mor" : ["papatya", "mor", "gelincik"][Math.floor(noise(x / 1.7, b.minZ, 43) * 2.99)];
      flowers.push({ kind, x: x + 0.1 * hash(x * 100, 1, 44), z: b.minZ + 0.84 + 0.14 * hash(x * 100, 2, 45), s: 0.85 + 0.4 * hash(x * 100, 3, 46) });
    }
  }
  // Hedge around the back of the square, open in the middle.
  for (let x = plaza.minX + 0.9; x < plaza.maxX - 0.4; x += 1) if (Math.abs(x) > 2.6) hedges.push({ x, z: plaza.maxZ + 0.75, turn: 0 });
  for (const side of [plaza.minX - 0.75, plaza.maxX + 0.75]) for (let z = plaza.minZ + 1.4; z < plaza.maxZ + 0.6; z += 1) hedges.push({ x: side, z, turn: Math.PI / 2 });
  for (let i = Math.floor(bounds.minX / 5); i <= bounds.maxX / 5; i += 1) {
    for (let j = Math.floor(bounds.minZ / 5); j <= bounds.maxZ / 5; j += 1) {
      const x = (i + hash(i, j, 51)) * 5;
      const z = (j + hash(i, j, 52)) * 5;
      if (hash(i, j, 53) < 0.16 + 0.3 * noise(x / 12, z / 12, 54) && clear(x, z, 1.1) && riverside(x, z) > 7.6 && !level.some(r => r === level[level.length - 1] && inside(r, x, z))) {
        bushes.push({ x, z, s: 0.75 + 0.5 * hash(i, j, 55), turn: hash(i, j, 56) * 6.28 });
      }
    }
  }

  // Trees in the paving stand in stone rings with some flowers; people sit on the ones around the planes.
  const rings = trees.filter(t => inside(plaza, t.x, t.z)).map(({ x, z, kind }) => ({
    x, z, ...(kind === "cinar" ? { seat: true, r: 1.42, wide: 0.42, top: 0.44, earth: 0.33 } : { seat: false, r: 0.95, wide: 0.17, top: 0.13, earth: 0.05 }),
  }));
  rings.forEach(({ x, z, r, wide, earth }, i) => {
    const n = Math.round((r - wide) * 11);
    for (let k = 0; k < n; k += 1) {
      const a = ((k + 0.5 * hash(k, i, 47)) / n) * 2 * Math.PI;
      const from = (r - wide) * (0.74 + 0.12 * hash(k, i, 48));
      flowers.push({ kind: Math.floor(k / 2) % 2 ? "mor" : "papatya", x: x + from * Math.sin(a), z: z + from * Math.cos(a), s: 0.7 + 0.3 * hash(k, i, 49), up: earth });
    }
  });

  const lamps = [];
  const lampAt = (x, z, square = false) => { if (footprints.every(f => distance(f, x, z) > 0.5) && trees.every(t => Math.hypot(t.x - x, t.z - z) > 1.1)) lamps.push({ x, z, square }); };
  for (let z = top - 1.7, k = 0; z > road.minZ + 1; z -= 6.9, k += 1) {
    if (Math.abs(z - bridge.z) > bridge.length / 2 + 0.6 && !crossings.some(c => z > c[0] && z < c[1])) lampAt((k % 2 ? 1 : -1) * (half + 0.55), z);
  }
  for (const r of rows) for (let x = r.x0 + 5; x < r.x1 - 2; x += 13) if (!doors.some(d => inside(d, x, r.front + 2.7, 0.3)) && Math.abs(x) > 6) lampAt(x, r.front + 2.7);
  for (const x of [plaza.minX + 0.7, plaza.maxX - 0.7]) for (const z of [plaza.minZ + 0.7, plaza.maxZ - 0.7]) lampAt(x, z, true);

  // Benches look along +z at turn 0.
  const benches = [
    { x: fountain.x, z: fountain.z + 4.3, turn: Math.PI }, { x: fountain.x + 4.6, z: fountain.z, turn: -Math.PI / 2 },
    { x: -9.6, z: plaza.maxZ - 0.75, turn: Math.PI }, { x: -4.6, z: plaza.maxZ - 0.75, turn: Math.PI },
  ];
  const bins = [{ x: fountain.x + 2.3, z: fountain.z + 4.4 }, { x: stop.x + 2.6, z: stop.z + 0.2 }];
  for (const side of rows.length > 1 ? [1, -1] : [1]) {
    const z = river.z + side * 7.75;
    for (let along = 14; along < Math.max(-bounds.minX, bounds.maxX) - 20; along += 12.2) {
      for (const x of [-along, along]) {
        if (x > bounds.minX + 20 && x < bounds.maxX - 20 && trees.every(t => Math.hypot(t.x - x, t.z - z) > 1.6)) benches.push({ x, z, turn: side > 0 ? Math.PI : 0 });
      }
    }
  }
  bushes.splice(0, bushes.length, ...bushes.filter(b => benches.every(s => Math.hypot(s.x - b.x, s.z - b.z) > 1.7) && lamps.every(l => Math.hypot(l.x - b.x, l.z - b.z) > 0.9)));
  const planters = [[-4.3, plaza.minZ + 0.9], [4.3, plaza.minZ + 0.9], [-4.3, plaza.maxZ - 0.8], [4.3, plaza.maxZ - 0.8]].map(([x, z]) => ({ x, z }))
    .filter(p => benches.every(s => Math.hypot(s.x - p.x, s.z - p.z) > 1.3));

  // Each planter holds a small box bush with flowers around it; `up` is the height above the ground.
  for (const p of planters) {
    bushes.push({ x: p.x, z: p.z, s: 0.52, turn: p.x, up: 0.5 });
    for (let k = 0; k < 9; k += 1) {
      const a = (k / 9) * 2 * Math.PI;
      flowers.push({ kind: k % 3 ? "gelincik" : "papatya", x: p.x + 0.27 * Math.cos(a), z: p.z + 0.27 * Math.sin(a), s: 0.75, up: 0.5 });
    }
  }

  // Stones and reeds along the water.
  const rocks = [];
  const reeds = [];
  for (let x = bounds.minX - 10; x < bounds.maxX + 10; x += 1.1) {
    for (const side of [-1, 1]) {
      const i = Math.round(x * 10);
      if (Math.abs(x - bridge.x) < bridge.width / 2 + 0.5 || (side > 0 && Math.abs(x - boat.x + 0.6) < 3)) continue;
      const wild = noise(x / 6, side * 3, 61);
      if (hash(i, side, 62) < 0.42) {
        const d = 2.5 + 1.5 * hash(i, side, 63);
        const z = riverZ(x) + side * d;
        rocks.push({ x, z, y: heightAt(x, z), s: 0.16 + 0.5 * hash(i, side, 64) ** 2.2, turn: hash(i, side, 65) * 6.28, kind: Math.floor(hash(i, side, 66) * 4) });
      }
      if (wild > 0.52 && hash(i, side, 67) < 0.85) {
        for (let k = 0; k < 3; k += 1) {
          const rx = x + hash(i, side * 5 + k, 68);
          const z = riverZ(rx) + side * (2.55 + 0.75 * hash(i, side * 7 + k, 69));
          reeds.push({ x: rx, z, y: heightAt(rx, z) - 0.05, s: 0.62 + 0.4 * hash(i, side * 9 + k, 70) * wild * 1.3, turn: hash(i, side * 11 + k, 71) * 6.28 });
        }
      }
    }
  }

  return {
    rows, footprints, paved, plaza, kerbs, gravel, beds, doors, level, lane, bridgeZ, half,
    riverZ, land, heightAt, trees, forest, rings, bushes, hedges, flowers, lamps, benches, bins, planters, rocks, reeds, fountain, signpost, stop, boat, post,
  };
}

/** Boxes that people cannot walk through. */
export function siteColliders(site) {
  const boxes = [];
  const add = (x, z, hx, hz, h, y = 0) => boxes.push({ minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz, yMin: y - 0.3, yMax: y + h });
  for (const t of site.trees) {
    const half = t.kind === "servi" ? t.r * 0.45 : t.trunk * 0.95;     // a cypress is a wall of leaves from the ground up
    add(t.x, t.z, half, half, 3, t.y);
  }
  site.lamps.forEach(l => add(l.x, l.z, 0.13, 0.13, 3.4, site.heightAt(l.x, l.z)));
  site.benches.forEach(b => {
    const side = Math.abs(Math.sin(b.turn)) > 0.5;
    add(b.x, b.z, side ? 0.32 : 0.86, side ? 0.86 : 0.32, 0.85, site.heightAt(b.x, b.z));
  });
  site.bins.forEach(b => add(b.x, b.z, 0.22, 0.22, 0.95));
  site.planters.forEach(p => add(p.x, p.z, 0.42, 0.42, 0.9));
  site.hedges.forEach(h => add(h.x, h.z, h.turn ? 0.28 : 0.5, h.turn ? 0.5 : 0.28, 0.9));
  add(site.signpost.x, site.signpost.z, 0.09, 0.09, 2.8);
  add(site.post.x, site.post.z, 0.08, 0.08, 0.7);
  add(site.boat.x, site.boat.z, 1.75, 0.62, 0.8, site.boat.y);
  // For round things a few boxes come close enough.
  const round = ({ x, z, r }, h) => [[1, 0.42], [0.92, 0.72], [0.72, 0.92], [0.42, 1]].forEach(([a, b]) => add(x, z, r * a * 0.98, r * b * 0.98, h));
  round(site.fountain, 0.8);
  site.rings.filter(r => r.seat).forEach(r => round(r, r.top));
  // Bus shelter: back wall, a glass side, the poster case and the bench; the sign on its own post.
  const s = site.stop;
  add(s.x, s.z + 0.62, 1.95, 0.06, 2.5);
  add(s.x - 1.92, s.z, 0.06, 0.6, 2.5);
  add(s.x + 1.9, s.z + 0.02, 0.07, 0.62, 2.5);
  add(s.x - 0.35, s.z + 0.36, 1.05, 0.2, 0.75);
  add(s.x + 2.75, s.z - 0.72, 0.06, 0.06, 2.8);
  return boxes;
}
