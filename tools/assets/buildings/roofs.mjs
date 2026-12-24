// Draws what lies on the roofs: rows of handmade round tiles that have seen a hundred winters, and sheets of lead. Both
// repeat; up in the picture is up the slope. Colours are linear while drawing.
import { random, tileNoise } from "./masonry.mjs";

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (p, q, t) => p.map((v, i) => v + (q[i] - v) * t);

/** Normals from heights in metres; `mx`, `my`: pixels per metre in both directions. */
function relief(out, height, mx, my) {
  const { size } = out;
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const at = y * size + x;
    const dx = ((height[y * size + ((x + 1) % size)] - height[y * size + ((x + size - 1) % size)]) * mx) / 2;
    const up = ((height[((y + size - 1) % size) * size + x] - height[((y + 1) % size) * size + x]) * my) / 2;
    const l = Math.hypot(dx, up, 1);
    out.nor[at * 3] = -dx / l;
    out.nor[at * 3 + 1] = -up / l;
    out.nor[at * 3 + 2] = 1 / l;
  }
}

/** Fired clay in the tones of one roof: most tiles are faded, some nearly burnt, a few new ones still orange. */
const CLAY = [
  [[0.5, 0.262, 0.15], 5], [[0.415, 0.196, 0.106], 5], [[0.6, 0.36, 0.215], 3], [[0.31, 0.132, 0.076], 3], [[0.205, 0.105, 0.068], 2], [[0.54, 0.2, 0.088], 1.4], [[0.45, 0.31, 0.2], 2],
];

/** Round tiles: `cols` x `rows` of them fill the picture, `metres` = its [width, height]. The gaps between are dark. */
export function roofTiles(out, { cols, rows, metres, seed }) {
  const { size, rgb } = out;
  const rnd = random(seed);
  const [cloud, fine, film, spots] = [1, 2, 3, 4].map(i => tileNoise(seed + i));
  const all = CLAY.reduce((s, c) => s + c[1], 0);
  const clay = () => { let t = rnd() * all; for (const [c, w] of CLAY) { t -= w; if (t <= 0) return c; } return CLAY[0][0]; };
  const tiles = Array.from({ length: cols * rows }, () => ({
    tone: mix(clay(), clay(), 0.3 * rnd()).map(v => v * (0.86 + rnd() * 0.26)),
    edge: (rnd() - 0.5) * 0.14, lean: (rnd() - 0.5) * 0.07, lichen: rnd() < 0.3 ? 0.5 + rnd() * 0.5 : rnd() * 0.25, soot: rnd() ** 2,
  }));
  const tile = (c, r) => tiles[(((r % rows) + rows) % rows) * cols + c];
  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const [u, v] = [x / size, 1 - (y + 0.5) / size];  // v grows up the slope
    const c = Math.floor(u * cols);
    const across = (u * cols - c) * 2 - 1;            // -1..1 over a column
    let r = Math.floor(v * rows);
    const frontOf = (q) => q + tile(c, q).edge + tile(c, q).lean * across + (fine(u, q / rows, 90, 1) - 0.5) * 0.03;
    if (v * rows < frontOf(r)) r -= 1; else if (v * rows >= frontOf(r + 1)) r += 1;
    const t = tile(c, r);
    const along = (v * rows - frontOf(r)) / (frontOf(r + 1) - frontOf(r));  // 0 at the lower edge that lies on the next tile
    const grain = fine(u, v, 420, 700) - 0.5;
    const blot = cloud(u, v, 26, 44) - 0.5;
    const at = (y * size + x) * 3;
    let k = 1 + grain * 0.24 + blot * 0.3;
    k *= 1 - 0.62 * smooth(0.8, 1, along) ** 1.5;            // shade below the tile above
    k *= 1 + 0.16 * (1 - smooth(0, 0.05, along));            // worn lower edge
    k *= 1 - 0.22 * smooth(0.45, 0.85, Math.abs(across));
    let color = t.tone.map(q => q * k);
    const dark = smooth(0.42, 0.85, film(u, v, 17, 30) * 0.65 + film(u, v, 60, 90) * 0.35 + t.soot * 0.24 + 0.1 * along);
    color = mix(color, [0.105, 0.088, 0.07].map(q => q * k), dark * 0.62);
    const crust = smooth(0.66, 0.78, spots(u, v, 150, 260) * 0.62 + spots(u, v, 44, 70) * 0.38 + t.lichen * 0.15);
    const pale = spots(u, v, 9, 13) > 0.55 ? [0.44, 0.42, 0.31] : [0.47, 0.35, 0.13];
    color = mix(color, pale.map(q => q * (0.8 + grain * 0.6)), crust * 0.55 * (1 - 0.5 * smooth(0.7, 1, along)));
    const gap = smooth(0.84, 0.92, Math.abs(across));
    color = mix(color, [0.075, 0.05, 0.036], gap);
    for (let i = 0; i < 3; i += 1) rgb[at + i] = color[i];
    height[y * size + x] = 0.017 * (1 - along) + (grain * 0.0004 + (fine(u, v, 120, 200) - 0.5) * 0.0013) + crust * 0.0008;
  }
  relief(out, height, size / metres[0], size / metres[1]);
}

/** Sheets of lead, dressed over the boards by hand: a white bloom where rain runs, dents, and laps every other metre. */
export function leadSheets(out, { cols, rows, metres, seed }) {
  const { size, rgb } = out;
  const rnd = random(seed);
  const [cloud, streak, fine, dents] = [1, 2, 3, 4].map(i => tileNoise(seed + i));
  const tone = Array.from({ length: cols * rows }, () => 0.9 + rnd() * 0.2);
  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const [u, v] = [x / size, 1 - (y + 0.5) / size];
    const c = Math.floor(u * cols);
    const row = v * rows + (c % 2 ? 0.5 : 0) + (fine(u, 0.5, 40, 1) - 0.5) * 0.008;
    const r = ((Math.floor(row) % rows) + rows) % rows;
    const along = row - Math.floor(row);                  // 0 at the lower lap
    const run = streak(u, v, 90, 3) * 0.55 + streak(u, v, 220, 5) * 0.45;
    const bloom = smooth(0.35, 0.8, cloud(u, v, 7, 5) * 0.55 + run * 0.45);
    let k = tone[r * cols + c] * (0.82 + 0.36 * bloom) * (1 + (fine(u, v, 300) - 0.5) * 0.12);
    k *= 1 - 0.4 * smooth(0.972, 1, along);
    k *= 1 + 0.12 * (1 - smooth(0, 0.012, along));
    const side = Math.min(u * cols - c, 1 - (u * cols - c));
    k *= 1 - 0.3 * (1 - smooth(0, 0.05, side));           // dirt beside the rolls
    const at = (y * size + x) * 3;
    rgb[at] = 0.255 * k * (1 + 0.05 * bloom);
    rgb[at + 1] = 0.272 * k * (1 + 0.05 * bloom);
    rgb[at + 2] = 0.29 * k;
    height[y * size + x] = 0.006 * (1 - along) + (dents(u, v, 11) - 0.5) * 0.02 + (dents(u, v, 29) - 0.5) * 0.007 + (fine(u, v, 200) - 0.5) * 0.0005;
  }
  relief(out, height, size / metres[0], size / metres[1]);
}

/** Uneven surface for everything that has one plain colour: old coats of paint, dust and wear, around a mean of `mean`. */
export function patina(out, { mean, seed }) {
  const { size, rgb } = out;
  const [a, b, c, d] = [1, 2, 3, 4].map(i => tileNoise(seed + i));
  let sum = 0;
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const [u, v] = [x / size, y / size];
    const soft = a(u, v, 4) * 0.45 + b(u, v, 11) * 0.33 + c(u, v, 31) * 0.22 - 0.5;
    const worn = smooth(0.62, 0.8, c(u, v, 57) * 0.5 + b(u, v, 19) * 0.5);
    const grain = d(u, v, 256) - 0.5;
    const k = 1 + soft * 0.34 - worn * 0.1 + grain * 0.1 + (c(u, v, 110) - 0.5) * 0.08;
    sum += k;
    rgb[(y * size + x) * 3] = k;
  }
  const scale = mean / (sum / (size * size));
  for (let i = 0; i < size * size; i += 1) for (let q = 2; q >= 0; q -= 1) rgb[i * 3 + q] = rgb[i * 3] * scale;
}
