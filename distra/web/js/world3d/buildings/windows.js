// Windows as seen from the street: casing, sill, reveal, glazed casements and what each style adds to them (louvred
// shutters, iron grilles, arches of alternating stone, lattices). Frames have their origin at the bottom centre of
// the opening on the face of the wall. `k` is the kit of a building: {m, core, detail, skins}.
import { hashOf } from "./style.js";
import { offset, outlineOf, overOpening } from "./shapes.js";
import { shaded } from "./finishes.js";
import { SHUTTER_SHADE } from "./pictures.js";

const LAP = 0.005;  // frames reach this far into the lining, so that no light shines through the joint
const BAR = 0.055;  // width of the timber frame in the opening
const GLASS = { bucket: "glass", color: [1, 1, 1] };
const steps = (k, o) => (k.detail ? (o.plain ? 10 : 18) : 8);

/** Thin board that only throws a shadow. */
export function shadowBoard(k, f, a0, a1, b0, b1, c) {
  k.core?.poly(f, { bucket: "core" }, [[a0, b0, c], [a1, b0, c], [a1, b1, c], [a0, b1, c]]);
}

/** Pane of old glass: every one hangs a little differently, so each mirrors another bit of the sky. */
function pane(k, f, pts, c) {
  const h = hashOf(`${f.o[0].toFixed(2)}|${pts[0].map(v => v.toFixed(2))}|${f.o[2].toFixed(2)}`);
  const tilt = [((h & 255) / 255 - 0.5) * 0.026, (((h >> 8) & 255) / 255 - 0.5) * 0.026, 1];
  k.m.poly(f, GLASS, pts.map(p => [p[0], p[1], c]), { normals: pts.map(() => tilt) });
}

/** Plaster with round panes in the head of a palace window (pictures.js); line: from its lower right corner to the lower left. */
function lattice(k, f, line, c) {
  const [w, foot] = [line[0][0] * 2, line[0][1]];
  const at = (region, z, pts, glow = 0) => k.m.poly(f, { ...k.skins.print, glow }, pts.map(([a, b]) => [a, b, z]), { uv: pts.map(([a, b]) => k.prints.uv(region, 0.5 + a / w, (b - foot) / (0.6 * w))) });
  at("outerHead", c, line);
  at(k.prints.innerHead, c - 0.03, [...line].reverse(), k.detail ? 0 : 0.1);  // on the low tier no light falls on it by itself
  k.core?.poly(f, { bucket: "core" }, line.map(([a, b]) => [a, b, c]));
}

/**
 * Timber frame with two casements in the opening, front side `depth` behind the wall face. The part above the
 * springing line of an arch becomes a fanlight or, with `plaster`, a lattice.
 */
export function glazing(k, f, o, depth, skin, { rows = 3, fake = false, plaster = false } = {}) {
  const { m, detail } = k;
  const [w, h] = [o.width, o.height];
  const z = -depth;
  const arched = o.head !== "flat";
  const inner = w / 2 - BAR;
  m.sweep(f, skin, outlineOf(w, h, o.head, { steps: steps(k, o) }), [[LAP, z], [-BAR, z], [-BAR, z - 0.07], [LAP, z - 0.07]], { closed: true });
  const low = BAR;
  const high = arched ? h - 0.03 : h - BAR;
  if (arched) {
    m.box(f, skin, -inner, inner, h - 0.035, h + 0.035, z - 0.07, z + 0.004, { faces: "FKTB" });
    shadowBoard(k, f, -inner, inner, h - 0.035, h + 0.035, z - 0.03);
  }
  for (const [a0, a1] of [[-inner, 0], [0, inner]]) {
    const st = detail ? 0.045 : 0.05;
    const rect = [[a0, low], [a1, low], [a1, high], [a0, high]];
    const stile = o.plain ? [[0, z - 0.012], [-st, z - 0.014], [-st, z - 0.055], [0, z - 0.055]] : [[0, z - 0.012], [-st + 0.008, z - 0.012], [-st, z - 0.02], [-st, z - 0.055], [0, z - 0.055]];
    m.sweep(f, skin, rect, detail ? stile : stile.slice(0, 3), { closed: true });
    const [x0, x1, y0, y1] = [a0 + st, a1 - st, low + st, high - st];
    const dy = (y1 - y0) / rows;
    for (let r = 0; r < rows; r += 1) {
      const q = y0 + dy * r;
      if (r) m.box(f, skin, x0, x1, q - 0.011, q + 0.011, z - 0.044, z - 0.021, { faces: !detail ? "F" : o.plain ? "FK" : "FKTB" });
      pane(k, f, [[x0, q], [x1, q], [x1, q + dy], [x0, q + dy]], z - 0.033);
    }
    // Shadow of the casement: its frame and bars.
    shadowBoard(k, f, a0, a0 + st, low, high, z - 0.03);
    shadowBoard(k, f, a1 - st, a1, low, high, z - 0.03);
    for (let r = 0; r <= rows; r += 1) shadowBoard(k, f, x0, x1, y0 + dy * r - 0.018, y0 + dy * r + 0.018, z - 0.03);
  }
  if (arched) {
    const over = overOpening(inner * 2, 0, o.head, { steps: steps(k, o) }).slice(1, -1).map(([a, b]) => [a, b * 0.955 + h + 0.035]);
    if (plaster) lattice(k, f, over, z - 0.02); else pane(k, f, over, z - 0.033);
    if (detail && !plaster) {
      for (const t of [0.25, 0.5, 0.75]) {
        const p = over[Math.round(t * (over.length - 1))];
        m.tube(f, skin, [[0, h + 0.03, z - 0.033], [p[0], p[1], z - 0.033]], 0.012, { sides: 3 });
      }
      const hub = overOpening(w * 0.28, 0, "round", { steps: 8 }).slice(1, -1);
      if (!o.plain) m.tube(f, skin, hub.map(([p, q]) => [p, h + 0.035 + q, z - 0.033]), 0.012, { sides: 3 });
    }
  }
  back(k, f, o, k.detail ? z - 0.1 : z - 0.04, fake);
}

/** Dim room with curtains behind the glass, shown while the real room is not drawn (`fake`: there is none, show it always). */
export function back(k, f, o, c, fake = false) {
  const line = outlineOf(o.width, o.height, o.head, { steps: 8 });
  const top = Math.max(...line.map(p => p[1]));
  const room = `room${hashOf(`${f.o[0].toFixed(1)}${f.o[1].toFixed(1)}${f.o[2].toFixed(1)}`) % k.prints.rooms}`;
  const draw = () => {
    k.m.poly(f, k.skins.print, line.map(p => [p[0], p[1], c]), { uv: line.map(p => k.prints.uv(room, p[0] / o.width + 0.5, p[1] / top)) });
    // From beside the window nobody shall look through between its frame and the picture.
    if (k.detail) k.m.sweep(f, shaded(k.skins.trim, 0.5), overOpening(o.width, o.height, o.head, { steps: 4 }), [[0, c + 0.07], [0, c]]);
  };
  if (fake) draw(); else k.m.extra(draw);
}

/** Moulded casing around the opening that also lines the reveal; profile from the outer edge inwards. */
export function casing(k, f, o, depth, skin, width = 0.11, proud = 0.035) {
  const near = [[width, 0], [width, proud * 0.75], [width - 0.02, proud * 0.75], [width - 0.03, proud], [0.028, proud], [0.012, proud * 0.6], [0, proud * 0.6], [0, -depth]];
  const plain = [[width, 0], [width - 0.01, proud], [0.02, proud], [0, proud * 0.5], [0, -depth]];
  k.m.sweep(f, skin, overOpening(o.width, o.height, o.head, { steps: steps(k, o) }), k.detail && !o.plain ? near : plain);
}

/** Sill that reaches `over` metres beyond the opening on both sides. */
export function sill(k, f, o, depth, skin, over = 0.13) {
  const [a, reach, thick] = [o.width / 2 + over, 0.09, 0.07];
  k.m.box(f, skin, -a, a, -thick, 0.004, -depth - 0.01, reach, { bevel: o.plain ? 0 : 0.012 });
  shadowBoard(k, f, -a, a, -thick * 0.6, -thick * 0.5, reach * 0.6);
}

/** One leaf of a louvred shutter from a0 to a1; c0: its back, shut: it stands in the opening, so that its edges are hidden. */
function shutter(k, f, skin, a0, a1, b0, b1, c0, { plain, shut = false }) {
  const { m, detail } = k;
  const c1 = c0 + 0.036;
  shadowBoard(k, f, a0, a1, b0, b1, c0 + 0.02);
  if (plain || !detail) {  // a picture of the slats
    const print = { ...k.skins.print, color: skin.color.map(v => v / SHUTTER_SHADE) };
    m.poly(f, print, [[a0, b0, c1], [a1, b0, c1], [a1, b1, c1], [a0, b1, c1]], { uv: [[0, 0], [1, 0], [1, 1], [0, 1]].map(p => k.prints.uv("shutter", ...p)) });
    if (!shut) m.box(f, skin, a0, a1, b0, b1, c0, c1, { faces: "LRB" });
    return;
  }
  const st = 0.055;
  const mid = b0 + (b1 - b0) * 0.46;
  const timber = { faces: shut ? "F" : "FLRTB", bevel: 0.006 };
  m.box(f, skin, a0, a0 + st, b0, b1, c0, c1, timber);
  m.box(f, skin, a1 - st, a1, b0, b1, c0, c1, timber);
  const inside = shaded(skin, 0.4);
  m.poly(f, inside, [[a0 + st, b0, c0 + 0.004], [a1 - st, b0, c0 + 0.004], [a1 - st, b1, c0 + 0.004], [a0 + st, b1, c0 + 0.004]]);
  for (const [p, q] of [[b0, b0 + 0.09], [mid - 0.04, mid + 0.04], [b1 - 0.07, b1]]) m.box(f, skin, a0 + st, a1 - st, p, q, c0, c1 - 0.004, { faces: "FTB" });
  for (const [p, q] of [[b0 + 0.09, mid - 0.04], [mid + 0.04, b1 - 0.07]]) {
    const n = Math.max(1, Math.round((q - p) / 0.052));
    const h = (q - p) / n;
    for (let i = 0; i < n; i += 1) {
      const b = p + h * i;
      m.poly(f, skin, [[a0 + st, b + 0.004, c1 - 0.008], [a1 - st, b + 0.004, c1 - 0.008], [a1 - st, b + h + 0.006, c0 + 0.008], [a0 + st, b + h + 0.006, c0 + 0.008]], { tones: [1.12, 1.12, 0.45, 0.45] });
    }
  }
}

/** Pair of shutters: closed, or folded back with leaves `wide` metres wide that lie `on` metres in front of the wall. */
export function shutters(k, f, o, skin, { closed = false, wide = 0, on = 0 } = {}) {
  const [w, h] = [o.width / 2, o.height];
  if (closed) {
    const look = { plain: o.plain, shut: true };
    shutter(k, f, skin, -w + 0.004, -0.003, 0.006, h - 0.004, -0.05, look);
    shutter(k, f, skin, 0.003, w - 0.004, 0.006, h - 0.004, -0.05, look);
    k.m.poly(f, shaded(skin, 0.15), [[-w, 0, -0.06], [w, 0, -0.06], [w, h, -0.06], [-w, h, -0.06]]);  // dark joints
    return;
  }
  const gap = 0.12;  // for the casing
  shutter(k, f, skin, -w - gap - wide, -w - gap, 0.004, h, on, o);
  shutter(k, f, skin, w + gap, w + gap + wide, 0.004, h, on, o);
  if (!k.detail || o.plain) return;
  for (const side of [-1, 1]) {  // holdback hooks
    const a = side * (w + gap + wide - 0.05);
    k.m.box(f, k.skins.iron, a - 0.008, a + 0.008, -0.045, 0.05, on + 0.03, on + 0.046);
  }
}

/** Wrought iron grille with knots where the bars cross, in front of the glass. */
export function grille(k, f, o, c, skin) {
  const [w, h, pitch] = [o.width, o.height, 0.19];
  const [nx, ny] = [Math.round(w / pitch), Math.round(h / pitch)];
  const bar = (p, q) => k.m.tube(f, skin, [[...p, c], [...q, c]], 0.0085, { sides: 3 });
  const [s, tip] = [0.021, c + 0.021];
  for (let i = 1; i < nx; i += 1) bar([-w / 2 + (w * i) / nx, 0], [-w / 2 + (w * i) / nx, h]);
  for (let j = 1; j < ny; j += 1) {
    const b = (h * j) / ny;
    bar([-w / 2, b], [w / 2, b]);
    if (!k.detail || o.plain) continue;
    for (let i = 1; i < nx; i += 1) {
      const a = -w / 2 + (w * i) / nx;
      const rim = [[a - s, b, c], [a, b - s, c], [a + s, b, c], [a, b + s, c]];
      rim.forEach((p, q) => k.m.poly(f, skin, [p, rim[(q + 1) % 4], [a, b, tip]]));
    }
  }
}

/** Field of painted tiles with their edge `size` inside a symmetrical arch: its line from the lower right corner to the lower left. */
export function tiles(k, f, line, c, size = 0.2) {
  const foot = Math.min(...line.map(p => p[1]));
  if (!k.detail) {  // the picture of the building has six by six tiles
    k.m.poly(f, k.skins.print, line.map(([a, b]) => [a, b, c]), { uv: line.map(([a, b]) => k.prints.uv("tiles", 0.5 + a / 1.4, (b - foot) / 1.4)) });
    return;
  }
  const scale = 0.125 / size;
  // Four by four tiles fill the upper right quarter of the sheet: each half of the field takes its own piece of it. The
  // middle of a tile lies on the axis.
  for (const side of [1, -1]) {
    const half = line.filter(([a]) => a * side > -1e-6);
    k.m.face(f, { ...k.skins.ornament, scale, shift: [side > 0 ? 0.5625 : 0.9375, 0.5 - foot * scale] }, side > 0 ? [[0, foot], ...half] : [...half, [0, foot]], [], c);
  }
}

/**
 * Ring of voussoirs in two alternating stones above an opening (path from right to left springing), `proud` metres in front of
 * the wall; a ring without `proud` lies in the wall.
 */
export function voussoirs(k, f, path, width, skins, { proud = 0, count = 13 } = {}) {
  const outer = offset(path, width);
  const lengths = path.map((p, i) => (i ? Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1]) : 0));
  const total = lengths.reduce((s, v) => s + v, 0);
  const at = (line, t) => {
    let left = t * total;
    for (let i = 1; i < path.length; i += 1) {
      if (left <= lengths[i] || i === path.length - 1) {
        const u = Math.min(1, left / (lengths[i] || 1));
        return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * u, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * u];
      }
      left -= lengths[i];
    }
    return line[0];
  };
  const joint = k.detail ? 0.03 : 0;
  const c = proud || 0.01;
  for (let i = 0; i < count; i += 1) {
    const skin = shaded(skins[i % 2], 0.88 + ((i * 7) % 5) * 0.05);
    const [t0, t1] = [(i + joint) / count, (i + 1 - joint) / count];
    const [p0, p1, q0, q1] = [at(path, t0), at(path, t1), at(outer, t0), at(outer, t1)];
    if (joint) k.m.poly(f, shaded(skins[1], 0.35), [[...at(path, i / count), 0.006], [...at(outer, i / count), 0.006], [...at(outer, (i + 1) / count), 0.006], [...at(path, (i + 1) / count), 0.006]]);
    k.m.poly(f, skin, [[...p0, c], [...q0, c], [...q1, c], [...p1, c]]);
    if (!proud) continue;
    k.m.poly(f, skin, [[...q0, 0], [...q1, 0], [...q1, c], [...q0, c]]);
    k.m.poly(f, shaded(skin, 0.86), [[...p0, 0], [...p0, c], [...p1, c], [...p1, 0]]);
  }
}
