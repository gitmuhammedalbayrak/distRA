// Last step of the furniture build: compresses the raw models of build.py (quantised, meshopt) and the pictures in
// <cacheDir>/tex, collects the contact shadows in one picture and writes manifest.json.
// Usage: node furniture/pack.mjs <cacheDir> <distra/web/assets/furniture>   (needs `npm install` in tools/assets)
import fs from "node:fs";
import path from "node:path";
import { Logger, NodeIO } from "@gltf-transform/core";
import { EXTMeshoptCompression, KHRMeshQuantization } from "@gltf-transform/extensions";
import { quantize, reorder } from "@gltf-transform/functions";
import { MeshoptEncoder } from "meshoptimizer";
import sharp from "sharp";

const [, , cacheDir, outDir] = process.argv;
const raw = path.join(cacheDir, "raw");
const TILE = 96;
const COLUMNS = 8;
fs.mkdirSync(outDir, { recursive: true });
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ "meshopt.encoder": MeshoptEncoder });

/** Metric UVs run over several metres; they are stored as 0..1 with their extent, which the loader multiplies back. */
function packUvs(doc) {
  for (const mesh of doc.getRoot().listMeshes()) {
    const [prim] = mesh.listPrimitives();
    const slot = prim.getMaterial().getName();
    // Plain colours and glass have no picture, but a mesh with its own name gets one from the program.
    if (/^[cg]:/.test(slot) && mesh.getName() === slot) prim.setAttribute("TEXCOORD_0", null);
    if (!/^[pm]:/.test(slot)) continue;
    const uv = prim.getAttribute("TEXCOORD_0");
    const a = uv.getArray();
    const low = [Infinity, Infinity];
    for (let i = 0; i < a.length; i += 1) low[i % 2] = Math.min(low[i % 2], a[i]);
    let extent = 1e-3;
    for (let i = 0; i < a.length; i += 1) extent = Math.max(extent, a[i] - low[i % 2]);
    uv.setArray(a.map((v, i) => (v - low[i % 2]) / extent));
    mesh.setExtras({ uv: +extent.toFixed(5) });
  }
}

async function packModel(file) {
  const doc = await io.read(path.join(raw, file));
  doc.setLogger(new Logger(Logger.Verbosity.ERROR));
  packUvs(doc);
  await doc.transform(
    reorder({ encoder: MeshoptEncoder, target: "size" }),
    quantize({ quantizePosition: 14, quantizeNormal: 8, quantizeTexcoord: 13, quantizeColor: 8 }),
  );
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
  const glb = await io.writeBinary(doc);
  fs.writeFileSync(path.join(outDir, file), glb);
  return glb.byteLength;
}

/** Contact shadows of all models side by side; the manifest says which tile belongs to which model. */
async function packShadows(models) {
  const names = Object.keys(models).filter(id => fs.existsSync(path.join(raw, `${id}.shadow`)));
  const rows = Math.ceil(names.length / COLUMNS);
  const tiles = await Promise.all(names.map(async (id, i) => {
    const data = fs.readFileSync(path.join(raw, `${id}.shadow`));
    const side = Math.sqrt(data.length);
    const x = i % COLUMNS;
    const y = Math.floor(i / COLUMNS);
    models[id].tile = [x / COLUMNS, 1 - (y + 1) / rows, (x + 1) / COLUMNS, 1 - y / rows].map(v => +v.toFixed(5));
    const input = await sharp(data, { raw: { width: side, height: side, channels: 1 } }).resize(TILE, TILE).png().toBuffer();
    return { input, left: x * TILE, top: y * TILE };
  }));
  await sharp({ create: { width: COLUMNS * TILE, height: rows * TILE, channels: 3, background: "#000" } })
    .composite(tiles).webp({ quality: 82, effort: 6 }).toFile(path.join(outDir, "golge.webp"));
}

async function packPictures() {
  const dir = path.join(cacheDir, "tex");
  if (!fs.existsSync(dir)) return;
  await Promise.all(fs.readdirSync(dir).filter(f => /\.(png|svg)$/.test(f)).map(async (f) => {
    const name = f.replace(/\.\w+$/, "");
    const how = JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), "utf8"));
    let img = sharp(path.join(dir, f));
    if (how.size) img = img.resize(how.size, how.size, { fit: "inside" });
    if (how.jpeg) await img.jpeg({ quality: how.quality || 82, chromaSubsampling: "4:4:4", mozjpeg: true }).toFile(path.join(outDir, `${name}.jpg`));
    else await img.webp({ quality: how.quality || 78, alphaQuality: 90, effort: 6, smartSubsample: true }).toFile(path.join(outDir, `${name}.webp`));
  }));
}

const models = {};
const files = fs.readdirSync(raw).filter(f => f.endsWith(".glb")).sort();
for (const file of files) {
  const id = file.replace(/\.glb$/, "");
  const facts = JSON.parse(fs.readFileSync(path.join(raw, `${id}.json`), "utf8"));
  if (facts.versions) facts.versions = facts.versions.filter(v => files.includes(`${v}.glb`));  // those that are built
  models[id] = { file, bytes: await packModel(file), ...facts };
}
await packShadows(models);
await packPictures();
const lines = Object.entries(models).map(([id, m]) => ` ${JSON.stringify(id)}: ${JSON.stringify(m)}`);
fs.writeFileSync(path.join(outDir, "manifest.json"), `{\n${lines.join(",\n")}\n}\n`);
const total = fs.readdirSync(outDir).reduce((sum, f) => sum + fs.statSync(path.join(outDir, f)).size, 0);
console.log(`${files.length} models, ${(total / 1e6).toFixed(2)} MB in ${outDir}`);
