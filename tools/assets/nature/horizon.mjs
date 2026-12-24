// Makes the ring of hills on the horizon from two panoramas: grassy mountains far away, a wooded ridge in front of
// them. The sky is cut away, and haze is laid over the land, more of it the further away it is.
// Usage: node nature/horizon.mjs <downloads/nature_hdri> <out.webp> [preview.jpg]
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const [, , src, out, preview] = process.argv;
const WIDTH = 4096;
const PER_DEGREE = WIDTH / 360;
const TOP = 15;               // degrees above the horizon; backdrop.js has the same two numbers
const BOTTOM = -3;
const HEIGHT = Math.round((TOP - BOTTOM) * PER_DEGREE);
const HAZE = [201, 217, 230];    // colour of the fog in the scene
const VALLEY = [146, 164, 150];  // haze over the low ground, in front of which the land ends
const LIGHT = 2;                 // light of the brightest value in the picture; backdrop.js has the same number

/**
 * from, to: columns of the panorama. at: direction of the left end in degrees, 0 = -z, 90 = +x. high: stretched upwards.
 * limit: what is brighter (rocks, dead trees, sky between the branches) is toned down.
 */
const LAYERS = [
  { file: "golden_gate_hills", from: 2330, to: 7430, at: -192, high: 1.3, haze: 0.42, light: 1.05, limit: 150,
    // One far ridge is as blue as the sky elsewhere, but it stands in front of white haze.
    sky: (r, g, b, x) => (x > 3060 && x < 3400 ? r > 165 : b > 168) },
  { file: "horn-koppe_spring", from: 0, to: 8192, at: 14, high: 1.25, haze: 0.3, light: 1.25, limit: 105, sky: (r, g, b) => b > 158 },
];
const STEEPEST = 6;  // rows by which the skyline may rise from one column to the next
const BLUR = 400;    // columns to each side, so that no single tree leaves its colour

/** Line between sky and land: the path from left to right with the least land above and sky below it. */
function skyline(data, w, rows, sky) {
  const cost = new Float32Array(w * rows);
  for (let x = 0; x < w; x += 1) {
    let below = 0;
    for (let y = rows - 1; y >= 0; y -= 1) { const i = (y * w + x) * 3; cost[y * w + x] = below; if (sky(data[i], data[i + 1], data[i + 2], x)) below += 1; }
    let above = 0;
    for (let y = 0; y < rows; y += 1) { const i = (y * w + x) * 3; cost[y * w + x] += above; if (!sky(data[i], data[i + 1], data[i + 2], x)) above += 1; }
  }
  const from = new Int8Array(w * rows);
  let last = Float32Array.from({ length: rows }, (_, y) => cost[y * w]);
  for (let x = 1; x < w; x += 1) {
    const next = new Float32Array(rows);
    for (let y = 0; y < rows; y += 1) {
      let best = Infinity;
      for (let d = -STEEPEST; d <= STEEPEST; d += 1) {
        const v = y + d >= 0 && y + d < rows ? last[y + d] + Math.abs(d) / 2 : Infinity;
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

async function layer({ file, from, to, at, high, haze, light, limit, sky }) {
  const photo = path.join(src, `${file}.jpg`);
  const { width, height } = await sharp(photo).metadata();
  const scale = width / 360;
  const top = Math.round(height / 2 - (TOP / high) * scale);
  const rows = Math.round(((TOP - BOTTOM) / high) * scale);
  const w = to - from;
  const { data } = await sharp(photo).extract({ left: from, top, width: w, height: rows }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const line = skyline(data, w, rows, sky);
  // Above the line the colour of the land goes on, invisible and blurred: so no light rim appears when the picture
  // shrinks, and trees that rise above the line have a colour to take on (backdrop.js).
  const above = new Float32Array(w * 3);
  for (let x = 0; x < w; x += 1) {
    for (let d = -BLUR; d <= BLUR; d += 1) {
      const near = Math.min(w - 1, Math.max(0, x + d));
      const i = (Math.min(rows - 1, line[near] + 3) * w + near) * 3;
      for (let k = 0; k < 3; k += 1) above[x * 3 + k] += data[i + k] / (2 * BLUR + 1);
    }
  }
  const colour = Buffer.alloc(w * rows * 3);
  const cover = Buffer.alloc(w * rows);
  for (let x = 0; x < w; x += 1) {
    // The cut-out ends softly where the piece of the panorama begins and ends.
    const side = w === width ? 1 : Math.min(1, x / 420, (w - 1 - x) / 420);
    for (let y = 0; y < rows; y += 1) {
      const j = y * w + x;
      const [r, g, b] = y > line[x] + 2 ? data.subarray(j * 3) : above.subarray(x * 3);
      const degrees = TOP - (y / rows) * (TOP - BOTTOM);
      const low = Math.min(1, Math.max(0, 1 - degrees / 4.5)) ** 2 * 0.85;
      const bright = (0.3 * r + 0.59 * g + 0.11 * b) * light;
      const gain = bright > limit ? light * (0.25 + (0.75 * limit) / bright) : light;
      [r, g, b].forEach((v, k) => { colour[j * 3 + k] = (v * gain * (1 - haze) + HAZE[k] * haze) * (1 - low) + VALLEY[k] * low; });
      cover[j] = y > line[x] + 1 ? 255 * side * side * (3 - 2 * side) : 0;
    }
  }
  const wide = Math.round((w / scale) * PER_DEGREE);
  // Colour and coverage shrink separately: in one picture the colour above the skyline would become black.
  const shrink = (bytes, channels) => sharp(bytes, { raw: { width: w, height: rows, channels } }).resize(wide, HEIGHT, { fit: "fill", kernel: "lanczos3" });
  const rgb = await shrink(colour, 3).raw().toBuffer();
  const alpha = await shrink(cover, 1).extractChannel(0).raw().toBuffer();
  // A piece that runs over the end of the ring goes on at the beginning.
  const left = Math.round((((at + 360) % 360) / 360) * WIDTH);
  return (x, y) => {
    const u = (x - left + WIDTH) % WIDTH;
    const i = y * wide + u;
    return u < wide ? [rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], alpha[i] / 255] : null;
  };
}

const times = (m, v) => m.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
const linear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const coded = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
/**
 * The page lays its tone curve (ACES as in three.js, exposure 0.62 outdoors) over the picture as over everything
 * else. This is the way back: from a colour on screen to the light that the curve turns into it.
 */
function lightOf(rgb) {
  const y = times([[0.64304, 0.31119, 0.04578], [0.05927, 0.93144, 0.00929], [0.00596, 0.06393, 0.93012]], Array.from(rgb, v => linear(v / 255)));
  const x = y.map((v) => {
    const a = 1 - 0.983729 * v;
    const b = 0.0245786 - 0.432951 * v;
    return (Math.sqrt(b * b + 4 * a * (0.000090537 + 0.238081 * v)) - b) / (2 * a);
  });
  return times([[1.76474, -0.67578, -0.08896], [-0.14703, 1.16025, -0.01322], [-0.03634, -0.16244, 1.19877]], x).map(v => (v * 0.6) / 0.62);
}

const layers = await Promise.all(LAYERS.map(layer));
const ring = Buffer.alloc(WIDTH * HEIGHT * 4);
for (let y = 0; y < HEIGHT; y += 1) {
  for (let x = 0; x < WIDTH; x += 1) {
    let [r, g, b, a] = [...HAZE, 0];
    for (const at of layers) {
      const c = at(x, y);
      if (!c) continue;
      const whole = c[3] + a * (1 - c[3]);
      const k = whole > 0 ? c[3] / whole : (a > 0 ? 0 : 1);
      [r, g, b, a] = [r + (c[0] - r) * k, g + (c[1] - g) * k, b + (c[2] - b) * k, whole];
    }
    ring.set([r, g, b, a * 255], (y * WIDTH + x) * 4);
  }
}
const image = (bytes) => sharp(bytes, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } });
if (preview) await image(ring).flatten({ background: "#7da5cf" }).jpeg({ quality: 88 }).toFile(preview);
for (let i = 0; i < ring.length; i += 4) lightOf(ring.subarray(i, i + 3)).forEach((v, k) => { ring[i + k] = 255 * coded(Math.min(1, Math.max(0, v / LIGHT))); });
await image(ring).webp({ quality: 74, alphaQuality: 85, effort: 6, smartSubsample: true, exact: true }).toFile(out);
console.log(path.basename(out), `${WIDTH}x${HEIGHT}`, (fs.statSync(out).size / 1024).toFixed(0), "KB");
