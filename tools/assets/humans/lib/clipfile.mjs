// Writes many animation clips into one small .glb. gltf-transform spends about 250 bytes of JSON per track
// and cannot lower the precision of rotations; with 2000 tracks a direct writer halves the file.
import fs from "node:fs";
import { MeshoptEncoder } from "meshoptimizer";

const EXT = "EXT_meshopt_compression";
const ROTATION_BITS = 12;    // about 0.03 degrees
const TRANSLATION_BITS = 14;

/** clips: [{name, fps, tracks}] with tracks from clips.mjs: reduce(). Returns the size in bytes. */
export async function writeClips(file, name, skeleton, clips) {
  await MeshoptEncoder.ready;
  const streams = {
    time: { data: [], size: 1, stride: 4, componentType: 5126, type: "SCALAR" },
    rotation: { data: [], size: 4, stride: 8, componentType: 5122, normalized: true, type: "VEC4" },
    translation: { data: [], size: 3, stride: 12, componentType: 5126, type: "VEC3" },
  };
  const order = Object.keys(streams);
  const accessors = [];
  const known = new Map();  // equal data (resting fingers, shared key times) is stored once
  const store = (kind, values) => {
    const s = streams[kind];
    const key = `${kind}:${values.map(v => v.toFixed(4)).join()}`;
    if (known.has(key)) return known.get(key);
    const count = values.length / s.size;
    const def = { bufferView: order.indexOf(kind), byteOffset: (s.data.length / s.size) * s.stride, componentType: s.componentType };
    if (s.normalized) def.normalized = true;
    Object.assign(def, { count, type: s.type });
    if (kind === "time") Object.assign(def, { min: [Math.fround(values[0])], max: [Math.fround(values.at(-1))] });
    for (const v of values) s.data.push(v);
    accessors.push(def);
    known.set(key, accessors.length - 1);
    return accessors.length - 1;
  };
  const animations = clips.map((clip) => {
    const samplers = [];
    const channels = clip.tracks.map((t) => {
      samplers.push({ input: store("time", t.frames.map(f => f / clip.fps)), output: store(t.path, t.values.flat()) });
      return { sampler: samplers.length - 1, target: { node: t.bone + 1, path: t.path } };
    });
    return { name: clip.name, channels, samplers };
  });

  const nodes = [{ name, children: [1] }, ...skeleton.map((b, i) => {
    const children = skeleton.flatMap((c, k) => (c.parent === i ? [k + 1] : []));
    const trim = (list) => list.map(v => +v.toFixed(6));
    return { name: b.name, translation: trim(b.t.toArray()), rotation: trim(b.q.toArray()), ...(children.length ? { children } : {}) };
  })];

  const chunks = [];
  let at = 0;
  let raw = 0;
  const bufferViews = order.map((kind) => {
    const s = streams[kind];
    const count = s.data.length / s.size;
    const floats = new Float32Array(s.data);
    let bytes = new Uint8Array(floats.buffer);
    let filter;
    if (kind === "rotation") { bytes = MeshoptEncoder.encodeFilterQuat(floats, count, 8, ROTATION_BITS); filter = "QUATERNION"; }
    if (kind === "translation") { bytes = MeshoptEncoder.encodeFilterExp(floats, count, 12, TRANSLATION_BITS); filter = "EXPONENTIAL"; }
    const packed = MeshoptEncoder.encodeGltfBuffer(bytes, count, s.stride, "ATTRIBUTES");
    const view = {
      buffer: 1, byteOffset: raw, byteLength: count * s.stride,
      extensions: { [EXT]: { buffer: 0, byteOffset: at, byteLength: packed.length, byteStride: s.stride, count, mode: "ATTRIBUTES", ...(filter ? { filter } : {}) } },
    };
    raw += count * s.stride;
    const padded = Buffer.alloc(Math.ceil(packed.length / 4) * 4);
    padded.set(packed);
    chunks.push(padded);
    at += padded.length;
    return view;
  });

  const json = {
    asset: { version: "2.0", generator: "distRA tools/assets/humans" },
    extensionsUsed: [EXT], extensionsRequired: [EXT],
    scene: 0, scenes: [{ nodes: [0] }], nodes, animations, accessors, bufferViews,
    buffers: [{ byteLength: at }, { byteLength: raw, extensions: { [EXT]: { fallback: true } } }],
  };
  return writeContainer(file, json, Buffer.concat(chunks));
}

function writeContainer(file, json, bin) {
  let text = JSON.stringify(json);
  text += " ".repeat((4 - (Buffer.byteLength(text) % 4)) % 4);
  const body = Buffer.from(text);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + body.length + 8 + bin.length, 8);
  head.writeUInt32LE(body.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(bin.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  fs.writeFileSync(file, Buffer.concat([head, body, binHead, bin]));
  return 20 + body.length + 8 + bin.length;
}
