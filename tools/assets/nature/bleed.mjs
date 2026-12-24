/**
 * Fills the empty parts of a picture (RGBA bytes) with the colours around them: every pixel with less alpha than
 * `solid` takes the mean colour of the finest of ever smaller pictures in which something solid is left at that place.
 * Filtering and small mip levels blend these pixels in around everything that is cut out.
 */
export function bleed(rgba, width, height, solid) {
  const levels = [{ w: width, h: height, sum: new Float32Array(width * height * 4) }];
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] >= solid) for (let k = 0; k < 4; k += 1) levels[0].sum[i + k] = k < 3 ? rgba[i + k] : 1;
  }
  while (levels.at(-1).w > 1 || levels.at(-1).h > 1) {
    const from = levels.at(-1);
    const [w, h] = [Math.ceil(from.w / 2), Math.ceil(from.h / 2)];
    const sum = new Float32Array(w * h * 4);
    for (let y = 0; y < from.h; y += 1) {
      for (let x = 0; x < from.w; x += 1) for (let k = 0; k < 4; k += 1) sum[((y >> 1) * w + (x >> 1)) * 4 + k] += from.sum[(y * from.w + x) * 4 + k];
    }
    levels.push({ w, h, sum });
  }
  // From the smallest picture upwards: own colour where there is one, else that of the smaller picture, smoothed.
  let below = null;
  for (const { w, h, sum } of levels.reverse()) {
    const colour = new Float32Array(w * h * 3);
    const at = (x, y, k) => below.colour[(Math.min(below.h - 1, Math.max(0, y)) * below.w + Math.min(below.w - 1, Math.max(0, x))) * 3 + k];
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const n = sum[(y * w + x) * 4 + 3];
        const [u, v] = [x / 2 - 0.25, y / 2 - 0.25];
        const [i, j] = [Math.floor(u), Math.floor(v)];
        for (let k = 0; k < 3; k += 1) {
          colour[(y * w + x) * 3 + k] = n ? sum[(y * w + x) * 4 + k] / n
            : (at(i, j, k) * (i + 1 - u) + at(i + 1, j, k) * (u - i)) * (j + 1 - v) + (at(i, j + 1, k) * (i + 1 - u) + at(i + 1, j + 1, k) * (u - i)) * (v - j);
        }
      }
    }
    below = { w, h, colour };
  }
  for (let i = 0; i < width * height; i += 1) if (rgba[i * 4 + 3] < solid) for (let k = 0; k < 3; k += 1) rgba[i * 4 + k] = below.colour[i * 3 + k];
}
