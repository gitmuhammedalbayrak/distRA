// Builds distra/web/assets/humans from Microsoft Rocketbox (MIT): the people (<id>.glb), their portraits (<id>.webp),
// their movements (clips_m.glb, clips_f.glb) and manifest.json.
// Usage: node humans/build.mjs <rocketbox checkout> <distra/web/assets/humans> [--cache=dir] [--only=m02,clips,portraits]
//   needs `npm install` in tools/assets and a Chromium for Playwright; the cache keeps the converted FBX files
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LOOKS } from "./looks.mjs";
import { SETS } from "./moves.mjs";
import { bend, boneGroups, buildClips, measureSet, openSet, soften } from "./lib/clipset.mjs";
import { buildLook } from "./lib/look.mjs";
import { drawPortraits } from "./lib/portraits.mjs";

const args = process.argv.slice(2);
const [rocketbox, out] = args.filter(a => !a.startsWith("--"));
const option = (name) => args.find(a => a.startsWith(`--${name}=`))?.split("=")[1];
if (!out) throw new Error("usage: build.mjs <rocketbox checkout> <output directory> [--cache=dir] [--only=m02,clips,portraits]");
const cache = option("cache") ?? path.join(os.tmpdir(), "distra-humans");
const only = option("only")?.split(",");
const wanted = (name) => !only || only.includes(name);
fs.mkdirSync(out, { recursive: true });

const manifestFile = path.join(out, "manifest.json");
const manifest = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, "utf8")) : {};
const looks = new Map((manifest.looks || []).map(l => [l.id, l]));
const sets = {};
const clips = { ...manifest.clips };
let bones = manifest.bones;

for (const [id, set] of Object.entries(SETS)) {
  const source = await openSet(id, set, { rocketbox, cache });
  bones = boneGroups(source.skeleton);
  sets[id] = { file: `clips_${id}.glb`, ...await measureSet(source) };
  if (wanted("clips")) {
    const { file, bytes, clips: facts } = await buildClips(source, out);
    clips[id] = facts;
    console.log(file, bytes, "bytes", Object.keys(facts).length, "clips");
  }
  const poses = [];
  for (const b of set.bends) poses.push(await bend(source, b));
  const smile = await soften(source, set.smile);
  for (const look of LOOKS.filter(l => l.set === id && wanted(l.id))) {
    const { height, ...facts } = await buildLook(look, { rocketbox, cache: path.join(cache, "avatars"), out, poses, smile });
    looks.set(look.id, { height: +(height * look.scale).toFixed(2), scale: look.scale });
    console.log(look.id, JSON.stringify(facts));
  }
}

const people = LOOKS.filter(l => looks.has(l.id)).map(({ id, set, label, tags }) => {
  const { height, scale } = looks.get(id);
  return { id, set, file: `${id}.glb`, thumb: `${id}.webp`, label, height, scale, tags };
});
const result = { looks: people, sets, bones, clips };
fs.writeFileSync(manifestFile, `${format(result)}\n`);
const faces = people.filter(l => wanted(l.id) || wanted("portraits"));
if (faces.length) await drawPortraits(faces, out);

/** JSON with one line per look, set, bone group and clip. */
function format(value, depth = 0) {
  if (depth === 2 && !Array.isArray(value) && Object.values(value).some(v => v.duration)) return rows(value, depth);
  if (depth >= 2 || typeof value !== "object") return JSON.stringify(value);
  return rows(value, depth);
}

function rows(value, depth) {
  const pad = "  ".repeat(depth + 1);
  const list = Array.isArray(value)
    ? value.map(v => pad + format(v, depth + 1))
    : Object.entries(value).map(([k, v]) => `${pad}${JSON.stringify(k)}: ${format(v, depth + 1)}`);
  const [open, close] = Array.isArray(value) ? "[]" : "{}";
  return `${open}\n${list.join(",\n")}\n${"  ".repeat(depth)}${close}`;
}
