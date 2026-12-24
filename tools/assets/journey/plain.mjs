// Unpacks a model of the web client for the render scripts: plain numbers in metres, one part per node and material.
// Usage: node journey/plain.mjs <in.glb> <out>   writes <out>.json and <out>.bin
import fs from "node:fs";
import { NodeIO } from "@gltf-transform/core";
import { EXTMeshoptCompression, KHRMeshQuantization } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";

const [, , from, to] = process.argv;
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
const doc = await io.read(from);
const chunks = [];
let at = 0;
const put = (array) => { const b = Buffer.from(array.buffer); chunks.push(b); at += b.length; return [at - b.length, array.length]; };
const parts = {};
for (const node of doc.getRoot().listNodes()) {
  const m = node.getWorldMatrix();
  const owner = node.getParentNode();
  for (const prim of node.getMesh()?.listPrimitives() ?? []) {
    const read = (name, size, change) => {
      const a = prim.getAttribute(name);
      if (!a) return null;
      const out = new Float32Array(a.getCount() * size);
      for (let i = 0; i < a.getCount(); i += 1) out.set(change(a.getElement(i, [])).slice(0, size), i * size);
      return put(out);
    };
    const turn = (v, w) => [0, 1, 2].map(k => m[k] * v[0] + m[4 + k] * v[1] + m[8 + k] * v[2] + w * m[12 + k]);
    const material = prim.getMaterial()?.getName() ?? "";
    parts[owner && node.getName() === material ? `${owner.getName()}/${material}` : node.getName()] = {
      material,
      v: read("POSITION", 3, v => turn(v, 1)),
      n: read("NORMAL", 3, v => { const n = turn(v, 0); const l = Math.hypot(...n) || 1; return n.map(c => c / l); }),
      uv: read("TEXCOORD_0", 2, v => v),
      col: read("COLOR_0", 4, v => [...v, 1]),
      idx: put(Uint32Array.from(prim.getIndices().getArray())),
    };
  }
}
fs.writeFileSync(`${to}.json`, JSON.stringify(parts));
fs.writeFileSync(`${to}.bin`, Buffer.concat(chunks));
console.log(Object.keys(parts).join(" "), (at / 1048576).toFixed(1), "MB");
