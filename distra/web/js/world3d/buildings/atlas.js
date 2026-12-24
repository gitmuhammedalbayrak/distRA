// Small textures that are painted while a building is made: the light in its rooms and the weather on its walls.
// Every wall, floor or ceiling gets a rectangle whose outermost texel centres lie on its edges, so neighbours never
// bleed into each other.

const hash = (x, y, seed) => {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
};

const ease = (t) => t * t * (3 - 2 * t);

/** Smooth value noise, 0..1. */
export function noise(x, y, seed = 0) {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const [u, v] = [ease(x - i), ease(y - j)];
  const low = hash(i, j, seed) * (1 - u) + hash(i + 1, j, seed) * u;
  const high = hash(i, j + 1, seed) * (1 - u) + hash(i + 1, j + 1, seed) * u;
  return low * (1 - v) + high * v;
}
export const fbm = (x, y, seed = 0) => noise(x, y, seed) * 0.5 + noise(x * 2.1, y * 2.1, seed + 7) * 0.3 + noise(x * 4.3, y * 4.3, seed + 13) * 0.2;

const encode = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** Places rectangles of [width, height] metres into one picture with `density` texels per metre, or an own density each. */
export function createAtlas(sizes, density) {
  const rects = sizes.map(([w, h, own = density]) => ({ w, h, cols: Math.max(2, Math.round(w * own) + 1), rows: Math.max(2, Math.round(h * own) + 1) }));
  const area = rects.reduce((sum, r) => sum + r.cols * r.rows, 0);
  const width = Math.max(64, ...rects.map(r => r.cols), Math.ceil(Math.sqrt(area * 1.15) / 16) * 16);
  let [x, y, shelf] = [0, 0, 0];
  [...rects].sort((p, q) => q.rows - p.rows).forEach((r) => {
    if (x + r.cols > width) { x = 0; y += shelf; shelf = 0; }
    r.x = x;
    r.y = y;
    x += r.cols;
    shelf = Math.max(shelf, r.rows);
  });
  const height = Math.max(4, y + shelf);
  const data = new Uint8Array(width * height * 4);
  const clamp = (v) => Math.min(1, Math.max(0, v));
  rects.forEach((r) => {
    r.uv = (a, b) => [(r.x + 0.5 + clamp(a / r.w) * (r.cols - 1)) / width, (r.y + 0.5 + clamp(b / r.h) * (r.rows - 1)) / height];
    /** paint(a, b) -> [r, g, b, alpha] in linear 0..1; the colour is stored like sRGB to keep dark steps fine. from, to: only these rows. */
    r.fill = (paint, from = 0, to = r.rows) => {
      for (let j = from; j < Math.min(to, r.rows); j += 1) {
        for (let i = 0; i < r.cols; i += 1) {
          const c = paint((i / (r.cols - 1)) * r.w, (j / (r.rows - 1)) * r.h);
          const at = ((r.y + j) * width + r.x + i) * 4;
          const dither = hash(i, j, 5) - 0.5;
          for (let k = 0; k < 3; k += 1) data[at + k] = Math.min(255, Math.max(0, Math.round(255 * encode(clamp(c[k])) + dither)));
          data[at + 3] = Math.round(255 * clamp(c[3] ?? 1));
        }
      }
    };
  });
  return {
    rects, width, height,
    texture() {
      const t = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
      t.colorSpace = THREE.SRGBColorSpace;
      t.magFilter = t.minFilter = THREE.LinearFilter;
      t.channel = 1;
      t.needsUpdate = true;
      return t;
    },
  };
}
