// Geometry of a look: reading, light simplification, rounder outlines and the far version (LOD1).
// A part is {index: Uint32Array, position, normal, uv: Float32Array, joints: Uint16Array(4n), weights: Float32Array(4n)}
// in world space of the rest pose (metres, feet on y = 0, facing +z).
import * as THREE from "three";
import { MeshoptSimplifier } from "meshoptimizer";
import { isFaceBone } from "./rig.mjs";

await MeshoptSimplifier.ready;

/** Material name -> what the part is ("m008_head" -> "head"). */
const partName = (material) => material.split("_").pop();
const SIZES = { position: 3, normal: 3, uv: 2, joints: 4, weights: 4 };

export function emptyPart(vertices, triangles) {
  return {
    index: new Uint32Array(triangles * 3),
    position: new Float32Array(vertices * 3), normal: new Float32Array(vertices * 3), uv: new Float32Array(vertices * 2),
    joints: new Uint16Array(vertices * 4), weights: new Float32Array(vertices * 4),
  };
}
export const vertexCount = (part) => part.position.length / 3;
export const triangleCount = (part) => part.index.length / 3;

/** All parts of an avatar by name: body, head, opacity (hair cards, lashes), glasses, equipment. */
export function readParts(doc, skeleton) {
  const root = doc.getRoot();
  const node = root.listNodes().find(n => n.getMesh());
  const toWorld = new THREE.Matrix4().fromArray(node.getWorldMatrix());
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(toWorld);
  const jointOf = node.getSkin().listJoints().map(j => skeleton.findIndex(b => b.raw === j.getName()));
  const parts = {};
  for (const prim of node.getMesh().listPrimitives()) {
    const [P, N, T, J, W] = ["POSITION", "NORMAL", "TEXCOORD_0", "JOINTS_0", "WEIGHTS_0"].map(a => prim.getAttribute(a));
    const part = emptyPart(P.getCount(), prim.getIndices().getCount() / 3);
    part.index.set(prim.getIndices().getArray());
    const v = new THREE.Vector3();
    for (let i = 0; i < P.getCount(); i += 1) {
      v.fromArray(P.getElement(i, [])).applyMatrix4(toWorld).toArray(part.position, i * 3);
      v.fromArray(N.getElement(i, [])).applyMatrix3(normalMatrix).normalize().toArray(part.normal, i * 3);
      part.uv.set(T.getElement(i, []), i * 2);
      const joints = J.getElement(i, []);
      setWeights(part, i, W.getElement(i, []).map((w, k) => [w, jointOf[joints[k]]]));
    }
    parts[partName(prim.getMaterial().getName())] = part;
  }
  return parts;
}

/** The four strongest influences above 1 %, normalised. list: [[weight, joint], ...] */
export function setWeights(part, i, list) {
  const sums = new Map();
  for (const [w, j] of list) sums.set(j, (sums.get(j) || 0) + w);
  const best = [...sums].filter(([, w]) => w > 0.01).sort((a, b) => b[1] - a[1]).slice(0, 4);
  const sum = best.reduce((s, [, w]) => s + w, 0);
  for (let k = 0; k < 4; k += 1) {
    part.weights[i * 4 + k] = best[k] ? best[k][1] / sum : 0;
    part.joints[i * 4 + k] = best[k] ? best[k][0] : 0;
  }
}

/** Same number for vertices at the same place (they are split where texture or shading has an edge). */
export function weld(part) {
  const seen = new Map();
  return Uint32Array.from({ length: vertexCount(part) }, (_, i) => {
    const key = [0, 1, 2].map(k => Math.round(part.position[i * 3 + k] * 1e5)).join();
    if (!seen.has(key)) seen.set(key, i);
    return seen.get(key);
  });
}

/** Texture islands: of(vertex) -> number of its island, and the lowest and highest place of each island. */
export function islands(part) {
  const same = weld(part);
  const place = new Map();
  const parent = Array.from({ length: vertexCount(part) }, (_, i) => {
    const key = `${same[i]},${part.uv[i * 2].toFixed(4)},${part.uv[i * 2 + 1].toFixed(4)}`;
    if (!place.has(key)) place.set(key, i);
    return place.get(key);
  });
  const find = (i) => { let r = i; while (parent[r] !== r) r = parent[r]; parent[i] = r; return r; };
  for (let t = 0; t < part.index.length; t += 3) {
    const a = find(part.index[t]);
    parent[find(part.index[t + 1])] = a;
    parent[find(part.index[t + 2])] = find(a);
  }
  const top = new Map();
  const bottom = new Map();
  for (const i of part.index) {
    const r = find(i);
    const y = part.position[i * 3 + 1];
    top.set(r, Math.max(top.get(r) ?? y, y));
    bottom.set(r, Math.min(bottom.get(r) ?? y, y));
  }
  return { of: find, top, bottom };
}

/** Keeps the triangles for which test(a, b, c, triangle) holds, and only the vertices they use. */
export function filterTriangles(part, test) {
  const index = [];
  for (let t = 0; t < part.index.length; t += 3) {
    const [a, b, c] = part.index.subarray(t, t + 3);
    if (test(a, b, c, t / 3)) index.push(a, b, c);
  }
  return compact(part, index);
}

function compact(part, index) {
  const slot = new Map();
  for (const i of index) if (!slot.has(i)) slot.set(i, slot.size);
  const out = emptyPart(slot.size, index.length / 3);
  index.forEach((i, k) => { out.index[k] = slot.get(i); });
  for (const [from, to] of slot) {
    for (const [name, n] of Object.entries(SIZES)) out[name].set(part[name].subarray(from * n, from * n + n), to * n);
  }
  return out;
}

/** Several parts as one; uvOf(part number, u, v) moves their texture coordinates into an atlas. */
export function joinParts(list, uvOf) {
  const out = emptyPart(list.reduce((n, p) => n + vertexCount(p), 0), list.reduce((n, p) => n + triangleCount(p), 0));
  let v = 0;
  let t = 0;
  list.forEach((p, k) => {
    out.index.set(p.index.map(i => i + v), t);
    for (const [name, n] of Object.entries(SIZES)) out[name].set(p[name], v * n);
    if (uvOf) for (let i = 0; i < vertexCount(p); i += 1) out.uv.set(uvOf(k, p.uv[i * 2], p.uv[i * 2 + 1]), (v + i) * 2);
    v += vertexCount(p);
    t += p.index.length;
  });
  return out;
}

/** The triangles as faces {normal, area, flat (shaded without curvature), v}, all of them and by the place they touch. */
function facesOf(part) {
  const same = weld(part);
  const list = [];
  const at = new Map();
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let t = 0; t < part.index.length; t += 3) {
    const v = [...part.index.subarray(t, t + 3)];
    [a, b, c].forEach((p, k) => p.fromArray(part.position, v[k] * 3));
    const normal = b.sub(a).cross(c.sub(a)).clone();
    const area = normal.length() / 2;
    normal.normalize();
    const flat = v.every(i => normal.dot(a.fromArray(part.normal, i * 3)) > 0.9995);
    const face = { normal, area, flat, v };
    list.push(face);
    for (const i of v) at.set(same[i], [...(at.get(same[i]) || []), face]);
  }
  return { same, list, at };
}

/** Smooths the few triangles that were exported flat shaded in the middle of round shapes (toe caps). */
export function mendFacets(part) {
  const { same, list, at } = facesOf(part);
  const fixed = new Map();
  for (const face of list) {
    if (!face.flat) continue;
    for (const i of face.v) {
      const near = at.get(same[i]).filter(f => f.normal.dot(face.normal) > 0.7);
      if (near.length < 3) continue;
      fixed.set(i, near.reduce((sum, f) => sum.add(f.normal), new THREE.Vector3()).normalize());
    }
  }
  fixed.forEach((n, i) => n.toArray(part.normal, i * 3));
}

/**
 * Where a small shape sits on a large one (ear and skull), the exported normals are a plain mean of all faces and tilt
 * the light on the large one. There the faces count by their size.
 */
export function weighCreases(part) {
  const { same, at } = facesOf(part);
  const own = new THREE.Vector3();
  same.forEach((place, i) => {
    const mean = at.get(place).reduce((sum, f) => sum.addScaledVector(f.normal, f.area), new THREE.Vector3()).normalize();
    const angle = mean.angleTo(own.fromArray(part.normal, i * 3));
    if (angle > 0.3 && angle < 1.2) mean.toArray(part.normal, i * 3);
  });
}

/** Leaves out a lock of hair that hangs down between the eyes: with its hard outline it looks like a crack in the face. */
export function clearFace(cards, skeleton) {
  const eye = new THREE.Vector3().setFromMatrixPosition(skeleton.find(b => b.name === "Bip01_LEye").world);
  const isle = islands(cards);
  const locks = new Set();
  for (const i of cards.index) {
    const [x, y, z] = cards.position.subarray(i * 3, i * 3 + 3);
    const card = isle.of(i);
    const tip = y === isle.bottom.get(card) && isle.top.get(card) - y > 0.03;  // lashes are smaller
    if (tip && Math.abs(x) < 0.06 && Math.abs(y - eye.y) < 0.03 && z > eye.z) locks.add(card);
  }
  return filterTriangles(cards, i => !locks.has(isle.of(i)));
}

/**
 * Hair cards are flat papers in two sheets, back to back. Lit by their own normals they show as patches, so they take
 * the normals of the head below them, and where hair hangs free those of a round column around the neck: all hair is
 * then shaded as one volume. The scalp that shows between the cards belongs to it. crown: middle of the skull.
 */
export function shadeAsVolume(cards, head, crown) {
  const REACH = 0.022;  // metres: how far the shape of the head is felt
  const point = (part, i) => new THREE.Vector3().fromArray(part.position, i * 3);
  const outward = (p) => new THREE.Vector3(p.x - crown.x, Math.max(0, p.y - crown.y), p.z - crown.z).normalize();
  const shape = [];
  for (let i = 0; i < vertexCount(head); i += 1) {
    const p = point(head, i);
    const n = new THREE.Vector3().fromArray(head.normal, i * 3);
    if (n.dot(outward(p)) > 0.35) shape.push({ p, n });
  }
  const shade = (part, i) => {
    const p = point(part, i);
    const sum = outward(p).multiplyScalar(0.25);
    for (const s of shape) {
      const d = p.distanceToSquared(s.p) / (REACH * REACH);
      if (d < 9) sum.addScaledVector(s.n, Math.exp(-d));
    }
    sum.normalize().toArray(part.normal, i * 3);
  };
  for (let i = 0; i < vertexCount(cards); i += 1) shade(cards, i);
  const lashes = crown.y + 0.03;  // they are cards as well, but end below this height
  underHair(head, cards).forEach((under, i) => { if (under && head.position[i * 3 + 1] > lashes) shade(head, i); });
}

/** Vertex positions in another pose. skin: one Matrix4 per bone (posed world * inverse rest world). */
export function posePositions(part, skin) {
  const out = new Float32Array(part.position.length);
  const v = new THREE.Vector3();
  const sum = new THREE.Vector3();
  for (let i = 0; i < vertexCount(part); i += 1) {
    sum.set(0, 0, 0);
    for (let k = 0; k < 4; k += 1) {
      const w = part.weights[i * 4 + k];
      if (w) sum.addScaledVector(v.fromArray(part.position, i * 3).applyMatrix4(skin[part.joints[i * 4 + k]]), w);
    }
    sum.toArray(out, i * 3);
  }
  return out;
}

/** For every vertex: does it belong to the end of a finger? Made simpler, these turn into claws. */
export const fingertips = (part, skeleton) => Uint8Array.from({ length: vertexCount(part) }, (_, i) => (
  /Finger\d2$/.test(skeleton[part.joints[i * 4]].name)));

/**
 * Fewer triangles. The shape is compared in the rest pose and in `poses` (sitting, striding, arms up), so
 * joints keep the vertices they need to bend. maxError in metres. still: 1 for vertices that stay.
 */
export function simplify(part, triangles, maxError, { poses = [], keepSeams = true, still = null, uvWeight = 0.3 } = {}) {
  if (triangleCount(part) <= triangles) return part;
  const posed = poses.map(skin => posePositions(part, skin));
  const stride = 5 + posed.length * 3;
  const n = vertexCount(part);
  const attributes = new Float32Array(n * stride);
  for (let i = 0; i < n; i += 1) {
    attributes.set(part.normal.subarray(i * 3, i * 3 + 3), i * stride);
    attributes.set(part.uv.subarray(i * 2, i * 2 + 2), i * stride + 3);
    posed.forEach((p, k) => attributes.set(p.subarray(i * 3, i * 3 + 3), i * stride + 5 + k * 3));
  }
  const weights = [0.02, 0.02, 0.02, uvWeight, uvWeight, ...posed.flatMap(() => [1, 1, 1])];
  const flags = ["ErrorAbsolute", ...(keepSeams ? [] : ["Permissive", "Prune"])];
  const lock = keepSeams ? still : protectTextureSeams(part);
  const [index] = MeshoptSimplifier.simplifyWithAttributes(part.index, part.position, 3, attributes, stride, weights, lock,
    Math.floor(triangles) * 3, maxError, flags);
  return compact(part, Array.from(index));
}

/** Shading edges may vanish in the far version, borders of the texture islands may not. */
function protectTextureSeams(part) {
  const PROTECT = 2;
  const same = weld(part);
  const lock = new Uint8Array(vertexCount(part));
  const uv = new Map();
  same.forEach((w, i) => {
    const key = `${part.uv[i * 2].toFixed(4)},${part.uv[i * 2 + 1].toFixed(4)}`;
    if (!uv.has(w)) uv.set(w, new Set());
    uv.get(w).add(key);
  });
  same.forEach((w, i) => { if (uv.get(w).size > 1) lock[i] = PROTECT; });
  return lock;
}

/** For every vertex of `part`: does it lie close under a hair card? */
export function underHair(part, cards) {
  const NEAR = 0.005;
  const at = (list, i) => new THREE.Vector3().fromArray(list.position, i * 3);
  const card = (t) => new THREE.Triangle(...[0, 1, 2].map(k => at(cards, cards.index[t * 3 + k])));
  const triangles = Array.from({ length: triangleCount(cards) }, (_, t) => card(t));
  const foot = new THREE.Vector3();
  return Array.from({ length: vertexCount(part) }, (_, i) => {
    const p = at(part, i);
    return triangles.some(t => t.closestPointToPoint(p, foot).distanceTo(p) < NEAR);
  });
}

/**
 * Splits the edges that cut a corner of the round shape described by the normals (crown, shoulders, sleeves) and
 * moves the new vertices onto the curve (PN triangles). minGain: how far, in metres, a vertex has to move at least.
 * still: for every vertex, whether the surface keeps its shape there.
 */
export function refine(part, minGain, still) {
  const same = weld(part);
  const n0 = vertexCount(part);
  const at = (i, target) => target.fromArray(part.position, i * 3);
  // Shared normal per place, and whether the surface is smooth there.
  const normals = new Map();
  same.forEach((w, i) => {
    if (!normals.has(w)) normals.set(w, { sum: new THREE.Vector3(), list: [] });
    const n = new THREE.Vector3().fromArray(part.normal, i * 3);
    normals.get(w).sum.add(n);
    normals.get(w).list.push(n);
  });
  for (const e of normals.values()) {
    e.sum.normalize();
    e.smooth = e.list.every(n => n.dot(e.sum) > 0.94);
  }
  const edges = new Map();
  const edgeKey = (a, b) => (same[a] < same[b] ? `${same[a]},${same[b]}` : `${same[b]},${same[a]}`);
  for (let t = 0; t < part.index.length; t += 3) {
    for (let k = 0; k < 3; k += 1) {
      const a = part.index[t + k];
      const b = part.index[t + ((k + 1) % 3)];
      const key = edgeKey(a, b);
      if (!edges.has(key)) edges.set(key, { a, b, used: 0 });
      edges.get(key).used += 1;
    }
  }
  const p = new THREE.Vector3();
  const q = new THREE.Vector3();
  const d = new THREE.Vector3();
  const split = new Map();
  for (const [key, e] of edges) {
    const na = normals.get(same[e.a]);
    const nb = normals.get(same[e.b]);
    if (e.used !== 2 || !na.smooth || !nb.smooth || na.sum.dot(nb.sum) < 0.3) continue;
    if (still?.[e.a] && still[e.b]) continue;
    at(e.a, p);
    at(e.b, q);
    d.subVectors(q, p);
    e.move = na.sum.clone().multiplyScalar(-d.dot(na.sum) / 8).addScaledVector(nb.sum, d.dot(nb.sum) / 8);
    e.normal = na.sum.clone().add(nb.sum).normalize();
    const gain = e.move.length();
    if (gain > minGain && gain < d.length() * 0.2) split.set(key, e);
  }
  // New vertices, one per edge and texture side.
  const added = [];
  const slot = new Map();
  const middle = (a, b) => {
    const e = split.get(edgeKey(a, b));
    if (!e) return -1;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (!slot.has(key)) { slot.set(key, n0 + added.length); added.push([a, b, e]); }
    return slot.get(key);
  };
  const index = [];
  for (let t = 0; t < part.index.length; t += 3) {
    const v = [...part.index.subarray(t, t + 3)];
    const m = [middle(v[0], v[1]), middle(v[1], v[2]), middle(v[2], v[0])];
    index.push(...cutTriangle(v, m));
  }
  const out = emptyPart(n0 + added.length, index.length / 3);
  out.index.set(index);
  for (const name of Object.keys(SIZES)) out[name].set(part[name]);
  added.forEach(([a, b, e], k) => {
    const i = n0 + k;
    at(a, p).add(at(b, q)).multiplyScalar(0.5).add(e.move).toArray(out.position, i * 3);
    p.fromArray(part.normal, a * 3).add(q.fromArray(part.normal, b * 3)).normalize().toArray(out.normal, i * 3);
    for (let c = 0; c < 2; c += 1) out.uv[i * 2 + c] = (part.uv[a * 2 + c] + part.uv[b * 2 + c]) / 2;
    setWeights(out, i, [a, b].flatMap(s => [0, 1, 2, 3].map(c => [part.weights[s * 4 + c] / 2, part.joints[s * 4 + c]])));
  });
  return out;
}

/** Triangles for a triangle v whose edges 01, 12, 20 may have a middle vertex m (-1: none). */
function cutTriangle(v, m) {
  const cut = m.filter(i => i >= 0).length;
  if (cut === 0) return v;
  if (cut === 3) return [v[0], m[0], m[2], m[0], v[1], m[1], m[2], m[1], v[2], m[0], m[1], m[2]];
  if (cut === 1) {
    const k = m.findIndex(i => i >= 0);
    const [a, b, c] = [v[k], v[(k + 1) % 3], v[(k + 2) % 3]];
    return [a, m[k], c, m[k], b, c];
  }
  const k = m.indexOf(-1);  // the edge that stays whole runs from a to b
  const [a, b, c] = [v[k], v[(k + 1) % 3], v[(k + 2) % 3]];
  const mb = m[(k + 1) % 3];
  const ma = m[(k + 2) % 3];
  return [a, b, mb, a, mb, ma, ma, mb, c];
}

/**
 * After strong simplification the normals of the vertices no longer fit: at a hem they may come from the inside of the
 * cloth and darken all of the large triangles above it. Here every corner of a triangle takes the mean normal of the
 * detailed surface around it (reach in metres), as far as that faces the same way as the triangles at this place.
 */
export function fitNormals(part, detailed, reach) {
  const EDGE = 0.2;  // cosine of the angle at which two triangles are lit apart
  const { same, list, at } = facesOf(part);
  const around = neighbours(detailed, reach * 2);
  const [here, other] = [new THREE.Vector3(), new THREE.Vector3()];
  const slot = new Map();  // vertex and normal -> number of the new vertex
  const from = [];
  const index = [];
  const normals = [];
  for (const face of list) {
    for (const v of face.v) {
      const facing = new THREE.Vector3();
      for (const f of at.get(same[v])) if (f.normal.dot(face.normal) > EDGE) facing.addScaledVector(f.normal, f.area);
      const sum = facing.normalize().clone().multiplyScalar(0.1);
      here.fromArray(part.position, v * 3);
      for (const j of around(here)) {
        const d = other.fromArray(detailed.position, j * 3).distanceTo(here) / reach;
        const share = Math.max(0, other.fromArray(detailed.normal, j * 3).dot(facing));
        sum.addScaledVector(other, share * Math.exp(-d * d));
      }
      const normal = sum.normalize().toArray();
      const key = [v, ...normal.map(c => Math.round(c * 50))].join();
      if (!slot.has(key)) {
        slot.set(key, from.length);
        from.push(v);
        normals.push(...normal);
      }
      index.push(slot.get(key));
    }
  }
  const out = emptyPart(from.length, list.length);
  from.forEach((v, i) => { for (const [name, n] of Object.entries(SIZES)) out[name].set(part[name].subarray(v * n, v * n + n), i * n); });
  out.index.set(index);
  out.normal.set(normals);
  return out;
}

/** Returns a function: point -> numbers of the vertices of a part that lie nearer than `size`, and some more. */
function neighbours(part, size) {
  const cells = new Map();
  const key = (x, y, z) => [x, y, z].map(v => Math.floor(v / size)).join();
  for (let i = 0; i < vertexCount(part); i += 1) {
    const k = key(...part.position.subarray(i * 3, i * 3 + 3));
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(i);
  }
  const steps = Array.from({ length: 27 }, (_, k) => [k % 3, Math.floor(k / 3) % 3, Math.floor(k / 9)].map(v => (v - 1) * size));
  return (p) => steps.flatMap(([x, y, z]) => cells.get(key(p.x + x, p.y + y, p.z + z)) || []);
}

/** The other way round: a sheet that one sees from both sides. */
export const bothSides = (sheet) => ({ ...sheet, index: Uint32Array.from([...sheet.index, ...sheet.index.slice().reverse()]) });

/** Hair cards are doubled, one sheet for each side. This keeps the sheet that looks away from the head. */
export function outerSheet(cards) {
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  return filterTriangles(cards, (i, j, k) => {
    [a, b, c].forEach((p, n) => p.fromArray(cards.position, [i, j, k][n] * 3));
    const face = b.sub(a).cross(c.sub(a));
    return [i, j, k].reduce((sum, v) => sum + face.dot(a.fromArray(cards.normal, v * 3)), 0) > 0;
  });
}

/** Face bones do not move in the far version. */
export function dropFaceWeights(part, skeleton) {
  const head = skeleton.findIndex(b => b.name === "Bip01_Head");
  for (let i = 0; i < vertexCount(part); i += 1) {
    setWeights(part, i, [0, 1, 2, 3].map((k) => {
      const j = part.joints[i * 4 + k];
      return [part.weights[i * 4 + k], isFaceBone(skeleton[j].name) ? head : j];
    }));
  }
  return part;
}
