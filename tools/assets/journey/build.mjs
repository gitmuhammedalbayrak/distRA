// Makes everything in distra/web/assets/journey: the bus for the city and the pictures of the ride.
// Usage: node journey/build.mjs <cache> <blender python> <out dir>
// It renders for about an hour on four cores. What <cache> holds already is not loaded or rendered again, so a run that
// was stopped goes on where it was; after a change to a scene delete its pictures in <cache>/journey first.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [, , cache, blender, out] = process.argv;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const TREES = path.join(HERE, "../../../distra/web/assets/nature/trees.glb");
const work = path.join(cache, "journey");
const photos = path.join(cache, "nature_hdri");
const SKY = "kloofendal_48d_partly_cloudy_puresky";

async function load(url, file) {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return file;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}
/** Panorama from Poly Haven: the finished photograph, or the light in it. */
async function panorama(name, light) {
  const files = JSON.parse(fs.readFileSync(await load(`https://api.polyhaven.com/files/${name}`, path.join(photos, `${name}.files.json`)), "utf8"));
  return light ? load(files.hdri["1k"].hdr.url, path.join(photos, `${name}.hdr`)) : load(files.tonemapped.url, path.join(photos, `${name}.jpg`));
}
function run(program, script, ...args) {
  console.log(script, ...args.map(a => path.basename(a)));
  execFileSync(program, [path.join(HERE, script), ...args], { stdio: "inherit", cwd: path.join(HERE, "..") });
}

[work, photos, out].forEach(dir => fs.mkdirSync(dir, { recursive: true }));
await panorama("golden_gate_hills");
const land = await panorama("horn-koppe_spring");
const [sky, daylight] = [await panorama(SKY), await panorama(SKY, true)];

run(blender, "bus.py", path.join(work, "bus.glb"));
run("node", "bus.mjs", path.join(work, "bus.glb"), path.join(out, "bus.glb"));

const trees = path.join(work, "trees");
run("node", "plain.mjs", TREES, trees);
run("node", "land.mjs", photos, sky, work);
run(blender, "land.py", trees, land, work, "0.7", "grove", "verge", "front");
run(blender, "land.py", trees, land, work, "0.85", "field");           // it moves slowly, so one sees every ear
run(blender, "land.py", trees, land, work, "1", "road", "wall");       // nearer to the eye and without leaves: sharper
run(blender, "vehicle.py", land, work, "0.8");
run(blender, "sea.py", daylight, work, "0.8");
run(blender, "coast.py", trees, land, work, "0.7");
run(blender, "life.py", land, work, "0.6");
run("node", "ride.mjs", work, out);
