// Packs the rendered foliage cards into one picture and writes where each card ended up. Patches of bark come
// along, so that the light version of a tree is a single mesh with a single material.
// Transparent pixels take the colour of the nearest leaves, as filtering blends it in around every leaf.
// Usage: node nature/atlas.mjs <cards dir> <distra/web/assets> <out.webp> <cards.json>
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { bleed } from "./bleed.mjs";

const [, , cardDir, assetDir, outImage, outJson] = process.argv;
const WIDTH = 2048;
const HEIGHT = 1024;
const GAP = 12;     // keeps neighbours apart down to the fourth mip level
const SOLID = 200;  // Pixels with less alpha hold some of the dark ground behind the leaf.

// name: [width of the rendered picture in metres, pixels per metre in the atlas, brightness]
const CARDS = {
  cinar_a: [1.1, 440], cinar_b: [1.1, 440], servi_a: [1.1, 400, 1.22], servi_b: [1.1, 400, 1.22],
  cam_a: [1.05, 420], cam_b: [1.05, 420], zeytin_a: [0.7, 590], zeytin_b: [0.7, 590],
  erguvan_a: [0.8, 500], erguvan_b: [0.8, 500], cali_a: [0.8, 500], cali_b: [0.8, 500],
  saz: [1.8, 200], ot: [0.75, 400], cim_a: [0.72, 560], cim_b: [0.72, 560], papatya: [0.5, 520], gelincik: [0.55, 520], mor: [0.5, 520],
};

// name: [picture, brightness]
const BARKS = {
  bark_cinar: ["nature/bark_c.webp", 0.8], bark_dark: ["materials/bark_plane_c.webp", 1], bark_pine: ["materials/bark_pine_c.webp", 1],
};
async function loadBark(name) {
  const [file, brightness] = BARKS[name];
  const img = await sharp(path.join(assetDir, file)).resize(256, 256).extract({ left: 60, top: 0, width: 88, height: 256 })
    .modulate({ brightness }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { name, data: img.data, w: img.info.width, h: img.info.height, size: [1, 1], left: 0, inset: 5 };
}

/** Card cut to its content, scaled for the atlas. The lower edge stays where the twig starts. */
async function load(name) {
  const [metres, density, brightness = 1] = CARDS[name];
  const file = path.join(cardDir, `${name}.png`);
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let [x0, y0, x1] = [info.width, info.height, 0];
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      if (data[(y * info.width + x) * 4 + 3] < 24) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
    }
  }
  const perMetre = info.width / metres;
  const w = x1 - x0 + 1;
  const h = info.height - y0;
  const k = density / perMetre;
  // Scale colour and alpha apart from each other, colour weighted by alpha.
  const img = await sharp(file).extract({ left: x0, top: y0, width: w, height: h })
    .resize(Math.round(w * k), Math.round(h * k), { kernel: "lanczos3" }).modulate({ brightness }).raw().toBuffer({ resolveWithObject: true });
  return { name, data: img.data, w: img.info.width, h: img.info.height, size: [w / perMetre, h / perMetre], left: (x0 - info.width / 2) / perMetre };
}

/** Shelf packing, tallest first. */
function pack(cards) {
  const order = [...cards].sort((a, b) => b.h - a.h);
  const shelves = [];
  let top = 0;
  for (const c of order) {
    let shelf = shelves.find(s => s.x + c.w + GAP <= WIDTH && c.h <= s.h);
    if (!shelf) {
      shelf = { x: 0, y: top, h: c.h };
      top += c.h + GAP;
      shelves.push(shelf);
    }
    c.x = shelf.x;
    c.y = shelf.y;
    shelf.x += c.w + GAP;
  }
  if (top - GAP > HEIGHT) throw new Error(`atlas too small: needs ${top - GAP} rows`);
  return top - GAP;
}

const cards = await Promise.all([...Object.keys(CARDS).map(load), ...Object.keys(BARKS).map(loadBark)]);
const used = pack(cards);
const rgba = Buffer.alloc(WIDTH * HEIGHT * 4);
for (const c of cards) {
  for (let y = 0; y < c.h; y += 1) c.data.copy(rgba, ((c.y + y) * WIDTH + c.x) * 4, y * c.w * 4, (y + 1) * c.w * 4);
}
bleed(rgba, WIDTH, HEIGHT, SOLID);
const picture = sharp(rgba, { raw: { width: WIDTH, height: HEIGHT, channels: 4 } });
await picture.webp({ quality: 76, alphaQuality: 78, exact: true, effort: 6, smartSubsample: true }).toFile(outImage);
const table = {};
for (const c of cards) {
  let sum = 0;
  const mean = [0, 0, 0];
  for (let i = 0; i < c.data.length; i += 4) {
    sum += c.data[i + 3];
    for (let k = 0; k < 3; k += 1) mean[k] += ((c.data[i + k] / 255) ** 2.2) * c.data[i + 3];
  }
  const e = c.inset || 0;
  table[c.name] = {
    // Texture coordinates with v upwards: left, bottom, right, top.
    uv: [(c.x + e) / WIDTH, 1 - (c.y + c.h - e) / HEIGHT, (c.x + c.w - e) / WIDTH, 1 - (c.y + e) / HEIGHT].map(v => +v.toFixed(5)),
    size: c.size.map(v => +v.toFixed(3)), left: +c.left.toFixed(3), cover: +(sum / (c.w * c.h * 255)).toFixed(2),
    mean: mean.map(v => +(v / sum).toFixed(3)),   // linear colour of the visible part
  };
}
const lines = Object.entries(table).map(([name, t]) => ` ${JSON.stringify(name)}: ${JSON.stringify(t)}`);
fs.writeFileSync(outJson, `{\n${lines.join(",\n")}\n}\n`);
console.log(`rows used ${used} of ${HEIGHT};`, (fs.statSync(outImage).size / 1024).toFixed(0), "KB");
console.log(Object.entries(table).map(([n, t]) => `${n} ${t.size.join("x")} cover ${t.cover}`).join("\n"));
