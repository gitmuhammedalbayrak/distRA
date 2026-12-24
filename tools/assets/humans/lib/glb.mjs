// Writing .glb files: quantised vertex data, meshopt compression, WebP textures.
import { Document, NodeIO } from "@gltf-transform/core";
import { EXTMeshoptCompression, EXTTextureWebP, KHRMeshQuantization } from "@gltf-transform/extensions";
import { MeshoptEncoder } from "meshoptimizer";
import * as THREE from "three";

await MeshoptEncoder.ready;

export function newDocument() {
  const doc = new Document();
  doc.getRoot().getAsset().generator = "distRA tools/assets/humans";
  doc.createBuffer();
  doc.createExtension(KHRMeshQuantization).setRequired(true);
  doc.createExtension(EXTTextureWebP).setRequired(true);
  return doc;
}

export async function writeGlb(doc, file) {
  doc.createExtension(EXTMeshoptCompression).setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
  const io = new NodeIO().registerExtensions([EXTMeshoptCompression, EXTTextureWebP, KHRMeshQuantization])
    .registerDependencies({ "meshopt.encoder": MeshoptEncoder });
  await io.write(file, doc);
}

/** Bone nodes below `parent`; returns them in skeleton order. */
export function addBones(doc, parent, skeleton) {
  const nodes = skeleton.map(b => doc.createNode(b.name)
    .setTranslation(round(b.t.toArray(), 1e6)).setRotation(round(b.q.toArray(), 1e7)));
  skeleton.forEach((b, i) => (b.parent < 0 ? parent : nodes[b.parent]).addChild(nodes[i]));
  return nodes;
}
const round = (list, k) => list.map(v => Math.round(v * k) / k);

/**
 * One position grid for all meshes of a person, so that neighbouring parts (head and collar) keep their
 * common border. Stored positions are -1..1; the inverse bind matrices scale them back.
 */
export function positionGrid(parts) {
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  for (const p of parts) for (let i = 0; i < p.position.length; i += 3) box.expandByPoint(v.fromArray(p.position, i));
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  return { center, scale: Math.max(size.x, size.y, size.z) / 2, top: box.max.y };
}

export function addSkin(doc, bones, skeleton, grid) {
  const buffer = doc.getRoot().listBuffers()[0];
  const unpack = new THREE.Matrix4().makeScale(grid.scale, grid.scale, grid.scale).setPosition(grid.center);
  const data = new Float32Array(skeleton.length * 16);
  skeleton.forEach((b, i) => b.world.clone().invert().multiply(unpack).toArray(data, i * 16));
  const skin = doc.createSkin("skin").setSkeleton(bones[0])
    .setInverseBindMatrices(doc.createAccessor("ibm").setType("MAT4").setArray(data).setBuffer(buffer));
  bones.forEach(b => skin.addJoint(b));
  return skin;
}

/** Skinned mesh node from a part (see mesh.mjs). */
export function addMesh(doc, name, part, { grid, skin, material }) {
  const buffer = doc.getRoot().listBuffers()[0];
  const { index, vertices } = reorder(part.index);
  const n = vertices.length;
  const position = new Int16Array(n * 3);
  const normal = new Int8Array(n * 3);
  const uv = new Uint16Array(n * 2);
  const joints = new Uint8Array(n * 4);
  const weights = new Uint8Array(n * 4);
  const center = grid.center.toArray();
  vertices.forEach((v, i) => {
    for (let k = 0; k < 3; k += 1) {
      position[i * 3 + k] = Math.round(((part.position[v * 3 + k] - center[k]) / grid.scale) * 32767);
      normal[i * 3 + k] = Math.round(part.normal[v * 3 + k] * 127);
    }
    for (let k = 0; k < 2; k += 1) uv[i * 2 + k] = Math.round(Math.min(1, Math.max(0, part.uv[v * 2 + k])) * 65535);
    const w = byteWeights(part.weights.subarray(v * 4, v * 4 + 4));
    for (let k = 0; k < 4; k += 1) {
      weights[i * 4 + k] = w[k];
      joints[i * 4 + k] = w[k] ? part.joints[v * 4 + k] : 0;
    }
  });
  const accessor = (label, type, array, normalized = true) => doc.createAccessor(`${name}_${label}`)
    .setType(type).setArray(array).setNormalized(normalized).setBuffer(buffer);
  const prim = doc.createPrimitive().setMaterial(material)
    .setIndices(accessor("index", "SCALAR", n > 65535 ? index : new Uint16Array(index), false))
    .setAttribute("POSITION", accessor("position", "VEC3", position))
    .setAttribute("NORMAL", accessor("normal", "VEC3", normal))
    .setAttribute("TEXCOORD_0", accessor("uv", "VEC2", uv))
    .setAttribute("JOINTS_0", accessor("joints", "VEC4", joints, false))
    .setAttribute("WEIGHTS_0", accessor("weights", "VEC4", weights));
  return doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)).setSkin(skin);
}

/** Order that is good for the GPU cache and for compression; drops vertices that no triangle uses. */
function reorder(index) {
  const copy = new Uint32Array(index);
  const [remap, unique] = MeshoptEncoder.reorderMesh(copy, true, true);
  const vertices = new Uint32Array(unique);
  remap.forEach((to, from) => { if (to !== 0xffffffff) vertices[to] = from; });
  return { index: copy, vertices };
}

/** Weights as bytes that add up to exactly 255. */
function byteWeights(w) {
  const out = Array.from(w, x => Math.round(x * 255));
  out[0] += 255 - out.reduce((a, b) => a + b, 0);
  return out;
}
