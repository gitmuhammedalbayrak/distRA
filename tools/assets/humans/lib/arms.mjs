// Lays arm movements over a recorded clip: each wrist follows a path, the elbow bends to reach it, the fingers curl.
// Trunk, legs and breathing stay those of the actor.
import * as THREE from "three";
import { poseAt } from "./clips.mjs";

const { Matrix4, Quaternion, Vector3 } = THREE;
const RAD = Math.PI / 180;
const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);
const Z = new Vector3(0, 0, 1);

/**
 * guide(t) describes the moment t (seconds): {L: arm, R: arm, turn: {bone: [twist, tilt, nod]}}.
 *   arm.at       place of the wrist in metres: x to the person's left, y up, z forward, from the ground below the hips
 *   arm.fingers  direction in which the hand points
 *   arm.palm     direction that the palm faces
 *   arm.elbow    direction in which the elbow stands out
 *   arm.curl     degrees per finger (thumb first) for its [first, second, third] joint
 *   arm.weight   share of [upper arm, forearm, hand, fingers] that is replaced, 0 to 1
 *   turn         degrees added to bones of trunk and head: + twists left, tilts right, nods forward
 * Arms and bones that are not named stay as recorded.
 */
export function guideArms(clip, skeleton, guide) {
  const bone = new Map(skeleton.map((b, i) => [b.name, i]));
  for (let i = 0; i < clip.count; i += 1) {
    const { turn = {}, ...arms } = guide(i / clip.fps);
    for (const [name, [twist, tilt, nod]] of Object.entries(turn)) {
      const q = clip.bones[bone.get(name)].q[i];
      q.multiply(about(X, twist)).multiply(about(Y, tilt)).multiply(about(Z, nod));
    }
    const world = poseAt(clip, skeleton, i);
    for (const [side, arm] of Object.entries(arms)) placeArm(clip, skeleton, bone, world, i, side, arm);
  }
}

const about = (axis, degrees) => new Quaternion().setFromAxisAngle(axis, degrees * RAD);
const basis = (x, y, z) => new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));

function placeArm(clip, skeleton, bone, world, i, side, arm) {
  const [upper, fore, hand] = ["UpperArm", "Forearm", "Hand"].map(n => bone.get(`Bip01_${side}_${n}`));
  const parent = new Quaternion().setFromRotationMatrix(world[skeleton[upper].parent]);
  const shoulder = new Vector3().setFromMatrixPosition(world[upper]);
  const turns = reach(shoulder, arm, skeleton[fore].t.length(), skeleton[hand].t.length());
  const local = [parent.invert().multiply(turns[0]), turns[0].clone().invert().multiply(turns[1]), turns[1].clone().invert().multiply(turns[2])];
  [upper, fore, hand].forEach((b, k) => blend(clip.bones[b].q[i], local[k], arm.weight[k]));
  arm.curl.forEach((joints, finger) => joints.forEach((degrees, k) => {
    const b = bone.get(`Bip01_${side}_Finger${finger}${k || ""}`);
    blend(clip.bones[b].q[i], skeleton[b].q.clone().multiply(about(Z, degrees)), arm.weight[3]);
  }));
}

/** World rotations of upper arm, forearm and hand. The x axis runs along each bone, the elbow bends around z. */
function reach(shoulder, { at, fingers, palm, elbow }, a, b) {
  const toWrist = new Vector3(...at).sub(shoulder);
  const d = Math.min(toWrist.length(), (a + b) * 0.995);
  toWrist.normalize();
  const cos = (a * a + d * d - b * b) / (2 * a * d);
  const out = new Vector3(...elbow).projectOnPlane(toWrist).normalize();
  const upper = toWrist.clone().multiplyScalar(cos).addScaledVector(out, Math.sqrt(1 - cos * cos));
  const fore = toWrist.clone().multiplyScalar(d).addScaledVector(upper, -a).normalize();
  const hinge = new Vector3().crossVectors(fore, upper).normalize();
  const x = new Vector3(...fingers).normalize();
  const y = new Vector3(...palm).projectOnPlane(x).normalize();
  return [
    basis(upper, new Vector3().crossVectors(hinge, upper), hinge),
    basis(fore, new Vector3().crossVectors(hinge, fore), hinge),
    basis(x, y, new Vector3().crossVectors(x, y)),
  ];
}

/** Moves q toward `to` by a share, the short way round. */
function blend(q, to, share) {
  if (share <= 0) return;
  q.slerp(to, Math.min(1, share));
}
