// Small image helpers. Pictures are {width, height, channels, data} with 8-bit data unless noted.
import fs from "node:fs";
import sharp from "sharp";

/** Uncompressed 24/32-bit TGA (the only kind in the library) as RGB or RGBA. */
export function readTga(file) {
  const buf = fs.readFileSync(file);
  const [idLength, , type] = buf;
  const width = buf.readUInt16LE(12);
  const height = buf.readUInt16LE(14);
  const channels = buf[16] / 8;
  if (type !== 2) throw new Error(`${file}: unsupported TGA type ${type}`);
  const topDown = (buf[17] & 0x20) !== 0;
  const data = Buffer.alloc(width * height * channels);
  const src = buf.subarray(18 + idLength);
  for (let y = 0; y < height; y += 1) {
    const from = (topDown ? y : height - 1 - y) * width * channels;
    const to = y * width * channels;
    for (let x = 0; x < width * channels; x += channels) {
      data[to + x] = src[from + x + 2];
      data[to + x + 1] = src[from + x + 1];
      data[to + x + 2] = src[from + x];
      if (channels === 4) data[to + x + 3] = src[from + x + 3];
    }
  }
  return { width, height, channels, data };
}

export const toSharp = ({ width, height, channels, data }) => sharp(data, { raw: { width, height, channels } });

/** Colour and opacity are resized apart: together, sharp would blacken the colour of transparent places. */
export async function resize(img, width, height = width) {
  if (img.width === width && img.height === height) return img;
  if (img.channels === 4) {
    const color = await resize(pick(img, [0, 1, 2]), width, height);
    const opacity = await resize(pick(img, [3, 3, 3]), width, height);
    const data = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
      color.data.copy(data, i * 4, i * 3, i * 3 + 3);
      data[i * 4 + 3] = opacity.data[i * 3];
    }
    return { width, height, channels: 4, data };
  }
  const data = await toSharp(img).resize(width, height, { kernel: "lanczos3", fit: "fill" }).raw().toBuffer();
  return { width, height, channels: img.channels, data };
}

/** A picture of some of the channels. */
export function pick({ width, height, channels, data }, wanted) {
  const out = Buffer.alloc(width * height * wanted.length);
  for (let i = 0; i < width * height; i += 1) wanted.forEach((c, k) => { out[i * wanted.length + k] = data[i * channels + c]; });
  return { width, height, channels: wanted.length, data: out };
}

/** Copies a picture (with or without opacity) into a larger one with opacity. */
export function paste(target, { width, height, channels, data }, left, top) {
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const from = (y * width + x) * channels;
      const to = ((top + y) * target.width + left + x) * 4;
      for (let k = 0; k < 4; k += 1) target.data[to + k] = k < channels ? data[from + k] : 255;
    }
  }
}

/** Normal map resized as vectors, so that slopes average instead of colours. */
export async function resizeNormals(img, size) {
  const small = await resize(img, size);
  const d = small.data;
  for (let i = 0; i < d.length; i += 3) {
    const x = d[i] - 127.5;
    const y = d[i + 1] - 127.5;
    const z = Math.max(8, d[i + 2] - 127.5);
    const k = 127.5 / Math.hypot(x, y, z);
    d[i] = Math.round(127.5 + x * k);
    d[i + 1] = Math.round(127.5 + y * k);
    d[i + 2] = Math.round(127.5 + z * k);
  }
  return small;
}

/**
 * Spreads known pixels into unknown ones (known(i) false) until everything is filled: no dark or light
 * fringes when the picture is filtered at the border of a UV island or of a hair card.
 */
export function bleed(img, known) {
  const { width: w, height: h, channels: c, data } = img;
  const levels = [];
  // Pull: average only known pixels into ever smaller pictures.
  let level = { w, h, sum: new Float32Array(w * h * 3), n: new Float32Array(w * h) };
  for (let i = 0; i < w * h; i += 1) {
    if (!known(i)) continue;
    level.n[i] = 1;
    for (let k = 0; k < 3; k += 1) level.sum[i * 3 + k] = data[i * c + k];
  }
  while (level.w > 1 || level.h > 1) {
    levels.push(level);
    const nw = Math.max(1, level.w >> 1);
    const nh = Math.max(1, level.h >> 1);
    const next = { w: nw, h: nh, sum: new Float32Array(nw * nh * 3), n: new Float32Array(nw * nh) };
    for (let y = 0; y < level.h; y += 1) {
      for (let x = 0; x < level.w; x += 1) {
        const i = y * level.w + x;
        if (!level.n[i]) continue;
        const j = Math.min(nh - 1, y >> 1) * nw + Math.min(nw - 1, x >> 1);
        const weight = Math.min(1, level.n[i]);
        next.n[j] += weight;
        for (let k = 0; k < 3; k += 1) next.sum[j * 3 + k] += (level.sum[i * 3 + k] / level.n[i]) * weight;
      }
    }
    level = next;
  }
  // Push: from coarse to fine, unknown pixels are interpolated from the smaller picture.
  let coarse = { ...level, rgb: level.sum.map((v, i) => v / Math.max(1e-9, level.n[(i / 3) | 0])) };
  for (const l of levels.reverse()) {
    const rgb = new Float32Array(l.w * l.h * 3);
    for (let y = 0; y < l.h; y += 1) {
      for (let x = 0; x < l.w; x += 1) {
        const i = y * l.w + x;
        for (let k = 0; k < 3; k += 1) rgb[i * 3 + k] = l.n[i] ? l.sum[i * 3 + k] / l.n[i] : between(coarse, x / 2 - 0.25, y / 2 - 0.25, k);
      }
    }
    coarse = { w: l.w, h: l.h, rgb };
  }
  for (let i = 0; i < w * h; i += 1) {
    if (!known(i)) for (let k = 0; k < 3; k += 1) data[i * c + k] = Math.round(coarse.rgb[i * 3 + k]);
  }
  return img;
}

function between({ w, h, rgb }, x, y, k) {
  const at = (i, j) => rgb[(Math.min(h - 1, Math.max(0, j)) * w + Math.min(w - 1, Math.max(0, i))) * 3 + k];
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const [f, g] = [x - i, y - j];
  return (at(i, j) * (1 - f) + at(i + 1, j) * f) * (1 - g) + (at(i, j + 1) * (1 - f) + at(i + 1, j + 1) * f) * g;
}

/** Fills triangles in UV space. put(pixelIndex, a, b, c, triangle) gets barycentric weights. grow: border in pixels. */
export function rasterize(part, width, height, put, { grow = 0 } = {}) {
  const { index, uv } = part;
  for (let t = 0; t < index.length; t += 3) {
    const [i, j, k] = [index[t], index[t + 1], index[t + 2]];
    const ax = uv[i * 2] * width;
    const ay = uv[i * 2 + 1] * height;
    const bx = uv[j * 2] * width;
    const by = uv[j * 2 + 1] * height;
    const cx = uv[k * 2] * width;
    const cy = uv[k * 2 + 1] * height;
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-9) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) - grow));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx) + grow));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy) - grow));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy) + grow));
    const slack = (grow * Math.max(Math.hypot(bx - ax, by - ay), Math.hypot(cx - bx, cy - by), Math.hypot(ax - cx, ay - cy))) / Math.abs(area);
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const px = x + 0.5;
        const py = y + 0.5;
        const b = ((px - ax) * (cy - ay) - (cx - ax) * (py - ay)) / area;
        const c = ((bx - ax) * (py - ay) - (px - ax) * (by - ay)) / area;
        const a = 1 - b - c;
        if (a < -slack || b < -slack || c < -slack) continue;
        put(y * width + x, a, b, c, t / 3);
      }
    }
  }
}
