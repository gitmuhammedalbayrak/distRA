// Hands in the lap. The clips lay them on the thighs of one body on one chair. On a sofa or a stool the thighs slope
// the other way, a back that leans takes the arms along, and every look wears something else: here the hands of whoever
// sits follow the thighs and lie on the clothes.
import { axisQuat, clamp, ease, lerp, localQuat, mixQuat, mulQuat, norm, rotate, rotateBack, smooth } from "./math.js";
import { sample } from "./clips.js";
import { bendFingers, handTurn, liftOver, moveHand, raiseHand, tipOf } from "./hands.js";
import { makePose, orient, reach, skinBones, solve } from "./rig.js";

const WRIST = 0.03;           // height of the wrist above what a hand lies on,
const TIP = 0.006;            // and of the finger tips
const HAND = 0.17;            // from the wrist to the finger tips
const DEEP = 0.1;             // clothes further above a hand than this belong to chest and belly
const STRETCH = 0.965;        // of the length of an arm; no elbow is straight in the lap
/**
 * Hands folded in the lap, the left one below: wrist to its own side and ahead of the hips, how far the fingers point
 * inwards and down, bends as in hands.js.
 */
const FOLDED = [
  { x: 0.095, z: 0.18, inward: 1.05, down: 0.05, bend: [0.12, 0.16, 0.1, 0.05] },
  { x: 0.085, z: 0.165, inward: 0.95, down: 0.1, bend: [0.16, 0.24, 0.16, 0.05] },
];
const ON_TOP = 0.027;         // the right wrist is higher than the left one by this
const FLAT = 0.015;           // metres that a thigh loses in height when it lies on the other one
/** Points at which such a hand touches what is below it, each: along the fingers, out of the palm, to the little finger. */
const TOUCH = [0, 0.03, 0, 0.05, 0.022, 0, 0.08, 0.028, 0.04, 0.165, 0.036, -0.02, 0.138, 0.05, 0.043];

const v = new Float32Array(9);
const t = new Float32Array(8);
const shares = new Float32Array(2);
const places = new Float32Array(6);     // wrists in the frames of the thighs: x to the knee, y to the front
const turns = new Float32Array(8);

/** Where the clothes on a body are in the frame of a thigh; sleeves do not count, their places are NaN. */
function drape({ position, skinIndex, skinWeight }, bones, matrices, rig, { wp, wq }, thigh) {
  const { clavicleL } = rig.bone;
  const out = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i += 1) {
    const px = position.getX(i), py = position.getY(i), pz = position.getZ(i);
    let x = -wp[thigh * 3], y = -wp[thigh * 3 + 1], z = -wp[thigh * 3 + 2];
    for (let k = 0; k < 4; k += 1) {
      const share = skinWeight.getComponent(i, k), joint = skinIndex.getComponent(i, k);
      const m = joint * 16;
      if (share > 0.4 && bones[joint] >= clavicleL && bones[joint] < rig.body) x = NaN;
      x += share * (matrices[m] * px + matrices[m + 4] * py + matrices[m + 8] * pz + matrices[m + 12]);
      y += share * (matrices[m + 1] * px + matrices[m + 5] * py + matrices[m + 9] * pz + matrices[m + 13]);
      z += share * (matrices[m + 2] * px + matrices[m + 6] * py + matrices[m + 10] * pz + matrices[m + 14]);
    }
    rotateBack(out, i * 3, wq, thigh * 4, x, y, z);
  }
  return out;
}

/** Height of the topmost triangle below `limit` at the place x, z. */
function topAt(points, index, x, z, limit) {
  let top = -Infinity;
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i) * 3, b = index.getX(i + 1) * 3, c = index.getX(i + 2) * 3;
    const ax = points[a] - x, az = points[a + 2] - z;
    const bx = points[b] - x, bz = points[b + 2] - z;
    const cx = points[c] - x, cz = points[c + 2] - z;
    const u = bx * cz - bz * cx, w = cx * az - cz * ax, s = ax * bz - az * bx;
    if ((u < 0 || w < 0 || s < 0) && (u > 0 || w > 0 || s > 0)) continue;
    const y = (points[a + 1] * u + points[b + 1] * w + points[c + 1] * s) / (u + w + s);
    if (y > top && y < limit) top = y;
  }
  return top;
}

/**
 * How the clothes of a look lie under the hands of somebody who sits, for the left and for the right hand: how high above
 * the bone of the thigh the wrist has to be (metres at scale 1), and how steeply the hand may point down so that no finger
 * is in the clothes: not below the sine `limit - height of the wrist / HAND`. At the end: how thick the thighs are above
 * the bone, where folded hands lie, and 1 for a skirt, which spans from one leg to the other. {body, bones, inverse} as in
 * look.js.
 */
export function studyLap({ rig, seated: [clip] }, body, bones, inverse) {
  const lap = new Float32Array(6);
  if (!clip) return lap;
  const { handL, handR, thighL, thighR } = rig.bone;
  const pose = makePose(rig);
  const { wp, wq } = pose;
  sample(clip, 0, pose, 0, rig.body);
  solve(rig, pose);
  const matrices = new Float32Array(bones.length * 16);
  skinBones(pose, bones, inverse, bones.length, matrices);
  for (let side = 0; side < 2; side += 1) {
    const thigh = side ? thighR : thighL, hand = side ? handR : handL;
    const points = drape(body.attributes, bones, matrices, rig, pose, thigh);
    const onThigh = ([x, y, z], deep = DEEP) => {
      rotateBack(v, 0, wq, thigh * 4, x - wp[thigh * 3], y - wp[thigh * 3 + 1], z - wp[thigh * 3 + 2]);
      return { x: v[0], y: v[1], z: v[2], top: topAt(points, body.index, v[0], v[2], v[1] + deep) };
    };
    const wrist = onThigh(wp.subarray(hand * 3, hand * 3 + 3));
    const high = Math.max(0, wrist.top + WRIST);
    rotate(v, 0, wq, hand * 4, 1, 0, 0);
    rotateBack(v, 0, wq, thigh * 4, v[0], v[1], v[2]);
    const [dx, dy, dz] = v, flat = Math.hypot(dx, dz);      // where the hand points
    let least = -1;
    for (let finger = hand + 4; finger < hand + 16; finger += 3) {
      const tip = onThigh(tipOf(pose, finger));
      const ahead = ((tip.x - wrist.x) * dx + (tip.z - wrist.z) * dz) / flat, up = tip.y - wrist.y;
      const bent = Math.atan2(dy, flat) - Math.atan2(up, ahead);        // the hand points higher than the finger by this
      least = Math.max(least, Math.sin(bent + Math.asin(clamp((tip.top + TIP - high) / Math.hypot(ahead, up), -1, 1))));
    }
    lap[side * 2] = high;
    lap[side * 2 + 1] = least + high / HAND;
    for (const x of [0.19, 0.23]) lap[4] = Math.max(lap[4], topAt(points, body.index, x, 0, wrist.y + DEEP));
    const between = [0.3, 0.4, 0.5, 0.6, 0.7].map(share => onThigh([0, 1, 2].map(k => (
      lerp(alongBone(wp, thighL * 3 + k), alongBone(wp, thighR * 3 + k), share))), 2 * DEEP).top);
    if (!between.every(top => top > 0.05)) continue;
    lap[4] = Math.max(lap[4], ...between);
    lap[5] = 1;
  }
  return lap;
}

/** Coordinate of a point two thirds down a thigh; at = the same coordinate of the hip. */
const alongBone = (wp, at) => lerp(wp[at], wp[at + 3], 0.67);

const inLap = (me) => smooth(0.5, 1, me.low) * (1 - me.hands.at);

/** Remembers how the clips lay the hands on the thighs, before back and legs are bent. The legs must be solved. */
export function readLap(me, pose) {
  const { rig } = me.set;
  const { spine, clavicleR, handL, handR, thighL, thighR } = rig.bone;
  const { wp, wq } = pose;
  const lap = inLap(me);
  if (!lap) return;
  solve(rig, pose, spine, handL + 1);
  solve(rig, pose, clavicleR, handR + 1);
  for (let side = 0; side < 2; side += 1) {
    const hand = side ? handR : handL, thigh = side ? thighR : thighL;
    const h = hand * 3, b = thigh * 3, p = side * 3;
    rotateBack(places, p, wq, thigh * 4, wp[h] - wp[b], wp[h + 1] - wp[b + 1], wp[h + 2] - wp[b + 2]);
    localQuat(turns, side * 4, wq, thigh * 4, wq, hand * 4);
    // a hand that makes a gesture is not in the lap, neither is one beside the leg or in front of the knee
    const x = places[p], y = places[p + 1], z = Math.abs(places[p + 2]);
    shares[side] = lap * smooth(0.24, 0.15, y) * smooth(0.2, 0.12, z) * smooth(0.52, 0.44, x);
  }
}

/** Lays the hands back on the thighs, now that everything else is where it belongs; dt, fresh as in tickHands. */
export function layHands(me, pose, dt, fresh) {
  const { set: { rig }, lap, hands, cross } = me;
  const seated = inLap(me);
  if (!seated) {
    hands.lift.fill(0);
    hands.lap = 0;
    return;
  }
  const { thighL, thighR } = rig.bone;
  for (let side = 0; side < 2; side += 1) {
    const thigh = side ? thighR : thighL;
    const arm = side ? rig.bone.armR : rig.bone.armL;
    // gestures take place above the lap, not beside the seat, and above the leg that is on top
    const highest = cross.share < 0.5 ? thigh : cross.side ? thighR : thighL;
    const lift = seated * smooth(0, 0.3, me.handsFree[side]) * liftOver(overLap(pose, arm + 2, highest, lap[side * 2]));
    hands.lift[side] += (lift - hands.lift[side]) * (fresh ? 1 : ease(8, dt));
    raiseHand(rig, pose, arm, hands.lift[side]);
    if (shares[side] > 0.003) layHand(rig, pose, side, thigh, arm, lap);
  }
  const fold = me.stance.fold || cross.share > 0.2 ? 1 : 0;
  hands.lap += clamp(fold - hands.lap, fresh ? -1 : -1.4 * dt, fresh ? 1 : 1.4 * dt);
  if (hands.lap > 0) foldHands(me, pose, seated);
}

/** Lays one hand on the other in the middle of the lap: on both thighs, or on the one that is on top. */
function foldHands({ set, lap, hands, cross }, pose, seated) {
  const { rig } = set;
  const { thighL, thighR, armL, armR } = rig.bone;
  const { wp } = pose;
  const share = seated * smooth(0, 1, hands.lap);
  const x = (wp[thighL * 3] + wp[thighR * 3]) / 2, z = (wp[thighL * 3 + 2] + wp[thighR * 3 + 2]) / 2;
  // the hands are as steep as the thighs
  const upper = cross.side ? thighR : thighL, other = cross.side ? thighL : thighR;
  const crossed = smooth(0.2, 0.8, cross.share);
  const steep = Math.atan(lerp(perMetre(wp, other, 1), perMetre(wp, upper, 1), lerp(0.5, 1, crossed)));
  const arc = Math.sin(Math.PI * hands.lap) * 0.04;
  let below = 0;
  for (let side = 0; side < 2; side += 1) {
    const place = FOLDED[side], rest = smooth(0, 1, hands.rest[side]);
    handTurn(t, 0, side, place.inward, place.down, 0);
    axisQuat(t, 4, 1, 0, 0, -steep);
    mulQuat(t, 0, t, 4, t, 0);
    const wx = x + (side ? -place.x : place.x), wz = z + place.z;
    const lies = restHeight(wp, thighL, thighR, lap, side, wx, wz) - FLAT * crossed;
    // the hand on top comes down when the other one is away
    const high = side ? lerp(lies, Math.max(lies, below + ON_TOP), smooth(0, 1, hands.rest[0])) : lies;
    if (!side) below = lies;
    if (share * rest < 0.003) continue;
    bendFingers(set, pose, side, share * rest, place.bend, null);
    moveHand(rig, pose, side ? armR : armL, t, wx, high + arc, wz, share * rest);
  }
}

/** Slope of a thigh: how far it goes up (k = 1) or to the left (0) per metre ahead. */
const perMetre = (wp, thigh, k) => (wp[thigh * 3 + 3 + k] - wp[thigh * 3 + k]) / (wp[thigh * 3 + 5] - wp[thigh * 3 + 2]);

/** How high the wrist of a folded hand, turned as t[0..3], has to be at (x, z) so that it just lies on the thighs. */
function restHeight(wp, thighL, thighR, lap, side, x, z) {
  const thick = lap[4], skirt = lap[5];
  let high = Math.max(wp[thighL * 3 + 1], wp[thighR * 3 + 1]);
  for (let i = 0; i < TOUCH.length; i += 3) {
    rotate(v, 0, t, 0, TOUCH[i], TOUCH[i + 1], side ? -TOUCH[i + 2] : TOUCH[i + 2]);
    const ahead = z + v[2], left = x + v[0];
    for (let k = 0; k < 2; k += 1) {
      const thigh = k ? thighR : thighL;
      const far = ahead - wp[thigh * 3 + 2], up = perMetre(wp, thigh, 1);
      const off = left - wp[thigh * 3] - far * perMetre(wp, thigh, 0);
      // thighs are round, a skirt is flat between them
      const beside = skirt && (k ? off > 0 : off < 0) ? 0 : off;
      if (Math.abs(beside) >= thick) continue;
      high = Math.max(high, wp[thigh * 3 + 1] + far * up + Math.sqrt((thick * thick - beside * beside) * (1 + up * up)) - v[1]);
    }
  }
  return high;
}

/** How high a wrist is above one that rests on the thigh. */
function overLap({ wp, wq }, hand, thigh, high) {
  rotate(v, 0, wq, thigh * 4, 0.2, high, 0);
  return wp[hand * 3 + 1] - wp[thigh * 3 + 1] - v[1];
}

/** Brings a hand back to the place on the thigh that readLap has remembered. */
function layHand(rig, pose, side, thigh, arm, lap) {
  const { wp, wq } = pose;
  const a = arm * 3, b = thigh * 3, h = a + 6, p = side * 3;
  const high = lap[side * 2], share = shares[side];
  const y = Math.max(places[p + 1], high), z = places[p + 2];
  // the higher the seat, the further away are the knees: an arm that does not reach so far lies nearer to the hips
  rotateBack(v, 0, wq, thigh * 4, wp[a] - wp[b], wp[a + 1] - wp[b + 1], wp[a + 2] - wp[b + 2]);
  const long = (norm(rig.p[a + 3], rig.p[a + 4], rig.p[a + 5]) + norm(rig.p[h], rig.p[h + 1], rig.p[h + 2])) * STRETCH;
  const x = Math.min(places[p], v[0] + Math.sqrt(Math.max(0, long * long - (y - v[1]) ** 2 - (z - v[2]) ** 2)));
  rotate(v, 0, wq, thigh * 4, x, y, z);
  mulQuat(t, 0, wq, thigh * 4, turns, side * 4);
  tilt(wq, thigh, clamp(lap[side * 2 + 1] - y / HAND, -0.999, 0.9), smooth(0.02, 0, y - high));
  mixQuat(t, 0, wq, (arm + 2) * 4, t, 0, share);
  reach(rig, pose, arm, lerp(wp[h], wp[b] + v[0], share), lerp(wp[h + 1], wp[b + 1] + v[1], share), lerp(wp[h + 2], wp[b + 2] + v[2], share));
  orient(rig, pose, arm + 2, t, 0);
}

/**
 * Turns the hand t[0..3] about its width: fingers that would point into the clothes, steeper than the sine `least`, come
 * up, and as far as the hand `rests` they also come down on them.
 */
function tilt(wq, thigh, least, rests) {
  rotate(v, 3, t, 0, 1, 0, 0);
  rotate(v, 6, wq, thigh * 4, 0, 1, 0);
  const now = clamp(v[3] * v[6] + v[4] * v[7] + v[5] * v[8], -0.999, 0.999);
  const share = now < least ? 1 : rests * smooth(0.4, 0.2, now - least);
  const x = v[4] * v[8] - v[5] * v[7], y = v[5] * v[6] - v[3] * v[8], z = v[3] * v[7] - v[4] * v[6];
  const size = norm(x, y, z) || 1;
  axisQuat(t, 4, x / size, y / size, z / size, (Math.asin(least) - Math.asin(now)) * share);
  mulQuat(t, 0, t, 4, t, 0);
}
