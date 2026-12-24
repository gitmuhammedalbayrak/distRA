// Stone gate of the palace and the library ("taç kapı"): a block in front of the wall with a niche in it, the door in the
// back of the niche below a flat arch of two stones, tiers of stalactites or a fluted shell above, an inscription and a
// row of palmettes on top.
import { shifted } from "./mesher.js";
import { block, board, doorway, laid, lantern, ledge } from "./fittings.js";
import { curve, lowArch, moveBy } from "./shapes.js";
import { shaded } from "./finishes.js";

/** The back of the niche lies this far behind the face of the wall. */
const RECESS = 0.1;
/** Steps of the arch of the niche; the flutes of the shell in it end on the same points. */
const STEPS = 26;

/** Edge of the niche from its lower right corner over the arch to the lower left. */
export const nicheLine = (p) => [[p.niche, 0], ...moveBy(lowArch(p.niche * 2, p.rise, STEPS), 0, p.spring), [-p.niche, 0]];

/**
 * f: frame with its origin on the ground below the middle of the door, o: the door. p: half (width), top, out (of the wall),
 * niche (half its width), spring and rise of its arch, name {b, width}, head "stalactites" | "shell", rosettes beside the arch
 * {a, b, r} or none.
 */
export function portal(k, f, o, p) {
  const { m, skins, detail } = k;
  const [H, T, P] = [p.half, p.top, p.out];
  const w = o.width / 2;
  const doorTop = o.b + o.height;
  const back = shifted(f, 0, 0, -RECESS);
  doorway(k, f, o, skins.marble, skins.step, RECESS);

  // The block, open where the niche is, with its flanks. One that is higher than the wall reaches back into the roof.
  const line = nicheLine(p);
  const eaves = k.d.top;
  const rear = T > eaves ? 1.2 : 0.02;
  m.face(f, skins.portal, [[-H, 0], ...[...line].reverse(), [H, 0], [H, T], [-H, T]], [], P);
  for (const [b0, b1, c] of [[0, Math.min(T, eaves), -0.02], [eaves, T, -rear]]) {
    if (b1 <= b0) continue;
    m.poly(f, skins.portal, [[-H, b0, c], [-H, b0, P], [-H, b1, P], [-H, b1, c]]);
    m.poly(f, skins.portal, [[H, b0, P], [H, b0, c], [H, b1, c], [H, b1, P]]);
  }
  m.poly(laid(f, T), skins.lead, [[-H, -P, 0], [H, -P, 0], [H, rear, 0], [-H, rear, 0]]);
  m.sweep(f, shaded(skins.portal, 0.92), line, [[0, P], [0, -RECESS]]);
  m.face(back, skins.portal, [[-p.niche, 0], [-w, 0], [-w, doorTop], [w, doorTop], [w, 0], ...line], []);

  flatArch(k, back, w, doorTop);
  const nh = p.name.width / k.prints.aspect("name");
  const inside = p.name.b < p.spring + p.rise;
  const plate = inside ? back : shifted(f, 0, 0, P);
  m.box(plate, skins.marble, -p.name.width / 2 - 0.07, p.name.width / 2 + 0.07, p.name.b - nh / 2 - 0.055, p.name.b + nh / 2 + 0.055, 0, 0.035, { faces: "FLRTB", bevel: 0.014 });
  board(k, plate, 0, p.name.b, p.name.width, nh, 0.039);
  if (p.head === "stalactites") stalactites(k, f, p); else shell(k, f, p);
  if (p.rosettes) for (const s of [-1, 1]) rosette(k, shifted(f, s * p.rosettes.a, p.rosettes.b, P), p.rosettes.r);

  // Mouldings: around the niche, as a frame near the edge of the block, below its top; colonnettes and lanterns.
  roll(k, f, line, P);
  const [rh, rt] = [H - 0.14, T - 0.3];
  m.sweep(f, skins.marble, [[rh, 0], [rh, rt], [-rh, rt], [-rh, 0]], [[0.05, P], [0.05, P + 0.02], [0.02, P + 0.035], [-0.02, P + 0.035], [-0.05, P + 0.02], [-0.05, P]]);
  ledge(k, f, skins.marble, -H, H, T - 0.2, P, [[0, 0], [0.03, 0], [0.03, 0.04], ...curve([0.03, 0.04], [0.1, 0.13]), [0.12, 0.13], [0.12, 0.2], [0, 0.2]]);
  for (const s of [-1, 1]) {
    const [l, r] = [p.niche - 0.012, H + 0.03].map(a => a * s).sort((q, t) => q - t);
    block(k, f, skins.step, l, r, 0, 0.42, P + 0.04);
    if (detail) colonnette(k, f, s * (p.niche - 0.045), P - 0.06, 0.42, p.spring);
    lantern(k, shifted(f, 0, 0, P), (s * (p.niche + H)) / 2, 2.35);
  }
  crest(k, shifted(f, 0, T, P + 0.05), H + 0.04);
  if (!k.core) return;
  const c = { bucket: "core" };
  k.core.face(f, c, [[-H, 0], ...[...line].reverse(), [H, 0], [H, T], [-H, T]], [], P - 0.05);
  for (const s of [-1, 1]) k.core.poly(f, c, [[s * (H - 0.04), 0, -0.1], [s * (H - 0.04), 0, P - 0.05], [s * (H - 0.04), T, P - 0.05], [s * (H - 0.04), T, -0.1]]);
  k.core.poly(laid(f, T - 0.05), c, [[-H, -P + 0.03, 0], [H, -P + 0.03, 0], [H, rear, 0], [-H, rear, 0]]);
}

/** Moulding around the edge of a niche in a face at depth c. */
export function roll(k, f, line, c) {
  k.m.sweep(f, k.skins.marble, line, k.detail
    ? [[0.13, c], [0.13, c + 0.014], [0.1, c + 0.03], [0.055, c + 0.03], [0.04, c + 0.012], [-0.004, c + 0.012], [-0.004, c - 0.03]]
    : [[0.13, c], [0.12, c + 0.03], [-0.004, c + 0.02], [-0.004, c - 0.03]]);
}

/** Lintel of wedge-shaped stones, light and red in turns, that lock into each other. */
function flatArch(k, f, w, b) {
  const { m, skins } = k;
  const n = 11;
  const [lo, hi, h, c] = [w, w + 0.14, 0.27, 0.03];
  for (let i = 0; i < n; i += 1) {
    const [a0, a1] = [-1 + (2 * i) / n, -1 + (2 * (i + 1)) / n];
    const skin = i % 2 ? skins.marble : skins.voussoir;
    m.poly(f, skin, [[a0 * lo, b, c], [a1 * lo, b, c], [a1 * hi, b + h, c], [a0 * hi, b + h, c]]);
    m.poly(f, skin, [[a0 * lo, b, 0], [a1 * lo, b, 0], [a1 * lo, b, c], [a0 * lo, b, c]]);
  }
  m.box(f, skins.marble, -hi - 0.03, hi + 0.03, b + h, b + h + 0.035, 0, 0.045, { faces: "FLRTB", bevel: 0.01 });
}

/** Tiers of small pointed cells: each tier hangs a little further out than the one below it. */
function stalactites(k, f, p) {
  const { m, skins, detail } = k;
  const tiers = detail ? 3 : 1;
  const [b0, b1] = [p.spring + 0.02, p.spring + p.rise + 0.03];
  const h = (b1 - b0) / tiers;
  const [c0, c1] = [-RECESS, p.out - 0.09];
  for (let i = 0; i < tiers; i += 1) {
    const b = b0 + h * i;
    const [rear, near] = [c0 + ((c1 - c0) * i) / tiers, c0 + ((c1 - c0) * (i + 1)) / tiers];
    const n = 11 + (i % 2);
    const step = (p.niche * 2) / 11;
    const from = -p.niche - (i % 2 ? step / 2 : 0);
    for (let j = 0; j < n; j += 1) {
      const [l, r] = [from + step * j, from + step * (j + 1)];
      const mid = (l + r) / 2;
      const half = lowArch(step * 0.9, h * 0.62, 8).map(([a, y]) => [a + mid, b + h * 0.2 + y]);
      const edge = [[mid + step * 0.45, b], ...half, [mid - step * 0.45, b]];
      m.face(f, skins.marble, [[l, b], ...[...edge].reverse(), [r, b], [r, b + h], [l, b + h]], [], near);
      for (let q = 0; q + 1 < edge.length; q += 1) {  // the hollow behind the edge
        const [e0, e1] = [edge[q], edge[q + 1]];
        const tone = 0.62 + 0.3 * Math.abs((e0[0] + e1[0]) / 2 - mid) / (step * 0.45);
        m.poly(f, shaded(skins.marble, tone), [[...e0, near], [...e1, near], [mid, b + h * 0.24, rear]]);
      }
    }
    m.poly(laid(f, b), shaded(skins.marble, 0.55), [[-p.niche, -rear, 0], [-p.niche, -near, 0], [p.niche, -near, 0], [p.niche, -rear, 0]]);
  }
}

/** Fluted half dome in the head of the niche. */
function shell(k, f, p) {
  const { m, skins, detail } = k;
  const path = moveBy(lowArch(p.niche * 2, p.rise, detail ? STEPS : 12), 0, p.spring);
  const hub = [0, p.spring + 0.05];
  const [c0, c1] = [-RECESS + 0.005, p.out - 0.05];
  const rings = detail ? [0.12, 0.45, 0.75, 1] : [0.12, 1];
  const at = (i, t) => {
    const q = path[i];
    const deep = 1 - Math.sqrt(1 - t * t);
    const groove = i % 2 ? 0.05 * Math.sin(Math.PI * Math.min(1, t * 0.9)) : 0;
    return [hub[0] + (q[0] - hub[0]) * t, hub[1] + (q[1] - hub[1]) * t, c0 + (c1 - c0) * deep - groove + 0.05];
  };
  for (let i = 0; i + 1 < path.length; i += 1) {
    for (let j = 0; j + 1 < rings.length; j += 1) {
      const pts = [at(i, rings[j]), at(i, rings[j + 1]), at(i + 1, rings[j + 1]), at(i + 1, rings[j])];
      // The few wide flutes of the low tier would turn black and white by turns.
      m.poly(f, shaded(skins.marble, i % 2 ? 0.8 : 0.92), pts, detail ? {} : { normals: pts.map(() => [0, 0.2, 1]) });
    }
  }
  m.lathe(f, skins.marble, [hub[0], hub[1], c0], [[0.2, 0], [0.2, 0.03], [0.1, 0.09], [0, 0.1]], { segments: 12, axis: "c", from: 0, to: Math.PI });
  m.box(f, skins.marble, -p.niche, p.niche, p.spring - 0.02, p.spring + 0.05, -RECESS, -RECESS + 0.07, { faces: "FTB", bevel: 0.012 });
}

/** Painted disc in a turned frame. */
function rosette(k, f, r) {
  const { m, skins } = k;
  const n = k.detail ? 18 : 8;
  m.lathe(f, skins.marble, [0, 0, 0], [[r + 0.045, 0], [r + 0.035, 0.02], [r + 0.008, 0.024], [r, 0.008]], { segments: n, axis: "c" });
  const disc = Array.from({ length: n }, (_, i) => { const t = (i / n) * Math.PI * 2; return [r * Math.cos(t), r * Math.sin(t), 0.008]; });
  if (k.detail) m.poly(f, { ...skins.ornament, scale: 0.247 / r, shift: [0.25, 0.75] }, disc);  // the upper left quarter of the sheet
  else m.poly(f, skins.print, disc, { uv: disc.map(p => k.prints.uv("tiles", (2.5 + (p[0] * 0.5) / r) / 6, (2.5 + (p[1] * 0.5) / r) / 6)) });  // one tile
}

/** Slender column with an hourglass at both ends in the corner of the niche. */
function colonnette(k, f, a, c, b0, b1) {
  const r = 0.042;
  const glass = (y, s) => [[r * 1.5, 0], [r * 1.5, 0.03], [r * 0.8, 0.085], [r * 1.35, 0.14], [r, 0.16]].map(([q, h]) => [q, y + s * h]);
  k.m.lathe(f, k.skins.marble, [a, 0, c], [...glass(b0, 1), ...glass(b1, -1).reverse()], { segments: 9 });
}

/** Row of palmettes, 2 `half` metres wide. */
export function crest(k, f, half) {
  const { m, skins, detail } = k;
  const n = Math.round((half * 2) / 0.29);
  const step = (half * 2) / n;
  const leaf = detail
    ? [[0.46, 0], [0.46, 0.045], [0.2, 0.08], [0.4, 0.13], [0.46, 0.19], [0.36, 0.225], [0.2, 0.2], [0.13, 0.235], [0, 0.3]]
    : [[0.46, 0], [0.42, 0.19], [0, 0.3]];
  const shape = [...leaf, ...leaf.slice(0, -1).reverse().map(([a, b]) => [-a, b])];
  for (let i = 0; i < n; i += 1) {
    const pts = shape.map(([x, y]) => [-half + step * (i + 0.5) + x * step, y]);
    m.face(f, skins.marble, pts, [], 0);
    if (!detail) continue;
    m.sweep(f, skins.marble, pts, [[0, -0.05], [0, 0]]);
  }
}
