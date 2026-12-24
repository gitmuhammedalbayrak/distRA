// Builds the pose of a person: the clips that person.js has chosen, one on top of the other, then what no clip
// knows: feet on the floor, hips on the seat, hands on the table, eyes on the one who speaks.
import { axisQuat, clamp, ease, lerp, mixQuat, mulQuat, rotate, smooth } from "./math.js";
import { gaitTime } from "./gait.js";
import { gripRod, holdSheet, makeSheet } from "./grip.js";
import { inReach, liftHand, makeHands, placeHands, swapped, tickHands } from "./hands.js";
import { moveFace } from "./face.js";
import { aim, makeGaze } from "./gaze.js";
import { tickCross } from "./cross.js";
import { layHands, readLap } from "./lap.js";
import { aimFeet, makeLegs, plantFeet, readFeet } from "./legs.js";
import { makePose, orient, rise, solve, twist } from "./rig.js";
import { sample } from "./clips.js";
import { CLOSE, USUAL } from "./seat.js";
import { fadeOut, makeFade, soften, splice, startFade } from "./soften.js";

const t = new Float32Array(8);
const MOST_BENT = 0.26;       // radians that a back leans forward at a table
const HAND_OVER = 5;          // per second: a gesture gives an arm back within this part of a second,
const LINGER = [0.08, 0.3];   // seconds that the arm hangs before that starts and gets fast: some only swing down and up
let layer = null;             // scratch poses, shared by all people
let other = null;
let third = null;

const scratch = (rig) => {
  if (!layer || layer.wq.length !== rig.count * 4) {
    layer = makePose(rig);
    other = makePose(rig);
    third = makePose(rig);
  }
};

/** Blends the bones of the body of `b` into `a`. */
function blend(rig, a, b, share) {
  if (share <= 0.002) return;
  for (let i = 0; i < rig.body; i += 1) mixQuat(a.q, i * 4, a.q, i * 4, b.q, i * 4, share);
  for (let k = 0; k < 3; k += 1) a.p[k] = lerp(a.p[k], b.p[k], share);
}

/** The two clips of a gait, mixed for the present speed. */
function sampleStride(me, gait, out) {
  const { rig } = me.set;
  sample(gait.a.clip, gaitTime(gait.a, me.phase), out, 0, rig.body);
  if (gait.mix <= 0.01) return;
  sample(gait.b.clip, gaitTime(gait.b, me.phase), other, 0, rig.body);
  blend(rig, out, other, gait.mix);
}

/** Walking and running at the present phase into `out`. */
function sampleGait(me, out) {
  const run = smooth(0, 1, me.run);
  if (run < 1) sampleStride(me, me.walk, out);
  if (run === 0) return;
  sampleStride(me, me.jog, run < 1 ? third : out);
  if (run < 1) blend(me.set.rig, out, third, run);
}

/**
 * The upper body of a second clip. Gestures start with hanging arms, therefore an arm takes over only as far as its
 * hand rises: a resting hand stays on the knee or on the table while the other one waves.
 */
function overlay(me, pose, dt) {
  const { set, over } = me;
  const { rig, masks } = set;
  const { spine, handL, handR } = rig.bone;
  sample(over.clip, over.time, layer, 0, rig.body);
  const seated = me.stage === "seated";
  if (seated && !over.clip.seated) mulQuat(layer.q, spine * 4, set.spineFix, 0, layer.q, spine * 4);
  solve(rig, layer, 0, 1);
  solve(rig, layer, spine, rig.body);
  shares[1] = seated ? 0.75 : 0.5;
  shares[2] = 0.85;
  // with a phone in the right hand people put the left one on the hip, but not on a chair
  const rests = seated && over.clip === set.clips.get("phone");
  shares[3] = freeHand(me, 0, rests ? set.hanging[0] : rise(layer, handL), dt);
  shares[4] = freeHand(me, 1, rise(layer, handR), dt);
  for (let i = 0; i < rig.body; i += 1) {
    const share = shares[masks[i]];
    if (share > 0.002) mixQuat(pose.q, i * 4, pose.q, i * 4, layer.q, i * 4, share);
  }
}
const shares = new Float32Array(5);

/** How far a hand belongs to the second clip. It does not snap back when the arm drops; at a cut the softener helps. */
function freeHand({ set, cut, soft, handsFree, armsDown }, side, high, dt) {
  const now = handsFree[side], wish = smooth(0.03, 0.13, high - set.hanging[side]);
  armsDown[side] = wish < now ? armsDown[side] + dt : 0;
  const back = smooth(LINGER[0], LINGER[1], armsDown[side]);
  if (cut || !soft.seen) handsFree[side] = wish;
  else handsFree[side] += clamp(wish - now, -HAND_OVER * back * dt, HAND_OVER * dt);
  return handsFree[side];
}

/** Legs that walk to the side while chest and face look ahead. */
function turnLegs(me, pose) {
  if (Math.abs(me.legs) < 0.01) return;
  const { spine, spine1, chest } = me.set.rig.bone;
  axisQuat(t, 4, 0, 1, 0, me.legs * me.size);
  mulQuat(pose.q, 0, t, 4, pose.q, 0);
  rotate(pose.p, 0, t, 4, pose.p[0], pose.p[1], pose.p[2]);
  const back = (-me.legs * me.size) / 3;
  twist(pose, spine, 1, 0, 0, back);
  twist(pose, spine1, 1, 0, 0, back);
  twist(pose, chest, 1, 0, 0, back);
}

/**
 * The back in front of a table: whoever has the hands on it leans forward a little, further if the table or the keys on
 * it are not close, and nobody bends down as far as the clips for sitting down do. Returns how far it leans more, in radians.
 */
function leanAtTable(me, pose) {
  const { rig, upright } = me.set;
  const { spine, chest, neck } = rig.bone;
  solve(rig, pose, 0, 1);
  solve(rig, pose, spine, neck + 1);
  const { wp } = pose;
  const bend = Math.atan2(wp[neck * 3 + 2] - wp[spine * 3 + 2], wp[neck * 3 + 1] - wp[spine * 3 + 1]);
  const { edge, keys } = me.plan.desk;
  const behind = keys ? Math.max(0, keys.v - USUAL.keys.v) : 0;
  const want = bend + (upright + (Math.max(0, edge - CLOSE) + behind) * 3) * me.hands.at;
  const more = want - bend - Math.max(0, want - MOST_BENT - behind * 0.9) * 0.85;
  twist(pose, spine, 0, 0, 1, more * 0.6);
  twist(pose, chest, 0, 0, 1, more * 0.4);
  return more;
}

/** Arms that swing up in a jump. */
function throwArms(me, pose) {
  const { rig } = me.set;
  for (let side = 0; side < 2; side += 1) {
    const arm = side ? rig.bone.armR : rig.bone.armL;
    axisQuat(t, 0, 1, 0, 0, -0.75 * me.air);
    axisQuat(t, 4, 0, 0, 1, (side ? -0.4 : 0.4) * me.air);
    mulQuat(t, 0, t, 4, t, 0);
    mulQuat(t, 0, t, 0, pose.wq, arm * 4);
    twist(pose, arm + 1, 0, 0, 1, -0.6 * me.air);
    orient(rig, pose, arm, t, 0);
  }
}

/** What a person needs besides person.js to be seen. */
export function makeFigure(me, set) {
  const { rig } = set;
  Object.assign(me, makeLegs(rig), {
    table: null, fade: makeFade(rig, rig.bone.spine),
    pose: makePose(rig), handsFree: new Float32Array(2), armsDown: new Float32Array(2), hands: makeHands(), leant: 0,
    gaze: makeGaze(), eyes: { x: 0, y: 0 }, view: { on: false, u: 0, v: 0, h: 0 }, sheet: makeSheet(),
    lid: 0, voice: 0, smile: 0, faceTime: 0, mime: { clip: null, time: 0, share: 0 },
  });
}

/** The pose of this moment; dt = time since the last one, near = the face and the steps under the feet can be seen. */
export function posePerson(me, dt, near) {
  const { set, pose, fade } = me;
  const { rig } = set;
  const fresh = !me.soft.seen;
  const table = inReach(me.plan) ? me.plan.table : null;
  const other = swapped(me.table, table, dt);       // hands, back and head go softly to where they are at the new one
  me.table = table;
  if (fresh) fade.left = 0;
  else if (other) startFade(fade, pose);
  scratch(rig);
  sample(me.main.clip, me.main.time, pose, 0, rig.body);
  if (me.size > 0.01) {
    sampleGait(me, layer);
    blend(rig, pose, layer, smooth(0, 1, me.size));
  }
  if (me.over.clip) overlay(me, pose, dt);
  else me.handsFree[0] = me.handsFree[1] = 0;
  tickHands(me, dt, fresh || other);
  tickCross(me, dt, fresh);
  turnLegs(me, pose);
  aimFeet(me, pose);
  if (me.cut) {
    splice(me.soft, pose, me.cut);
    me.cut = 0;
  }
  soften(me.soft, pose, dt);
  readFeet(me, pose);
  readLap(me, pose);
  const raise = me.plan ? me.plan.raise * me.low : 0;
  pose.p[1] += raise + me.dip[0] - 0.03 * me.air;
  const lean = (clamp(me.lean * 0.012, -0.07, 0.09) + Math.max(0, me.climb) * 0.14) * smooth(0.05, 0.5, me.size);
  if (Math.abs(lean) > 0.002) {
    axisQuat(t, 4, 1, 0, 0, lean);
    mulQuat(pose.q, 0, t, 4, pose.q, 0);
  }
  const bow = inReach(me.plan) ? leanAtTable(me, pose) : 0;
  me.leant += ((me.stage === "seated" ? me.stance.lean : 0) * (1 - me.hands.at) - me.leant) * ease(2.5, dt);
  twist(pose, rig.bone.spine, 0, 0, 1, me.leant);
  if (me.rod) twist(pose, rig.bone.chest, 1, 0, 0, -0.3 * me.rod);      // the left hand is in front
  aim(me, pose, bow + me.leant, dt);
  if (near) moveFace(me, pose, dt);
  solve(rig, pose, 0, near ? rig.count : rig.body);
  if (me.air > 0.01) throwArms(me, pose);
  plantFeet(me, pose, dt, near);
  layHands(me, pose, dt, fresh || other);
  placeHands(me, pose);
  gripRod(me, pose, dt);
  holdSheet(me, pose, dt);
  if (fade.left <= 0) return;
  const old = fadeOut(fade, pose, dt);
  solve(rig, pose, fade.from, near ? rig.count : rig.body);
  if (!me.plan?.desk) return;
  // on their way the hands go over the edge of the table
  liftHand(me, pose, rig.bone.armL, smooth(1, 0.5, old));
  liftHand(me, pose, rig.bone.armR, smooth(1, 0.5, old));
}
