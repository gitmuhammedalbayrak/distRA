// Builds distra/web/assets/buildings: ashlar walls, brick and stone courses, marble, roofs and painted ornaments.
// Usage: node buildings/build.mjs <cacheDir> <distra/web/assets/buildings> [kufeki|almasik|mermer|kiremit|kursun|boya|suslemeler]
import fs from "node:fs";
import path from "node:path";
import { brickBand, canvas, course, loadStone, random, save, tileNoise, weather } from "./masonry.mjs";
import { ornaments } from "./ornaments.mjs";
import { leadSheets, patina, roofTiles } from "./roofs.mjs";

const [, , cacheDir, outDir, only] = process.argv;
const STONE = "sandstone_blocks_08";  // Poly Haven, CC0
fs.mkdirSync(cacheDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

async function download(url, name) {
  const file = path.join(cacheDir, name);
  if (!fs.existsSync(file)) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  return file;
}
async function stoneFiles() {
  const f = JSON.parse(fs.readFileSync(await download(`https://api.polyhaven.com/files/${STONE}`, `${STONE}.files.json`), "utf8"));
  const [color, normal, arm] = await Promise.all([["Diffuse", "diff"], ["nor_gl", "nor"], ["arm", "arm"]]
    .map(([map, tail]) => download(f[map]["2k"].jpg.url, `${STONE}_${tail}.jpg`)));
  return { color, normal, arm };
}

const WORK = 2048;       // pixels while building; halved on saving
const TILE = 3.6;        // metres
const METRE = WORK / TILE;
/** Tone of a block of küfeki limestone: warm grey cream, some blocks greyer or browner. */
const kufeki = (rnd) => {
  const k = 0.93 + (rnd() - 0.5) * 0.2 - (rnd() < 0.12 ? 0.1 : 0);
  const warm = (rnd() - 0.45) * 0.09;
  return [0.545 * k * (1 + warm * 0.5), 0.487 * k, 0.392 * k * (1 - warm)];
};

const jobs = {
  async kufeki() {
    const stone = await loadStone(await stoneFiles());
    const rnd = random(5);
    const out = canvas(WORK);
    for (let i = 0; i < 10; i += 1) {
      const [y, y1] = [Math.round((WORK * i) / 10), Math.round((WORK * (i + 1)) / 10)];
      course(out, stone, rnd, { y, h: y1 - y, length: 0.66 * METRE, tone: kufeki });
    }
    weather(out, 11);
    await save(out, 1024, path.join(outDir, "kufeki"));
  },
  async almasik() {
    const stone = await loadStone(await stoneFiles());
    const rnd = random(23);
    const out = canvas(WORK);
    const unit = WORK / 3;
    for (let k = 0; k < 3; k += 1) {
      const band = Math.round(0.24 * METRE);
      const h = (unit - band) / 3;
      for (let i = 0; i < 3; i += 1) {
        const [y, y1] = [Math.round(k * unit + h * i), Math.round(k * unit + h * (i + 1))];
        course(out, stone, rnd, { y, h: y1 - y, length: 0.6 * METRE, tone: kufeki });
      }
      const y = Math.round(k * unit + h * 3);
      brickBand(out, rnd, { y, h: Math.round((k + 1) * unit) - y, metre: METRE });
    }
    weather(out, 31);
    await save(out, 1024, path.join(outDir, "almasik"));
  },
  /** Marble of the Marmara island: nearly white with long blue-grey veins. */
  async mermer() {
    const size = 1024;
    const out = canvas(size);
    const n = [1, 2, 3, 4, 5].map(tileNoise);
    for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
      const [u, v] = [x / size, y / size];
      const lean = v + 0.06 * Math.sin(2 * Math.PI * u) + (n[0](u, v, 3) - 0.5) * 0.16 + (n[1](u, v, 9) - 0.5) * 0.05;  // the layers wave
      const streak = (k, across, along) => n[k](u, lean, along, across);
      const soft = streak(2, 11, 2) * 0.55 + streak(3, 26, 3) * 0.3 + streak(4, 60, 4) * 0.15;
      const vein = Math.max(0, streak(1, 17, 2) - 0.72) / 0.28;
      const grain = (n[4](u, v, 256) - 0.5) * 0.05 + (n[2](u, v, 90) - 0.5) * 0.03;
      const k = 0.77 - 0.24 * soft + grain - 0.17 * vein ** 1.4;
      const at = (y * size + x) * 3;
      out.rgb[at] = k * 0.985; out.rgb[at + 1] = k * 0.98; out.rgb[at + 2] = k * (0.93 + 0.08 * soft + 0.05 * vein);
    }
    await save(out, 512, path.join(outDir, "mermer"), { quality: 82 });
    fs.rmSync(path.join(outDir, "mermer_n.jpg"));
  },
  /** 8 columns of round tiles (0.183 m) in 8 courses (0.31 m). */
  async kiremit() {
    const out = canvas(WORK);
    roofTiles(out, { cols: 8, rows: 8, metres: [1.464, 2.48], seed: 41 });
    await save(out, 1024, path.join(outDir, "kiremit"), { quality: 78, normal: 66 });
  },
  /** 4 columns of lead sheets (0.6 m) with staggered laps every 1.2 m. */
  async kursun() {
    const out = canvas(1024);
    leadSheets(out, { cols: 4, rows: 2, metres: [2.4, 2.4], seed: 71 });
    await save(out, 512, path.join(outDir, "kursun"));
  },
  /** Neutral picture that multiplies plain colours; finishes.js knows its mean. */
  async boya() {
    const out = canvas(1024);
    patina(out, { mean: 0.7, seed: 90 });
    await save(out, 512, path.join(outDir, "boya"), { quality: 76 });
    fs.rmSync(path.join(outDir, "boya_n.jpg"));
  },
  suslemeler: () => ornaments(path.join(outDir, "suslemeler_c.webp")),
};

for (const [name, make] of Object.entries(jobs)) if (!only || only === name) { await make(); console.log(name); }
