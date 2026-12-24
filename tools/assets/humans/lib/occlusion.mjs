// Ambient occlusion per vertex: how much of the sky a point of the body sees in the rest pose.
import * as THREE from "three";

const REACH = 0.32;   // metres: farther surfaces do not darken (arms and legs move)
const RAYS = 160;
const HAIR = 0.65;    // share of the light that a sheet of hair keeps off

/** Rays spread evenly over the half sphere around +z, denser where light counts more (cosine weighted). */
const DIRECTIONS = Array.from({ length: RAYS }, (_, i) => {
  const r = Math.sqrt((i + 0.5) / RAYS);
  const a = i * 2.399963;
  return new THREE.Vector3(r * Math.cos(a), r * Math.sin(a), Math.sqrt(1 - r * r));
});

/**
 * occluders: [{part, alpha?(u, v) -> 0..1}]; returns for each of `targets` (parts) a Float32Array with 0 (dark) to
 * 1 (open) per vertex.
 */
export function vertexOcclusion(targets, occluders) {
  const tree = buildTree(occluders);
  const memo = new Map();
  return targets.map((part) => {
    const n = part.position.length / 3;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const p = part.position.subarray(i * 3, i * 3 + 3);
      const m = part.normal.subarray(i * 3, i * 3 + 3);
      const key = `${Array.from(p, x => x.toFixed(5))},${Array.from(m, x => x.toFixed(1))}`;
      if (!memo.has(key)) memo.set(key, openness(tree, p, m));
      out[i] = memo.get(key);
    }
    return out;
  });
}

function openness(tree, p, normal) {
  const n = new THREE.Vector3().fromArray(normal);
  const t = new THREE.Vector3(Math.abs(n.y) < 0.9 ? 0 : 1, Math.abs(n.y) < 0.9 ? 1 : 0, 0).cross(n).normalize();
  const b = new THREE.Vector3().crossVectors(n, t);
  const o = [p[0] + n.x * 0.0015, p[1] + n.y * 0.0015, p[2] + n.z * 0.0015];
  let sum = 0;
  for (const d of DIRECTIONS) {
    const dir = [t.x * d.x + b.x * d.y + n.x * d.z, t.y * d.x + b.y * d.y + n.y * d.z, t.z * d.x + b.z * d.y + n.z * d.z];
    sum += seen(tree, o, dir);
  }
  return sum / RAYS;
}

/** 1 when the ray is free, less the nearer something blocks it. Hair cards block by their opacity, and never all of it. */
function seen(tree, o, d) {
  const inv = d.map(x => 1 / (Math.abs(x) < 1e-9 ? 1e-9 : x));
  const stack = [0];
  let near = REACH;
  let clear = 1;
  while (stack.length) {
    const node = tree.nodes[stack.pop()];
    if (!hitsBox(node.box, o, inv, near)) continue;
    if (node.left !== undefined) { stack.push(node.left, node.right); continue; }
    for (let k = node.from; k < node.to; k += 1) {
      const tri = tree.triangles[tree.order[k]];
      const hit = hitTriangle(tri, o, d);
      if (!hit || hit[0] >= near) continue;
      if (tri.alpha) clear = Math.min(clear, 1 - HAIR * tri.alpha(...mixUv(tri, hit[1], hit[2])) * (1 - hit[0] / REACH));
      else near = hit[0];
    }
  }
  return Math.min(clear, near / REACH);
}

const mixUv = ({ uv }, b, c) => [0, 1].map(k => uv[k] * (1 - b - c) + uv[2 + k] * b + uv[4 + k] * c);

function hitsBox(box, o, inv, far) {
  let t0 = 0;
  let t1 = far;
  for (let k = 0; k < 3; k += 1) {
    const a = (box[k] - o[k]) * inv[k];
    const b = (box[k + 3] - o[k]) * inv[k];
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  return t0 <= t1;
}

/** Moeller-Trumbore: [distance, b, c] or null. */
function hitTriangle({ a, e1, e2 }, o, d) {
  const px = d[1] * e2[2] - d[2] * e2[1];
  const py = d[2] * e2[0] - d[0] * e2[2];
  const pz = d[0] * e2[1] - d[1] * e2[0];
  const det = e1[0] * px + e1[1] * py + e1[2] * pz;
  if (Math.abs(det) < 1e-12) return null;
  const s = [o[0] - a[0], o[1] - a[1], o[2] - a[2]];
  const b = (s[0] * px + s[1] * py + s[2] * pz) / det;
  if (b < 0 || b > 1) return null;
  const qx = s[1] * e1[2] - s[2] * e1[1];
  const qy = s[2] * e1[0] - s[0] * e1[2];
  const qz = s[0] * e1[1] - s[1] * e1[0];
  const c = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
  if (c < 0 || b + c > 1) return null;
  const t = (e2[0] * qx + e2[1] * qy + e2[2] * qz) / det;
  return t > 0 ? [t, b, c] : null;
}

function buildTree(occluders) {
  const triangles = occluders.flatMap(({ part, alpha }) => Array.from({ length: part.index.length / 3 }, (_, t) => {
    const [i, j, k] = part.index.subarray(t * 3, t * 3 + 3);
    const [a, b, c] = [i, j, k].map(v => Array.from(part.position.subarray(v * 3, v * 3 + 3)));
    return {
      a, e1: b.map((x, n) => x - a[n]), e2: c.map((x, n) => x - a[n]), alpha,
      uv: alpha ? [i, j, k].flatMap(v => Array.from(part.uv.subarray(v * 2, v * 2 + 2))) : null,
      box: [0, 1, 2].map(n => Math.min(a[n], b[n], c[n])).concat([0, 1, 2].map(n => Math.max(a[n], b[n], c[n]))),
    };
  }));
  const order = triangles.map((_, i) => i);
  const nodes = [];
  const add = (from, to) => {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let k = from; k < to; k += 1) {
      const b = triangles[order[k]].box;
      for (let n = 0; n < 3; n += 1) { box[n] = Math.min(box[n], b[n]); box[n + 3] = Math.max(box[n + 3], b[n + 3]); }
    }
    const id = nodes.push({ box, from, to }) - 1;
    if (to - from > 4) {
      const axis = [0, 1, 2].sort((x, y) => (box[y + 3] - box[y]) - (box[x + 3] - box[x]))[0];
      const middle = (i) => triangles[i].box[axis] + triangles[i].box[axis + 3];
      order.splice(from, to - from, ...order.slice(from, to).sort((x, y) => middle(x) - middle(y)));
      const half = (from + to) >> 1;
      nodes[id].left = add(from, half);
      nodes[id].right = add(half, to);
    }
    return id;
  };
  add(0, triangles.length);
  return { nodes, triangles, order };
}
