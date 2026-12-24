// Second step of the bus: compresses the raw model file of bus.py.
// Usage: node journey/bus.mjs <raw.glb> <out.glb>
import fs from "node:fs";
import { Logger, NodeIO, PropertyType } from "@gltf-transform/core";
import { EXTMeshoptCompression, KHRMeshQuantization } from "@gltf-transform/extensions";
import { dedup, quantize, reorder } from "@gltf-transform/functions";
import { MeshoptEncoder } from "meshoptimizer";

const [, , raw, out] = process.argv;
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ "meshopt.encoder": MeshoptEncoder });
const doc = await io.read(raw);
doc.setLogger(new Logger(Logger.Verbosity.ERROR));
for (const mesh of doc.getRoot().listMeshes()) {
  const [prim] = mesh.listPrimitives();
  // Panes have one colour and no picture.
  if (["glass", "clear"].includes(prim.getMaterial().getName())) for (const name of ["TEXCOORD_0", "COLOR_0"]) prim.setAttribute(name, null);
}
await doc.transform(
  dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.MESH] }),   // materials differ by their names alone
  reorder({ encoder: MeshoptEncoder, target: "size" }),
  quantize({ quantizePosition: 14, quantizeNormal: 10, quantizeTexcoord: 10, quantizeColor: 8 }),
);
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
fs.writeFileSync(out, await io.writeBinary(doc));
let triangles = 0;
const root = doc.getRoot();
root.listNodes().forEach((n) => { n.getMesh()?.listPrimitives().forEach((p) => { triangles += p.getIndices().getCount() / 3; }); });
console.log(out, (fs.statSync(out).size / 1024).toFixed(0), "KB,", triangles, "triangles drawn,", root.listNodes().filter(n => n.getMesh()).length, "meshes");
