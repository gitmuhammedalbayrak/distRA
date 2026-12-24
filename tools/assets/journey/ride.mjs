// Pictures of the ride for the page: adds the blur of what passes, shrinks and compresses.
// Usage: node journey/ride.mjs <dir with the rendered pictures> <out dir> [name ...]
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const [, , from, out, ...wanted] = process.argv;
const SHUTTER = 1 / 45;      // seconds
const EDGE = 16;             // pixels beyond both ends of a strip, as in land.py
const HAZE = [201, 217, 230].map(c => (c / 255) ** 2.2);       // colour of the fog in the city
const DENSE = 0.00035;                                         // how much of it lies in one metre of air
/** length: metres until a strip repeats, as in land.py and sea.py. wide: width of the stored picture. speed: metres per
    second, as in world3d-journey.css. soft: share of the height over which the upper edge fades into what lies behind.
    haze: its share, or how far away the upper and the lower edge of the picture are. gain: makes it brighter.
    foot: what is left of red, green and blue at the lower edge, so that it meets the next strip without a line. */
const LAND = { speed: 13 };
const SEA = { speed: 7, soft: 0.09 };
const STRIPS = {
  field: { ...LAND, length: 92, wide: 2600, quality: 72, haze: 0.06 },
  grove: { ...LAND, length: 52, wide: 1500, quality: 64 },
  wall: { ...LAND, length: 27, wide: 1100, quality: 60 },
  road: { ...LAND, length: 24, wide: 700, quality: 62 },
  verge: { ...LAND, length: 19, wide: 900, quality: 56, gain: 1.5 },
  front: { ...LAND, length: 14, wide: 560, quality: 52, gain: 1.6, shutter: 1 / 30 },
  coast: { speed: 0, length: 1000, wide: 1900, quality: 66, haze: 0.22 },
  sea_far: { ...SEA, length: 420, wide: 1000, quality: 60, soft: 0.5, haze: [1500, 190], foot: [0.73, 0.8, 0.88] },
  sea_beyond: { ...SEA, length: 150, wide: 1400, quality: 58, haze: [230, 72] },
  sea_mid: { ...SEA, length: 80, wide: 1400, quality: 56, haze: [80, 38] },
  sea_near: { ...SEA, length: 44, wide: 1300, quality: 56 },
  sea_front: { ...SEA, length: 26, wide: 900, quality: 52 },
};
const LIN = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
const toByte = (v) => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)));

/** Pixels as linear light that is already weighted with their coverage, so that they can be averaged. */
function linear(data, { width, height }, gain = 1) {
  const px = new Float32Array(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] / 255;
    for (let c = 0; c < 3; c += 1) px[i + c] = LIN[data[i + c]] * a * gain;
    px[i + 3] = a;
  }
  return { px, w: width, h: height };
}
/** The same from a file. edge: so many pixels are cut off at both ends. */
async function light(file, edge = EDGE, gain = 1) {
  const { width, height } = await sharp(file).metadata();
  const inner = { left: edge, top: 0, width: width - 2 * edge, height };
  const { data, info } = await sharp(file).extract(inner).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return linear(data, info, gain);
}

/** Average over `size` pixels to the side; the picture goes on where it began. */
function blurAlong({ px, w, h }, size) {
  const outPx = new Float32Array(px.length);
  const reach = Math.max(0, size / 2);
  const whole = Math.floor(reach);
  const rest = reach - whole;
  for (let y = 0; y < h; y += 1) {
    for (let c = 0; c < 4; c += 1) {
      const at = (x) => px[(y * w + ((x % w) + w) % w) * 4 + c];
      let sum = 0;
      for (let k = -whole; k <= whole; k += 1) sum += at(k);
      for (let x = 0; x < w; x += 1) {
        outPx[(y * w + x) * 4 + c] = (sum + rest * (at(x - whole - 1) + at(x + whole + 1))) / (2 * reach + 1);
        sum += at(x + whole + 1) - at(x - whole);
      }
    }
  }
  return { px: outPx, w, h };
}

/** Back to a normal picture. The colour of clear pixels follows their neighbours, so no dark edges appear when it shrinks. */
function picture({ px, w, h }) {
  const data = Buffer.alloc(px.length);
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    for (let c = 0; c < 3; c += 1) data[i + c] = a > 0.002 ? toByte(px[i + c] / a) : 0;
    data[i + 3] = Math.round(a * 255);
  }
  return { data, raw: { width: w, height: h, channels: 4 } };
}

/** Shrinks to the side only, by averaging whole areas in linear light. */
function narrow({ px, w, h }, wide) {
  const outPx = new Float32Array(wide * h * 4);
  const k = w / wide;
  for (let x = 0; x < wide; x += 1) {
    const [a, b] = [x * k, (x + 1) * k];
    for (let s = Math.floor(a); s < b; s += 1) {
      const part = (Math.min(b, s + 1) - Math.max(a, s)) / k;
      for (let y = 0; y < h; y += 1) for (let c = 0; c < 4; c += 1) outPx[(y * wide + x) * 4 + c] += px[(y * w + (s % w)) * 4 + c] * part;
    }
  }
  return { px: outPx, w: wide, h };
}

/** Mixes distant haze into the colours and lets the upper edge fade out. The lowest rows, which lie behind the next strip,
    are left clear: browsers that repeat a picture mix them into its upper edge. */
function air({ px, w, h }, { haze: share = 0, soft = 0, foot = [1, 1, 1] } = {}) {
  for (let y = 0; y < h; y += 1) {
    const v = (y + 0.5) / h;
    const haze = Array.isArray(share) ? 1 - Math.exp(-DENSE / ((1 - v) / share[0] + v / share[1])) : share;
    const fade = y >= h - 2 ? 0 : soft ? Math.min(1, v / soft) : 1;
    const k = fade * fade * (3 - 2 * fade);
    for (let i = y * w * 4; i < (y + 1) * w * 4; i += 4) {
      const a = px[i + 3];
      for (let c = 0; c < 3; c += 1) px[i + c] = (px[i + c] * (1 - haze) + HAZE[c] * a * haze) * k * (1 + (foot[c] - 1) * v);
      px[i + 3] = a * k;
    }
  }
  return { px, w, h };
}

const kb = (file) => `${(fs.statSync(file).size / 1024).toFixed(0)} KB`;
const wants = (name, file = name) => (!wanted.length || wanted.includes(name)) && fs.existsSync(path.join(from, `${file}.png`));
async function store(name, image, options) {
  const to = path.join(out, `${name}.webp`);
  await image.webp({ effort: 6, smartSubsample: true, ...options }).toFile(to);
  const { width, height } = await sharp(to).metadata();
  console.log(name, `${width}x${height}`, kb(to));
}

fs.mkdirSync(out, { recursive: true });
for (const [name, s] of Object.entries(STRIPS)) {
  // The sea has two moments, which the page fades into each other.
  for (const file of name.startsWith("sea") ? [`${name}_a`, `${name}_b`] : [name]) {
    if (!wants(name, file)) continue;
    const image = air(await light(path.join(from, `${file}.png`), EDGE, s.gain), s);
    const blur = (s.speed * (s.shutter ?? SHUTTER) * image.w) / s.length;
    const { data, raw } = picture(narrow(blurAlong(image, blur), Math.min(s.wide, image.w)));
    await store(file, sharp(data, { raw }), { quality: s.quality, alphaQuality: 80 });
  }
}

/** Pictures that need no blur. change: works on the sharp pipeline of the source. */
async function plain(name, options, change = (s) => s) {
  if (wants(name)) await store(name, change(sharp(path.join(from, `${name}.png`))), options);
}
const raw = async (file) => sharp(path.join(from, `${file}.png`)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
/** Pictures that share one frame of the page need one size, or they do not fit over each other. */
async function lieOver(...files) {
  const [a, b] = await Promise.all(files.map(file => sharp(path.join(from, `${file}.png`)).metadata()));
  if (a.width !== b.width || a.height !== b.height) throw new Error(`${files}: ${a.width}x${a.height} and ${b.width}x${b.height}`);
}

await plain("sky", { quality: 82 }, s => s.removeAlpha());
for (const [name, quality] of [["mountains", 52], ["ridge", 46]]) {
  if (!wants(name)) continue;
  const { data, raw } = picture(air(await light(path.join(from, `${name}.png`), 0)));
  await store(name, sharp(data, { raw }).resize({ width: 1900 }), { quality, alphaQuality: 80 });
}

for (const name of ["bus", "bus_home"]) {
  await plain(name, { quality: 76, alphaQuality: 90 });
  if (wants(`${name}_under`)) {                                      // a trace of shade reaches the borders: no line may end it
    await lieOver(name, `${name}_under`);
    const { data, info } = await raw(`${name}_under`);
    const soft = vignette({ data, raw: info }, [0.06, 0, 0.06, 0.06]);
    await store(`${name}_under`, sharp(soft.data, { raw: soft.raw }), { quality: 66, alphaQuality: 80 });
  }
  // How strongly each place mirrors the land that passes: panes much, paint a little.
  if (wants(`${name}_shine`, `${name}_glass`)) {
    await lieOver(name, `${name}_glass`);
    const [hull, panes] = [await raw(name), await raw(`${name}_glass`)];
    const { width, height } = hull.info;
    const mask = Buffer.alloc(width * height * 4, 255);
    for (let i = 0; i < width * height; i += 1) {
      const glass = panes.data[i * 4] / 255;
      const light = Math.min(1, hull.data[i * 4 + 1] / 150);        // black rubber and the mirrors stay as they are
      mask[i * 4 + 3] = Math.round(hull.data[i * 4 + 3] * (glass * 0.62 + (1 - glass) * 0.13 * light));
    }
    await store(`${name}_shine`, sharp(mask, { raw: { width, height, channels: 4 } }).resize({ width: Math.round(width * 0.75) }), { quality: 20, alphaQuality: 70 });
  }
}

/** The holes and nuts of the turning rim alone, as dark and light spots on nothing: the wheel below keeps its own light. */
if (wants("rim", "rim")) {
  const { data, info: { width: w, height: h } } = await raw("rim");
  const rings = new Map();
  const ringOf = (x, y) => Math.round(Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2));
  const each = (fn) => { for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) fn((y * w + x) * 4, ringOf(x, y)); };
  each((i, r) => { if (data[i + 3] > 250) (rings.get(r) ?? rings.set(r, []).get(r)).push(data[i + 1]); });
  const usual = new Map([...rings].map(([r, all]) => [r, all.sort((a, b) => a - b)[Math.floor(all.length * 0.5)]]));
  const spots = Buffer.alloc(data.length);
  each((i, r) => {
    const off = data[i + 3] > 250 && r < w * 0.4 ? data[i + 1] - (usual.get(r) ?? data[i + 1]) : 0;
    spots.fill(off > 0 ? 255 : 0, i, i + 3);
    spots[i + 3] = Math.round(Math.min(1, Math.max(0, Math.abs(off) - 6) / 120) * 215);
  });
  await store("rim", sharp(spots, { raw: { width: w, height: h, channels: 4 } }), { quality: 60, alphaQuality: 90 });
}

/** What passes behind the eye and shows in glass and paint: the farmland under a pale sky, blurred, each as strong as glass mirrors it. */
if (wants("mirror", "field")) {
  const [w, h] = [1000, 120];
  const file = path.join(from, "field.png");
  const { width, height } = await sharp(file).metadata();
  const part = { left: EDGE, top: Math.round(height * 0.03), width: width - 2 * EDGE, height: Math.round(height * 0.85) };
  const { data, info } = await sharp(await sharp(file).extract(part).png().toBuffer()).resize(w, h, { fit: "fill" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { px } = blurAlong(linear(data, info), 9);
  const glass = Buffer.alloc(w * h * 4);
  for (let i = 0; i < px.length; i += 4) {
    const v = Math.min(1, Math.floor(i / 4 / w) / h * 1.35);         // the sky gets pale towards the horizon
    const land = px[i + 3];
    [[176, 232, 1], [203, 239, 1.02], [232, 242, 1.12]].forEach(([top, low, tint], c) => {
      const own = land > 0.01 ? toByte(px[i + c] / land * 0.8 * tint) + 14 : 0;
      glass[i + c] = Math.round((top + (low - top) * v) * (1 - land) + own * land);
    });
    glass[i + 3] = Math.round(150 - 26 * land);
  }
  await store("mirror", sharp(glass, { raw: { width: w, height: h, channels: 4 } }).blur(0.8), { quality: 56, alphaQuality: 60 });
}

/** What has to lie over one picture to turn it into the other, as clear as possible. */
async function difference(base, other) {
  const [a, b] = [await raw(base), await raw(other)];
  const { width, height } = a.info;
  const px = Buffer.alloc(width * height * 4);
  for (let i = 0; i < px.length; i += 4) {
    let cover = 0;
    for (let c = 0; c < 3; c += 1) {
      const [v, w] = [a.data[i + c], b.data[i + c]];
      cover = Math.max(cover, w > v ? (w - v) / (255 - v) : (v - w) / Math.max(1, v));
    }
    const seen = Math.max(0, cover - 0.05) / 0.95 * Math.min(a.data[i + 3], b.data[i + 3]) / 255;       // what is left of the noise goes
    for (let c = 0; c < 3; c += 1) px[i + c] = cover > 0.01 ? Math.min(255, Math.max(0, a.data[i + c] + (b.data[i + c] - a.data[i + c]) / cover)) : 128;
    px[i + 3] = Math.round(255 * seen);
  }
  return { data: px, raw: { width, height, channels: 4 } };
}

/** Lets the borders of a picture fade out. sides: share of the size at the left, top, right and bottom. */
function vignette({ data, raw: { width: w, height: h, channels } }, [left, top, right, bottom]) {
  const ramp = (v, soft) => { const t = soft ? Math.min(1, v / soft) : 1; return t * t * (3 - 2 * t); };
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const [u, v] = [(x + 0.5) / w, (y + 0.5) / h];
      data[(y * w + x) * 4 + 3] *= ramp(u, left) * ramp(1 - u, right) * ramp(v, top) * ramp(1 - v, bottom);
    }
  }
  return { data, raw: { width: w, height: h, channels } };
}

await plain("ferry", { quality: 74, alphaQuality: 90 });
if (wants("ferry_water", "ferry_water_with")) {
  const made = vignette(await difference("ferry_water_without", "ferry_water_with"), [0.08, 0, 0.05, 0.3]);
  // The water passes while what it mirrors stays: that blurs both.
  const { data, raw } = picture(blurAlong(linear(made.data, made.raw), made.raw.width / 110));
  await store("ferry_water", sharp(data, { raw }), { quality: 44, alphaQuality: 60 });
}
if (wants("foam", "foam_with")) {
  const { data, raw: size } = await difference("foam_without", "foam_with");
  const inner = { left: EDGE, top: 0, width: size.width - 2 * EDGE, height: size.height };
  await store("foam", sharp(data, { raw: size }).extract(inner), { quality: 40, alphaQuality: 60 });
}
/** Smoke of the funnel: a trail with cloudy edges, which goes on where it began. */
if (!wanted.length || wanted.includes("smoke")) {
  const [w, h] = [400, 72];
  const ease = (t) => { const k = Math.min(1, Math.max(0, t)); return k * k * (3 - 2 * k); };
  const chance = (x, y) => { const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return v - Math.floor(v); };
  /** Soft noise, 0..1, with so many clouds side by side. */
  const clouds = (x, y, count) => {
    const [u, v] = [(x / w) * count, (y / w) * count];
    const [i, j] = [Math.floor(u), Math.floor(v)];
    const at = (a, b) => chance((i + a) % count, j + b + count * 7);
    const row = (b) => at(0, b) + (at(1, b) - at(0, b)) * ease(u - i);
    return row(0) + (row(1) - row(0)) * ease(v - j);
  };
  const px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const thick = clouds(x, y, 14) * 0.55 + clouds(x, y, 31) * 0.3 + clouds(x, y, 67) * 0.15;
      const middle = 1 - Math.abs((2 * (y + 0.5)) / h - 1) ** 1.6;
      const light = 216 - 46 * ease(y / h) + 26 * (thick - 0.5);
      px.set([light, light * 0.99, light * 0.975, 255 * ease((thick * 0.9 + middle * 1.15 - 0.72) / 0.7)], (y * w + x) * 4);
    }
  }
  await store("smoke", sharp(px, { raw: { width: w, height: h, channels: 4 } }), { quality: 50, alphaQuality: 75 });
}
/** Rows of small pictures that are shown one after the other. */
for (const name of ["gull", "flag"]) {
  if (!wants(name, `${name}_0`)) continue;
  const files = Array.from({ length: 100 }, (_, i) => path.join(from, `${name}_${i}.png`)).filter(f => fs.existsSync(f));
  const { width, height } = await sharp(files[0]).metadata();
  const sheet = sharp({ create: { width: width * files.length, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(files.map((input, i) => ({ input, left: i * width, top: 0 })));
  await store(name, sharp(await sheet.png().toBuffer()), { quality: 70, alphaQuality: 85 });
}
