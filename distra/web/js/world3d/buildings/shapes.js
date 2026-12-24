// Outlines of openings and profiles of mouldings. Outlines are lists of [a, b] in metres, profiles are lists of
// [d, c] for mesher.sweep(): d away from the path, c towards the viewer.

const arc = (cx, cy, r, from, to, n) => Array.from({ length: n + 1 }, (_, i) => {
  const t = from + ((to - from) * i) / n;
  return [cx + r * Math.cos(t), cy + r * Math.sin(t)];
});

/** How far an arch of this kind rises above the straight part of an opening of width w. */
export const RISE = { flat: () => 0, round: w => w / 2, pointed: w => w * 0.6, bursa: w => Math.min(0.42, w * 0.18) };

/** Head of an opening from its right to its left springing point at height h. */
function head(kind, w, h, n) {
  const x = w / 2;
  const rise = RISE[kind](w);
  if (kind === "round") return arc(0, h, x, 0, Math.PI, n);
  let right = [[x, h]];
  if (kind === "pointed") {
    const e = (rise * rise - x * x) / w;
    right = arc(-e, h, x + e, 0, Math.acos(e / (x + e)), Math.ceil(n / 2));
  } else if (kind === "bursa") {
    const step = rise * 0.16;
    const r = rise - step;
    right = [...arc(x - r, h, r, 0, Math.PI / 2, Math.ceil(n / 3)), [x - r, h + rise]];
  }
  const left = right.map(([a, b]) => [-a, b]).reverse();
  return Math.abs(right[right.length - 1][0]) < 1e-6 ? [...right, ...left.slice(1)] : [...right, ...left];
}

/** Low arch with a soft point, as over Ottoman gates: from its right to its left springing point over the width w. */
export function lowArch(w, rise, n = 14) {
  const x = w / 2;
  const half = Array.from({ length: Math.ceil(n / 2) + 1 }, (_, i) => {
    const t = i / Math.ceil(n / 2);
    const s = 1 - t;
    return [s ** 3 * x + 3 * s * s * t * x + 3 * s * t * t * x * 0.5, rise * (3 * s * s * t * 0.62 + 3 * s * t * t * 0.86 + t ** 3)];
  });
  return [...half, ...half.slice(0, -1).reverse().map(([a, b]) => [-a, b])];
}

/** Outline of an opening without its bottom edge: from the lower right corner over the top to the lower left. */
export const overOpening = (w, h, kind, { steps, foot = 0 }) => [[w / 2, foot], ...head(kind, w, h, steps), [-w / 2, foot]];

/** Closed outline of an opening, counterclockwise from its lower left corner. */
export function outlineOf(w, h, kind, options) {
  const over = overOpening(w, h, kind, options);
  return [over[over.length - 1], ...over.slice(0, -1)];
}

/** Path moved sideways by d (to the right of its direction, which is outside for these outlines). */
export function offset(path, d) {
  const normal = (p, q) => { const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1; return [(q[1] - p[1]) / l, -(q[0] - p[0]) / l]; };
  return path.map((p, i) => {
    const a = i > 0 ? normal(path[i - 1], p) : null;
    const b = i + 1 < path.length ? normal(p, path[i + 1]) : null;
    if (!a || !b) { const n = a || b; return [p[0] + n[0] * d, p[1] + n[1] * d]; }
    const k = d / Math.max(0.3, 1 + a[0] * b[0] + a[1] * b[1]);
    return [p[0] + (a[0] + b[0]) * k, p[1] + (a[1] + b[1]) * k];
  });
}

export const moveBy = (path, a, b) => path.map(p => [p[0] + a, p[1] + b]);

/** Quarter round between two profile points: "ovolo" bulges, "cavetto" hollows. */
export function curve([d0, c0], [d1, c1], kind = "cavetto", n = 4) {
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = (i / n) * (Math.PI / 2);
    const [p, q] = kind === "cavetto" ? [1 - Math.cos(t), Math.sin(t)] : [Math.sin(t), 1 - Math.cos(t)];
    return [d0 + (d1 - d0) * p, c0 + (c1 - c0) * q];
  });
}
