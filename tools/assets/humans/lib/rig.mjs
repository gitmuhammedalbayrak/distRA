// Skeleton of the Rocketbox people and how we read their files.
//
// In the FBX files the thighs hang from the spine and the collar bones from the neck, which makes every
// limb drift when the spine or the neck turns. Measured over all clips both are rigid relative to the
// pelvis and to the upper spine, so they are attached there. After that every bone only rotates; just the
// root ("Bip01", the centre of the body) and the small face bones move.
import fs from "node:fs";
import path from "node:path";
import { NodeIO } from "@gltf-transform/core";
import * as THREE from "three";
import fbx2gltf from "fbx2gltf";

export const ROOT = "Bip01";
const PARENT = {
  "Bip01 Pelvis": "Bip01",
  "Bip01 Spine": "Bip01",
  "Bip01 L Thigh": "Bip01 Pelvis",
  "Bip01 R Thigh": "Bip01 Pelvis",
  "Bip01 L Clavicle": "Bip01 Spine2",
  "Bip01 R Clavicle": "Bip01 Spine2",
};
const NOT_A_BONE = /Nub$|Helper$|Footsteps$|^RootNode$/;
const FACE = /Eye|Jaw|[Ll]ip|Tongue|Mouth|Masseter|Caninus|Cheek|Nose/;

/** Bone names in our files. three.js would replace the spaces with underscores anyway. */
export const boneName = (raw) => raw.replaceAll(" ", "_");
export const isFaceBone = (name) => FACE.test(name);

/** Converts an FBX file with FBX2glTF (cached) and reads the result. */
export async function convertFbx(fbx, cacheDir, { animation = false } = {}) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const base = path.basename(fbx).replace(/(\.max)?\.fbx$/, "").replaceAll(" ", "_");
  const out = path.join(cacheDir, `${base}.glb`);
  if (!fs.existsSync(out)) await fbx2gltf(fbx, out, animation ? ["--anim-framerate", "bake30"] : []);
  return new NodeIO().read(out);
}

/**
 * Bones in parent-before-child order: [{name, raw, parent (index or -1), t, q, world}] where t and q are the
 * rest pose relative to the parent and world is the rest matrix (metres, y up, facing +z).
 */
export function readSkeleton(doc) {
  const nodes = doc.getRoot().listNodes().filter(n => !n.getMesh() && !NOT_A_BONE.test(n.getName()));
  const byName = new Map(nodes.map(n => [n.getName(), n]));
  const parentOf = (n) => (n.getName() === ROOT ? null : PARENT[n.getName()] ?? n.getParentNode().getName());
  const order = [];
  const visit = (raw) => {
    order.push(raw);
    nodes.filter(n => parentOf(n) === raw).forEach(n => visit(n.getName()));
  };
  visit(ROOT);
  const list = [...order.filter(n => !isFaceBone(n)), ...order.filter(isFaceBone)];  // body first, face last
  const world = new Map(list.map(raw => [raw, new THREE.Matrix4().fromArray(byName.get(raw).getWorldMatrix())]));
  return list.map((raw) => {
    const parent = parentOf(byName.get(raw));
    const local = localMatrix(world.get(raw), parent && world.get(parent));
    return { name: boneName(raw), raw, parent: parent ? list.indexOf(parent) : -1, ...local, world: world.get(raw) };
  });
}

function localMatrix(world, parentWorld) {
  const m = parentWorld ? parentWorld.clone().invert().multiply(world) : world.clone();
  const t = new THREE.Vector3();
  const q = new THREE.Quaternion();
  m.decompose(t, q, new THREE.Vector3());
  return { t, q };
}

/**
 * One animation, sampled at its 30 fps, on our skeleton:
 * {fps, count, bones: [{t: Vector3[], q: Quaternion[]}], motion: [{x, z, yaw}]}.
 * motion is the path of the root over the ground that the authors marked for extraction.
 */
export function readClip(doc, skeleton) {
  const anim = doc.getRoot().listAnimations()[0];
  const nodes = new Map(doc.getRoot().listNodes().map(n => [n.getName(), n]));
  const tracks = new Map();
  let count = 1;
  for (const ch of anim.listChannels()) {
    const out = ch.getSampler().getOutput();
    tracks.set(`${ch.getTargetNode().getName()}|${ch.getTargetPath()}`, out);
    count = Math.max(count, out.getCount());
  }
  const read = (name, pathName, i, rest) => {
    const out = tracks.get(`${name}|${pathName}`);
    return out ? out.getElement(Math.min(i, out.getCount() - 1), []) : rest;
  };
  const one = new THREE.Vector3(1, 1, 1);
  const bones = skeleton.map(() => ({ t: [], q: [] }));
  const motion = [];
  const forward = new THREE.Vector3();
  for (let i = 0; i < count; i += 1) {
    const done = new Map();
    const world = (name) => {
      if (done.has(name)) return done.get(name);
      const n = nodes.get(name);
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(...read(name, "translation", i, n.getTranslation())),
        new THREE.Quaternion(...read(name, "rotation", i, n.getRotation())).normalize(), one);
      const p = n.getParentNode();
      if (p) m.premultiply(world(p.getName()));
      done.set(name, m);
      return m;
    };
    skeleton.forEach((b, k) => {
      const { t, q } = localMatrix(world(b.raw), b.parent < 0 ? null : world(skeleton[b.parent].raw));
      const last = bones[k].q[i - 1];
      if (last && last.dot(q) < 0) q.set(-q.x, -q.y, -q.z, -q.w);  // the short way between two keys
      bones[k].t.push(t);
      bones[k].q.push(q);
    });
    const helper = world("MotionExtractionHelper");
    // The body's forward axis is the root's local x turned by the rest pose; the helper carries the same frame.
    forward.set(1, 0, 0).transformDirection(helper);
    motion.push({ x: helper.elements[12], z: helper.elements[14], yaw: Math.atan2(forward.x, forward.z) });
  }
  for (let i = 1; i < count; i += 1) {  // continuous angle
    const d = motion[i].yaw - motion[i - 1].yaw;
    motion[i].yaw -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
  }
  return { fps: 30, count, bones, motion };
}
