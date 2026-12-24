// What years and the place of a spot do to an outer wall, baked into one small picture per building: uneven tone,
// damp above the ground, runs of rain below cornices and sills (colour), and how much of the sky it sees (alpha).
import { createAtlas, fbm, noise } from "./atlas.js";

const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
/** Part of the light that a ledge reaching `out` metres takes from a wall `h` metres below it. */
const under = (h, out) => (h < 0 || out <= 0 ? 0 : 0.62 * (1 - h / Math.hypot(h, out)));
/** On the low tier nothing casts shadows: how far down the eaves shade a wall per metre, and how dark it is there. */
const SUN = { front: [1.97, 0.5], right: [1.34, 0.42] };
const ROOF = [12, 7];  // piece of roof that all slopes share, metres
const fold = (v, w) => { const t = ((v % (2 * w)) + 2 * w) % (2 * w); return t > w ? 2 * w - t : t; };

/**
 * Adds `light(a, b, c)` to the frames of the outer walls (facade.js sidesOf; `marks`: [left, right, bottom, top] of what lies
 * on a wall and darkens it around its edges). Returns {texture, clean: uv of an unspoilt spot, roof(i): light() of slope i}.
 */
export function weatherOf(d, sides, { stone, low }) {
  const atlas = createAtlas([[0.6, 0.6], [...ROOF, 5], ...sides.map(s => [s.width + 0.4, s.height + 0.2])], low ? 8 : 18);
  const [clean, roof, ...rects] = atlas.rects;
  clean.fill(() => [1, 1, 1, 1]);
  const seed0 = d.seed % 997;
  roof.fill((a, b) => {
    const moss = smooth(0.5, 0.8, fbm(a * 0.7, b * 0.6, seed0) + 0.22 * Math.exp(-b / 0.8)) * 0.5;
    const tone = 0.8 + 0.32 * fbm(a * 0.35 + 9, b * 0.3, seed0 + 2) - 0.1 * smooth(0.5, 0.9, noise(a * 5, b * 0.35, seed0 + 4));
    return [tone * (1 - 0.42 * moss), tone * (1 - 0.3 * moss), tone * (1 - 0.46 * moss), 1];
  });
  sides.forEach((side, i) => {
    const rect = rects[i];
    side.f.light = (a, b) => rect.uv(a + 0.2, b);
    const seed = seed0 + i * 31;
    const ledge = side.bay ? 0.3 : side.tower ? 0.4 : d.eaves;
    const ground = side.f.o[1] < 0.5;
    const top = side.height;
    const sills = side.openings.filter(o => o.type === "window").map(o => ({ l: o.a - o.width / 2 - 0.13, r: o.a + o.width / 2 + 0.13, b: o.b }));
    const shade = low && SUN[side.name];
    rect.fill((x, b) => {
      const a = x - 0.2;
      let tone = 0.9 + 0.17 * fbm(a * 0.42 + seed, b * 0.55, seed) + 0.05 * (noise(a * 3.1, b * 3.1, seed + 3) - 0.5);
      const foot = ground ? Math.exp(-b / (0.2 + 0.34 * noise(a * 1.4, 0.5, seed + 5))) : 0;
      let runs = smooth(0.5, 0.95, noise(a * 6.5, b * 0.22, seed + 9)) * Math.exp(-(top - b) / 0.9) * 0.5;
      for (const s of sills) {
        if (b > s.b || a < s.l - 0.2 || a > s.r + 0.2) continue;
        const near = Math.exp(-((Math.min(Math.abs(a - s.l), Math.abs(a - s.r)) / 0.07) ** 2)) + (a > s.l && a < s.r ? 0.35 * noise(a * 9, 1, seed) : 0);
        runs += near * Math.exp(-(s.b - b) / 0.55) * 0.42 * (0.4 + noise(a * 8, b * 0.7, seed + 11));
      }
      const dirt = Math.min(1, foot * 0.62 + runs * (stone ? 1.15 : 0.7));
      let sky = 1 - under(top - b, ledge) - (ground ? 0.22 * Math.exp(-b / 0.16) : 0);
      for (const n of side.nooks) sky *= 1 - 0.34 * Math.exp(-Math.abs(a - n) / 0.6);
      for (const [l, r, b0, b1] of side.marks || []) {
        const gap = Math.max(l - a, a - r, b0 - b, b - b1);
        if (gap > 0 && gap < 0.4) sky *= 1 - 0.42 * Math.exp(-gap / 0.09);
      }
      if (shade) tone *= shade[1] + (1 - shade[1]) * smooth(ledge * shade[0] - 0.12, ledge * shade[0] + 0.12, top - b);
      return [tone * (1 - 0.34 * dirt), tone * (1 - 0.33 * dirt), tone * (1 - 0.42 * dirt), Math.max(0.2, sky)];
    });
  });
  return { texture: atlas.texture(), clean: clean.uv(0.3, 0.3), roof: (i) => (a, b) => roof.uv(fold(a + i * 3.7, ROOF[0]), b) };
}
