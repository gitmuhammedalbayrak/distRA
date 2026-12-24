// The face: expression, mouth, lids and eyeballs.
import { copyQuat, ease, lerp, mixQuat } from "./math.js";
import { sample } from "./clips.js";
import { makePose, twist } from "./rig.js";

let layer = null;      // scratch pose, shared by all people

/** A smile: how far the skin moves up, ahead and outwards, in millimetres. */
const SMILE = { MouthCorner: [3.5, -3.5, 4.5], Cheek: [4, 0, 2.5], Upperlip: [0.5, -2, 1.5], Caninus: [1.5, -0.5, 1] };

/** The bones that a smile moves: [{at: place in the positions of a pose, up, ahead, left}]. */
export function studySmile(rig) {
  const moves = [];
  for (const [name, [up, ahead, out]] of Object.entries(SMILE)) {
    for (const [side, sign] of [["L", 1], ["R", -1]]) {
      const bone = rig.at.get(`Bip01_${side}${name}`);
      if (bone !== undefined) moves.push({ at: bone * 3, up: up / 1000, ahead: ahead / 1000, left: (sign * out) / 1000 });
    }
  }
  return moves;
}

/** Expression, mouth and lids. The rest pose of the face is a calm look; actions like laughing bring their own. */
export function moveFace(me, pose, dt) {
  const { rig, clips } = me.set;
  const { lidTopL, lidTopR, lidLowL, lidLowR, eyeL, eyeR } = rig.bone;
  if (rig.body === rig.count) return;
  restFace(rig, pose);
  const { mime, smile } = me;
  for (const { at, up, ahead, left } of me.set.smile) {
    pose.p[at] += up * smile;
    pose.p[at + 1] += ahead * smile;
    pose.p[at + 2] += left * smile;
  }
  const acting = me.act?.clip.face ? (me.over.clip === me.act.clip ? me.over : me.main) : null;
  if (acting) { mime.clip = acting.clip; mime.time = acting.time; }
  mime.share += ((acting ? 1 : 0) - mime.share) * ease(6, dt);
  if (mime.clip) mixFace(rig, pose, mime.clip, mime.time, mime.share);
  const speech = clips.get("face_talk");
  if (speech) mixFace(rig, pose, speech, me.faceTime % speech.duration, me.voice);
  turnEye(rig, pose, eyeL, me.gaze.eyes);
  turnEye(rig, pose, eyeR, me.gaze.eyes);
  // the lids slide over the eyeball; the upper ones follow a look down
  const top = Math.max(me.lid, -me.gaze.eyes[1]);
  closeLid(rig, pose, lidTopL, -0.01132, 0.00286, top);
  closeLid(rig, pose, lidTopR, -0.01132, 0.00286, top);
  const low = Math.max(me.lid, smile * 0.35);
  closeLid(rig, pose, lidLowL, 0.00352, -0.00089, low);
  closeLid(rig, pose, lidLowR, 0.00352, -0.00089, low);
}

function turnEye(rig, pose, eye, angles) {
  copyQuat(pose.q, eye * 4, rig.q, eye * 4);
  twist(pose, eye, 0, 1, 0, -angles[0]);
  twist(pose, eye, 0, 0, 1, -angles[1]);
}

/** (x, y) = way of a lid from open to shut in the frame of the head: x up, y ahead. A smile may have closed it a little already. */
function closeLid(rig, pose, bone, x, y, share) {
  const p = bone * 3;
  if (share <= (pose.p[p] - rig.p[p]) / x) return;
  pose.p[p] = rig.p[p] + x * share;
  pose.p[p + 1] = rig.p[p + 1] + y * share;
}

function restFace(rig, pose) {
  for (let k = rig.body * 4; k < rig.count * 4; k += 1) pose.q[k] = rig.q[k];
  for (let k = rig.body * 3; k < rig.count * 3; k += 1) pose.p[k] = rig.p[k];
}

/** Blends the face of a clip into the pose. */
function mixFace(rig, pose, clip, time, share) {
  if (share < 0.01) return;
  if (!layer || layer.wq.length !== rig.count * 4) layer = makePose(rig);
  restFace(rig, layer);
  sample(clip, time, layer, rig.body, rig.count);
  for (let i = rig.body; i < rig.count; i += 1) mixQuat(pose.q, i * 4, pose.q, i * 4, layer.q, i * 4, share);
  for (let k = rig.body * 3; k < rig.count * 3; k += 1) pose.p[k] = lerp(pose.p[k], layer.p[k], share);
}
