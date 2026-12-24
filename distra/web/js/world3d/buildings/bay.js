// The bay above the street door ("cumba"): a small room under a gable roof that stands out over the street on brackets.
// It only exists outside; its windows always show curtains.
import { shifted, wallFrame, frameOf } from "./mesher.js";
import { planFrame, wallSheet } from "./facade.js";
import { curve } from "./shapes.js";
import { gableRoof } from "./roof.js";

const HALF = 1.72;
const OUT = 0.6;
const DEG = Math.PI / 180;
const PITCH = 29 * DEG;
const OVER = 0.3;      // how far its roof reaches over the side walls
const FRONT = 0.38;    // and over the front

/** Faces of the bay as in facade.js sidesOf(), for a building `d` whose street door is at x. */
export function bayOf(d, x) {
  const { z1 } = d.outer;
  const [y0, y1] = [d.top - 0.3, d.top + 1.28];
  const z = z1 + OUT;
  const window = (a) => ({ type: "window", a, b: 0.36, width: 0.84, height: 1.06, head: "flat", floor: 9 });
  const face = (name, f, width, more) => ({ name, f, width, height: y1 - y0, openings: [], parts: [[0, width]], nooks: [], marks: [], bay: true, ...more });
  const sides = [
    face("front", wallFrame("x", 1, z, x - HALF, x + HALF, y0), HALF * 2, { openings: [window(HALF - 0.68), window(HALF + 0.68)] }),
    face("left", wallFrame("z", -1, x - HALF, z1, z, y0), OUT, { nooks: [0] }),
    face("right", wallFrame("z", 1, x + HALF, z1, z, y0), OUT, { nooks: [OUT] }),
  ];
  const peak = y1 + 0.07 + HALF * Math.tan(PITCH);
  return { x, half: HALF, y0, y1, z, z1, peak, sides, gap: [x - HALF, x + HALF] };
}

/** Walls, moulded base, brackets and roof. main: what hipRoof() returned. Windows and boards come from the style (houses.js). */
export function buildBay(k, bay, main) {
  const { m, core, skins, detail } = k;
  const { x, y0, y1, z, z1, half } = bay;
  const low = y0 - 0.104;
  m.poly(frameOf([x - half, low, z1], [1, 0, 0], [0, 0, 1]), skins.soffit, [[0, 0, 0], [half * 2, 0, 0], [half * 2, OUT, 0], [0, OUT, 0]]);
  if (detail) for (let i = 1; i < 12; i += 1) m.box(frameOf([x - half, low, z1], [1, 0, 0], [0, 0, 1]), skins.soffit, (half * i) / 6 - 0.012, (half * i) / 6 + 0.012, 0, OUT, 0, 0.012, { faces: "FLR" });
  const around = [[x - half, -z1], [x - half, -z], [x + half, -z], [x + half, -z1]];
  m.sweep(planFrame(low - 0.005), skins.trim, around, [[-0.02, 0], [0.02, 0], [0.02, 0.035], ...curve([0.02, 0.035], [0.055, 0.1]), [0.055, 0.14], [0, 0.16]]);
  for (const s of [-1, 1]) bracket(k, frameOf([x + s * (half - 0.12), low, z1], [0, 0, 1], [0, 1, 0]), skins.trim, OUT - 0.04, 0.62);

  for (const side of bay.sides) wallSheet(m, side.f, side.boarded ? skins.siding : skins.wall, [0, side.width], 0, side.height, side.openings);

  // Gable wall, roof, and an ornament at its tip.
  const front = bay.sides[0].f;
  const h = y1 - y0;
  const rise = half * Math.tan(PITCH);
  m.poly(front, bay.sides[0].boarded ? skins.siding : skins.wall, [[0, h, 0.004], [half * 2, h, 0.004], [half, h + rise, 0.004]]);
  if (detail) fan(k, shifted(front, half, h + 0.12), 0.34);
  const eaves = y1 + 0.07 - OVER * Math.tan(PITCH);
  const peak = gableRoof(k, { x, z: z + FRONT, half: half + OVER, y: eaves, pitch: PITCH, main }, skins);
  if (detail) m.lathe(frameOf([x, peak - 0.12, z + FRONT - 0.02], [1, 0, 0], [0, 1, 0]), skins.trim, [0, 0, 0], [[0, -0.3], [0.03, -0.26], [0.02, -0.2], [0.035, -0.12], [0.035, 0.12], [0.02, 0.2], [0.045, 0.27], [0.03, 0.34], [0, 0.46]], { segments: 10 });
  if (!core) return;
  const c = { bucket: "core" };
  core.poly(front, c, [[0, -0.08, -0.04], [half * 2, -0.08, -0.04], [half * 2, h, -0.04], [half, h + rise, -0.04], [0, h, -0.04]]);
  for (const s of [-1, 1]) core.poly(frameOf([x + s * (half - 0.04), y0, z1 - 1.6], [0, 0, 1], [0, 1, 0]), c, [[0, 0.9, 0], [1.6, -0.08, 0], [1.6 + OUT, -0.08, 0], [1.6 + OUT, h, 0], [0, h, 0]]);
  core.poly(frameOf([x - half, low + 0.02, z1], [1, 0, 0], [0, 0, 1]), c, [[0, 0, 0], [half * 2, 0, 0], [half * 2, OUT, 0], [0, OUT, 0]]);
}

/** Curved timber bracket: f looks along the wall (a away from it, b up, origin at its upper inner corner). */
function bracket(k, f, skin, out, drop) {
  const { m, detail } = k;
  const thick = 0.09;
  const n = detail ? 8 : 3;
  const curved = Array.from({ length: n + 1 }, (_, i) => { const t = (i / n) * (Math.PI / 2); return [0.06 + (out - 0.06) * (1 - Math.cos(t)), -0.07 - (drop - 0.07) * (1 - Math.sin(t))]; });
  const outline = [[0, -drop], ...curved, [out, 0], [0, 0]];
  m.face(f, skin, outline, [], thick / 2);
  m.face(f, skin, outline, [], -thick / 2, { back: true });
  m.sweep(f, skin, [[0, -drop], ...curved, [out, 0]], [[0, -thick / 2], [0, thick / 2]]);
  if (detail) m.lathe(f, skin, [out - 0.045, -0.115, -thick / 2 - 0.012], [[0.05, 0], [0.05, thick + 0.024]], { segments: 10, axis: "c" });
}

/** Half round fan of carved rays in the gable. */
function fan(k, f, r) {
  const { m, skins } = k;
  const ring = (q, n = 14) => Array.from({ length: n + 1 }, (_, i) => { const t = (i / n) * Math.PI; return [q * Math.cos(t), q * Math.sin(t)]; });
  m.sweep(f, skins.trim, ring(r), [[0.03, 0], [0.03, 0.02], [0, 0.028], [-0.02, 0.02], [-0.02, 0]]);
  m.box(f, skins.trim, -r - 0.06, r + 0.06, -0.05, 0, 0, 0.04, { bevel: 0.01 });
  for (let i = 0; i < 7; i += 1) {
    const [t0, t1, t] = [(i / 7) * Math.PI, ((i + 1) / 7) * Math.PI, ((i + 0.5) / 7) * Math.PI];
    const at = (q, w, c) => [q * Math.cos(w), q * Math.sin(w), c];
    m.poly(f, skins.trim, [at(0.05, t, 0.012), at(r - 0.03, t0 + 0.04, 0.004), at(r - 0.03, t, 0.022)]);
    m.poly(f, skins.trim, [at(0.05, t, 0.012), at(r - 0.03, t, 0.022), at(r - 0.03, t1 - 0.04, 0.004)]);
  }
}
