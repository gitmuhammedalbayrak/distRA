// Hands at a table. The clips know nothing of tables, so the arms are bent to places on top of it: resting, typing,
// moving the mouse, holding a page down. Places are given from the sitter's hips: u to the left, v from the edge of the
// table to its middle, h above its surface, all in metres; at a computer from the middle of the keys and of the mouse.
import { axisQuat, clamp, copyQuat, ease, lerp, mixQuat, mulQuat, norm, rotate, setQuat, smooth, turn } from "./math.js";
import { orient, reach, solve } from "./rig.js";
import { CLOSE } from "./seat.js";

/**
 * Wrist of the left hand (u, v, h), how far the fingers point inwards and down, how low their tips may come (on the
 * table, on keys) and the bends of the index finger, first joint first; every finger bends a little `more` than the
 * one before.
 */
const REST = { u: 0.17, v: 0.07, h: 0.036, inward: 0.5, down: 0.02, bend: [0.12, 0, 0], more: 0.06, floor: 0.009 };
const PAGE = { ...REST, u: 0.18, v: 0.05, inward: 0.6 };
const UNDER = { ...REST, u: 0.115, v: 0.08, inward: 0.95 };                            // folded: the left hand below,
const ABOVE = { ...REST, u: 0.09, v: 0.05, h: 0.064, inward: 0.85, floor: 0.036 };    // the right one on top of it
const KEYS = { u: 0.09, v: -0.16, h: 0.078, inward: 0.13, down: 0.06, bend: [0.08, 0.48, 0.1], more: 0.04, floor: 0.02 };
const BESIDE = { ...REST, u: 0.29, v: 0.03, inward: 0.2 };
const MOUSE = { u: 0, v: -0.105, h: 0.04, inward: -0.04, down: -0.1, bend: [0.3, 0, 0], more: 0.05, floor: 0.012 };
const REACH = 0.52;            // a table further away than this is out of reach for resting hands
const OVER = 0.035;            // hands stay this far above the table
const AIR = 0.25;              // a gesture that is higher above the table stays as it is
const PRESS = 0.13;            // bend of a finger that hits a key
const HASTE = 2;               // metres per second; hands do not follow a table that is quicker, it is another one

export function makeHands() {
  return {
    at: 0, rest: new Float32Array(2), lift: new Float32Array(2), lap: 0, keys: 0, page: 0, fold: 0, mouse: 0, beside: 0, folded: false, task: "keys", left: 0, tapIn: 0, moveIn: 0, taps: new Float32Array(8),
    drift: new Float32Array(4), goal: new Float32Array(4), slide: new Float32Array(2), slideTo: new Float32Array(2),
  };
}

/** Is there a table that these hands can lie on? */
export const inReach = (plan) => Boolean(plan?.desk) && plan.desk.edge < REACH;

/** Has a table come, gone or been changed for another one? Whoever is carried past it on a chair sees it move on little by little. */
export function swapped(a, b, dt) {
  if (!a || !b) return a !== b;
  const quick = (p, q) => (p && q ? norm(p.u - q.u, p.v - q.v) > HASTE * dt : p !== q);
  return norm(a.edge - b.edge, a.surface - b.surface) > HASTE * dt || quick(a.keys, b.keys) || quick(a.mouse, b.mouse);
}

/** What somebody has in the hands now: phone, cup, page, rod or null. */
export function thingOf(me) {
  if (me.mode === "fish") return me.ownRod ? null : "rod";
  if (me.act) return me.act.thing;
  if (me.work === "phone") return "phone";
  return me.work === "read" && !me.plan?.desk?.keys ? "page" : null;
}

/** What the hands do next: a burst of typing, a pause, the mouse for a while. */
function nextTask(h, rand, desk) {
  const mouse = desk.mouse && h.task === "pause" && rand() < 0.45;
  h.task = mouse ? "mouse" : h.task === "keys" ? "pause" : "keys";
  h.left = { keys: 1.4 + rand() * 4.5, pause: 0.3 + rand() * rand() * 2.4, mouse: 1.4 + rand() * 3 }[h.task];
}

/** Moves on what the hands do; `fresh` = the person was not seen a moment ago, everything is in place at once. */
export function tickHands(me, dt, fresh) {
  const { hands: h, rand, plan } = me;
  const { stage, low } = me;
  const near = inReach(plan);
  const at = !near ? 0 : stage === "seated" ? 1 : stage === "down" ? smooth(0.12, 0.7, low) : stage === "up" ? smooth(0.15, 0.75, low) : 0;
  const seated = near && stage === "seated";
  const keyboard = near && plan.desk.keys !== null;
  const typing = seated && keyboard && me.work === "type";
  const reading = seated && me.work === "read";
  const k = fresh ? 1 : ease(6, dt);
  h.at += clamp(at - h.at, fresh ? -1 : -4 * dt, fresh ? 1 : 4 * dt);
  // from a gesture back to the table: that takes a moment
  for (let side = 0; side < 2; side += 1) h.rest[side] += clamp(1 - me.handsFree[side] - h.rest[side], fresh ? -1 : -5 * dt, fresh ? 1 : 5 * dt);
  // at a computer one hand waits on the keys and the other one on the mouse; elsewhere both lie on the table
  h.keys += ((keyboard ? 1 : 0) - h.keys) * k;
  h.mouse += ((keyboard && plan.desk.mouse && !(typing && h.task !== "mouse") ? 1 : 0) - h.mouse) * (fresh ? 1 : ease(7, dt));
  h.beside += ((keyboard && reading ? 1 : 0) - h.beside) * k;
  h.page += ((reading && !keyboard ? 1 : 0) - h.page) * k;
  for (let i = 0; i < 8; i += 1) h.taps[i] *= Math.exp(-dt * 17);
  if (typing) {
    h.left -= dt;
    if (h.left <= 0) nextTask(h, rand, plan.desk);
  }
  h.moveIn -= dt;
  if (h.moveIn <= 0) {
    // hands at a keyboard are hardly ever still; hands with nothing to do lie somewhere else now and then
    h.moveIn = typing ? 0.25 + rand() * 0.5 : keyboard ? 1.2 + rand() * 4 : 7 + rand() * 18;
    const wide = keyboard || reading ? 1 : 3;
    for (let i = 0; i < 4; i += 1) h.goal[i] = (rand() - 0.5) * (i % 2 ? 0.024 : 0.034) * wide;
    h.folded = rand() < 0.5;
    h.slideTo[0] = (rand() - 0.5) * 0.09;
    h.slideTo[1] = (rand() - 0.5) * 0.06;
  }
  const move = fresh ? 1 : ease(keyboard ? 9 : 3, dt);
  for (let i = 0; i < 4; i += 1) h.drift[i] += (h.goal[i] - h.drift[i]) * move;
  for (let i = 0; i < 2; i += 1) h.slide[i] += (h.slideTo[i] - h.slide[i]) * ease(5, dt);
  h.fold += ((h.folded && !keyboard && !reading && !plan?.desk?.apart ? 1 : 0) - h.fold) * (fresh ? 1 : ease(3, dt));
  if (!keyboard) return;
  h.tapIn -= dt;
  if (h.tapIn > 0) return;
  if (typing && h.task === "keys") {
    h.tapIn = 0.06 + rand() * 0.13;
    // the index fingers have the most to do
    h.taps[(rand() < 0.5 ? 0 : 4) + Math.floor(rand() ** 1.5 * 4)] = 1;
  } else {
    h.tapIn = 0.4 + rand() * 1.1;
    if (h.mouse > 0.9 && (typing || rand() < 0.3)) h.taps[4] = 1;
  }
}

const place = new Float32Array(10);     // u, v, h, inward, down, floor, three bends, more
const bends = place.subarray(6);
const t = new Float32Array(12);
const v = new Float32Array(9);
const pole = new Float32Array(3);

const put = (p, share, u = 0, v = 0) => {
  place[0] = lerp(place[0], p.u + u, share);
  place[1] = lerp(place[1], p.v + v, share);
  place[2] = lerp(place[2], p.h, share);
  place[3] = lerp(place[3], p.inward, share);
  place[4] = lerp(place[4], p.down, share);
  place[5] = lerp(place[5], p.floor, share);
  for (let i = 0; i < 3; i += 1) place[6 + i] = lerp(place[6 + i], p.bend[i], share);
  place[9] = lerp(place[9], p.more, share);
};

/** Bends arms and fingers so that the hands are where they belong on the table. The pose must be solved. */
export function placeHands(me, pose) {
  const { plan, hands: h, scale } = me;
  if (!plan?.desk) return;
  const { rig } = me.set;
  const { seat, desk } = plan;
  // the seat as the body sees it: the hips are not there yet while somebody sits down
  const model = me.yaw + Math.PI;
  const c = Math.cos(model), s = Math.sin(model);
  const dx = plan.x - me.x, dz = plan.z - me.z;
  const sx = dx * c - dz * s, sz = dx * s + dz * c;
  const off = turn(me.yaw, seat.yaw);
  const cos = Math.cos(off), sin = Math.sin(off);
  const top = desk.surface / scale;
  for (let side = 0; side < 2; side += 1) {
    const arm = side ? rig.bone.armR : rig.bone.armL;
    const out = side ? -1 : 1;
    const hand = arm + 2;
    const share = h.at * smooth(0, 1, h.rest[side]);
    if (h.rest[side] < 0.999) raiseHand(rig, pose, arm, liftOver(pose.wp[hand * 3 + 1] - top) * h.at);
    if (share > 0.003) {
      put(REST, 1);
      put(PAGE, h.page);
      put(side ? ABOVE : UNDER, h.fold);
      if (desk.keys) put(KEYS, h.keys, out * desk.keys.u, desk.keys.v);
      if (!side) put(BESIDE, h.beside);
      // hands that only rest stay near the edge of a table that is not close; things on it are where they are
      place[1] -= clamp(desk.edge - CLOSE, 0, 0.07) * 0.7 * (1 - h.keys);
      place[0] += h.drift[side * 2] * (1 - h.fold);
      place[1] += h.drift[side * 2 + 1] * (1 - h.fold);
      if (side && desk.mouse && h.mouse > 0.003) {
        put(MOUSE, h.mouse, -desk.mouse.u, desk.mouse.v);
        place[0] += h.slide[0] * h.mouse;
        place[1] += h.slide[1] * h.mouse;
      }
      if (side) place[2] += (Math.sin(Math.PI * h.mouse) + Math.sin(Math.PI * h.fold)) * 0.03;      // over what is there
      const u = place[0] * out, ahead = desk.edge + place[1];
      const x = (sx + u * cos + ahead * sin) / scale, z = (sz - u * sin + ahead * cos) / scale;
      handTurn(t, 0, side, place[3], place[4], off);
      bendFingers(me.set, pose, side, share, bends, h.taps);
      moveHand(rig, pose, arm, t, x, top + place[2] / scale, z, share);
      liftFingers(rig, pose, hand, top + place[5] / scale, share);
    }
    liftHand(me, pose, arm, 1);
  }
}

/**
 * Orientation of a flat hand, palm down: `inward` = towards the other hand, `down` = fingertips lower than the wrist.
 * Axes of the bone: x along the fingers, y out of the palm, z to the left.
 */
export function handTurn(out, o, side, inward, down, yaw) {
  setQuat(out, o, Math.SQRT1_2, 0, Math.SQRT1_2, 0);
  axisQuat(t, 8, 1, 0, 0, down);
  mulQuat(out, o, t, 8, out, o);
  axisQuat(t, 8, 0, 1, 0, yaw + (side ? inward : -inward));
  mulQuat(out, o, t, 8, out, o);
}

/** Moves the end of an arm part of the way to a point and an orientation; the fingers have been bent before. */
export function moveHand(rig, pose, arm, wish, x, y, z, share) {
  const hand = arm + 2;
  const { wp, wq } = pose;
  const w = hand * 3;
  copyQuat(t, 4, wq, hand * 4);
  mixQuat(t, 4, t, 4, wish, 0, share);
  pole[0] = arm === rig.bone.armR ? -0.5 : 0.5; pole[1] = -0.85; pole[2] = -0.3;
  reach(rig, pose, arm, lerp(wp[w], x, share), lerp(wp[w + 1], y, share), lerp(wp[w + 2], z, share), pole, share * 0.85);
  rollForearm(rig, pose, arm + 1, t, 4, share * 0.6);
  orient(rig, pose, hand, t, 4);
}

/** The forearm takes over a part of the twist between elbow and hand, as the two bones in it do. */
function rollForearm(rig, pose, forearm, quat, o, share) {
  const { wq } = pose;
  const f = forearm * 4;
  rotate(v, 0, wq, f, 1, 0, 0);
  rotate(v, 3, wq, f, 0, 1, 0);
  rotate(v, 6, quat, o, 0, 1, 0);
  const along = v[6] * v[0] + v[7] * v[1] + v[8] * v[2];
  const hx = v[6] - v[0] * along, hy = v[7] - v[1] * along, hz = v[8] - v[2] * along;
  const sin = (v[4] * hz - v[5] * hy) * v[0] + (v[5] * hx - v[3] * hz) * v[1] + (v[3] * hy - v[4] * hx) * v[2];
  const angle = Math.atan2(sin, v[3] * hx + v[4] * hy + v[5] * hz);
  axisQuat(t, 8, v[0], v[1], v[2], clamp(angle, -1.6, 1.6) * share);
  mulQuat(t, 8, t, 8, wq, f);
  orient(rig, pose, forearm, t, 8);
}

/** How far the first joint of every finger is bent in the rest pose, the left hand first. The pose must be solved. */
export function studyFingers(rig, { wq }) {
  const curl = new Float32Array(10);
  for (let side = 0; side < 2; side += 1) {
    const hand = (side ? rig.bone.armR : rig.bone.armL) + 2;
    rotate(v, 0, wq, hand * 4, 1, 0, 0);
    rotate(v, 3, wq, hand * 4, 0, 1, 0);
    for (let finger = 0; finger < 5; finger += 1) {
      rotate(v, 6, wq, (hand + 1 + finger * 3) * 4, 1, 0, 0);
      curl[side * 5 + finger] = Math.atan2(v[6] * v[3] + v[7] * v[4] + v[8] * v[5], v[6] * v[0] + v[7] * v[1] + v[8] * v[2]);
    }
  }
  return curl;
}

/**
 * Bends the fingers, three bones each; the thumb, which comes first, stays as it is. `bend`: three joints of the index
 * finger, and how much more every next finger bends; `taps`: fingers that hit a key. The hand must be moved after it,
 * that works out where the fingers are.
 */
export function bendFingers({ rig, curl }, pose, side, share, bend, taps) {
  const { q } = pose;
  const hand = (side ? rig.bone.armR : rig.bone.armL) + 2;
  for (let finger = 1; finger < 5; finger += 1) {
    const tap = taps ? taps[side * 4 + finger - 1] * PRESS : 0;
    const first = bend[0] + bend[3] * (finger - 1) + tap - curl[side * 5 + finger];
    for (let joint = 0; joint < 3; joint += 1) {
      const bone = (hand + 1 + finger * 3 + joint) * 4;
      axisQuat(t, 8, 0, 0, 1, joint === 0 ? first : bend[joint]);
      mulQuat(t, 8, rig.q, bone, t, 8);
      mixQuat(q, bone, q, bone, t, 8, share);
    }
  }
}

/** Fingers that would reach through a table or its keys are bent back until their tips lie on it. */
function liftFingers(rig, pose, hand, floor, share) {
  for (let finger = hand + 1; finger < hand + 16; finger += 3) {
    const low = floor - tipOf(pose, finger)[1];
    if (low > 0) moveTip(rig, pose, finger, 0, 1, 0, low * share);
  }
}

const TIP = 0.022;             // from the last joint of a finger to its end
const tip = new Float32Array(3);

/** Where the tip of a finger is; the result is valid until the next call. */
export function tipOf({ wp, wq }, finger) {
  rotate(tip, 0, wq, (finger + 2) * 4, TIP, 0, 0);
  for (let k = 0; k < 3; k += 1) tip[k] += wp[(finger + 2) * 3 + k];
  return tip;
}

/** Turns a finger at its first joint so that its tip, asked for just before, goes `far` along the direction n. */
export function moveTip(rig, pose, finger, nx, ny, nz, far) {
  const { wp, wq } = pose;
  let x = tip[0] - wp[finger * 3], y = tip[1] - wp[finger * 3 + 1], z = tip[2] - wp[finger * 3 + 2];
  const along = x * nx + y * ny + z * nz;
  x -= nx * along; y -= ny * along; z -= nz * along;
  const long = norm(x, y, z);
  axisQuat(t, 8, (y * nz - z * ny) / long, (z * nx - x * nz) / long, (x * ny - y * nx) / long, clamp(far / long, -0.8, 0.8));
  mulQuat(t, 8, t, 8, wq, finger * 4);
  orient(rig, pose, finger, t, 8);
}

/** Lifts a hand that makes a gesture; it turns with the forearm. */
export function raiseHand(rig, pose, arm, lift) {
  if (lift < 0.0005) return;
  const { q, wp } = pose;
  const hand = arm + 2;
  copyQuat(t, 4, q, hand * 4);
  reach(rig, pose, arm, wp[hand * 3], wp[hand * 3 + 1] + lift, wp[hand * 3 + 2]);
  copyQuat(q, hand * 4, t, 4);
  solve(rig, pose, hand, rig.end[hand]);
}

/**
 * How far a hand has to be lifted that makes a gesture `high` above a table or a lap. Most gestures take place at the
 * height of the belly; nobody talks under the table, so they are squeezed in above it.
 */
export function liftOver(high) {
  const low = 2 * OVER - AIR;
  if (high > AIR) return 0;
  return OVER - high + (high > low ? (high - low) ** 2 / (2 * (AIR - low)) : 0);
}

/** Whatever a hand does, it does not go through the table top; `share` = how strictly, 0..1. */
export function liftHand(me, pose, arm, share) {
  const { set: { rig }, scale, plan } = me;
  const { wp, wq } = pose;
  const hand = arm + 2;
  const w = hand * 3;
  const top = (plan.desk.surface + OVER) / scale;
  // metres from the edge of the table on, for the body and for what lies beside it and ahead of it
  const c = Math.cos(me.yaw + Math.PI) * scale, s = Math.sin(me.yaw + Math.PI) * scale;
  const from = (me.x - plan.x) * plan.fx + (me.z - plan.z) * plan.fz - plan.desk.edge;
  const perX = c * plan.fx - s * plan.fz, perZ = s * plan.fx + c * plan.fz;
  rotate(v, 0, wq, hand * 4, 0.15, 0, 0);
  let lift = 0;
  for (let k = 0; k < 2; k += 1) {
    const ahead = from + (wp[w] + v[0] * k) * perX + (wp[w + 2] + v[2] * k) * perZ;
    lift = Math.max(lift, (top - wp[w + 1] - v[1] * k) * smooth(-0.07, 0.01, ahead) * smooth(0.9, 0.7, ahead));
  }
  lift *= share;
  if (lift < 0.0005) return;
  copyQuat(t, 4, wq, hand * 4);
  reach(rig, pose, arm, wp[w], wp[w + 1] + lift, wp[w + 2]);
  orient(rig, pose, hand, t, 4);
}
