// The legs of a person. The clips say where the feet are, feet.js keeps them at their places in the world. From that
// follows how far the hips have to give way, and how the legs bend.
import { axisQuat, clamp, copyQuat, ease, lerp, mulQuat, norm, relax, rotate, smooth, wrap } from "./math.js";
import { crossLeg, makeCross, MIDDLE } from "./cross.js";
import { aimFoot, findFloor, lands, leaveBehind, moveFoot, planSteps } from "./feet.js";
import { carriesFor } from "./gait.js";
import { orient, reach, solve, twist } from "./rig.js";

const PATIENCE = { down: 3, up: 3, seated: 2 };
const GIVE = 28;              // how quickly the hips give way, per second
const RISE = 9;               // and come up again
const FLIGHT = 0.63;          // seconds that a usual jump takes
const FALL = 12;              // per second: within this part of a second a foot comes down that stands in the next clip
const BELOW = [0.16, 0.23];   // metres that a foot carries on a steep way while it is far below the body

const t = new Float32Array(8);
const v = new Float32Array(6);          // heel and ball of one foot from its ankle, in the model
const pole = new Float32Array(3);
const footPos = new Float32Array(6);    // both ankles in the model
const footTurn = new Float32Array(8);
const aims = new Float32Array(6);       // where the ankles will be when a change of movement is over
const at = { x: 0, z: 0, heelX: 0, heelZ: 0, ballX: 0, ballZ: 0, share: 0, soft: 0, fastest: 0 };   // one foot in the world: moveFoot

/** What legs keep in mind; for me. */
export function makeLegs({ p, bone }) {
  const long = (b) => norm(p[b * 3], p[b * 3 + 1], p[b * 3 + 2]);
  return {
    sink: [0, 0], lag: [0, 0], climbs: 0, cross: makeCross(), legLong: (long(bone.calfL) + long(bone.footL)) * 0.997,
    spots: [0, 0, 0, 0], firm: [1, 1],
  };
}

function readAnkles({ set: { rig } }, pose, out) {
  const { footL, footR } = rig.bone;
  solve(rig, pose, 0, footR + 2);
  for (let k = 0; k < 3; k += 1) {
    out[k] = pose.wp[footL * 3 + k];
    out[3 + k] = pose.wp[footR * 3 + k];
  }
}

/** Where the feet are going, for `readFeet`: call it before a change of movement is softened. */
export const aimFeet = (me, pose) => readAnkles(me, pose, aims);

/**
 * Where the clip puts the feet, before hips and spine are corrected. When the hips of somebody who walks swing round, the
 * feet do not follow them on that curve.
 */
export function readFeet(me, pose) {
  const { rig } = me.set;
  const { footL, footR } = rig.bone;
  readAnkles(me, pose, footPos);
  const walks = smooth(0.2, 0.6, me.size);
  for (let k = 0; k < 6; k += 1) if (k % 3 !== 1) footPos[k] = lerp(footPos[k], aims[k], walks);
  copyQuat(footTurn, 0, pose.wq, footL * 4);
  copyQuat(footTurn, 4, pose.wq, footR * 4);
  const { stance, cross } = me;
  const seated = me.stage === "seated";
  for (let side = 0; side < 2; side += 1) {
    // the foot that stays on the floor under a crossed leg makes room first
    const middle = seated && side !== cross.side ? smooth(0.15, 0.45, cross.share) : 0;
    const out = side ? -1 : 1, k = side * 3;
    footPos[k] = lerp(footPos[k], out * MIDDLE.x, middle);
    footPos[k + 2] = lerp(footPos[k + 2], MIDDLE.z, middle);
    const own = seated ? 1 - middle : 0;
    moveSpot(me, side, out * stance.apart * own, (side ? stance.right : stance.left) * own);
  }
}

/** Moves the spot of a foot by (x, z) compared to the clip. The foot itself still is where it was, and goes there on its own. */
function moveSpot(me, side, x, z) {
  const { scale, spots } = me;
  const k = side * 2;
  const dx = (x - spots[k]) * scale, dz = (z - spots[k + 1]) * scale;
  footPos[side * 3] += x;
  footPos[side * 3 + 2] += z;
  if (!dx && !dz) return;
  spots[k] = x;
  spots[k + 1] = z;
  const c = Math.cos(me.yaw + Math.PI), s = Math.sin(me.yaw + Math.PI);
  leaveBehind(me.feet.both[side], dx * c + dz * s, dz * c - dx * s);
}

// --- when a foot carries ----------------------------------------------------------------------------------------------

/**
 * Share of the step that a foot carries before (k = 0) or after (1) the body is above it. On a steep way legs are too
 * short for a foot that is far below: behind somebody who climbs, in front of somebody who goes down.
 */
function carrying(me, side, k) {
  const run = me.jog.a ? smooth(0, 1, me.run) : 0;
  const walk = carriesFor(me.walk, side, k);
  const share = run ? lerp(walk, carriesFor(me.jog, side, k), run) : walk;
  const below = smooth(0.2, 0.5, k ? me.climb : -me.climb);
  return below ? Math.min(share, lerp(share, BELOW[k] / me.long, below)) : share;
}

/** How much of its way through the air a foot has behind it, 0..1, or -1 while it carries. */
function swinging(me, side) {
  const { step } = me.feet.both[side];
  if (step >= 0) return step;
  if (me.size < 0.05) return -1;
  const since = wrap(me.phase - side / 2, 1), from = carrying(me, side, 1), until = 1 - carrying(me, side, 0);
  if (since <= from || since >= until) return -1;
  const share = (since - from) / (until - from);
  return me.back ? 1 - share : share;
}

/** How firmly a foot stands in a clip that is not a gait. Only the clips for sitting down and getting up take steps. */
function standing(me, side) {
  const { clip, time } = me.main;
  if (!clip.path || !clip.feet) return 1;
  let hold = 0;
  for (const [from, to] of clip.feet[side ? "R" : "L"]) {
    const since = from <= 0 ? 1 : smooth(from - 0.1, from, time);
    const until = to >= clip.duration - 0.02 ? 1 : smooth(to + 0.1, to, time);
    hold = Math.max(hold, Math.min(since, until));
  }
  return hold;
}

/** How firmly a foot is held at its place in the world, 0..1. When the clip changes it may still be in the air. */
function holding(me, side, swing, dt) {
  const { firm } = me;
  firm[side] += clamp(standing(me, side) - firm[side], -FALL * dt, FALL * dt);
  if (me.air > 0.2) return 0;
  const walks = swing < 0 || me.feet.both[side].step >= 0 ? 1 : Math.max(smooth(0.12, 0, swing), smooth(0.92, 1, swing));
  return lerp(firm[side], walks, smooth(0.05, 0.3, me.size));
}

// --- where it is ------------------------------------------------------------------------------------------------------

/** On stairs nobody comes down on the heel: upwards the foot lies flat, downwards the toes are first. */
function pointToes(me, side, swing, steep, dt) {
  const f = me.feet.both[side];
  const wanted = steep * (me.climb < 0 ? 0.65 : 0.3) * smooth(0.3, 0.9, swing);
  f.point += (wanted - f.point) * ease(14, dt);
  if (f.point < 0.005) return;
  axisQuat(t, 0, 1, 0, 0, f.point);
  mulQuat(footTurn, side * 4, t, 0, footTurn, side * 4);
}

/** Ankle, heel and ball in the world, as the clip has them: `at`. c, s = direction of the model. */
function locate(me, side, c, s) {
  const { scale } = me;
  const sole = me.set.soles[side];
  const x = footPos[side * 3] * scale, z = footPos[side * 3 + 2] * scale;
  at.x = me.x + x * c + z * s;
  at.z = me.z - x * s + z * c;
  rotate(v, 0, footTurn, side * 4, sole[0], sole[1], sole[2]);
  rotate(v, 3, footTurn, side * 4, sole[3], sole[4], sole[5]);
  at.heelX = (v[0] * c + v[2] * s) * scale; at.heelZ = (-v[0] * s + v[2] * c) * scale;
  at.ballX = (v[3] * c + v[5] * s) * scale; at.ballZ = (-v[3] * s + v[5] * c) * scale;
  at.share = smooth(-0.02, 0.02, v[1] - v[4]);
  at.soft = 0.035 * me.long;
  at.fastest = 5 + 2 * me.speed;
}

/**
 * Chooses where a foot comes down that is in the air, has just landed or could take a step. Returns the height of the
 * floor there.
 */
function chooseLanding(me, ground, side, swing, c, s) {
  const { scale } = me;
  const f = me.feet.both[side], sole = me.set.soles[side];
  const goalZ = f.goalZ - f.aim;      // where the foot belongs if there were no steps
  f.aim = 0;
  const down = lands(me.feet, side, swing);
  if (!ground || (swing < 0 && me.size >= 0.05 && !down)) return 0;
  // the middle of the sole once it lies flat, with the heel where it is now
  let x = at.x + at.heelX + (sole[6] * c + sole[7] * s) * scale, z = at.z + at.heelZ + (sole[7] * c - sole[6] * s) * scale;
  if (f.step >= 0 || me.size < 0.05) return aimFoot(f, ground, x + f.goalX, me.y, z + goalZ);
  // it comes down where the body will be when it passes over this foot: at phase 0 over the left one. Just before that
  // the clip itself knows better.
  const wait = (wrap((me.back ? -1 : 1) * (side / 2 - me.phase), 1) * me.long) / Math.max(me.speed, 0.1);
  const far = down ? 0 : smooth(1, 0.4, swing);
  const px = footPos[side * 3] * scale;
  x += (me.x + me.vx * wait + px * c - at.x) * far;
  z += (me.z + me.vz * wait - px * s - at.z) * far;
  return aimFoot(f, ground, x, me.y, z);
}

/** Metres that the last step of somebody who stops is higher: a foot that has just left the floor has a long way left. */
const lastStep = ({ speed, scale, size }, swing) => 0.16 * size * (1 - size) * smooth(0.5, 0.15, speed / scale) * smooth(0.95, 0.4, swing);

/** Puts the ankle where feet.js wants the foot, back in the space of the model, with the sole on the floor. */
function setFoot(me, side, hold, swing, tuck, c, s) {
  const { scale } = me;
  const f = me.feet.both[side];
  const k = side * 3;
  const x = at.x + f.x - me.x, z = at.z + f.z - me.z;
  const low = Math.min(v[1], v[4]) + footPos[k + 1];
  // a foot that swings keeps clear of the floor, also with the small steps of a slow walk
  const clear = (1 - hold) * (me.size > 0.05 ? me.size * (0.055 - 0.035 * me.size) + lastStep(me, swing) : 0.03);
  const up = f.lift / scale - low * (low > 0 ? hold : 1) + clear + me.air * (0.02 + tuck * (side ? 0.09 : 0.2));
  f.high = Math.max(0, low + up) * scale;                  // of the sole above the floor
  footPos[k] = (x * c - z * s) / scale;
  footPos[k + 1] += up + (f.floor - me.y) / scale;
  footPos[k + 2] = (x * s + z * c) / scale;
  axisQuat(t, 0, 0, 1, 0, f.turn);
  if (Math.abs(f.tilt) > 0.005) {
    axisQuat(t, 4, 1, 0, 0, -f.tilt);
    mulQuat(t, 0, t, 4, t, 0);
  }
  if (me.air > 0.01) {
    axisQuat(t, 4, 1, 0, 0, 0.55 * me.air);                // toes down
    mulQuat(t, 0, t, 0, t, 4);
  }
  mulQuat(footTurn, side * 4, t, 0, footTurn, side * 4);
}

// --- what the hips do -------------------------------------------------------------------------------------------------

function lower({ pose, set }, by) {
  if (Math.abs(by) > 0.0005) for (let i = 0; i < set.rig.count; i += 1) pose.wp[i * 3 + 1] -= by;
}

/** A body has weight: where a slope or stairs begin or end, the hips follow with a delay. */
function heave(me, dt) {
  if (dt <= 0) return;
  const { lag, feet } = me;
  const climbs = feet.both[0].fresh ? 0 : (me.y - feet.y) / dt;
  if (me.stage === "stand" && me.mode !== "jump" && me.air < 0.05) lag[1] += climbs - me.climbs;
  me.climbs = climbs;
  relax(lag, 0, 10, dt);
  lower(me, lag[0]);
}

/** By how much a leg is too short for a foot that is so far from the hip. */
const missing = ({ legLong }, x, y, z) => y - Math.sqrt(Math.max(0.01, legLong * legLong - x * x - z * z));

/**
 * How far the hips have to come down so that a leg reaches its foot. They need a moment for that, so what counts is
 * also where the body will be then, and a foot that is about to land.
 */
function shortage(me, pose, side, hold, steep, c, s) {
  const { thighL, thighR } = me.set.rig.bone;
  const hip = (side ? thighR : thighL) * 3, k = side * 3;
  const x = footPos[k] - pose.wp[hip], y = pose.wp[hip + 1] - footPos[k + 1], z = footPos[k + 2] - pose.wp[hip + 2];
  const soon = (hold * steep * 2) / GIVE / me.scale;
  const later = missing(me, x - (me.vx * c - me.vz * s) * soon, y + me.climb * me.speed * soon, z - (me.vx * s + me.vz * c) * soon);
  const counts = Math.max(hold, steep * smooth(0.35, 0.8, me.feet.both[side].way));
  return Math.max(missing(me, x, y, z), later) * lerp(0.4, 1, counts);
}

/** Brings the hips down by `sink` (up if below 0), quickly, and up again slowly. */
function giveWay(me, sink, dt) {
  me.sink[0] -= sink;
  relax(me.sink, 0, me.sink[0] > 0 ? RISE : GIVE, dt);
  me.sink[0] += sink;
  lower(me, me.sink[0]);
}

function bendLeg(me, pose, side) {
  const { rig } = me.set;
  const thigh = side ? rig.bone.thighR : rig.bone.thighL;
  // the knee follows the foot half of the way
  axisQuat(t, 0, 0, 1, 0, me.feet.both[side].turn / 2);
  rotate(pole, 0, pose.wq, thigh * 4, 0, 1, 0);
  rotate(pole, 0, t, 0, pole[0], pole[1], pole[2]);
  // the knee under a crossed leg stands upright above its foot
  if (me.cross.share && side !== me.cross.side) pole[0] *= 1 - smooth(0, 0.6, me.cross.share);
  reach(rig, pose, thigh, footPos[side * 3], footPos[side * 3 + 1], footPos[side * 3 + 2], pole, 1);
  orient(rig, pose, thigh + 2, footTurn, side * 4);
}

/** Puts the feet on their places in the world and bends the legs after them. Of people far away nobody sees the steps. */
export function plantFeet(me, pose, dt, near) {
  const { feet } = me;
  const { toeL, toeR } = me.set.rig.bone;
  const model = me.yaw + Math.PI;
  const c = Math.cos(model), s = Math.sin(model);
  const ground = near && me.air < 0.05 ? me.ground : null;
  const steep = smooth(0.1, 0.4, Math.abs(me.climb));
  // in the air the legs are drawn up and stretched again before they land
  const tuck = Math.sin(Math.PI * clamp(me.fall / FLIGHT, 0, 1));
  feet.x = me.x;
  feet.z = me.z;
  feet.yaw = me.yaw;
  heave(me, dt);
  planSteps(feet, dt, me.size > 0.25 || me.air > 0.3, PATIENCE[me.stage] || 1);
  let sink = -1;
  for (let side = 0; side < 2; side += 1) {
    const f = feet.both[side];
    const { fresh } = f;
    const swing = swinging(me, side), hold = holding(me, side, swing, fresh ? Infinity : dt);
    pointToes(me, side, swing, steep, dt);
    // the toes of a foot that stands on its ball stay flat
    if (f.point > 0.005) twist(pose, side ? toeR : toeL, 0, 0, 1, f.point * hold);
    locate(me, side, c, s);
    const next = chooseLanding(me, ground, side, swing, c, s);
    moveFoot(feet, side, at, hold, swing, me.yaw, dt);
    findFloor(feet, side, ground, me.y, next, fresh ? Infinity : dt);
    setFoot(me, side, hold, swing, tuck, c, s);
    if (me.stage !== "seated") sink = Math.max(sink, shortage(me, pose, side, hold, steep, c, s));
  }
  feet.y = me.y;
  // whoever stands on stairs stands up straight on the step of the lower foot
  const step = me.stage === "stand" ? Math.min(feet.both[0].floor, feet.both[1].floor) - me.y : 0;
  const up = Math.max(0, step) * smooth(0.3, 0, me.size);
  // on the flat whoever walks round a corner lifts the foot behind earlier instead of going down on one knee
  const deep = lerp(0.12, 0.05, smooth(0.2, 0.6, me.size) * (1 - Math.max(steep, me.stairs)));
  giveWay(me, clamp(sink, -up, deep + Math.abs(me.climb) * 0.2), dt);
  bendLeg(me, pose, 0);
  bendLeg(me, pose, 1);
  if (!me.cross.share) return;
  const { side } = me.cross;
  crossLeg(me.set.rig, pose, me.cross, footPos, side * 3);
  feet.both[side].high = Math.max(feet.both[side].high, pose.wp[(side ? toeR : toeL) * 3 + 1] * me.scale);
}
