// Pictures that look the same on every building, drawn once on a canvas (signs.js): dim rooms with curtains that stand behind
// the window panes while nobody is near, the leaf of a louvred shutter, painted tiles for the low tier, which does without
// the sheet of ornaments, stones for its plinths, leaves and blossoms for flower boxes, and the round panes in the heads of
// palace windows.
import { fbm, noise } from "./atlas.js";

/** Brightness of the timbers in the picture of a shutter: the colour of the mesh is divided by it. */
export const SHUTTER_SHADE = 0.7;

const step = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Draws point by point: paint(u, v) -> [r, g, b, a] in 0..255; u to the right and v down, 0..1. */
function points(ctx, [x, y, w, h], paint) {
  const img = ctx.createImageData(w, h);
  for (let j = 0; j < h; j += 1) for (let i = 0; i < w; i += 1) img.data.set(paint((i + 0.5) / w, (j + 0.5) / h), (j * w + i) * 4);
  ctx.putImageData(img, x, y);
}

/** Uneven old paint or stone: multiplies the picture by soft noise. */
export function age(ctx, [x, y, w, h], seed, strength = 0.12, scale = 26) {
  const img = ctx.getImageData(x, y, w, h);
  for (let j = 0; j < h; j += 1) for (let i = 0; i < w; i += 1) {
    const k = 1 - strength * 0.6 + strength * (fbm(i / scale, j / scale, seed) * 1.5 + 0.35 * noise(i / 2.1, j / 2.1, seed + 3)) - strength * 0.45;
    const at = (j * w + i) * 4;
    for (let c = 0; c < 3; c += 1) img.data[at + c] *= k;
  }
  ctx.putImageData(img, x, y);
}

/**
 * A dim room behind a window: a lamp and furniture hardly to be made out, and white curtains in folds: tied back at both
 * sides (kinds 0 and 1), closed net (2), half high on a rod (3).
 */
export function room(ctx, box, kind) {
  const seed = kind * 7 + 4;
  const lamp = [0.3 + 0.4 * noise(seed, 1), 0.4 + 0.08 * noise(seed, 2)];
  points(ctx, box, (u, v) => {
    const near = Math.exp(-(((u - lamp[0]) / 0.34) ** 2) - ((v - lamp[1]) / 0.2) ** 2);
    const shine = Math.exp(-(((u - lamp[0]) / 0.07) ** 2) - ((v - lamp[1]) / 0.035) ** 2);
    const picture = step(0.012, 0, Math.max(Math.abs(u - 0.76) - 0.1, Math.abs(v - 0.34) - 0.07));
    const chair = step(0.02, 0, v < 0.66 ? 0.66 - v : 0) * step(0.02, 0, Math.abs(u - 0.4) - 0.2);
    const wall = (26 + 20 * (1 - v) + 34 * near + 92 * shine) * (1 - 0.45 * picture) * (1 - 0.6 * chair) * (v > 0.82 ? 0.7 : 1);

    const side = Math.min(u, 1 - u);
    let cover, fold;
    if (kind < 2) {
      const tie = kind ? 0.7 : 0.6;
      const edge = v < tie ? 0.13 + 0.3 * (1 - step(0, tie, v)) : 0.13 + 0.07 * step(tie, 1, v);
      cover = 0.94 * step(edge, edge - 0.012, side);
      const s = side / edge;
      fold = 0.66 + 0.26 * Math.cos(s * 27 + 1.2 * Math.sin(v * 3 + seed)) + 0.08 * Math.cos(s * 61);
      fold *= 1 - 0.3 * Math.exp(-(((v - tie) / 0.03) ** 2));
    } else {
      const from = kind === 2 ? 0 : 0.44;
      cover = (kind === 2 ? 0.66 : 0.8) * step(from - 0.004, from + 0.004, v);
      fold = 0.72 + 0.2 * Math.cos(u * 74 + 1.5 * Math.sin(v * 2.3 + seed) + 2 * noise(u * 5, 3, seed)) + 0.08 * Math.cos(u * 150);
      if (kind === 3 && Math.abs(v - from) < 0.006) { cover = 1; fold = 0.5; }
    }
    const cloth = fold * (0.8 + 0.2 * v) * cover;
    return [wall * (1 - cover) + 214 * cloth, wall * 0.86 * (1 - cover) + 208 * cloth, wall * 0.68 * (1 - cover) + 194 * cloth, 255];
  });
}

/** Leaf of a louvred shutter, in grey: rails and stiles, and between them slats that are light at their lower edge. */
export function shutter(ctx, [x, y, w, h]) {
  const metre = h / 1.75;
  const bar = (v, a, b, wide, high) => {
    const c = Math.round(255 * Math.min(1, SHUTTER_SHADE * v) ** (1 / 2.2));
    ctx.fillStyle = `rgb(${c},${c},${c})`;
    ctx.fillRect(a, b, wide, high);
  };
  bar(1, x - 3, y, w + 6, h);  // wider, so that no neighbour shows at the edge of the small versions
  const stile = Math.round(0.055 * metre);
  for (const [from, to] of [[0.07, 0.905], [0.985, 1.66]]) {  // from the top, in metres
    const [top, high] = [Math.round(y + from * metre), Math.round((to - from) * metre)];
    const slat = high / Math.round((to - from) / 0.052);
    for (let row = 0; row < high; row += 1) {
      const t = ((row + 0.5) / slat) % 1;
      const shadow = row < 3 ? 0.6 : 1;  // of the rail above
      bar((t < 0.9 ? 0.36 + 1.05 * t : 0.8) * shadow, x + stile, top + row, w - stile * 2, 1);
    }
    bar(0.45, x + stile, top, 2, high);
  }
  age(ctx, [x - 3, y, w + 6, h], 31, 0.16, 40);
}

const GLASS = [["#ff8a6a", "#a4161c"], ["#fff3c4", "#d9921c"], ["#8fc0ff", "#1d3f9e"], ["#fffdf2", "#c9d6d2"], ["#a5f0b4", "#1c7a4c"]];
/**
 * Pointed head of a palace window ("revzen"): plaster with small round panes. The street sees them dark, the room sees coloured
 * glass with the day behind it. The arch is as wide as the box; its shape is that of "pointed" in shapes.js.
 */
export function roundPanes(ctx, [x, y, w, h], coloured) {
  ctx.fillStyle = coloured ? "#8b8170" : "#d8cdb6";
  ctx.fillRect(x, y, w, h);
  const [pitch, r] = [0.112, 0.043];  // in widths of the arch
  const disc = (a, b, size, fill) => { ctx.fillStyle = fill; ctx.beginPath(); ctx.arc(x + (0.5 + a) * w, y + h - b * w, size * w, 0, 7); ctx.fill(); };
  for (let row = 0; row < 6; row += 1) for (let i = -5; i <= 5; i += 1) {
    const [a, b] = [(i + (row % 2) / 2) * pitch, 0.068 + row * pitch * 0.866];
    if (Math.hypot(Math.abs(a) + 0.11, b / 0.955) > 0.6 - r) continue;
    // The edge of a hole: in shade towards the sun, lit on the other side.
    disc(a + 0.006, b + 0.006, r * 1.12, coloured ? "#5d5548" : "#8d836f");
    disc(a - 0.006, b - 0.006, r * 1.12, coloured ? "#aaa08c" : "#f1e8d6");
    const [cx, cy, R] = [x + (0.5 + a) * w, y + h - b * w, r * w];
    const shine = coloured ? ctx.createRadialGradient(cx, cy, 0, cx, cy, R) : ctx.createLinearGradient(cx, cy - R, cx, cy + R);
    const sky = 60 + 60 * noise(i * 3.7, row * 5.1, 9);  // each hangs a little differently and mirrors another bit of the sky
    const [from, to] = coloured ? GLASS[(Math.round((Math.abs(a) * 2) / pitch) + row * 2) % GLASS.length] : [`rgb(${sky},${sky * 1.12},${sky * 1.24})`, "#1b2024"];
    shine.addColorStop(0, from);
    shine.addColorStop(1, to);
    disc(a, b, r, shine);
  }
}

const PAINTS = { white: [233, 234, 226], blue: [40, 70, 142], green: [46, 132, 142], red: [176, 52, 42] };
/** Six by six tiles: tulips in a net of blue lines. */
export function tulipTiles(ctx, box) {
  points(ctx, box, (u, v) => {
    const [a, b] = [((u * 6) % 1) * 2 - 1, ((v * 6) % 1) * 2 - 1];  // one tile, -1..1
    let c = PAINTS.white;
    const cover = (paint, t) => { c = c.map((q, i) => q + (paint[i] - q) * t); };
    cover(PAINTS.blue, step(0.13, 0.05, Math.abs(Math.abs(a) - 0.5 - 0.5 * Math.cos(Math.PI * b)) / Math.hypot(1, 1.57 * Math.sin(Math.PI * b))));
    // The same flower stands in the middle of a tile and at its corners.
    for (const [x, y] of [[Math.abs(a), b], [1 - Math.abs(a), b - Math.sign(b)]]) {
      cover(PAINTS.green, step(1.15, 0.85, Math.hypot((x - 0.29) / 0.13, (y - 0.26 + 0.6 * (x - 0.26)) / 0.3)));
      cover(PAINTS.blue, step(1.2, 0.9, Math.hypot(x / 0.27, (y + 0.08) / 0.38)));
      cover(PAINTS.red, step(1.15, 0.8, Math.hypot(x / 0.12, (y + 0.16) / 0.22)));
    }
    const joint = Math.max(Math.abs(a), Math.abs(b)) > 0.97 ? 0.82 : 1;
    return [...c.map(q => q * joint), 255];
  });
}

/** Two courses of weathered blocks; the right end of the picture fits to the left one. */
export function plinthStones(ctx, box) {
  const [, , w, h] = box;
  const courses = [0, 1].map((row) => {  // where the blocks end, 0..1
    const ends = [];
    for (let at = 0; at < 1;) { at += 0.045 + 0.045 * noise(ends.length * 3.7, row * 5.3, 3); ends.push(at); }
    return ends.map(e => e / ends[ends.length - 1]);
  });
  points(ctx, box, (u, v) => {
    const row = v < 0.5 ? 0 : 1;
    const p = (u + row * 0.025) % 1;
    const i = courses[row].findIndex(e => p < e);
    const [from, to] = [courses[row][i - 1] || 0, courses[row][i]];
    const up = (v * 2) % 1;
    const rough = fbm((u * w) / 7, (v * h) / 7, 31);
    const joint = Math.min((p - from) * w, (to - p) * w, (up * h) / 2, ((1 - up) * h) / 2) - 2.6 * noise((u * w) / 12, (v * h) / 5, 17);  // pixels
    const warm = 0.12 * noise(i * 5.1, row * 3.3, 9);
    const k = (0.88 + 0.22 * noise(i * 7.3, row * 9.1, 5)) * (0.66 + 0.6 * rough) * (0.6 + 0.4 * step(-0.6, 1.6, joint));
    return [172 * k * (0.96 + warm), 158 * k, 132 * k * (1.06 - warm), 255];
  });
}

// Where there is no leaf or petal a trace of opacity stays, because a canvas forgets the colour of what cannot be seen
// and the edges would turn black.
const EMPTY = 8;

/** Leaf of a geranium: round, with a scalloped edge, a notch where its stalk begins, light veins and a darker ring. */
export function geraniumLeaf(ctx, box) {
  points(ctx, box, (u, v) => {
    const [x, y] = [u * 2 - 1, v * 2 - 1];
    const r = Math.hypot(x, y - 0.34);          // from the end of the stalk
    const t = Math.atan2(x, 0.34 - y);          // 0 towards the tip
    const lobes = Math.abs(Math.sin(t * 4.5));
    const rim = Math.hypot(x, y) - (0.86 + 0.07 * lobes + 0.03 * Math.abs(Math.sin(t * 13)));
    const notch = Math.abs(x) - (y - 0.3) * 0.42;
    const cover = step(0.03, -0.03, rim) * (y > 0.3 ? step(-0.03, 0.03, notch) : 1);
    const between = (((t / 0.62) % 1) + 1) % 1;  // 0 and 1 on a vein
    const vein = 0.5 * Math.exp(-((Math.min(between, 1 - between) * 0.62 * r / 0.022) ** 2)) * step(1.25, 0.2, r);
    const ring = 0.55 * Math.exp(-(((r - 0.62 - 0.05 * lobes) / 0.13) ** 2));
    const light = (0.8 + 0.16 * Math.sin(between * Math.PI) + 0.14 * noise(u * 7, v * 7, 4) + 0.1 * r) * (1 - vein);
    const mix = (green, brown, pale) => (green * (1 - ring) + brown * ring) * light + pale * vein;
    return [mix(96, 78, 168), mix(142, 78, 196), mix(58, 40, 112), Math.max(EMPTY, 255 * cover)];
  });
}

const FLOWERS = Array.from({ length: 13 }, (_, i) => {  // the first lies on top
  const r = Math.sqrt((i + 0.4) / 13);
  return { x: 0.66 * r * Math.cos(i * 2.4), y: 0.64 * r * Math.sin(i * 2.4), size: 0.34 - 0.03 * (i % 3), turn: i * 1.3, light: 1 - 0.34 * r * r };
});

/** Head of a geranium: a ball of small flowers with five petals, nearly white; the mesh gives it its colour. */
export function geraniumBlossom(ctx, box) {
  points(ctx, box, (u, v) => {
    const [x, y] = [u * 2 - 1, v * 2 - 1];
    for (const f of FLOWERS) {
      const [dx, dy] = [x - f.x, y - f.y];
      const r = Math.hypot(dx, dy) / f.size;
      const petal = Math.abs(Math.cos((Math.atan2(dy, dx) + f.turn) * 2.5));
      if (r > 0.52 + 0.48 * petal ** 0.55) continue;
      const eye = Math.exp(-((r / 0.13) ** 2));
      const c = 255 * (f.light * (0.62 + 0.34 * step(0.05, 0.75, r) - 0.2 * step(0.35, 0, petal) * step(0.1, 0.4, r)) * (1 - 0.12 * y) + 0.3 * eye);
      return [c, c, c, 255];
    }
    return [205, 205, 205, EMPTY];
  });
}
