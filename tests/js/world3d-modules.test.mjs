import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";

const FOLDER = new URL("../../distra/web/js/world3d/", import.meta.url);
const ASSETS = new URL("../../distra/web/assets/", import.meta.url);
const VENDOR = new URL("../../distra/web/js/vendor/three/", import.meta.url);
const RECIPES = new URL("../../tools/assets/", import.meta.url);

test("every module of the 3D view loads: files and names that others import exist", async () => {
  globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
  const files = readdirSync(FOLDER, { recursive: true }).map(f => String(f).replaceAll("\\", "/")).filter(f => f.endsWith(".js"));
  assert.ok(files.includes("main.js"));
  for (const file of files) await assert.doesNotReject(import(new URL(file, FOLDER)), file);
});

test("the materials and pictures that the furniture models name exist", () => {
  const there = (path, asker) => assert.ok(existsSync(new URL(path, ASSETS)), `${asker}: ${path}`);
  const library = JSON.parse(readFileSync(new URL("materials/manifest.json", ASSETS)));
  for (const [name, { base }] of Object.entries(library)) for (const kind of ["c.webp", "n.jpg", "orm.webp"]) there(`materials/${base}_${kind}`, name);
  for (const file of readdirSync(new URL("furniture/", ASSETS)).filter(f => f.endsWith(".glb"))) {
    const glb = readFileSync(new URL(`furniture/${file}`, ASSETS));
    const { materials } = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8"));
    for (const { name } of materials) {            // "m:fabric.carpet;motif=hali-usak.webp", see furniture-models.js
      const [slot, ...options] = name.split(";");
      if (slot.startsWith("m:")) assert.ok(library[slot.slice(2).split("#")[0]], `${file}: ${slot}`);
      if (slot.startsWith("t:")) there(`furniture/${slot.slice(2)}`, file);
      for (const option of options.filter(o => /^(n|relief|motif)=/.test(o))) there(`furniture/${option.split("=")[1]}`, file);
    }
  }
});

test("everybody who is named as author in the code of others is named in the licence beside it too", () => {
  const licence = readFileSync(new URL("LICENSE", VENDOR), "utf8");
  const named = readdirSync(VENDOR, { recursive: true }).filter(f => f.endsWith(".js"))
    .flatMap(file => [...readFileSync(new URL(file, VENDOR), "utf8").matchAll(/Copyright .*/g)].map(([line]) => [file, line]));
  assert.ok(named.length > 0);
  for (const [file, line] of named) assert.ok(licence.includes(line), `${file}: ${line}`);
});

test("the recipes of the assets name every package that they import", () => {
  const { devDependencies } = JSON.parse(readFileSync(new URL("package.json", RECIPES)));
  const files = readdirSync(RECIPES, { recursive: true }).filter(f => f.endsWith(".mjs") && !f.includes("node_modules"));
  assert.ok(files.length > 10);
  for (const file of files) {
    for (const [, name] of readFileSync(new URL(file, RECIPES), "utf8").matchAll(/(?:^import .*|^\} from |\(import\.meta\.url\)\()["']((?:@[\w-]+\/)?[\w:-]+)[^"']*["']/gm)) {
      assert.ok(isBuiltin(name) || devDependencies[name], `${file}: ${name}`);
    }
  }
});
