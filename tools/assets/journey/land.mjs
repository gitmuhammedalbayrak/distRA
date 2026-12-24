// Sky and far hills for the ride, cut out of panoramas (public domain, see CREDITS.md).
// Usage: node journey/land.mjs <downloads/nature_hdri> <kloofendal tonemapped .jpg> <out dir>
import path from "node:path";
import sharp from "sharp";

const [, , photos, skyPhoto, out] = process.argv;
const HAZE = [201, 217, 230];   // colour of the fog in the city
const mix = (a, b, k) => a + (b - a) * k;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };

/** Pixels of a panorama between two directions (degrees from its left edge) and two heights over the horizon. */
async function cut(file, from, to, top, bottom) {
  const { width, height } = await sharp(file, { limitInputPixels: false }).metadata();
  const px = width / 360;
  const box = { left: Math.round(from * px), top: Math.round(height / 2 - top * px), width: Math.round((to - from) * px), height: Math.round((top - bottom) * px) };
  const data = await sharp(file, { limitInputPixels: false }).extract(box).removeAlpha().raw().toBuffer();
  return { data, w: box.width, h: box.height, px };
}

/** Line between sky and land: the path from left to right with the least land above and sky below it. */
function skyline({ data, w, h }, sky, step, stiff) {
  const cost = new Float32Array(w * h);
  for (let x = 0; x < w; x += 1) {
    let sum = 0;
    for (let y = h - 1; y >= 0; y -= 1) { const i = (y * w + x) * 3; cost[y * w + x] = sum; if (sky(data[i], data[i + 1], data[i + 2])) sum += 1; }
    sum = 0;
    for (let y = 0; y < h; y += 1) { const i = (y * w + x) * 3; cost[y * w + x] += sum; if (!sky(data[i], data[i + 1], data[i + 2])) sum += 1; }
  }
  const from = new Int8Array(w * h);
  let last = Float32Array.from({ length: h }, (_, y) => cost[y * w]);
  for (let x = 1; x < w; x += 1) {
    const next = new Float32Array(h);
    for (let y = 0; y < h; y += 1) {
      let best = Infinity;
      for (let d = -step; d <= step; d += 1) {
        const v = y + d >= 0 && y + d < h ? last[y + d] + stiff * Math.abs(d) : Infinity;
        if (v < best) { best = v; from[y * w + x] = d; }
      }
      next[y] = best + cost[y * w + x];
    }
    last = next;
  }
  const line = new Int32Array(w);
  line[w - 1] = last.indexOf(Math.min(...last));
  for (let x = w - 1; x > 0; x -= 1) line[x - 1] = line[x] + from[line[x] * w + x];
  return line;
}

/** Land without its sky; both ends fade out, so that the picture can stand next to itself. haze(degrees) 0..1. */
async function land({ file, from, to, top, bottom, sky, step, stiff, light, haze, fade }) {
  const photo = await cut(path.join(photos, `${file}.jpg`), from, to, top, bottom);
  const { data, w, h, px } = photo;
  const line = skyline(photo, sky, step, stiff);
  const rgba = Buffer.alloc(w * h * 4);
  for (let x = 0; x < w; x += 1) {
    const side = smooth(0, fade, x / px) * smooth(0, fade, (w - 1 - x) / px);
    // From the ground up, so that the sky between branches takes the colour of what grows below it.
    let i = ((h - 1) * w + x) * 3;
    for (let y = h - 1; y >= 0; y -= 1) {
      const here = (y * w + x) * 3;
      if (y > line[x] + 1 && (y > line[x] + 40 || !sky(data[here], data[here + 1], data[here + 2]))) i = here;
      const j = (y * w + x) * 4;
      const k = haze(top - y / px);
      for (let c = 0; c < 3; c += 1) rgba[j + c] = mix(Math.min(255, data[i + c] * light), HAZE[c], k);
      rgba[j + 3] = 255 * clamp01(y - line[x]) * side;
    }
  }
  return { rgba, w, h };
}

// A little soft, as everything that far away is while the camera follows the bus.
const png = ({ rgba, w, h }, name) => sharp(rgba, { raw: { width: w, height: h, channels: 4 } }).blur(1.2).png().toFile(path.join(out, `${name}.png`));

// The sky of the city, without its lowest part, where the photograph is dull.
{
  const [top, bottom] = [40, 0];
  const { data, w, h, px } = await cut(skyPhoto, 2, 92, top, bottom);
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const degrees = top - y / px;
    const k = 0.85 * (1 - smooth(-2, 11, degrees));
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 3;
      for (let c = 0; c < 3; c += 1) rgba[(y * w + x) * 4 + c] = mix(data[i + c], HAZE[c], k);
      rgba[(y * w + x) * 4 + 3] = 255;
    }
  }
  await png({ rgba, w, h }, "sky");
  console.log("sky", w, h);
}
const FAR = { file: "golden_gate_hills", from: 118, to: 226, top: 13, bottom: -2.5, step: 3, stiff: 5, light: 1.05, fade: 9,
  sky: (r, g, b) => (b - r > 50 && g > 118 && b > 148) || Math.min(r, g, b) > 150 || r + g + b > 520, haze: (d) => mix(0.44, 0.84, 1 - smooth(-1, 5, d)) };
const RIDGE = { file: "horn-koppe_spring", from: 0, to: 120, top: 8, bottom: -2.5, step: 6, stiff: 0.5, light: 1.25, fade: 5,
  sky: (r, g, b) => b > 158, haze: (d) => mix(0.34, 0.5, 1 - smooth(-1, 4, d)) };
for (const [name, spec] of Object.entries({ mountains: FAR, ridge: RIDGE })) {
  const made = await land(spec);
  await png(made, name);
  console.log(name, made.w, made.h);
}
