// The rooms of a storey as boxes with their openings, and the shell that is built from them: floor, walls, ceiling,
// mouldings, window reveals, linings of doorways, thresholds and the dark caps of inner walls for the cut view.
import { INNER_T, OUTER_T } from "../layout.js";
import { frameOf, shifted, wallFrame } from "./mesher.js";
import { RISE, curve, moveBy, overOpening } from "./shapes.js";

/** Height at which walls are cut in the view from above. */
export const CUT = 1.1;
/** Depth of a window reveal: exterior.js draws the outer 0.17 m of the wall. */
export const REVEAL = OUTER_T - 0.17;
const LINING = 0.15;   // it also lines the street door up to this distance from the outer face
const CASING = 0.095;
/** How wide the casing around an opening is. */
const casingOf = ({ type }) => ({ niche: 0, arch: 0.14 }[type] ?? CASING);
const BOARD = 0.036;   // thickness of the sill boards
const UNDER = 0.02;    // so far under casings and sill boards ends the plaster: flush with them its edge would flicker through
/** Thickness of panelling on the walls (panels.js); furniture stands 3 cm away from them. */
export const DADO_T = 0.018;

/** The light on small parts depends on where they look: up to the bright ceiling, down to the floor or sideways. */
const wallShade = (n) => (n[1] > 0 ? 1 + 0.1 * n[1] : 1 + 0.2 * n[1]) - 0.1 * Math.abs(n[0]);
const ceilingShade = (n) => 1 - 0.12 * Math.hypot(n[0], n[1]);

/** Highest point of an opening above the floor of its room. */
export const topOf = (o) => o.sill + o.height + RISE[o.head](o.width);

/** Frames of the level faces of a box: a = x from the left; b runs to the back on floors, to the front on ceilings. */
const floorFrame = (s) => frameOf([s.x0, s.y, s.z1], [1, 0, 0], [0, 0, -1]);
const ceilingFrame = (s) => ({ ...frameOf([s.x0, s.y + s.h, s.z0], [1, 0, 0], [0, 0, 1]), shade: ceilingShade });

/** A wall of a room from inside: frame `f` (a from the left corner, b from the floor), size and openings. */
function wallSide(name, axis, facing, at, from, to, y, h, walls) {
  const f = wallFrame(axis, facing, at, from, to, y);
  f.shade = wallShade;
  const openings = walls.flatMap(w => w.openings.filter(o => !o.blind && o.at + o.width / 2 > from + 0.02 && o.at - o.width / 2 < to - 0.02)
    .map(o => ({ ...o, a: f.along(o.at), sill: o.sill + w.y - y, wall: w }))).sort((p, q) => p.a - q.a);
  const inner = walls.find(w => w.kind === "inner");
  return { name, f, w: to - from, h, openings, inner: !!inner, alone: !!inner && inner.rooms.includes(null) };  // alone: closed behind it
}

/**
 * Rooms of storey `index`: {finish, room, x0, x1, z0, z1, y, h, sides: [front, right, back, left]}. The front and back
 * walls of a room reach to the middle of the walls next to it, so that they close the corner in a wide passage.
 */
export function shapesOf(d, index) {
  const rooms = d.rooms.filter(r => r.room.floorIndex === index);
  const walls = d.walls.filter(w => w.floorIndex === index && w.kind !== "stair");
  const outer = (axis, outward) => walls.find(w => w.kind === "outer" && w.axis === axis && w.outward === outward);
  return rooms.map((finish) => {
    const { room } = finish;
    const [before, after] = [room.minX, room.maxX].map(x => walls.find(w => w.kind === "inner" && Math.abs(w.at - x) < 0.01));
    const s = {
      finish, room, y: room.y, h: room.height, z0: room.minZ, z1: room.maxZ,
      x0: room.minX + (before ? INNER_T / 2 : 0), x1: room.maxX - (after ? INNER_T / 2 : 0), minX: room.minX, maxX: room.maxX,
    };
    const { minX, maxX } = room;
    s.sides = [
      wallSide("front", "x", -1, s.z1, minX, maxX, s.y, s.h, [outer("x", 1)]),
      wallSide("right", "z", -1, s.x1, s.z0, s.z1, s.y, s.h, [after || outer("z", 1)]),
      wallSide("back", "x", 1, s.z0, minX, maxX, s.y, s.h, [outer("x", -1)]),
      wallSide("left", "z", 1, s.x0, s.z0, s.z1, s.y, s.h, [before || outer("z", -1)]),
    ];
    if (finish.radiators) s.sides.forEach(addNiches);
    return level(s);
  });
}

/** Niches for radiators, from the floor to the sill boards. */
function addNiches(side) {
  const windows = side.openings.filter(o => o.type === "window" && o.sill > 0.7);
  side.openings.push(...windows.map(o => ({ type: "niche", a: o.a, sill: 0, width: o.width - 0.04, height: o.sill - BOARD, head: "flat" })));
  side.openings.sort((p, q) => p.a - q.a);
}
const level = (s) => Object.assign(s, { floor: floorFrame(s), ceiling: ceilingFrame(s) });

/** The stair tower as one high room, with the doors of all storeys in its left wall. */
export function towerOf(d) {
  const { minX: x0, maxX: x1, minZ: z0, maxZ: z1 } = d.b.stairs;
  const [first, last] = [d.storeys[0], d.storeys[d.storeys.length - 1]];
  const s = { x0, x1, z0, z1, minX: x0, maxX: x1, y: first.y, h: last.ceiling - first.y };
  const stair = (axis, outward) => d.walls.filter(w => w.kind === "stair" && w.axis === axis && w.outward === outward);
  s.sides = [
    wallSide("front", "x", -1, z1, x0, x1, s.y, s.h, stair("x", 1)),
    wallSide("right", "z", -1, x1, z0, z1, s.y, s.h, stair("z", 1)),
    wallSide("back", "x", 1, z0, x0, x1, s.y, s.h, stair("x", -1)),
    wallSide("left", "z", 1, x0, z0, z1, s.y, s.h, d.walls.filter(w => w.kind === "outer" && w.axis === "z" && w.outward > 0)),
  ];
  return level(s);
}

/** Part of a line between a = 0 and a = w; what runs along these borders belongs to the next wall. */
function clip(line, w) {
  const out = [];
  const add = (p) => { const q = out[out.length - 1]; if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-4) out.push(p); };
  for (let i = 1; i < line.length; i += 1) {
    const [p, q] = [line[i - 1], line[i]];
    if (Math.max(p[0], q[0]) < 0.01 || Math.min(p[0], q[0]) > w - 0.01) continue;
    const at = (a) => { const t = Math.abs(q[0] - p[0]) < 1e-9 ? 0 : (a - p[0]) / (q[0] - p[0]); return [a, p[1] + (q[1] - p[1]) * t]; };
    const inside = (v) => (v[0] < 0 ? at(0) : v[0] > w ? at(w) : v);
    add(inside(p));
    add(inside(q));
  }
  return out;
}

/** Edge of an opening, or a line `out` metres around it, from the lower right corner over the top to the lower left, as far as this wall shows it. */
function edgeOf(k, side, o, out = 0) {
  const foot = o.sill < 0.01 ? 0 : out;
  return clip(moveBy(overOpening(o.width + 2 * out, o.height + out + foot, o.head, { steps: k.detail || o.type === "arch" ? 10 : 6 }), o.a, o.sill - foot), side.w);
}

/** Outline of a wall, which runs around the openings that reach down to the floor, and the holes for all others, `out` metres wider. */
function edgesOf(k, side, out) {
  const { w, h, openings } = side;
  const low = openings.filter(o => o.sill < 0.01);
  const hole = (o) => edgeOf(k, side, o, o.type === "niche" ? 0 : out);
  const outline = low.flatMap(o => hole(o).reverse());
  if (!outline.length || outline[0][1] < 0.01 || outline[0][0] > 0.01) outline.unshift([0, 0]);
  const end = outline[outline.length - 1];
  if (end[1] < 0.01 || end[0] < w - 0.01) outline.push([w, 0]);
  outline.push([w, h], [0, h]);
  return [outline, openings.filter(o => !low.includes(o)).map(hole)];
}

/** Plastered face of a wall with its openings. */
export function plaster(k, side, skin) {
  k.m.face(side.f, skin, ...edgesOf(k, side, UNDER));
  if (k.detail && (side.name === "front" || side.name === "right")) core(k, side, skin);
}

/**
 * A second face within a wall that looks away from the sun, and one in every sill board. The shadow map is some centimetres
 * blind, and the plaster alone would let the sun shine on all ledges at the wall. Outer walls reach past their corner.
 */
function core(k, side, skin) {
  const { name, f, w, inner } = side;
  const deep = inner ? INNER_T / 2 : REVEAL;
  const [from, to] = [name === "front" ? -deep : 0, name === "right" && !inner ? w + deep : w];
  const openings = side.openings.filter(o => o.type !== "niche");
  const [outline, holes] = edgesOf(k, { ...side, openings }, 0);
  k.m.face(f, skin, outline.map(([a, b]) => [a < 0.001 ? from : a > w - 0.001 ? to : a, b]), holes, -deep);
  for (const o of openings) {
    const half = o.width / 2 + 0.12;
    if (o.type === "window") k.m.poly(shifted(f, o.a, o.sill), skin, [[-half, 0, -deep], [half, 0, -deep], [half, 0, 0.04], [-half, 0, 0.04]]);
  }
}

/** Stretches of a wall between the doorways and niches that start at height b, for things that run along the floor there. */
export function stretches(side, b = 0, from = 0, to = side.w) {
  let left = [[from, to]];
  for (const o of side.openings) {
    if (o.type === "window" || Math.abs(o.sill - b) > 0.05) continue;
    const half = o.width / 2 + casingOf(o);
    const [g0, g1] = [o.a - half, o.a + half];
    left = left.flatMap(([p, q]) => [[p, Math.min(q, g0)], [Math.max(p, g1), q]]).filter(([p, q]) => q - p > 0.02);
  }
  return left;
}

/** The grain of the wood texture runs upright on faces and along mouldings. */
export const along = (skin) => (skin.bucket === "wood" ? { ...skin, turn: true } : skin);

/** A board of the same wood from another place of the log, a little lighter or darker; i: its number. */
export function board(skin, i) {
  if (skin.bucket !== "wood") return skin;
  const r = Math.abs(Math.sin(i * 12.9898 + 4.1) * 4375.85) % 1;
  return { ...skin, shift: [r * 3.7, r * 7.3], color: skin.color.map(v => v * (0.92 + 0.16 * r)) };
}

/** Horizontal moulding on a wall: profile points are [height above b, distance from the wall], from the top down. */
export const run = (k, f, skin, a0, a1, b, profile) => k.m.sweep(f, along(skin), [[a1, b], [a0, b]], profile);

/** End faces of a moulding or a panelling from p to q (profile as in run) where it does not end in a corner of the room. */
export function endings(k, { f, w }, skin, p, q, b, profile) {
  for (const a of [p, q]) {
    if (a < 0.01 || a > w - 0.01) continue;
    for (let i = 1; i < profile.length; i += 1) {
      const [[top, c1], [low, c0]] = [profile[i - 1], profile[i]];
      if (top - low < 1e-4) continue;
      const slice = [[low, 0], [top, 0], [top, c1], [low, c0]].map(([up, c]) => [a, b + up, c]);
      k.m.poly(f, skin, a === q ? slice : slice.reverse());
    }
  }
}

/** Casing around an opening, `w` wide and `proud` thick, and the lining of the wall to `depth` behind this face. */
export function casing(k, side, o, depth, skin, w = CASING, proud = 0.024) {
  const { m, detail } = k;
  const edge = edgeOf(k, side, o);
  const lip = detail ? proud * 0.6 : proud;
  const rim = DADO_T + 0.002;  // panelling ends here
  const moulded = o.head === "flat" ? [[w - 0.012, proud], [w - 0.03, proud], [w - 0.042, proud * 0.6]] : [[w - 0.014, proud], [w - 0.042, proud * 0.6]];
  m.sweep(side.f, skin, edge, detail ? [[w, 0], [w, rim], ...moulded, [0, lip]] : [[w, 0], [w, proud], [0, proud]]);
  const inside = o.reveal ? { ...side.f, shade: null, light: (a, b, c, n) => o.reveal(2 + Math.max(0, -n[1]), c + REVEAL) } : side.f;
  m.sweep(inside, skin, edge, [[0, lip], [0, -depth]]);
}

/** Two casements from inside. Only the low tier needs them: there windows.js draws no more than the side to the street. */
function casements({ m, d, skins }, f, o) {
  const [bar, stile, rows] = [0.055, 0.05, d.style === "bina" || d.style === "kafe" ? 3 : 4];
  const [w, low, high] = [o.width / 2 - bar, bar, o.height - (o.head === "flat" ? bar : 0.03)];
  const strip = (a0, a1, b0, b1) => m.poly(f, skins.frame, [[a0, b0, 0], [a1, b0, 0], [a1, b1, 0], [a0, b1, 0]]);
  for (const a of [-w, -stile, w - stile]) strip(a, a + (a === -stile ? 2 * stile : stile), low, high);
  for (const [a0, a1] of [[stile - w, -stile], [stile, w - stile]]) {
    strip(a0, a1, low, low + stile);
    strip(a0, a1, high - stile, high);
    for (let i = 1; i < rows; i += 1) {
      const b = low + stile + ((high - low - 2 * stile) * i) / rows;
      strip(a0, a1, b - 0.011, b + 0.011);
    }
  }
}

/** Reveal, casing and sill board of a window; `rail`: a panelling ends right below the board, which then needs no moulding. */
export function windowInside(k, side, o, rail = false) {
  const { m, skins } = k;
  casing(k, side, o, REVEAL, skins.trim);
  if (!k.detail && o.width < 1.6) casements(k, shifted(side.f, o.a, o.sill, -REVEAL - 0.015), o);  // shop windows have posts
  const f = shifted(side.f, o.a, o.sill);
  const half = o.width / 2;
  const sill = { ...f, light: (a, b, c, n) => o.reveal(n[1] > 0.5 ? 1 : 0, c + REVEAL) };
  m.box(sill, skins.sill, -half - 0.13, half + 0.13, -BOARD, 0.002, -REVEAL, 0.055, { bevel: k.detail ? 0.012 : 0 });
  if (k.detail && !rail) run(k, f, skins.trim, -half - CASING, half + CASING, -BOARD, [[0, 0.03], [-0.012, 0.03], [-0.05, 0.014], [-0.06, 0]]);
}

/** Doorway or passage: casing on this side and the lining to the middle of the wall. */
function doorway(k, side, o) {
  const depth = o.street ? OUTER_T - LINING : side.inner ? INNER_T / 2 : OUTER_T;
  casing(k, side, o, depth, k.skins.trim, casingOf(o), o.type === "arch" ? 0.03 : 0.024);
}

const SKIRTING = { plain: 0.11, rich: 0.17 };
/** Board along the foot of a wall, or along a platform at height b between from and to; `out`: thickness of a panelling, on whose face it stands. */
export function skirting(k, side, b, { from = 0, to = side.w, out = 0, skin = k.skins.trim } = {}) {
  const h = k.d.style === "saray" ? SKIRTING.rich : SKIRTING.plain;
  const profile = k.detail
    ? [[h, out], [h, out + 0.006], [h - 0.012, out + 0.012], [h - 0.026, out + 0.014], [h - 0.032, out + 0.02], [0, out + 0.02]]
    : [[h, out], [h, out + 0.018], [0, out + 0.018]];
  for (const [p, q] of stretches(side, b, from, to)) {
    run(k, side.f, skin, p, q, b, profile);
    endings(k, side, skin, p, q, b, profile);
  }
}

export function crown(k, side) {
  const r = k.d.style === "saray" ? 0.17 : 0.12;
  const profile = k.detail
    ? [[r + 0.03, 0], [r + 0.03, 0.012], [r + 0.012, 0.02], [r, 0.024], ...curve([r, 0.024], [0.024, r], "cavetto", 5).slice(1), [0, r + 0.02]]
    : [[r, 0], [0, r]];
  k.m.sweep(side.f, k.skins.trim, [[0, side.h], [side.w, side.h]], profile);
}

/** Slab of marble between the floors in a doorway; the right hand room of an inner wall leaves it to the other. */
function threshold(k, side, o) {
  if (side.inner && side.name === "left") return;
  const { m, skins } = k;
  const { f } = side;
  const [l, r] = [Math.max(0, o.a - o.width / 2), Math.min(side.w, o.a + o.width / 2)];
  const back = o.street ? LINING - OUTER_T : -0.02 - (side.inner ? INNER_T : OUTER_T);
  const h = 0.009;
  m.poly(f, skins.marble, [[l, h, 0.02], [r, h, 0.02], [r, h, back], [l, h, back]]);
  m.poly(f, skins.marble, [[l, 0, 0.026], [r, 0, 0.026], [r, h, 0.02], [l, h, 0.02]]);
  m.poly(f, skins.marble, [[r, 0, back - 0.006], [l, 0, back - 0.006], [l, h, back], [r, h, back]]);
}

/** Dark cut faces of the walls between rooms. */
function innerCaps(k, side) {
  const { f, w, h, openings } = side;
  [CUT, h].forEach((y, high) => {
    k.m.inBin(high, () => {
      let from = 0;
      const gaps = openings.filter(o => o.sill < y && topOf(o) > y).map(o => [Math.max(0, o.a - o.width / 2), Math.min(w, o.a + o.width / 2)]);
      for (const [g0, g1] of [...gaps, [w, w]]) {
        if (g0 - from > 0.01) k.m.poly(f, { bucket: "caps" }, [[from, y, 0], [g0, y, 0], [g0, y, -INNER_T], [from, y, -INNER_T]]);
        from = g1;
      }
    });
  });
}

/** Floor, walls, ceiling and mouldings of one room; a generator like all that draw rooms: see partOf() in interior.js. */
export function* buildRoom(k, s) {
  const { m, skins } = k;
  const { tint, dado } = s.finish;
  const wall = skins.wall(tint);
  const [w, l] = [s.maxX - s.minX, s.z1 - s.z0];
  const floor = shifted(s.floor, s.minX - s.x0);
  m.poly(floor, skins.floor(s), [[0, 0, 0], [w, 0, 0], [w, l, 0], [0, l, 0]]);
  m.inBin(2, () => m.poly(s.ceiling, skins.ceiling, [[0, 0, 0], [s.x1 - s.x0, 0, 0], [s.x1 - s.x0, l, 0], [0, l, 0]]));
  for (const side of s.sides) {
    plaster(k, side, wall);
    crown(k, side);
    skirting(k, side, 0, { out: dado ? DADO_T : 0, skin: dado === "wood" ? skins.panel : skins.trim });
    for (const o of side.openings) {
      if (o.type === "window") windowInside(k, side, o, !!dado);
      else if (o.type !== "niche") {
        doorway(k, side, o);
        threshold(k, side, o);
      }
    }
    if (side.inner && (side.name === "right" || side.alone)) innerCaps(k, side);
    yield;
  }
}
