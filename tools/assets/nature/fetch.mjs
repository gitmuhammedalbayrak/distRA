// Downloads the public domain sources of the outdoor assets (distra/web/assets/nature/CREDITS.md).
// Usage: node nature/fetch.mjs <cacheDir>
// The other scripts of this directory read <cacheDir>/nature_acg, nature_ph and nature_hdri. Files that are already
// there are not loaded again. Order of the build: leafcards.py, atlas.mjs, trees.mjs, textures.mjs, props.py, props.mjs,
// horizon.mjs; each one says at its top how it is called.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [, , cache] = process.argv;
const AMBIENTCG = {
  PNG: ["LeafSet002", "LeafSet010", "LeafSet019", "LeafSet022", "LeafSet023", "Foliage001", "Foliage002", "FlowerSet001"],
  JPG: ["Grass004", "Ground003", "Bark009"],
};
const SCANS = ["rock_moss_set_02"];
const PANORAMAS = ["golden_gate_hills", "horn-koppe_spring"];

async function load(url, file) {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return file;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  console.log(path.relative(cache, file), (fs.statSync(file).size / 1e6).toFixed(1), "MB");
  return file;
}
const filesOf = async (id) => JSON.parse(fs.readFileSync(await load(`https://api.polyhaven.com/files/${id}`, path.join(cache, "nature_ph", `${id}.files.json`)), "utf8"));

for (const [format, names] of Object.entries(AMBIENTCG)) {
  for (const name of names) {
    const dir = path.join(cache, "nature_acg", name);
    const zip = await load(`https://ambientcg.com/get?file=${name}_1K-${format}.zip`, path.join(dir, `${name}.zip`));
    execFileSync("unzip", ["-oq", zip, "-d", dir]);
  }
}
for (const name of SCANS) {
  const model = (await filesOf(name)).gltf["1k"].gltf;
  const dir = path.join(cache, "nature_ph", name);
  await load(model.url, path.join(dir, `${name}.gltf`));
  for (const [file, { url }] of Object.entries(model.include)) await load(url, path.join(dir, file));
}
for (const name of PANORAMAS) await load((await filesOf(name)).tonemapped.url, path.join(cache, "nature_hdri", `${name}.jpg`));
