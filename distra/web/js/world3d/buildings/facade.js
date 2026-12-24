// The shell that all buildings share: outer walls with their openings, plinth, corners and mouldings, the shadow core
// inside the walls and the dark caps for the cut view. What a style adds to it lives in houses.js, cafe.js and stone.js.
import { OUTER_T } from "../layout.js";
import { frameOf, wallFrame } from "./mesher.js";
import { curve, moveBy, outlineOf, overOpening, RISE } from "./shapes.js";

/** Frame of horizontal parts (cornices, plinths, roofs) at height y: a = x, b = -z, c = up. */
export const planFrame = (y) => frameOf([0, y, 0], [1, 0, 0], [0, 0, -1]);
/** Rectangle on a plan frame, counterclockwise from above: left front, right front, right back, left back. */
export const ringOf = ({ x0, x1, z0, z1 }, grow = 0) => [[x0 - grow, -z1 - grow], [x1 + grow, -z1 - grow], [x1 + grow, -z0 + grow], [x0 - grow, -z0 + grow]];

const EDGE = 0.02;  // holes in the wall are larger than the opening by this much; casings and pilasters cover their edge

/** What is left of stretches [from, to] without the gaps. */
export function without(parts, gaps) {
  let left = parts;
  for (const [g0, g1] of gaps) left = left.flatMap(([p, q]) => [[p, Math.min(q, g0)], [Math.max(p, g1), q]]).filter(([p, q]) => q - p > 0.01);
  return left;
}

/** No light and no view goes through it: shutters stand before a cupboard, the door is locked, or the window is a false one. */
const closed = (o) => o.blind || o.fake || o.locked;
/** Highest point of an opening in face coordinates. */
export const topOf = (o) => o.b + o.height + RISE[o.head](o.width);
const holeOf = (o, grow) => moveBy(outlineOf(o.width + grow * 2, o.height + grow, o.head, { steps: 14, foot: -grow }), o.a, o.b);

/**
 * The outer faces: frame `f` (a from the left corner, b from the street, c outwards), their openings in these
 * coordinates, the stretches of wall that are free (`parts`) and concave corners (`nooks`), where less light gets to.
 * `plain` openings, on upper storeys and at the back, are never seen from close by and get simpler shapes.
 */
export function sidesOf(d) {
  const { outer: r, tower: s, top } = d;
  const side = (name, axis, facing, at, from, to, height, { tower = false, gap = null } = {}) => {
    const f = wallFrame(axis, facing, at, from, to);
    const openings = d.walls.filter(w => (w.kind === "stair") === tower && w.kind !== "inner" && w.axis === axis && w.outward === facing)
      .flatMap(w => w.openings.filter(o => !(gap && o.at > gap[0] && o.at < gap[1])).map(o => ({ ...o, a: f.along(o.at), b: w.y + o.sill, floor: w.floorIndex, plain: w.floorIndex > 0 || name === "back" })))
      .sort((p, q) => p.a - q.a);
    const nooks = gap ? gap.map(f.along) : [];
    const parts = gap ? without([[0, f.width]], [[f.along(gap[1]), f.along(gap[0])]]) : [[0, f.width]];
    return { name, f, width: f.width, height, openings, parts, nooks, tower };
  };
  const sides = [
    side("front", "x", 1, r.z1, r.x0, r.x1, top), side("back", "x", -1, r.z0, r.x0, r.x1, top),
    side("left", "z", -1, r.x0, r.z0, r.z1, top), side("right", "z", 1, r.x1, r.z0, r.z1, top, { gap: s && [s.z0, s.z1] }),
  ];
  if (s) {
    const front = side("front", "x", 1, s.z1, s.x0, s.x1, d.towerTop, { tower: true });
    const back = side("back", "x", -1, s.z0, s.x0, s.x1, d.towerTop, { tower: true });
    const right = side("right", "z", 1, s.x1, s.z0, s.z1, d.towerTop, { tower: true });
    front.nooks = [0];
    back.nooks = [back.width];
    // The stairs have windows to the right only; the two narrow sides get false ones, whose curtains are always drawn.
    for (const q of [front, back]) q.openings = right.openings.map(o => ({ ...o, a: q.width / 2, fake: true }));
    sides.push(front, back, right);
  }
  return sides;
}

/**
 * Part of a wall between two heights with everything that opens in it: openings inside become holes, those that
 * reach over the lower or upper edge become notches of the outline, and one that does both divides the sheet.
 */
export function wallSheet(m, f, skin, [a0, a1], b0, b1, openings) {
  const inside = openings.filter(o => o.a > a0 && o.a < a1 && o.b < b1 && topOf(o) > b0);
  const through = inside.find(o => o.b <= b0 && topOf(o) >= b1);
  if (through) {
    for (const part of without([[a0, a1]], [[through.a - through.width / 2, through.a + through.width / 2]])) wallSheet(m, f, skin, part, b0, b1, openings);
    return;
  }
  const low = inside.filter(o => o.b <= b0 + 1e-3);
  const high = inside.filter(o => topOf(o) >= b1 - 1e-3);
  const outline = [[a0, b0]];
  for (const o of low) {
    const line = o.niche ? o.niche.map(([a, b]) => [a, Math.max(b, b0)]) : moveBy(overOpening(o.width + 2 * EDGE, o.b + o.height + (o.over || 0) + EDGE - b0, o.head, { steps: 14 }), 0, b0);
    outline.push(...moveBy(line, o.a, 0).reverse());
  }
  outline.push([a1, b0], [a1, b1]);
  for (const o of [...high].reverse()) {
    const [l, r] = [o.a - o.width / 2, o.a + o.width / 2];
    outline.push([r, b1], [r, o.b], [l, o.b], [l, b1]);
  }
  outline.push([a0, b1]);
  m.face(f, skin, outline, inside.filter(o => !low.includes(o) && !high.includes(o)).map(o => holeOf(o, EDGE).reverse()));
}

const LAP = 0.02;        // so far the wall reaches down behind the upper edge of the plinth

/**
 * Walls, plinth and what belongs inside them. k.plan.plinth: {height, out}; openings with `foot` take that much of the plinth to
 * both sides of their middle; a door with a `niche` (its outline) has a wider hole in the outer face.
 */
export function shell(k) {
  const { m, d, sides, skins, plan: { plinth } } = k;
  for (const side of sides) {
    const { f, openings } = side;
    const [h, c] = [plinth.height, plinth.out];
    for (const [p, q] of without(side.parts, openings.filter(o => o.foot).map(o => [o.a - o.foot, o.a + o.foot]))) {
      const [l, r] = [p === 0 ? -c : p, q === side.width ? q + c : q];
      if (skins.base.bucket === "paint") paintedStones(k, f, l, r, h, c); else m.poly(f, skins.base, [[l, 0, c], [r, 0, c], [r, h, c], [l, h, c]]);
      m.poly(f, skins.base, [[l, h, c], [r, h, c], [q, h + c * 0.6, 0], [p, h + c * 0.6, 0]]);
      if (p > 0) m.poly(f, skins.base, [[p, 0, 0], [p, 0, c], [p, h, c], [p, h + c * 0.6, 0]]);
      if (q < side.width) m.poly(f, skins.base, [[q, 0, c], [q, 0, 0], [q, h + c * 0.6, 0], [q, h, c]]);
    }
    for (const part of side.parts) wallSheet(m, f, side.boarded ? skins.siding : skins.wall, part, h - LAP, side.height, openings);
    capsOf(k, side);
    if (k.core) coreOf(k, side);
  }
  if (k.core) slabs(k);
  closedCaps(k);
  if (d.tower) {  // the side of the tower that looks over the roof of the house
    const f = wallFrame("z", -1, d.tower.x0, d.tower.z0, d.tower.z1);
    wallSheet(m, f, sides[0].boarded ? skins.siding : skins.wall, [0, f.width], d.top, d.towerTop, []);
  }
  // Where the plinth makes room: wall below the street door and behind the feet of the pilasters.
  for (const o of sides[0].openings.filter(q => q.foot)) {
    const strip = (l, r, b1) => m.poly(sides[0].f, skins.base, [[o.a + l, 0, 0], [o.a + r, 0, 0], [o.a + r, b1, 0], [o.a + l, b1, 0]]);
    const w = o.niche ? o.foot : o.width / 2;
    if (o.type === "door") strip(-w, w, o.b);
    if (o.niche) continue;  // a gate is a block of its own
    strip(-o.foot, -w, plinth.height - LAP);
    strip(w, o.foot, plinth.height - LAP);
  }
}

/** Front of a plinth of the low tier, which saves the draw call for a texture of stones: it comes from the picture of the building. */
function paintedStones({ m, skins, prints }, f, l, r, h, c) {
  const long = 8.8;  // metres that the picture shows
  for (let a = l; a < r - 0.01; a += long) {
    const b = Math.min(r, a + long);
    const u = (b - a) / long;
    m.poly(f, skins.print, [[a, 0, c], [b, 0, c], [b, h, c], [a, h, c]], { uv: [[0, 0], [u, 0], [u, 1], [0, 1]].map(p => prints.uv("stones", ...p)) });
  }
}

/** Two sheets inside the wall: they stop the sun everywhere but at the openings, and never touch a visible face. */
function coreOf(k, side) {
  const open = side.openings.filter(o => !closed(o));
  for (const part of side.parts) {
    const [p, q] = [Math.max(0.05, part[0]), Math.min(side.width - 0.05, part[1])];
    for (const c of [-0.05, -OUTER_T + 0.05]) {
      const line = [[p, -0.1], [q, -0.1], [q, side.height + 0.1], [p, side.height + 0.1]];
      const holes = open.filter(o => o.a > p && o.a < q).map(o => (o.niche && c > -0.1 ? moveBy(o.niche, o.a, 0) : holeOf(o, 0.03)));
      k.core.face(side.f, { bucket: "core" }, line, holes.map(h => [...h].reverse()), c);
    }
  }
}

/** The floors between the storeys, so that the sun of one storey stays in it. */
function slabs({ core, d }) {
  const { x0, x1, z0, z1 } = d.outer;
  d.storeys.slice(1).forEach(s => core.face(planFrame(s.y - 0.1), { bucket: "core" }, ringOf({ x0, x1, z0, z1 }, -0.05)));
}

/** Seen from above, rooms that are closed to me are as dark as the walls around them. */
function closedCaps({ m, d }) {
  const { z0, z1 } = d.outer;
  d.storeys.forEach(s => [s.y + 1.1, s.ceiling].forEach((y, high) => m.inBin(s.index * 2 + high, () => {
    for (const { minX, maxX } of s.closed) m.face(planFrame(y - 0.002), { bucket: "caps" }, ringOf({ x0: minX, x1: maxX, z0: z0 + 0.05, z1: z1 - 0.05 }));
  })));
}

/** Dark cut faces of the outer walls at 1.1 m and at the ceiling of every storey. */
function capsOf(k, side) {
  k.d.storeys.forEach((s) => {
    [s.y + 1.1, s.ceiling].forEach((y, high) => {
      const gaps = side.openings.filter(o => !closed(o) && o.b < y - 0.01 && topOf(o) > y + 0.01).map(o => [o.a - o.width / 2, o.a + o.width / 2]);
      k.m.inBin(s.index * 2 + high, () => {
        for (const [p, q] of without(side.parts, gaps)) k.m.poly(side.f, { bucket: "caps" }, [[p, y, 0], [q, y, 0], [q, y, -OUTER_T], [p, y, -OUTER_T]]);
      });
    });
  });
}

/** Moulding around the rectangle `rect` at height y; it is cut open at front: [x0, x1] and right: [z0, z1]. */
export function moulding(k, rect, y, skin, profile, { front = null, right = null } = {}) {
  const [a, b, c, d] = ringOf(rect);  // left front, right front, right back, left back
  const [f0, f1] = (front || []).map(x => [x, a[1]]);
  const [r0, r1] = (right || []).map(z => [b[0], -z]);
  const sweep = (path, closed = false) => k.m.sweep(planFrame(y), skin, path, profile, { closed });
  if (front && right) { sweep([f1, b, r1]); sweep([r0, c, d, a, f0]); }
  else if (front) sweep([f1, b, c, d, a, f0]);
  else if (right) sweep([r0, c, d, a, b, r1]);
  else sweep([a, b, c, d], true);
}
/** Moulding around the house up to its stair tower. gap: stretch [x0, x1] of the front that it leaves out. */
export const around = (k, y, skin, profile, gap = null) => moulding(k, k.d.outer, y, skin, profile, { front: gap, right: k.d.tower && [k.d.tower.z0, k.d.tower.z1] });
/** Moulding around the stair tower. */
export const aroundTower = (k, y, skin, profile) => moulding(k, k.d.tower, y, skin, profile);

export const STRING = [[0, 0], [0.05, 0], [0.05, 0.05], ...curve([0.05, 0.05], [0.1, 0.12]), [0.1, 0.16], [0, 0.18]];
export const CORNICE = [[0, 0], [0.035, 0], [0.035, 0.06], ...curve([0.035, 0.06], [0.14, 0.17]), [0.14, 0.2], [0.17, 0.2], [0.17, 0.26], [0, 0.26]];
