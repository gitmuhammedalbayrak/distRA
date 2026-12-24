// Smaller things on an outer wall that several styles use: the lining and step of a doorway, mouldings with returns,
// lanterns, brackets, flower boxes and boards with a name.
import { frameOf, shifted } from "./mesher.js";
import { curve } from "./shapes.js";
import { paint, shaded } from "./finishes.js";
import { shadowBoard } from "./windows.js";
import { doorsOf, drawDoors } from "./doors.js";

/** Frame of a horizontal plane at height b of a wall frame: a stays, b runs into the wall, c up. */
export function laid(f, b) {
  const g = frameOf(f.o.map((v, i) => v + f.v[i] * b), f.u, f.n.map(v => -v));
  if (f.light) g.light = (x, y, z) => f.light(x, b + z, -y);
  return g;
}

/** Moulding across [a0, a1] that turns back to the wall at both ends. Profile: [out, up] from height b, on a body `c` deep. */
export function ledge(k, f, skin, a0, a1, b, c, profile) {
  k.m.sweep(laid(f, b), skin, [[a0, 0.02], [a0, -c], [a1, -c], [a1, 0.02]], profile);
}

/** Closed block with a moulded top edge, e.g. the base of a pilaster. */
export function block(k, f, skin, a0, a1, b0, b1, c) {
  const chamfer = 0.012;
  ledge(k, f, skin, a0, a1, b0, c, [[0, 0], [0, b1 - b0 - chamfer], [-chamfer, b1 - b0]]);
  k.m.poly(f, skin, [[a0 + chamfer, b1, c - chamfer], [a1 - chamfer, b1, c - chamfer], [a1 - chamfer, b1, 0], [a0 + chamfer, b1, 0]]);
}

/** Sunk panel with a moulded edge in a face at depth c; the face itself has to be drawn around it by the caller. */
function sunk(k, f, skin, { a0, a1, b0, b1 }, c, deep) {
  const edge = 0.03;
  k.m.sweep(f, skin, [[a0, b0], [a1, b0], [a1, b1], [a0, b1]], [[0, c], [-edge * 0.4, c - deep * 0.3], [-edge, c - deep]], { closed: true });
  k.m.poly(f, skin, [[a0 + edge, b0 + edge, c - deep], [a1 - edge, b0 + edge, c - deep], [a1 - edge, b1 - edge, c - deep], [a0 + edge, b1 - edge, c - deep]]);
}

/** Face from (a0, b0) to (a1, b1) at depth c with sunk panels {a0, a1, b0, b1}. */
export function panelled(k, f, skin, a0, a1, b0, b1, c, panels, deep = 0.018) {
  k.m.face(f, skin, [[a0, b0], [a1, b0], [a1, b1], [a0, b1]], panels.map(p => [[p.a0, p.b0], [p.a0, p.b1], [p.a1, p.b1], [p.a1, p.b0]]), c);
  panels.forEach(p => sunk(k, f, skin, p, c, deep));
}

/** Pilaster with a base of `foot`, panelled shaft and capital. */
export function pilaster(k, f, skin, a0, a1, b0, b1, out, foot = skin) {
  const base = 0.4;
  block(k, f, foot, a0 - 0.03, a1 + 0.03, b0, b0 + base, out + 0.03);
  const [l, h] = [b0 + base, b1 - 0.14];
  k.m.box(f, skin, a0, a1, l, h, 0, out, { faces: "LR" });
  const p = Math.min(0.05, (a1 - a0) * 0.24);
  panelled(k, f, skin, a0, a1, l, h, out, k.detail ? [{ a0: a0 + p, a1: a1 - p, b0: l + p, b1: h - p }] : [], 0.014);
  ledge(k, f, skin, a0, a1, h, out, [[0, 0], [0.012, 0], [0.012, 0.025], [0, 0.03], [0, 0.05], ...curve([0, 0.05], [0.035, 0.09]), [0.045, 0.09], [0.045, 0.14], [-out, 0.14]]);
}

/** Cornice of a door or window: moulding with returns and a sloped cover; plain: it is never seen from close by. */
export function hood(k, f, skin, a0, a1, b, c, out, { cover = skin, plain = false } = {}) {
  const h = 0.12;
  ledge(k, f, skin, a0, a1, b, c, plain || !k.detail
    ? [[0, 0], [out * 0.76, h * 0.66], [out, h * 0.76], [out, h]]
    : [[0, 0], [0.02, 0], [0.02, 0.02], ...curve([0.02, 0.02], [out * 0.72, h * 0.62]), [out * 0.76, h * 0.62], [out * 0.76, h * 0.7], [out, h * 0.76], [out, h]]);
  const [l, r, z] = [a0 - out, a1 + out, c + out];
  k.m.poly(f, cover, [[l, b + h, z], [r, b + h, z], [r - out, b + h + out * 0.32, 0], [l + out, b + h + out * 0.32, 0]]);
  k.m.poly(f, cover, [[l, b + h, 0], [l, b + h, z], [l + out, b + h + out * 0.32, 0]]);
  k.m.poly(f, cover, [[r, b + h, z], [r, b + h, 0], [r - out, b + h + out * 0.32, 0]]);
  k.core?.poly(laid(f, b + h * 0.8), { bucket: "core" }, [[l, -z + 0.03, 0], [r, -z + 0.03, 0], [r, 0, 0], [l, 0, 0]]);
}

export const LINING = 0.15;  // so far behind the face of the wall ends the lining of a street door
const LEAF = 0.25;           // and there its leaves hang
/**
 * What the street sees of a doorway besides its surround: lining, door stop, threshold and the step of the plan. `o`:
 * the opening in face coordinates; f: frame with its origin below the middle of the door; from: how far behind the face
 * the lining begins.
 */
export function doorway(k, f, o, skin, stone, from = 0) {
  const { m } = k;
  const [w, y0, y1] = [o.width / 2, o.b, o.b + o.height + (o.over || 0)];
  const door = o.b + o.height;
  m.sweep(f, skin, [[w, y0], [w, y1], [-w, y1], [-w, y0]], [[0, -from], [0, -LINING]]);
  // The stop hides the joint beside the leaves too, where the light lining of the room would shine through.
  const [stop, end, joint] = [-0.014, -LEAF + 0.002, -0.0015];
  m.sweep(f, skin, [[w, y0], [w, door], [-w, door], [-w, y0]], [[0, -LINING], [stop, -LINING], [stop, end], [joint, end], [joint, end - 0.014]]);
  shutLeaves(k, f, w, y0, door);
  m.poly(laid(f, y0), stone, [[-w, -0.03, 0], [w, -0.03, 0], [w, LINING, 0], [-w, LINING, 0]]);
  // A low bar in front of the leaves: the floor there belongs to the room and is much brighter than what lies outside.
  m.box(f, stone, -w - stop, w + stop, y0, y0 + 0.018, end, -LINING + 0.02, { faces: "FKT", bevel: 0.006 });
  m.box(f, stone, -w - 0.02, w + 0.02, y0 - 0.1, y0, -from, 0.03, { faces: "FLRB" });
  const [s, h, deep] = [w + 0.35, 0.08, 0.38];  // as `step` of layout.js
  m.sweep(laid(f, 0), stone, [[-s, from], [-s, -deep], [s, -deep], [s, from]], [[0, 0], [0, h - 0.022], [-0.007, h - 0.007], [-0.022, h]]);
  m.poly(laid(f, h), stone, [[-s + 0.022, -deep + 0.022, 0], [s - 0.022, -deep + 0.022, 0], [s - 0.022, from, 0], [-s + 0.022, from, 0]]);
}

/**
 * Shut leaves that stand in the doorway for as long as the rooms, which bring the real ones, are not drawn. In a locked door
 * they stand for ever and look as good as real ones.
 */
function shutLeaves(k, f, w, b0, b1) {
  const { m, d, skins } = k;
  const door = doorsOf(d, 0).find(q => q.kind === "street");
  const joints = () => {
    // Dark joints around and between the leaves, for people who look from the side too.
    const [a, z] = [w + 0.15, -LEAF - 0.03];
    m.poly(f, shaded(skins.leaf, 0.3), [[-a, b0, z], [a, b0, z], [a, b1 + 0.15, z], [-a, b1 + 0.15, z]]);
    m.poly(laid(f, b0), skins.step, [[-w, LINING, 0], [w, LINING, 0], [w, LEAF + 0.04, 0], [-w, LEAF + 0.04, 0]]);
  };
  if (door.opening.locked) {
    drawDoors({ ...k, skins: { streetDoor: skins.leaf } }, [door], () => () => k.weather.clean);
    joints();
    return;
  }
  const glazed = d.style === "kafe";
  const rows = glazed ? [[0.24, 0.72], [0.86, b1 - b0 - 0.13]] : [[0.2, 0.66], [0.8, 1.72], [1.86, b1 - b0 - 0.13]];
  const stile = 0.12;
  m.extra(() => {
    for (const { hinge, dir, size } of door.leaves) {
      const joint = -hinge - dir * size;               // seen from the street
      const [l, r] = dir > 0 ? [joint + 0.003, w] : [-w, joint - 0.003];
      const panels = rows.map(([p, q]) => ({ a0: l + stile, a1: r - stile, b0: b0 + p, b1: b0 + q }));
      panelled(k, f, skins.leaf, l, r, b0 + 0.012, b1, -LEAF, panels);
      if (glazed) m.poly(f, skins.pane, [[l + stile, b0 + 0.86, -LEAF], [r - stile, b0 + 0.86, -LEAF], [r - stile, panels[1].b1, -LEAF], [l + stile, panels[1].b1, -LEAF]]);
      const a = dir > 0 ? l + stile / 2 : r - stile / 2;
      m.box(f, skins.gold, a - 0.01, a + 0.01, b0 + 0.99, b0 + 1.21, -LEAF, -LEAF + 0.05, { faces: "FLR" });
    }
    joints();
  });
}

/** Light above a street door: bar, panes and a dark hall behind them. It is only for the street, rooms do not have it. */
export function transom(k, f, o, skin, { panes = 5 } = {}) {
  const { m, detail } = k;
  const [w, b0, b1] = [o.width / 2, o.b + o.height, o.b + o.height + o.over];
  m.box(f, skin, -w, w, b0, b0 + 0.08, -LINING, -0.03, { faces: "FTB", bevel: detail ? 0.012 : 0 });
  const [l, h] = [b0 + 0.08, b1];
  const z = -0.075;
  m.sweep(f, skin, [[-w, l], [w, l], [w, h], [-w, h]], [[0.005, z], [-0.035, z], [-0.045, z - 0.012], [-0.045, z - 0.03]], { closed: true });
  m.poly(f, paint(0x14171a, 0.9), [[-w, l, -LINING], [w, l, -LINING], [w, h, -LINING], [-w, h, -LINING]]);
  if (detail) m.poly(f, { bucket: "glass", color: [1, 1, 1] }, [[-w, l, z - 0.02], [w, l, z - 0.02], [w, h, z - 0.02], [-w, h, z - 0.02]]);
  for (let i = 1; i < panes; i += 1) {
    const a = -w + 0.045 + ((w * 2 - 0.09) * i) / panes;
    m.box(f, skin, a - 0.011, a + 0.011, l, h, z - 0.025, z - 0.004, { faces: "FLR" });
  }
}

/** Board with the name of the building: a picture of `region` on a frame of `skin`, centred on (a, b). */
export function board(k, f, a, b, width, height, c, region = "name") {
  const [l, r, t, u] = [a - width / 2, a + width / 2, b - height / 2, b + height / 2];
  k.m.poly(f, k.skins.print, [[l, t, c], [r, t, c], [r, u, c], [l, u, c]], { uv: [[0, 0], [1, 0], [1, 1], [0, 1]].map(p => k.prints.uv(region, ...p)) });
}

/** Wrought iron lantern on a curved arm; (a, b) is where the arm leaves the wall. */
export function lantern(k, f, a, b) {
  const { m, skins, detail } = k;
  const out = 0.27;
  const iron = skins.iron;
  const g = shifted(f, a, b);
  m.lathe(g, iron, [0, 0, 0], [[0.052, 0], [0.052, 0.012], [0.03, 0.022], [0.012, 0.03]], { segments: detail ? 12 : 6, axis: "c" });
  const bends = detail ? 8 : 3;
  const arm = Array.from({ length: bends + 1 }, (_, i) => { const t = (i / bends) * Math.PI; return [0, 0.1 * Math.sin(t) + 0.02 * t, 0.02 + out * (1 - Math.cos(t)) / 2]; });
  m.tube(g, iron, arm, 0.0085, { sides: detail ? 6 : 4 });
  if (detail) m.tube(g, iron, Array.from({ length: 9 }, (_, i) => { const t = (i / 8) * 4.4; const r = 0.045 * (1 - i / 11); return [0, 0.045 + r * Math.sin(t) * 0.9, 0.06 + r * Math.cos(t)]; }), 0.006, { sides: 4 });
  const [z, top] = [0.02 + out, 0.045];
  const prism = (y0, w0, y1, w1, s, { closed = false, tones = null } = {}) => {
    const p = (w, y) => [[-w, y, z + w], [w, y, z + w], [w, y, z - w], [-w, y, z - w]];
    const [lo, hi] = [p(w0, top + y0), p(w1, top + y1)];
    for (let i = 0; i < 4; i += 1) m.poly(g, s, [lo[i], lo[(i + 1) % 4], hi[(i + 1) % 4], hi[i]], { tones });
    if (closed) m.poly(g, s, [...lo].reverse());
  };
  prism(-0.09, 0.1, -0.02, 0.022, iron, { closed: true });  // roof
  prism(-0.02, 0.022, 0.02, 0.016, iron);
  prism(-0.33, 0.05, -0.31, 0.062, iron, { closed: true }); // foot
  prism(-0.31, 0.055, -0.2, 0.069, skins.lamp, { tones: [0.95, 0.95, 1.3, 1.3] });  // glass that glows, most in its middle
  prism(-0.2, 0.069, -0.09, 0.083, skins.lamp, { tones: [1.3, 1.3, 0.5, 0.5] });
  if (!detail) return;
  for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    m.tube(g, iron, [[x * 0.056, top - 0.31, z + y * 0.056], [x * 0.085, top - 0.09, z + y * 0.085]], 0.0065, { sides: 4 });
  }
  m.lathe(g, iron, [0, top - 0.355, z], [[0, 0], [0.014, 0.012], [0.02, 0.025]], { segments: 6 });
}

const CARD = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
const PETALS = [[0xe8323c, 0xf0565a], [0xf0609a, 0xf48fb4], [0xf0643c, 0xf58462]].map(pair => pair.map(hex => paint(hex).color));

/**
 * Box with geraniums in front of a window sill, from a0 to a1 with its bottom at height b.
 * near: it can be seen from close by; through: one also sees it from behind, out of the window.
 */
export function flowerBox(k, f, a0, a1, b, seed, { near = false, through = false } = {}) {
  const { m, skins } = k;
  const detail = near && k.detail;
  const [c0, c1, h] = [0.02, 0.19, 0.14];
  const back = through ? "K" : "";
  m.box(f, skins.planter, a0, a1, b, b + h, c0, c1, { faces: `FLRB${back}`, bevel: 0.01 });
  m.box(f, skins.planter, a0 - 0.006, a1 + 0.006, b + h - 0.028, b + h, c1 - 0.004, c1 + 0.008, { faces: `FLRTB${back}`, bevel: 0.004 });
  m.poly(laid(f, b + h - 0.02), paint(0x2c2119, 0.95), [[a0, -c1 + 0.01, 0], [a1, -c1 + 0.01, 0], [a1, -c0, 0], [a0, -c0, 0]]);
  shadowBoard(k, f, a0, a1, b + 0.01, b + h + 0.1, c1 - 0.05);
  let s = seed;
  const rnd = () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  // Leaves and heads of flowers are pictures of radius r that look out of the box; the light on them is that of the whole bush.
  const card = (region, x, y, z, r, look, color) => {
    const [ta, tb, turn] = [look[0] + (rnd() - 0.5) * 1.3, look[1] + (rnd() - 0.5) * 1.2, rnd() * 6.28];  // to the side, up, in itself
    const u = [Math.cos(ta), 0, -Math.sin(ta)];
    const v = [-Math.sin(ta) * Math.sin(tb), Math.cos(tb), -Math.cos(ta) * Math.sin(tb)];
    const [cs, sn] = [Math.cos(turn) * r, Math.sin(turn) * r];
    const pts = CARD.map(([p, q]) => [x, y, z].map((o, j) => o + u[j] * (p * cs - q * sn) + v[j] * (p * sn + q * cs)));
    const n = [Math.sin(ta) * 0.6, 0.62, Math.cos(ta) * 0.6];
    const [normals, uv] = [pts.map(() => n), CARD.map(([p, q]) => k.prints.uv(region, (p + 1) / 2, (q + 1) / 2))];
    m.poly(f, { ...skins.print, color }, pts, { normals, uv });
    if (through) m.poly(f, { ...skins.print, color }, pts.reverse(), { normals, uv: uv.reverse() });
  };
  const wide = a1 - a0;
  const bush = (x) => 0.17 * (0.62 + 0.38 * Math.sin(x * 11 + seed));  // how high the leaves grow
  const leaves = Math.round(wide * (detail ? 125 : 48));
  for (let i = 0; i < leaves; i += 1) {
    const x = a0 + 0.01 + rnd() * (wide - 0.02);
    const up = rnd();
    const y = b + h - 0.03 + up * bush(x);
    const over = up < 0.1 ? 0.035 : 0;  // some hang over the edge
    const tone = 0.5 + 0.45 * up;
    card("leaf", x, y - over, c0 + 0.03 + rnd() * 0.16 + over, (detail ? 0.026 : 0.036) + rnd() * 0.014, [(rnd() - 0.5) * 1.6, 0.75], [tone * (0.8 + 0.2 * rnd()), tone, tone * 0.9]);
  }
  const petals = PETALS[seed % 3];
  const heads = Math.round(wide * (detail ? 10 : 8));
  for (let i = 0; i < heads; i += 1) {
    const x = a0 + ((i + 0.2 + rnd() * 0.6) * wide) / heads;
    const [y, z] = [b + h + (detail ? 0.06 + rnd() * 0.15 : bush(x) * (0.6 + 0.4 * rnd())), c0 + 0.05 + rnd() * 0.13];  // without stalks they sit on the leaves
    if (detail) m.tube(f, paint(0x4a6b32, 0.75), [[x, b + h, z - 0.02], [x, y, z]], 0.003, { sides: 3 });
    for (const look of detail ? [[-0.6, 0.3], [0.6, 0.3], [0, 1.2]] : [[0, 0.5]]) card("blossom", x, y, z + 0.004, (detail ? 0.034 : 0.042) + (i % 3) * 0.004, look, petals[i % 2]);
  }
}
