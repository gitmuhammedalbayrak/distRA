// Lays walls out of single blocks: every block is cut from a photograph of dressed sandstone along its joints, given
// its own tone and placed in courses of our own, so that a wall of 3.6 m repeats nothing the eye could catch.
import sharp from "sharp";

export const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

export function random(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** Value noise that repeats after `period` cells. */
export function tileNoise(seed) {
  const hash = (x, y) => { let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1274126177)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };
  return (u, v, period, periodV = period) => {  // u, v in 0..1 over the tile
    const [x, y] = [u * period, v * periodV];
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const [p, q] = [x - i, y - j].map(t => t * t * (3 - 2 * t));
    const at = (a, b) => hash(((a % period) + period) % period, ((b % periodV) + periodV) % periodV);
    return (at(i, j) * (1 - p) + at(i + 1, j) * p) * (1 - q) + (at(i, j + 1) * (1 - p) + at(i + 1, j + 1) * p) * q;
  };
}

// Joints of Poly Haven "sandstone_blocks_08" at 2048 px: rows, and the upright joints of every course.
const ROWS = [-12, 409, 819, 1230, 1636, 2033];
const JOINTS = [[402, 1013, 1624], [93, 699, 1309], [352, 561, 1176, 1781], [234, 721, 964, 1494], [14, 595, 1211]];
const SRC = 2048;
const BLOCKS = JOINTS.flatMap((list, k) => list.map((x, i) => ({ x0: x, x1: i + 1 < list.length ? list[i + 1] : list[0] + SRC, y0: ROWS[k], y1: ROWS[k + 1] })));

export async function loadStone(files) {
  const raw = (f) => sharp(f).resize(SRC, SRC).removeAlpha().raw().toBuffer();
  const [color, normal, arm] = await Promise.all([raw(files.color), raw(files.normal), raw(files.arm)]);
  const mean = [0, 0, 0];
  for (let i = 0; i < color.length; i += 3 * 37) for (let c = 0; c < 3; c += 1) mean[c] += toLinear(color[i + c] / 255);
  const n = Math.ceil(color.length / (3 * 37));
  return { color, normal, arm, mean: mean.map(v => v / n) };
}

/** Picture under construction: linear colour and normal, both as floats. */
export function canvas(size) {
  return { size, rgb: new Float32Array(size * size * 3), nor: new Float32Array(size * size * 3).map((_, i) => (i % 3 === 2 ? 1 : 0)) };
}

/** Draws one block of w x h pixels at (x, y); a wider or narrower one is joined invisibly in its middle. */
function lay(out, stone, block, { x, y, w, h, tone, flip }) {
  const { size } = out;
  const bh = block.y1 - block.y0;
  const k = bh / h;
  const bw = (block.x1 - block.x0) / k;
  const blend = Math.min(w, bw) * 0.3;  // width of the seam
  const read = (buf, sx, sy, c) => buf[((((Math.round(sy) % SRC) + SRC) % SRC) * SRC + (((Math.round(sx) % SRC) + SRC) % SRC)) * 3 + c];
  for (let j = 0; j < h; j += 1) {
    for (let i = 0; i < w; i += 1) {
      const q = flip ? w - 1 - i : i;
      const t = clamp((q - w / 2) / blend + 0.5);
      const right = t * t * (3 - 2 * t);
      const sy = block.y0 + j * k;
      const [sl, sr] = [block.x0 + Math.min(q, bw - 1) * k, block.x1 - Math.min(w - 1 - q, bw - 1) * k - 1];
      const at = (((y + j) % size) * size + ((x + i) % size)) * 3;
      const ao = (read(stone.arm, sl, sy, 0) * (1 - right) + read(stone.arm, sr, sy, 0) * right) / 255;
      for (let c = 0; c < 3; c += 1) {
        const v = toLinear(read(stone.color, sl, sy, c) / 255) * (1 - right) + toLinear(read(stone.color, sr, sy, c) / 255) * right;
        out.rgb[at + c] = tone[c] * (v / stone.mean[c]) ** 1.5 * ao ** 1.2;
        const n = (read(stone.normal, sl, sy, c) * (1 - right) + read(stone.normal, sr, sy, c) * right) / 127.5 - 1;
        out.nor[at + c] = c === 0 && flip ? -n : n;
      }
    }
  }
}

/** A course of blocks across the whole width; `length` is the usual length of a block in pixels. */
export function course(out, stone, rnd, { y, h, length, tone }) {
  const { size } = out;
  const cuts = [];
  for (let x = Math.floor(rnd() * length); ; ) {
    cuts.push(x);
    x += Math.round(length * (rnd() < 0.16 ? 0.45 : 0.78 + rnd() * 0.55));
    if (x > cuts[0] + size - length * 0.4) break;
  }
  cuts.forEach((x, i) => {
    const w = (i + 1 < cuts.length ? cuts[i + 1] : cuts[0] + size) - x;
    const wide = BLOCKS.filter(b => ((b.x1 - b.x0) * h) / (b.y1 - b.y0) > w * 0.7);  // both halves must reach the seam
    const block = wide[Math.floor(rnd() * wide.length)];
    lay(out, stone, block, { x, y, w, h, tone: tone(rnd), flip: rnd() < 0.5 });
  });
}

/** Two courses of thin handmade bricks between thick beds of lime mortar. */
export function brickBand(out, rnd, { y, h, metre }) {
  const { size } = out;
  const n = tileNoise(91);
  const fine = tileNoise(17);
  const thick = Math.round(0.05 * metre);
  const bed = (h - 2 * thick) / 3;
  const mortar = [0.52, 0.44, 0.36];
  for (let j = 0; j < h; j += 1) for (let i = 0; i < size; i += 1) {
    const at = (((y + j) % size) * size + i) * 3;
    const g = 0.82 + 0.3 * fine(i / size, ((y + j) % size) / size, 512);
    for (let c = 0; c < 3; c += 1) out.rgb[at + c] = mortar[c] * g;
  }
  const height = new Float32Array(size * h);
  for (let row = 0; row < 2; row += 1) {
    const y0 = Math.round(bed + row * (thick + bed));
    const len = 0.3 * metre;
    const count = Math.round(size / (len + 0.03 * metre));
    const step = size / count;
    for (let b = 0; b < count; b += 1) {
      const x0 = Math.round(step * (b + row * 0.5));
      const w = Math.round(step - 0.028 * metre);
      const k = 0.72 + rnd() * 0.55;
      const hue = rnd();
      const tone = [0.36 * k, (0.15 + hue * 0.05) * k, (0.085 + hue * 0.045) * k];
      for (let j = -2; j < thick + 2; j += 1) for (let i = -3; i < w + 3; i += 1) {
        const [px, py] = [(x0 + i + size) % size, y + y0 + j];
        const rough = (n(px / size, (py % size) / size, 256) - 0.5) * 7;
        const edge = Math.min(i, w - 1 - i, j, thick - 1 - j) + rough * 0.6;
        const mix = clamp(edge / 2.2 + 0.4);
        if (mix <= 0) continue;
        const at = ((py % size) * size + px) * 3;
        const g = 0.78 + 0.44 * fine(px / size, (py % size) / size, 640);
        for (let c = 0; c < 3; c += 1) out.rgb[at + c] = out.rgb[at + c] * (1 - mix) + tone[c] * g * mix;
        const hj = y0 + j;
        if (hj >= 0 && hj < h) height[hj * size + px] = Math.max(height[hj * size + px], mix * 3.2 + (g - 1) * 2);
      }
    }
  }
  for (let j = 1; j + 1 < h; j += 1) for (let i = 0; i < size; i += 1) {
    const at = (((y + j) % size) * size + i) * 3;
    const dx = height[j * size + ((i + 1) % size)] - height[j * size + ((i + size - 1) % size)];
    const dy = height[(j + 1) * size + i] - height[(j - 1) * size + i];
    const l = Math.hypot(dx * 0.35, dy * 0.35, 1);
    out.nor[at] = (-dx * 0.35) / l;
    out.nor[at + 1] = (dy * 0.35) / l;
    out.nor[at + 2] = 1 / l;
  }
}

/** Small shell holes and grey weathering, as on the limestone of old Istanbul. */
export function weather(out, seed) {
  const { size, rgb } = out;
  const [a, b, c] = [tileNoise(seed), tileNoise(seed + 1), tileNoise(seed + 2)];
  const rnd = random(seed);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const [u, v] = [x / size, y / size];
    const cloud = a(u, v, 5) * 0.5 + b(u, v, 13) * 0.3 + c(u, v, 41) * 0.2;
    const k = 0.86 + 0.28 * cloud;
    const at = (y * size + x) * 3;
    rgb[at] *= k; rgb[at + 1] *= k * 1.002; rgb[at + 2] *= k * (0.97 + 0.06 * cloud);
  }
  for (let i = 0; i < size * size * 0.0011; i += 1) {
    const [x, y] = [Math.floor(rnd() * size), Math.floor(rnd() * size)];
    if (b(x / size, y / size, 9) < 0.4 + rnd() * 0.45) continue;
    const r = 0.5 + rnd() ** 3 * 2.6;
    const long = 0.8 + rnd() ** 2 * 1.6;
    for (let j = -3; j <= 3; j += 1) for (let q = -5; q <= 5; q += 1) {
      const d = Math.hypot(q / long, j) / r;
      if (d > 1.3) continue;
      const at = (((y + j + size) % size) * size + ((x + q + size) % size)) * 3;
      const k = 0.62 + 0.38 * clamp((d - 0.3) / 1);
      for (let c3 = 0; c3 < 3; c3 += 1) rgb[at + c3] *= k;
      out.nor[at] += (q / long / r) * 0.35 * (1.3 - d);
      out.nor[at + 1] -= (j / r) * 0.35 * (1.3 - d);
    }
  }
}

export async function save(out, size, base, { quality = 80, normal = 78 } = {}) {
  const n = out.size * out.size;
  const [c, m] = [Buffer.alloc(n * 3), Buffer.alloc(n * 3)];
  for (let i = 0; i < n * 3; i += 1) c[i] = Math.round(255 * toSrgb(clamp(out.rgb[i])));
  for (let i = 0; i < n; i += 1) {
    const l = Math.hypot(out.nor[i * 3], out.nor[i * 3 + 1], out.nor[i * 3 + 2]) || 1;
    for (let k = 0; k < 3; k += 1) m[i * 3 + k] = Math.round((out.nor[i * 3 + k] / l + 1) * 127.5);
  }
  const raw = { raw: { width: out.size, height: out.size, channels: 3 } };
  await sharp(c, raw).resize(size, size).webp({ quality, effort: 6 }).toFile(`${base}_c.webp`);
  await sharp(m, raw).resize(size, size).jpeg({ quality: normal, chromaSubsampling: "4:4:4", mozjpeg: true }).toFile(`${base}_n.jpg`);
}
