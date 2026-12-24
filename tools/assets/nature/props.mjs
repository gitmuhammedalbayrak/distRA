// Second step of the street furniture build: compresses the raw model file of props.py and makes the pictures of
// the stones. Usage: node nature/props.mjs <raw.glb> <downloads/nature_ph> <out dir>
import fs from "node:fs";
import path from "node:path";
import { Logger, NodeIO } from "@gltf-transform/core";
import { EXTMeshoptCompression, KHRMeshQuantization } from "@gltf-transform/extensions";
import { quantize, reorder } from "@gltf-transform/functions";
import { MeshoptEncoder } from "meshoptimizer";
import sharp from "sharp";
import { bleed } from "./bleed.mjs";

const [, , raw, scans, outDir] = process.argv;
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ "meshopt.encoder": MeshoptEncoder });
const doc = await io.read(raw);
doc.setLogger(new Logger(Logger.Verbosity.ERROR));
const parts = doc.getRoot().listMeshes().flatMap(mesh => mesh.listPrimitives());
const madeOf = (name) => parts.filter(p => p.getMaterial().getName() === name);
madeOf("glass").forEach(p => p.setAttribute("TEXCOORD_0", null));

// The picture of the scan holds nine stones in 3 x 3 cells. The ones in use move into a picture of 2 x 2 cells.
const cells = [];     // [column, row] in the scan
const outlines = [];  // triangles on the new picture, 0..1 from the top left corner
for (const part of madeOf("rock")) {
  const uv = part.getAttribute("TEXCOORD_0");
  const at = Array.from({ length: uv.getCount() }, (_, i) => { const [u, v] = uv.getElement(i, []); return [u * 3, (1 - v) * 3]; });
  const [column, row] = [0, 1].map(k => Math.floor(at.reduce((sum, p) => sum + p[k], 0) / at.length));
  let place = cells.findIndex(c => c[0] === column && c[1] === row);
  if (place < 0) place = cells.push([column, row]) - 1;
  const moved = at.map(([x, y]) => [(x - column + (place % 2)) / 2, (y - row + Math.floor(place / 2)) / 2]);
  moved.forEach(([x, y], i) => uv.setElement(i, [x, 1 - y]));
  const index = part.getIndices().getArray();
  for (let i = 0; i < index.length; i += 3) outlines.push([0, 1, 2].map(k => moved[index[i + k]]));
}
if (cells.length > 4) throw new Error("more than four stones");

await doc.transform(
  reorder({ encoder: MeshoptEncoder, target: "size" }),
  quantize({ quantizePosition: 14, quantizeNormal: 8, quantizeTexcoord: 12, quantizeColor: 8 }),
);
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
fs.writeFileSync(path.join(outDir, "props.glb"), await io.writeBinary(doc));

/** The cells in use as RGBA, alpha 255 where a stone is. */
async function stones(map, size) {
  const scan = await sharp(path.join(scans, "rock_moss_set_02", "textures", `rock_moss_set_02_${map}_1k.jpg`)).resize((size * 3) / 2, (size * 3) / 2).toBuffer();
  const pieces = await Promise.all(cells.map(async ([x, y], i) => ({
    input: await sharp(scan).extract({ left: (x * size) / 2, top: (y * size) / 2, width: size / 2, height: size / 2 }).png().toBuffer(),
    left: ((i % 2) * size) / 2, top: (Math.floor(i / 2) * size) / 2,
  })));
  const shape = outlines.map(t => `M${t.map(p => p.map(v => (v * size).toFixed(2)).join(" ")).join("L")}Z`).join("");
  const mask = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><path d="${shape}" fill="#fff" stroke="#fff"/></svg>`)).extractChannel(3).raw().toBuffer();
  const rgb = await sharp({ create: { width: size, height: size, channels: 3, background: "#000" } }).composite(pieces).removeAlpha().raw().toBuffer();
  const rgba = Buffer.alloc(size * size * 4);
  for (let i = 0; i < mask.length; i += 1) rgba.set([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], mask[i] < 128 ? 0 : 255], i * 4);
  return rgba;
}
const save = (rgba, size) => sharp(rgba, { raw: { width: size, height: size, channels: 4 } }).removeAlpha();

const PALE = [134, 127, 111];  // mean colour (sRGB) of stones that lie dry at a river; those of the scan are darker
const colour = await stones("diff", 640);
const mean = [0, 0, 0, 0];
for (let i = 0; i < colour.length; i += 4) if (colour[i + 3]) [0, 1, 2, 3].forEach((k) => { mean[k] += colour[i + k]; });
for (let i = 0; i < colour.length; i += 4) for (let k = 0; k < 3; k += 1) colour[i + k] = Math.min(255, (colour[i + k] * PALE[k] * mean[3]) / (mean[k] * 255));
bleed(colour, 640, 640, 255);
await save(colour, 640).webp({ quality: 70, effort: 6 }).toFile(path.join(outDir, "rock_c.webp"));
const normal = await stones("nor_gl", 512);
for (let i = 0; i < normal.length; i += 4) if (!normal[i + 3]) normal.set([128, 128, 255], i);
await save(normal, 512).jpeg({ quality: 74, mozjpeg: true }).toFile(path.join(outDir, "rock_n.jpg"));
for (const f of ["props.glb", "rock_c.webp", "rock_n.jpg"]) console.log(f, (fs.statSync(path.join(outDir, f)).size / 1024).toFixed(0), "KB");
