// The stair tower inside: two flights with a landing for every storey, treads and risers, strings, balustrades, the
// cupboard below and the platforms. All heights follow layout.js (stairHeights and planColliders).
import { FLOOR_H } from "../layout.js";
import { frameOf } from "./mesher.js";
import { panelling } from "./panels.js";
import { DADO_T, casing, crown, plaster, run, skirting, windowInside } from "./rooms.js";

const STEPS = 11;                       // risers of a flight
const RISE = FLOOR_H / 2 / STEPS;
const SLAB = 0.2;
const RAIL = 0.92;                      // handrail above the line of the nosings
const STRING = 0.045;                   // thickness of the boards that hold the steps
const CARPET = 0.76;                    // width of the runner
// Turned ends of the posts, [radius, height].
const KNOB = [[0.034, 0], [0.034, 0.006], [0.022, 0.014], [0.036, 0.028], [0.047, 0.049], [0.047, 0.071], [0.036, 0.092], [0.021, 0.103], [0, 0.108]];
const DROP = [[0, -0.088], [0.018, -0.083], [0.031, -0.066], [0.031, -0.046], [0.017, -0.026], [0.04, -0.01], [0.04, 0]];

/** Walls, platforms and flights. s: rooms.js towerOf(d). */
export function* buildStairs(k, s) {
  const { m, skins, d } = k;
  const { stairs } = d.b;
  const go = (stairs.entryZ - stairs.landingZ) / STEPS;  // depth of a tread
  const wide = stairs.flight;
  const [w, l] = [s.x1 - s.x0, s.z1 - s.z0];
  const entry = s.z1 - stairs.entryZ + go / 2;           // depth of the platforms: flights begin half a tread inside their run
  const landing = s.z1 - stairs.landingZ - go / 2;
  const [front, right, back, left] = s.sides;
  for (const side of s.sides) {
    plaster(k, side, skins.stairWall);
    crown(k, side);
    for (const o of side.openings) if (o.type === "window") windowInside(k, side, o); else casing(k, side, o, 0, skins.trim);
    yield;
  }
  m.poly(s.floor, skins.stone, [[0, 0, 0], [w, 0, 0], [w, l, 0], [0, l, 0]]);
  m.poly(s.ceiling, skins.ceiling, [[0, 0, 0], [w, 0, 0], [w, l, 0], [0, l, 0]]);
  const top = d.storeys.length - 1;
  const boards = { out: DADO_T, skin: skins.stairPanel };
  const door = left.openings[0];
  const doorEnd = door.a + door.width / 2 + 0.095;
  for (const [i, storey] of d.storeys.entries()) {
    const [y, half] = [storey.y - s.y, FLOOR_H / 2];
    const panels = (side, ...line) => panelling(k, side.f, skins.stairPanel, line.map(([a, b]) => [a, y + b]));
    skirting(k, front, y, boards);
    skirting(k, right, y, { ...boards, from: l - entry });
    panels(front, [0, 0], [w, 0]);
    if (i === 0) panels(right, [l - entry + go / 2, 0], [l, 0]);
    // The floor of the storey goes on as a beam in the wall, in front of the mouldings of the house.
    if (i > 0) run(k, left.f, skins.trim, entry, l, y, [[0, 0], [0, 0.125], [-SLAB + 0.02, 0.125], [-SLAB, 0.11], [-SLAB, 0]]);
    if (i === top) break;
    // Along the flights the panelling follows the edges of the steps.
    const slope = RISE / go;
    skirting(k, left, y + half, { ...boards, from: landing });
    skirting(k, back, y + half, boards);
    skirting(k, right, y + half, { ...boards, to: l - landing });
    panels(left, [doorEnd, half - (landing - doorEnd) * slope], [landing, half], [l, half]);
    panels(back, [0, half], [w, half]);
    panels(right, [0, half], [l - landing - go, half], [l - entry, half * 2], [l, half * 2]);
    yield;
  }

  // Frames of the two directions: a = along the flight upwards, b = up, c = from the outer wall to the well.
  const first = (y) => light(frameOf([s.x0, y, stairs.entryZ], [0, 0, -1], [0, 1, 0]), left);
  const second = (y) => light(frameOf([s.x1, y, stairs.landingZ], [0, 0, 1], [0, 1, 0]), right);
  const flat = (y) => {
    const f = frameOf([s.x0, y, s.z1], [1, 0, 0], [0, 0, -1]);
    f.light = (a, b) => (b > l / 2 ? back.f.light(a, y - s.y + 0.7) : front.f.light(w - a, y - s.y + 0.7));
    return f;
  };
  for (const [i, storey] of d.storeys.entries()) {
    if (i > 0) platform(k, flat(storey.y), w, [0, entry], [0, w - wide]);
    if (i === top) break;
    const y = storey.y;
    m.inBin(i * 2, () => {  // the view from above shows the whole flights of its storey
      const middle = flat(y + FLOOR_H / 2);
      flight(k, first(y), { wide, go, solid: i === 0 });
      platform(k, middle, w, [landing, l], [wide, w]);
      flight(k, second(y + FLOOR_H / 2), { wide, go, solid: false });
      if (d.style !== "saray") return;
      runner(k, first(y), wide, go, 0);
      turning(k, middle, w, wide, landing);
      runner(k, second(y + FLOOR_H / 2), wide, go, 0.4);
    });
    // Posts in the well where the handrails turn, a little in front of the edges of the platforms.
    const post = (b, floor, h, hanging) => {
      const f = light(frameOf([s.x0 + w / 2, floor, s.z1 - b], [1, 0, 0], [0, 1, 0]), left);
      const block = (r, b0, b1) => m.box(f, skins.rail, -r, r, b0, b1, -r, r, { faces: "FKLRTB" });
      const foot = hanging ? -SLAB - 0.06 : 0;
      block(0.054, foot, h);
      if (!k.detail) return;
      block(0.06, h - 0.052, h - 0.036);
      block(0.07, h, h + 0.022);
      m.lathe(f, skins.rail, [0, h + 0.022, 0], KNOB, { segments: 14 });
      if (hanging) m.lathe(f, skins.rail, [0, foot, 0], DROP, { segments: 12 });
    };
    post(entry - 0.046, y, 1.1, i > 0);
    post(landing + 0.046, y + FLOOR_H / 2, RAIL + 0.3, true);
    if (i === top - 1) post(entry - 0.046, y + FLOOR_H, 1.1, true);
    if (i === 0) cupboard(k, stairs, y, front);
    yield;
  }
  gallery(k, light(frameOf([s.x0, d.storeys[top].y, stairs.entryZ - 0.04], [1, 0, 0], [0, 1, 0]), front), wide);
}

/** Parts of the stairs take their light from the wall next to them. */
function light(f, wall) {
  f.light = (a, b, c = 0) => {
    const p = f.o.map((v, i) => v + f.u[i] * a + f.v[i] * b + f.n[i] * c - wall.f.o[i]);
    const at = (axis) => p[0] * axis[0] + p[1] * axis[1] + p[2] * axis[2];
    return wall.f.light(Math.min(wall.w, Math.max(0, at(wall.f.u))), Math.max(0.02, at(wall.f.v)));
  };
  f.shade = (n) => (n[1] > 0.5 ? 1.06 : n[1] < -0.5 ? 0.62 : 0.94 - 0.1 * Math.abs(n[2]));
  return f;
}

/** Floor between two depths (from the front wall): stone, plaster below, and the edge from e0 to e1, where no riser of a flight closes it. */
function platform({ m, skins }, f, w, [b0, b1], [e0, e1]) {
  m.poly(f, skins.tread, [[0, b0, 0], [w, b0, 0], [w, b1, 0], [0, b1, 0]]);
  m.poly(f, skins.ceiling, [[0, b1, -SLAB], [w, b1, -SLAB], [w, b0, -SLAB], [0, b0, -SLAB]]);
  const [b, l, r] = b0 > 0 ? [b0, e0, e1] : [b1, e1, e0];
  m.poly(f, skins.trim, [[l, b, -SLAB], [r, b, -SLAB], [r, b, 0], [l, b, 0]]);
}

/** One flight: a along it from the foot, c from the wall to the well. solid: nothing but masonry below. */
function flight(k, f, { wide, go, solid }) {
  const { m, skins, detail } = k;
  const slope = RISE / go;
  const at = (i) => (i - 0.5) * go;
  const nose = detail ? 0.028 : 0;
  for (let i = 1; i <= STEPS; i += 1) {
    const [a, b0, b1] = [at(i), (i - 1) * RISE, i * RISE];
    const top = b1 + 0.002;  // a little above the floor that the last step reaches
    m.poly(f, skins.riser, [[a, b0, 0], [a, b0, wide], [a, top, wide], [a, top, 0]]);
    const end = i < STEPS ? at(i + 1) : a + 0.02;
    m.poly(f, skins.tread, [[a - nose, top, wide], [end, top, wide], [end, top, 0], [a - nose, top, 0]]);
    if (!detail) continue;
    m.poly(f, skins.tread, [[a - nose, b1 - 0.03, 0], [a - nose, b1 - 0.03, wide], [a - nose, top, wide], [a - nose, top, 0]]);
    m.poly(f, skins.tread, [[a, b1 - 0.03, wide], [a - nose, b1 - 0.03, wide], [a - nose, b1 - 0.03, 0], [a, b1 - 0.03, 0]]);
  }
  // Closed string on the side of the well with all its edges, a board along the wall, plaster below.
  const [a0, a1] = [0, STEPS * go];
  const line = (a, up) => a * slope + up;
  const [low, high] = [-0.2, 0.17];
  const band = [[a0 + 0.08, 0], [a0 + 0.3, line(a0 + 0.3, low)], [a1, line(a1, low)], [a1, line(a1, high)], [a0, line(a0, high)], [a0, 0]];
  const [c0, c1] = [wide - 0.004, wide + STRING];
  m.face(f, skins.trim, band, [], c1);
  m.face(f, skins.trim, band, [], c0, { back: true });
  band.forEach((p, i) => {
    const q = band[(i + 1) % band.length];
    m.poly(f, skins.trim, [[...q, c1], [...p, c1], [...p, c0], [...q, c0]]);
  });
  m.poly(f, skins.trim, [[a0, 0, 0.022], [a1, line(a1, 0), 0.022], [a1, line(a1, high), 0.022], [a0, line(a0, high), 0.022]]);
  m.poly(f, skins.trim, [[a0, line(a0, high), 0.022], [a1, line(a1, high), 0.022], [a1, line(a1, high), 0], [a0, line(a0, high), 0]]);
  if (solid) m.face(f, skins.stairWall, [[a0, 0], [a1, 0], [a1, line(a1, low + 0.05)], [a0 + 0.3, line(a0 + 0.3, low + 0.05)]], [], wide + STRING * 0.6);
  else m.poly(f, skins.ceiling, [[a1, line(a1, low + 0.03), 0], [a1, line(a1, low + 0.03), wide + STRING], [a0, line(a0, low + 0.03), wide + STRING], [a0, line(a0, low + 0.03), 0]]);

  // Balusters stand on the string; the handrail runs parallel to it.
  const c = wide + STRING / 2;
  const [h0, h1] = [a0 + 0.12, a1 - 0.12];
  const n = STEPS * (detail ? 2 : 1);
  for (let i = 0; i < n; i += 1) {
    const a = h0 + ((h1 - h0) * (i + 0.5)) / n;
    baluster(k, f, a, line(a, high), line(a, RAIL - 0.02), c);
  }
  const [r0, r1] = [go / 2 - 0.03, a1 - go / 2 + 0.03];  // the posts stand half a tread inside
  handrail(k, f, [r0, line(r0, RAIL)], [r1, line(r1, RAIL)], c);
}

const PILE = 0.007;   // thickness of the carpet
/** Carpet over the steps of a flight, held by brass rods; `more`: how far it goes on behind the last step. */
function runner({ m, skins, detail }, f, wide, go, more) {
  const [c0, c1] = [(wide - CARPET) / 2, (wide + CARPET) / 2];
  const [nose, lip] = detail ? [0.028, 0.038] : [0, 0];
  const bands = [[c0, c0 + 0.05, skins.carpet], [c0 + 0.05, c0 + 0.075, skins.stripe], [c0 + 0.075, c1 - 0.075, skins.carpet], [c1 - 0.075, c1 - 0.05, skins.stripe], [c1 - 0.05, c1, skins.carpet]];
  const lie = (skin, a0, a1, b, l, r) => m.poly(f, skin, [[a0, b, r], [a1, b, r], [a1, b, l], [a0, b, l]]);
  const end = (STEPS - 0.5) * go + more;
  for (let i = 1; i <= STEPS; i += 1) {
    const a = (i - 0.5) * go - PILE;
    const [b0, b1] = [(i - 1) * RISE, i * RISE + PILE];
    for (const [l, r, skin] of bands) {
      m.poly(f, skin, [[a, b0, l], [a, b0, r], [a, b1 - lip, r], [a, b1 - lip, l]]);
      if (nose) m.poly(f, skin, [[a - nose, b1 - lip, l], [a - nose, b1 - lip, r], [a - nose, b1, r], [a - nose, b1, l]]);
      lie(skin, a - nose, i < STEPS ? a + go : end, b1, l, r);
    }
    const b = b0 + 0.015 + (i > 1 ? PILE : 0);
    if (detail) m.tube(f, skins.brass, [[a - 0.007, b, c0 - 0.03], [a - 0.007, b, c1 + 0.03]], 0.0065, { sides: 5 });
  }
  if (more) lie(skins.stripe, end - 0.075, end - 0.05, STEPS * RISE + PILE + 0.002, c0 + 0.05, c1 - 0.05);
}

/** The same carpet across the landing. f: frame of its floor, with b from the front wall. */
function turning({ m, skins }, f, w, wide, landing) {
  const c0 = (wide - CARPET) / 2;
  const end = landing + CARPET;
  const lie = (skin, a0, a1, b0, b1) => m.poly(f, skin, [[a0, b0, PILE], [a1, b0, PILE], [a1, b1, PILE], [a0, b1, PILE]]);
  const border = (skin, e0, e1) => {
    lie(skin, c0 + e0, c0 + e1, landing, end - e0);
    lie(skin, w - c0 - e1, w - c0 - e0, landing, end - e0);
    lie(skin, c0 + e1, w - c0 - e1, end - e1, end - e0);
  };
  border(skins.carpet, 0, 0.05);
  border(skins.stripe, 0.05, 0.075);
  lie(skins.carpet, c0 + 0.075, w - c0 - 0.075, landing, end - 0.075);
}

function baluster({ m, skins, detail }, f, a, b0, b1, c) {
  const h = b1 - b0;
  if (!detail) { m.box(f, skins.baluster, a - 0.012, a + 0.012, b0, b1, c - 0.012, c + 0.012, { faces: "FKLR" }); return; }
  m.lathe(f, skins.baluster, [a, b0, c], [[0.019, 0], [0.019, 0.07], [0.011, 0.09], [0.018, h * 0.32], [0.009, h * 0.75], [0.013, h]], { segments: 6 });
}

/** Rounded rail from p to q, both [a, b], at depth c. */
function handrail({ m, skins, detail }, f, p, q, c) {
  const shape = detail ? [[-0.03, -0.02], [-0.026, 0.012], [-0.012, 0.026], [0.012, 0.026], [0.026, 0.012], [0.03, -0.02]] : [[-0.03, -0.02], [-0.03, 0.026], [0.03, 0.026], [0.03, -0.02]];
  for (let i = 0; i < shape.length; i += 1) {
    const [[c0, b0], [c1, b1]] = [shape[i], shape[(i + 1) % shape.length]];
    m.poly(f, skins.rail, [[p[0], p[1] + b0, c + c0], [p[0], p[1] + b1, c + c1], [q[0], q[1] + b1, c + c1], [q[0], q[1] + b0, c + c0]]);
  }
  const end = ([a, b]) => shape.map(([c0, b0]) => [a, b + b0, c + c0]);
  m.poly(f, skins.rail, end(p).reverse());
  m.poly(f, skins.rail, end(q));
}

/** Railing where the last flight leaves a gap in the uppermost platform. */
function gallery(k, f, wide) {
  const { m, skins, detail } = k;
  m.box(f, skins.trim, 0, wide + 0.06, 0, 0.1, -0.025, 0.025, { faces: "FKT" });
  const n = detail ? 10 : 5;
  for (let i = 0; i < n; i += 1) baluster(k, f, (wide * (i + 0.5)) / n, 0.1, 1.04, 0);
  handrail(k, f, [0, 1.06], [wide + 0.06, 1.06], 0);
}

/** Low cupboard that closes the space below the second flight, up to the post in the well. */
function cupboard(k, stairs, y, wall) {
  const { m, skins } = k;
  const f = light(frameOf([stairs.maxX - stairs.flight, y, stairs.entryZ], [1, 0, 0], [0, 1, 0]), wall);
  const [w, h, deep] = [stairs.flight, 1.4, stairs.entryZ - stairs.landingZ];
  m.box(f, skins.trim, -STRING, w, 0, h, -deep, 0, { faces: "F" });
  m.poly(f, skins.trim, [[-STRING, 0, -deep], [-STRING, 0, 0], [-STRING, h, 0], [-STRING, h, -deep]], { tones: [0.4, 0.5, 0.9, 0.8] });
  m.box(f, skins.tread, -STRING, w, h, h + 0.03, -deep, 0.02, { faces: "FLT" });
  for (const i of [0, 1]) {
    const [a0, a1] = [0.05 + i * (w / 2 - 0.02), 0.03 + (i + 1) * (w / 2 - 0.02)];
    m.box(f, skins.trim, a0, a1 - 0.012, 0.12, h - 0.06, 0, 0.02, { bevel: 0.006 });
    if (k.detail) {
      m.sweep(f, skins.trim, [[a0 + 0.08, 0.2], [a1 - 0.092, 0.2], [a1 - 0.092, h - 0.14], [a0 + 0.08, h - 0.14]], [[0.012, 0.02], [0.006, 0.03], [-0.006, 0.03], [-0.012, 0.02]], { closed: true });
      m.lathe(f, skins.brass, [i ? a0 + 0.035 : a1 - 0.05, 0.75, 0.02], [[0.006, 0], [0.006, 0.012], [0.015, 0.022], [0.011, 0.034], [0, 0.037]], { segments: 10, axis: "c" });
    }
  }
  run(k, f, skins.trim, -STRING, w, 0, [[0.1, 0], [0.1, 0.012], [0, 0.016]]);
}
