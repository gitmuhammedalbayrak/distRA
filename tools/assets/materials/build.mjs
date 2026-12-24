// Builds distra/web/assets/{materials,sky}: CC0 textures and skies from Poly Haven, resized for the web.
// Usage: node materials/build.mjs <cacheDir> <distra/web/assets>   (needs `npm install` in tools/assets)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const [, , cacheDir, outRoot] = process.argv;
const here = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(here, "materials.json"), "utf8"));
const SKY = "kloofendal_48d_partly_cloudy_puresky";
const ROOM = "lebombo";
fs.mkdirSync(cacheDir, { recursive: true });

async function download(url, name) {
  const file = path.join(cacheDir, name);
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return file;
  for (let attempt = 1; ; attempt += 1) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${res.status} ${url}`);
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      return file;
    } catch (err) {
      if (attempt >= 4) throw err;
      await new Promise(r => setTimeout(r, 800 * attempt));
    }
  }
}
const filesOf = async (id) => JSON.parse(fs.readFileSync(await download(`https://api.polyhaven.com/files/${id}`, `${id}.files.json`), "utf8"));

const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toSrgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/** Grey version of a texture whose linear mean is `mean`, so a tint colour sets the look. */
async function neutralise(file, size, mean) {
  const { data, info } = await sharp(file).resize(size, size).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const lum = new Float32Array(info.width * info.height);
  let sum = 0;
  for (let i = 0; i < lum.length; i += 1) {
    lum[i] = 0.2126 * toLinear(data[i * 3] / 255) + 0.7152 * toLinear(data[i * 3 + 1] / 255) + 0.0722 * toLinear(data[i * 3 + 2] / 255);
    sum += lum[i];
  }
  const k = mean / (sum / lum.length);
  const out = Buffer.alloc(lum.length * 3);
  for (let i = 0; i < lum.length; i += 1) out.fill(Math.round(255 * toSrgb(Math.min(1, lum[i] * k))), i * 3, i * 3 + 3);
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 3 } });
}

/** Normals of which none leans further than `most` (1 = 45 degrees): deep chips in a polished floor would glitter like shards. */
async function calmed(file, size, most) {
  const { data, info } = await sharp(file).resize(size, size).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 3) {
    const [x, y] = [data[i] / 127.5 - 1, data[i + 1] / 127.5 - 1];
    const lean = Math.hypot(x, y) || 1;
    const k = (most * Math.tanh(lean / most)) / lean;
    data[i] = Math.round((x * k + 1) * 127.5);
    data[i + 1] = Math.round((y * k + 1) * 127.5);
    data[i + 2] = Math.round((Math.sqrt(1 - (lean * k) ** 2) + 1) * 127.5);
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } });
}

async function meanColor(img) {
  const { data } = await img.clone().resize(64, 64).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const s = [0, 0, 0];
  for (let i = 0; i < data.length; i += 1) s[i % 3] += toLinear(data[i] / 255);
  return s.map(v => +(v / (data.length / 3)).toFixed(3));
}

async function buildMaterials() {
  const out = path.join(outRoot, "materials");
  fs.mkdirSync(out, { recursive: true });
  const manifest = {};
  await Promise.all(Object.entries(config).map(async ([name, cfg]) => {
    const f = await filesOf(cfg.src);
    const pick = (map) => f[map]["1k"].jpg.url;
    const [col, nor, arm] = await Promise.all([
      download(pick("Diffuse"), `${cfg.src}_diff.jpg`),
      download(pick("nor_gl"), `${cfg.src}_nor.jpg`),
      download(pick("arm"), `${cfg.src}_arm.jpg`),
    ]);
    const base = name.replace(".", "_");
    const colorSize = cfg.color || 1024;
    const color = cfg.neutral ? await neutralise(col, colorSize, 0.6) : sharp(col).resize(colorSize, colorSize);
    await color.clone().webp({ quality: 78, effort: 6 }).toFile(path.join(out, `${base}_c.webp`));
    // Normals: 4:4:4 JPEG keeps the two independent channels intact.
    const normals = cfg.calm ? await calmed(nor, cfg.normal, cfg.calm) : sharp(nor).resize(cfg.normal, cfg.normal);
    await normals.jpeg({ quality: 78, chromaSubsampling: "4:4:4", mozjpeg: true }).toFile(path.join(out, `${base}_n.jpg`));
    await sharp(arm).resize(512, 512).webp({ quality: 76, effort: 6 }).toFile(path.join(out, `${base}_orm.webp`));
    manifest[name] = { base, size: cfg.size, mean: await meanColor(color), ...(cfg.neutral ? { neutral: true } : {}), src: cfg.src };
  }));
  const sorted = Object.fromEntries(Object.keys(config).map(k => [k, manifest[k]]));
  fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify(sorted, null, 1) + "\n");
}

// ---- Radiance HDR ----
function readHdr(file) {
  const buf = fs.readFileSync(file);
  let pos = 0;
  const line = () => { const e = buf.indexOf(10, pos); const s = buf.toString("latin1", pos, e); pos = e + 1; return s; };
  while (line() !== "") { /* header */ }
  const [, h, , w] = line().split(" ").map((v, i) => (i % 2 ? +v : v));
  const px = new Float32Array(w * h * 3);
  const scan = new Uint8Array(w * 4);
  for (let y = 0; y < h; y += 1) {
    if (buf[pos] !== 2 || buf[pos + 1] !== 2) throw new Error("only new-style RLE is supported");
    pos += 4;
    for (let c = 0; c < 4; c += 1) {
      let x = 0;
      while (x < w) {
        const n = buf[pos++];
        if (n > 128) { const v = buf[pos++]; for (let i = 0; i < n - 128; i += 1) scan[(x++) * 4 + c] = v; }
        else for (let i = 0; i < n; i += 1) scan[(x++) * 4 + c] = buf[pos++];
      }
    }
    for (let x = 0; x < w; x += 1) {
      const e = scan[x * 4 + 3];
      const f = e ? 2 ** (e - 136) : 0;
      for (let c = 0; c < 3; c += 1) px[(y * w + x) * 3 + c] = scan[x * 4 + c] * f;
    }
  }
  return { w, h, px };
}
function writeHdr(file, { w, h, px }) {
  const parts = [Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${h} +X ${w}\n`, "latin1")];
  for (let y = 0; y < h; y += 1) {
    const ch = [0, 1, 2, 3].map(() => new Uint8Array(w));
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 3;
      const m = Math.max(px[i], px[i + 1], px[i + 2]);
      if (m < 1e-32) continue;
      const e = Math.ceil(Math.log2(m) + 1e-9);
      const s = 256 / 2 ** e;
      for (let c = 0; c < 3; c += 1) ch[c][x] = Math.min(255, Math.floor(px[i + c] * s));
      ch[3][x] = e + 128;
    }
    const row = [2, 2, w >> 8, w & 255];
    for (const c of ch) {
      let x = 0;
      while (x < w) {
        let run = 1;
        while (x + run < w && run < 127 && c[x + run] === c[x]) run += 1;
        if (run >= 4) { row.push(128 + run, c[x]); x += run; continue; }
        const start = x;
        while (x < w && x - start < 128) {
          if (x + 3 < w && c[x] === c[x + 1] && c[x] === c[x + 2] && c[x] === c[x + 3]) break;
          x += 1;
        }
        row.push(x - start, ...c.subarray(start, x));
      }
    }
    parts.push(Buffer.from(row));
  }
  fs.writeFileSync(file, Buffer.concat(parts));
}
function shrink({ w, h, px }, W, H) {
  const out = new Float32Array(W * H * 3);
  const kx = w / W, ky = h / H;
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) for (let c = 0; c < 3; c += 1) {
    let s = 0;
    for (let j = 0; j < ky; j += 1) for (let i = 0; i < kx; i += 1) s += px[((y * ky + j) * w + x * kx + i) * 3 + c];
    out[(y * W + x) * 3 + c] = s / (kx * ky);
  }
  return { w: W, h: H, px: out };
}

async function buildSky() {
  const out = path.join(outRoot, "sky");
  fs.mkdirSync(out, { recursive: true });
  const [fs1, fs2] = await Promise.all([filesOf(SKY), filesOf(ROOM)]);
  const [skyHdr, skyLdr, roomHdr] = await Promise.all([
    download(fs1.hdri["1k"].hdr.url, `${SKY}.hdr`),
    download(fs1.tonemapped.url, `${SKY}_tonemapped.jpg`),
    download(fs2.hdri["1k"].hdr.url, `${ROOM}.hdr`),
  ]);
  const sky = readHdr(skyHdr);
  // Where the sun is, so the directional light matches the picture.
  let best = 0, at = 0;
  for (let i = 0; i < sky.w * sky.h; i += 1) { const l = sky.px[i * 3] + sky.px[i * 3 + 1] + sky.px[i * 3 + 2]; if (l > best) { best = l; at = i; } }
  const u = ((at % sky.w) + 0.5) / sky.w, v = (Math.floor(at / sky.w) + 0.5) / sky.h;
  // Same convention as three.js equirectangular maps.
  const phi = (u - 0.5) * 2 * Math.PI, theta = (0.5 - v) * Math.PI;
  const dir = [Math.cos(theta) * Math.cos(phi), Math.sin(theta), Math.cos(theta) * Math.sin(phi)].map(n => +n.toFixed(4));
  const env = shrink(sky, 512, 256);
  // The sun disc is lit by the directional light; the ground half gets the bounce of a meadow.
  const up = [0, 0, 0]; let wsum = 0;
  for (let y = 0; y < env.h / 2; y += 1) {
    const el = (0.5 - (y + 0.5) / env.h) * Math.PI, wt = Math.cos(el) * Math.sin(el);
    for (let x = 0; x < env.w; x += 1) for (let c = 0; c < 3; c += 1) {
      const i = (y * env.w + x) * 3 + c; env.px[i] = Math.min(env.px[i], 6); up[c] += env.px[i] * wt;
    }
    wsum += wt * env.w;
  }
  const albedo = [0.16, 0.17, 0.09], sunBounce = 1.6;
  for (let y = env.h / 2; y < env.h; y += 1) {
    const t = Math.min(1, (y - env.h / 2) / 10);
    for (let x = 0; x < env.w; x += 1) for (let c = 0; c < 3; c += 1) {
      const i = (y * env.w + x) * 3 + c;
      const g = albedo[c] * (up[c] / wsum) * sunBounce;
      env.px[i] = env.px[((env.h / 2 - 1) * env.w + x) * 3 + c] * (1 - t) * 0.6 + g * t + g * (1 - t) * 0.4;
    }
  }
  writeHdr(path.join(out, "day_env.hdr"), env);
  const room = shrink(readHdr(roomHdr), 256, 128);
  for (let i = 0; i < room.px.length; i += 1) room.px[i] = Math.min(room.px[i], 24);
  writeHdr(path.join(out, "room_env.hdr"), room);
  // Visible sky: the part above the horizon plus a small margin.
  const meta = await sharp(skyLdr, { limitInputPixels: false }).metadata();
  const below = 0.03;
  const cropped = Math.round(meta.height * (0.5 + below));
  await sharp(skyLdr, { limitInputPixels: false }).extract({ left: 0, top: 0, width: meta.width, height: cropped })
    .resize(4096, Math.round(2048 * (0.5 + below))).webp({ quality: 82, effort: 6 }).toFile(path.join(out, "day_sky.webp"));
  fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify({
    day: { env: "sky/day_env.hdr", sky: "sky/day_sky.webp", skyBottomV: 0.5 + below, sunDir: dir, src: SKY },
    room: { env: "sky/room_env.hdr", src: ROOM },
  }, null, 1) + "\n");
}

await Promise.all([buildMaterials(), buildSky()]);
