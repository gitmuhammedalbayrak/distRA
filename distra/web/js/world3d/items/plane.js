// Small geometry of a floor plan and repeatable chance. Pure logic: every browser gets the same numbers.
// A `place` is {x, z, rot} (rot in radians, as three.js rotation.y); a `rect` is a place with width w and depth d.

/** Number from 0 to 1 that depends only on the given words. */
export function chance(...words) {
  const text = words.join("|");
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export const between = (from, to, ...words) => from + (to - from) * chance(...words);
export const oneOf = (list, ...words) => list[Math.floor(chance(...words) * list.length)];

/** Point (x, z) of a thing's own space (z: front) as a point of the room. */
export function outward(at, x, z) {
  const c = Math.cos(at.rot);
  const s = Math.sin(at.rot);
  return { x: at.x + x * c + z * s, z: at.z - x * s + z * c };
}
/** Point of the room in a thing's own space. */
export function inward(at, p) {
  const c = Math.cos(at.rot);
  const s = Math.sin(at.rot);
  const dx = p.x - at.x;
  const dz = p.z - at.z;
  return { x: dx * c - dz * s, z: dx * s + dz * c };
}

/** Do two rects overlap or come closer than `gap`? */
export function touch(a, b, gap = 0) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const far = (a.w + a.d + b.w + b.d) / 2 + 1.5 * Math.abs(gap);
  if (dx * dx + dz * dz > far * far) return false;           // most things are nowhere near each other
  const reach = (r, q) => (Math.abs(Math.cos(r.rot - q)) * r.w + Math.abs(Math.sin(r.rot - q)) * r.d) / 2;
  for (const q of [a.rot, a.rot + Math.PI / 2, b.rot, b.rot + Math.PI / 2]) {
    if (Math.abs(dx * Math.cos(q) - dz * Math.sin(q)) >= reach(a, q) + reach(b, q) + gap) return false;
  }
  return true;
}

const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
const cornersOf = (r) => CORNERS.map(([i, k]) => outward(r, (i * r.w) / 2, (k * r.d) / 2));
/** Does a rect lie inside the box {minX, maxX, minZ, maxZ}, at least `margin` away from its edges? */
export const inside = (r, box, margin = 0) => cornersOf(r).every(p => p.x >= box.minX + margin - 1e-6 && p.x <= box.maxX - margin + 1e-6
  && p.z >= box.minZ + margin - 1e-6 && p.z <= box.maxZ - margin + 1e-6);

/** Distance from point p along the unit vector d to a rect, or Infinity if the ray misses it. */
export function rayTo(p, d, rect) {
  const o = inward(rect, p);
  const e = inward({ x: 0, z: 0, rot: rect.rot }, d);
  let near = 0;
  let far = Infinity;
  for (const [from, dir, half] of [[o.x, e.x, rect.w / 2], [o.z, e.z, rect.d / 2]]) {
    if (Math.abs(dir) < 1e-9) {
      if (Math.abs(from) > half) return Infinity;
      continue;
    }
    const t0 = (-half - from) / dir;
    const t1 = (half - from) / dir;
    near = Math.max(near, Math.min(t0, t1));
    far = Math.min(far, Math.max(t0, t1));
  }
  return near <= far ? near : Infinity;
}

/** Boxes along the axes that cover a rect. A turned rect is cut into small pieces, so that one can walk past its corners. */
export function boxesOf(rect) {
  const s = Math.abs(Math.sin(rect.rot));
  const c = Math.abs(Math.cos(rect.rot));
  const box = (x, z, w, d) => {
    const hx = (w * c + d * s) / 2;
    const hz = (w * s + d * c) / 2;
    return { minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz };
  };
  if (Math.min(s, c) < 0.05) return [box(rect.x, rect.z, rect.w, rect.d)];
  const nx = Math.max(1, Math.round(rect.w / 0.25));
  const nz = Math.max(1, Math.round(rect.d / 0.25));
  const out = [];
  for (let i = 0; i < nx; i += 1) {
    for (let k = 0; k < nz; k += 1) {
      if (i > 0 && i < nx - 1 && k > 0 && k < nz - 1) continue;  // nobody gets to the middle
      const p = outward(rect, ((i + 0.5) / nx - 0.5) * rect.w, ((k + 0.5) / nz - 0.5) * rect.d);
      out.push(box(p.x, p.z, (rect.w / nx) * 0.8, (rect.d / nz) * 0.8));
    }
  }
  return out;
}
