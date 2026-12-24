// Turns raw animations (rig.mjs: readClip) into game clips: root motion apart, closed loops, few keys.
import * as THREE from "three";
import { isFaceBone } from "./rig.mjs";

const Y = new THREE.Vector3(0, 1, 0);
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (v) => v * v * (3 - 2 * v);

/** Frames from..to (seconds) of a clip, on tracks of their own. */
export function trim(clip, from = 0, to = Infinity) {
  const a = Math.round(from * clip.fps);
  const b = Math.min(clip.count - 1, Math.round(to * clip.fps));
  const cut = (list) => list.slice(a, b + 1).map(v => v.clone());
  const first = clip.motion[a];
  return {
    fps: clip.fps, count: b - a + 1,
    bones: clip.bones.map(k => ({ t: cut(k.t), q: cut(k.q) })),
    motion: clip.motion.slice(a, b + 1).map(m => ({ x: m.x - first.x, z: m.z - first.z, yaw: m.yaw - first.yaw })),
  };
}

/**
 * Lets the first and the last `seconds` of a clip grow out of a pose (bones: [{t, q}]). Every Rocketbox animation
 * starts and ends in the same standing or seated pose, so clips cut out of the middle still fit to all others.
 */
export function settle(clip, pose, { start = 0, end = 0 }) {
  const ramp = (frames, seconds) => (seconds ? smooth(clamp01(frames / (seconds * clip.fps))) : 1);
  for (let i = 0; i < clip.count; i += 1) {
    const f = Math.min(ramp(i, start), ramp(clip.count - 1 - i, end));
    if (f >= 1) continue;
    clip.bones.forEach((b, k) => {
      b.q[i].copy(pose[k].q.clone().slerp(b.q[i], f));
      b.t[i].copy(pose[k].t.clone().lerp(b.t[i], f));
    });
  }
}

/**
 * Takes the path over the ground out of the root track. Walking cycles lose an even motion (the root keeps
 * its natural sway); everything else loses the whole path, which is returned as a few keys
 * [[time, x, z, yaw], ...]. Path and tracks together give exactly the original motion.
 */
export function extractMotion(clip, { even = false, tolerance = 0.004 } = {}) {
  const last = clip.count - 1;
  const end = clip.motion[last];
  let path;
  if (even) path = [0, last].map(i => ({ i, x: (end.x * i) / last, z: (end.z * i) / last, yaw: 0 }));
  else path = simplifyPath(clip.motion.map((m, i) => ({ i, ...m })), tolerance);
  const root = clip.bones[0];
  let k = 0;
  const turn = new THREE.Quaternion();
  for (let i = 0; i <= last; i += 1) {
    while (k < path.length - 2 && i > path[k + 1].i) k += 1;
    const a = path[k];
    const b = path[k + 1];
    const f = (i - a.i) / (b.i - a.i);
    const at = { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, yaw: a.yaw + (b.yaw - a.yaw) * f };
    turn.setFromAxisAngle(Y, -at.yaw);
    root.t[i].x -= at.x;
    root.t[i].z -= at.z;
    root.t[i].applyQuaternion(turn);
    root.q[i].premultiply(turn);
  }
  return path.map(p => [p.i / clip.fps, p.x, p.z, p.yaw]);
}

/** Ramer-Douglas-Peucker over time; one radian of yaw counts like 25 cm. */
function simplifyPath(points, tolerance) {
  const error = (p, a, b) => {
    const f = (p.i - a.i) / (b.i - a.i);
    return Math.hypot(p.x - a.x - (b.x - a.x) * f, p.z - a.z - (b.z - a.z) * f, (p.yaw - a.yaw - (b.yaw - a.yaw) * f) * 0.25);
  };
  const run = (lo, hi) => {
    let worst = 0;
    let at = -1;
    for (let i = lo + 1; i < hi; i += 1) {
      const e = error(points[i], points[lo], points[hi]);
      if (e > worst) { worst = e; at = i; }
    }
    if (worst <= tolerance) return [points[lo]];
    return [...run(lo, at), ...run(at, hi)];
  };
  return [...run(0, points.length - 1), points.at(-1)];
}

/** Bends the last `seconds` of a clip toward its first pose, so it repeats without a jump. */
export function closeLoop(clip, seconds = 0.5) {
  const last = clip.count - 1;
  const n = Math.min(last, Math.round(seconds * clip.fps));
  for (const b of clip.bones) {
    const dq = b.q[last].clone().invert().multiply(b.q[0]);
    if (dq.w < 0) dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
    const dt = b.t[0].clone().sub(b.t[last]);
    const identity = new THREE.Quaternion();
    for (let i = last - n; i <= last; i += 1) {
      const f = smooth(clamp01((i - last + n) / n));
      b.q[i].multiply(identity.clone().slerp(dq, f)).normalize();
      b.t[i].addScaledVector(dt, f);
    }
  }
}

/** How far (metres) the body reaches beyond a joint: decides how exact its rotation must be. */
function levers(skeleton) {
  const reach = skeleton.map(() => 0.03);
  for (let i = skeleton.length - 1; i > 0; i -= 1) {
    const b = skeleton[i];
    if (!isFaceBone(b.name)) reach[b.parent] = Math.max(reach[b.parent], reach[i] + b.t.length());
  }
  return reach;
}

/** Bones of one limb move together, so they share their key times. */
function limbOf(name) {
  if (isFaceBone(name)) return "face";
  const side = /_([LR])_/.exec(name)?.[1] ?? "";
  if (/Finger/.test(name)) return `${side}fingers`;
  if (/Clavicle|Arm|Forearm|Hand/.test(name)) return `${side}arm`;
  if (/Thigh|Calf|Foot|Toe/.test(name)) return `${side}leg`;
  return "trunk";
}

/** Largest allowed error in metres at the tip of a limb: feet and hips must not slide, hands may. */
const ACCURACY = { trunk: 0.002, Lleg: 0.002, Rleg: 0.002, Larm: 0.004, Rarm: 0.004, Lfingers: 0.0015, Rfingers: 0.0015 };

/**
 * Key-reduced tracks: [{bone, path: "rotation"|"translation", frames: number[], values: number[][]}].
 * Bones that rest in the bind pose are left out. face: the face bones instead of the body.
 */
export function reduce(clip, skeleton, { face = false } = {}) {
  const reach = levers(skeleton);
  const tracks = [];
  const groups = new Map();
  const q = new THREE.Quaternion();
  const v = new THREE.Vector3();
  const offer = (bone, path, list, rest, limit, distance, between) => {
    const near = limit * 0.7;
    if (list.every(x => distance(x, list[0]) < near)) {
      if (path === "translation" && bone === 0 || distance(list[0], rest) > near) tracks.push({ bone, path, frames: [0], values: [list[0].toArray()] });
      return;
    }
    const limb = limbOf(skeleton[bone].name);
    if (!groups.has(limb)) groups.set(limb, []);
    groups.get(limb).push({ bone, path, list, fits: (i, a, z) => distance(between(list[a], list[z], (i - a) / (z - a)), list[i]) <= limit });
  };
  skeleton.forEach((bone, b) => {
    if (isFaceBone(bone.name) !== face) return;
    const angle = face ? 0.012 : Math.min(0.02, Math.max(0.0015, ACCURACY[limbOf(bone.name)] / reach[b]));
    offer(b, "rotation", clip.bones[b].q, bone.q, angle, (x, y) => x.angleTo(y), (x, y, f) => q.slerpQuaternions(x, y, f));
    if (b !== 0 && !face) return;
    offer(b, "translation", clip.bones[b].t, bone.t, face ? 0.0005 : 0.0015, (x, y) => x.distanceTo(y), (x, y, f) => v.lerpVectors(x, y, f));
  });
  for (const members of groups.values()) {
    const frames = sharedKeys(clip.count, members);
    for (const m of members) tracks.push({ bone: m.bone, path: m.path, frames, values: frames.map(i => m.list[i].toArray()) });
  }
  return tracks.sort((a, b) => a.bone - b.bone);
}

/** Greedy: every key interval is as long as all members of the limb allow. */
function sharedKeys(count, members) {
  const last = count - 1;
  const fits = (a, z) => {
    for (const m of members) for (let i = a + 1; i < z; i += 1) if (!m.fits(i, a, z)) return false;
    return true;
  };
  const frames = [0];
  while (frames.at(-1) < last) {
    const a = frames.at(-1);
    let good = a + 1;
    let step = 1;
    while (good < last && fits(a, Math.min(last, good + step))) { good = Math.min(last, good + step); step *= 2; }
    while (step >= 1) {
      if (good + step <= last && fits(a, good + step)) good += step;
      step = step >> 1;
    }
    frames.push(good);
  }
  return frames;
}

/** World matrices of all bones at a frame (root motion not included). */
export function poseAt(clip, skeleton, i) {
  const one = new THREE.Vector3(1, 1, 1);
  const world = [];
  skeleton.forEach((b, k) => {
    const m = new THREE.Matrix4().compose(clip.bones[k].t[i], clip.bones[k].q[i], one);
    world.push(b.parent < 0 ? m : m.premultiply(world[b.parent]));
  });
  return world;
}

const GROUNDED = 0.028;   // metres above the resting height
const STILL = 0.3;        // metres per second

/**
 * Times in which a foot stands: {L: [[from, to], ...], R: [...]}. `path` (see extractMotion) is added to the pose;
 * a foot counts as standing while its ball or its heel is low and does not travel.
 */
export function footContacts(clip, skeleton, path) {
  const at = (name) => skeleton.findIndex(b => b.name === name);
  const joints = { L: [at("Bip01_L_Toe0"), at("Bip01_L_Foot")], R: [at("Bip01_R_Toe0"), at("Bip01_R_Foot")] };
  const places = { L: [[], []], R: [[], []] };
  const turn = new THREE.Quaternion();
  for (let i = 0; i < clip.count; i += 1) {
    const world = poseAt(clip, skeleton, i);
    const way = pathAt(path, i / clip.fps);
    turn.setFromAxisAngle(Y, way.yaw);
    for (const side of ["L", "R"]) {
      joints[side].forEach((j, k) => {
        const p = new THREE.Vector3().setFromMatrixPosition(world[j]).applyQuaternion(turn);
        places[side][k].push(p.add(new THREE.Vector3(way.x, 0, way.z)));
      });
    }
  }
  const spans = (side) => {
    const rest = places[side].map(list => Math.min(...list.map(p => p.y)));
    const stands = Array.from({ length: clip.count }, (_, i) => places[side].some((list, k) => {
      const a = list[Math.max(0, i - 1)];
      const b = list[Math.min(clip.count - 1, i + 1)];
      const seconds = (Math.min(clip.count - 1, i + 1) - Math.max(0, i - 1)) / clip.fps;
      return list[i].y - rest[k] < GROUNDED && Math.hypot(b.x - a.x, b.z - a.z) / seconds < STILL;
    }));
    const out = [];
    stands.forEach((on, i) => {
      if (!on) return;
      if (stands[i - 1]) out.at(-1)[1] = i / clip.fps;
      else out.push([i / clip.fps, i / clip.fps]);
    });
    return out.filter(([a, b]) => b - a > 0.05);
  };
  return { L: spans("L"), R: spans("R") };
}

/** Place on a path [[time, x, z, yaw], ...] at a time. */
export function pathAt(path, t) {
  let k = 0;
  while (k < path.length - 2 && t > path[k + 1][0]) k += 1;
  const [a, b] = [path[k], path[k + 1]];
  const f = clamp01((t - a[0]) / (b[0] - a[0]));
  const [x, z, yaw] = [1, 2, 3].map(n => a[n] + (b[n] - a[n]) * f);
  return { x, z, yaw };
}
