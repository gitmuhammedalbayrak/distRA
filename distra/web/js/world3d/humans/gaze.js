// Where people look. The gaze is a direction in the world (yaw, pitch up) that moves from one thing to the next on a
// spring; chest, neck, head and eyes share the turn. While it holds, slow movements of the head in the clips do not
// count; quick ones like laughing come on top of it.
import { axisQuat, clamp, ease, lerp, localQuat, mulQuat, norm, quatToTurn, relax, rotate, smooth, turn, turnToQuat } from "./math.js";
import { answer } from "./mind.js";
import { solve } from "./rig.js";

const DOWN = { way: 0.4, act: 0.3, rest: 0.15 };    // radians that the face of somebody on a chair, or on the way to it, points down
const OVER_SHOULDER = 1.15;  // radians from where the chest looks; no head turns further
const BEHIND = 2;            // what is further round than this is not looked at
const EYES_ASIDE = 0.45;     // how far the eyes turn in the head
const EYES_UP = 0.2;

const t = new Float32Array(8);
const v = new Float32Array(6);
const view = new Float32Array(3);
const way = new Float32Array(6);
const reply = { yaw: 0, pitch: 0 };
const to = { yaw: 0, pitch: 0, eyeYaw: 0, eyePitch: 0 };       // face in the space of the model, eyes against the face

export const makeGaze = () => ({
  down: DOWN.way, on: false, yaw: 0, pitch: 0, share: 0, off: new Float32Array(4), clipYaw: 0, clipPitch: 0, lively: 0, eyes: new Float32Array(2),
});

/** view = way from the head to what the person looks at, in the space of the model; false if it is nothing particular. */
function toView(me, wp, head) {
  const { view: spot, sheet } = me;
  const eyes = wp[head * 3 + 1] + 0.1;
  if (!me.looking && !spot.on) return false;
  if (!me.looking && sheet.share > 0.5) {
    rotate(view, 0, sheet.at, 3, -spot.u, spot.v, spot.h);
    view[0] += sheet.at[0] - wp[head * 3];
    view[1] += sheet.at[1] - eyes;
    view[2] += sheet.at[2] - wp[head * 3 + 2];
    return true;
  }
  let x = me.target[0], y = me.target[1], z = me.target[2];
  if (!me.looking) {
    const { plan } = me;
    const ahead = plan.desk.edge + spot.v;
    x = plan.x + plan.fx * ahead + plan.fz * spot.u;
    y = plan.seat.y + plan.desk.surface + spot.h;
    z = plan.z + plan.fz * ahead - plan.fx * spot.u;
  }
  const model = me.yaw + Math.PI;
  const c = Math.cos(model), s = Math.sin(model);
  const dx = (x - me.x) / me.scale, dz = (z - me.z) / me.scale;
  view[0] = dx * c - dz * s - wp[head * 3];
  view[1] = (y - me.y) / me.scale - eyes;
  view[2] = dx * s + dz * c - wp[head * 3 + 2];
  return true;
}

/** Turns face and eyes to what the person looks at; the pose need not be solved. bow = how far the back leans more than in the clip. */
export function aim(me, pose, bow, dt) {
  const { rig, face } = me.set;
  const { chest, neck, head, spine } = rig.bone;
  solve(rig, pose, 0, 1);
  solve(rig, pose, spine, head + 1);
  const { wq, wp } = pose;
  const { gaze } = me;
  rotate(v, 0, wq, chest * 4, 0, 1, 0);
  rotate(v, 3, wq, head * 4, face[0], face[1], 0);
  const clipYaw = Math.atan2(v[3], v[5]), clipPitch = Math.asin(clamp(v[4], -1, 1));
  direct(me, wp, Math.atan2(v[0], v[2]), clipYaw, me.plan ? atEase(me, clipPitch, bow, dt) : clipPitch, dt);
  // yes, no and the rhythm of speech: the head moves, the eyes stay where they are
  answer(me, reply);
  to.yaw += reply.yaw;
  to.pitch += reply.pitch;
  gaze.eyes[0] += (to.eyeYaw - reply.yaw - gaze.eyes[0]) * ease(28, dt);
  gaze.eyes[1] += (to.eyePitch - reply.pitch - gaze.eyes[1]) * ease(28, dt);
  // about upright axes, not about those of the bones: the neck leans forward and would tilt the head to the side
  axisQuat(t, 0, 0, 1, 0, turn(clipYaw, to.yaw));
  axisQuat(t, 4, Math.cos(to.yaw), 0, -Math.sin(to.yaw), clipPitch - to.pitch);
  mulQuat(t, 0, t, 4, t, 0);
  // whoever looks at somebody holds the head almost straight
  rotate(way, 0, wq, head * 4, 0, 0, 1);
  axisQuat(t, 4, v[3], v[4], v[5], -Math.asin(clamp(way[1], -1, 1)) * 0.75 * gaze.share);
  mulQuat(t, 0, t, 0, t, 4);
  quatToTurn(way, 0, t, 0);
  turnBone(rig, pose, chest, 0.14);
  turnBone(rig, pose, neck, 0.5);
  turnBone(rig, pose, head, 1);
}

/**
 * How far up the face of somebody on a chair points by itself. The neck makes up for a back that leans, and nobody stares
 * at his own feet or hands; only cup, phone and chin have to meet the hand as in the clip.
 */
function atEase({ gaze, stage, work, act }, clipPitch, bow, dt) {
  const asInClip = stage !== "seated" || (act ? act.alone : work === "phone");
  gaze.down += ((asInClip ? DOWN.way : act ? DOWN.act : DOWN.rest) - gaze.down) * ease(4, dt);
  const level = clipPitch + bow * smooth(DOWN.way, DOWN.act, gaze.down);
  return level + Math.max(0, -gaze.down - level) * 0.85;
}

/** to = where face and eyes shall point. `ahead` = yaw of the chest, clipYaw and low = where the face points by itself. */
function direct(me, wp, ahead, clipYaw, low, dt) {
  const { gaze, eyes } = me;
  gaze.clipYaw += turn(gaze.clipYaw, clipYaw) * ease(2, dt);
  gaze.clipPitch += (low - gaze.clipPitch) * ease(2, dt);
  gaze.lively += ((me.act ? 1 : me.gesture ? 0.5 : 0.25) - gaze.lively) * ease(6, dt);
  const quickYaw = turn(gaze.clipYaw, clipYaw) * gaze.lively, quickPitch = (low - gaze.clipPitch) * gaze.lively;
  to.yaw = clipYaw + turn(clipYaw, gaze.yaw - me.yaw + quickYaw) * gaze.share;
  to.pitch = lerp(low, gaze.pitch + quickPitch, gaze.share);
  to.eyeYaw = eyes.x;
  to.eyePitch = eyes.y;
  const side = toView(me, wp, me.set.rig.bone.head) ? turn(ahead, Math.atan2(view[0], view[2])) : Math.PI;
  if (Math.abs(side) > (gaze.on ? BEHIND + 0.4 : BEHIND)) {
    gaze.on = false;
    gaze.share *= Math.exp(-dt * 4);
    return;
  }
  if (!gaze.on) {
    // starts from where the face points now
    gaze.on = true;
    gaze.share = 1;
    gaze.yaw = me.yaw + to.yaw - quickYaw;
    gaze.pitch = to.pitch - quickPitch;
    gaze.off.fill(0);
  }
  // the head goes most of the way, the eyes the rest
  const rise = Math.atan2(view[1], norm(view[0], view[2]));
  const yaw = ahead + clamp(side * 0.9, -OVER_SHOULDER, OVER_SHOULDER);
  const pitch = clamp(rise - clamp(rise * 0.5, -EYES_UP, EYES_UP), -0.7, 0.5);
  gaze.yaw = me.yaw + yaw + follow(gaze.off, 0, turn(me.yaw + yaw, gaze.yaw), dt);
  gaze.pitch = pitch + follow(gaze.off, 2, gaze.pitch - pitch, dt);
  to.yaw = gaze.yaw - me.yaw + quickYaw;
  to.pitch = gaze.pitch + quickPitch;
  to.eyeYaw = eyes.x * 0.3 + clamp(turn(to.yaw, ahead + side), -EYES_ASIDE, EYES_ASIDE);
  to.eyePitch = eyes.y * 0.3 + clamp(rise - to.pitch, -EYES_UP - 0.05, EYES_UP + 0.05);
}

/** Moves the distance `off` towards nothing, softly and no faster than a head turns. s[k + 1] = speed. */
function follow(s, k, off, dt) {
  s[k] = off;
  relax(s, k, 7.7, dt);
  s[k + 1] = clamp(s[k + 1], -5, 5);
  return off + clamp(s[k] - off, -5 * dt, 5 * dt);
}

/** Turns a bone by a share of the rotation `way`; the bones below it have been turned before. */
function turnBone(rig, pose, bone, share) {
  const { q, wq } = pose;
  for (let k = 0; k < 3; k += 1) way[3 + k] = way[k] * share;
  turnToQuat(t, 0, way, 3);
  mulQuat(wq, bone * 4, t, 0, wq, bone * 4);
  localQuat(q, bone * 4, wq, rig.parent[bone] * 4, wq, bone * 4);
}
