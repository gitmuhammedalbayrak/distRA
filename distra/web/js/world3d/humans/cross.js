// One leg over the other. The knee of the lower leg comes to the middle, the thigh of the upper one lies down on it, and
// the shin of the upper one hangs beside the other knee.
import { axisQuat, clamp, lerp, mixQuat, mulQuat, norm, smooth } from "./math.js";
import { reach, solve } from "./rig.js";

const LAY = 1.25, TAKE = 0.6;     // seconds for laying a leg over the other one and for taking it down
const THICK = 0.14;               // metres between the bones of two thighs that lie on each other
const PAST = 0.015;               // the upper knee is so far beyond the lower one,
const ASIDE = 0.09, AHEAD = 0.07; // and its shin passes there, seen from the lower knee
const TOES = -0.3;                // radians that a hanging foot points down
export const MIDDLE = { x: 0.05, z: 0.37 };      // ankle of the lower leg, x to its own side

const pole = new Float32Array(3);
const t = new Float32Array(8);

/** side = the leg on top: 0 left, 1 right; share = how far it has got, 0..1. */
export const makeCross = () => ({ side: 1, share: 0 });

/** Follows me.stance.over: the leg that shall lie on the other one, or null. `fresh` = at once. */
export function tickCross({ cross, stance: { over }, stage }, dt, fresh) {
  const wish = stage === "seated" ? over : null;
  if (wish !== null && (fresh || !cross.share)) cross.side = wish;
  const on = wish === cross.side;
  cross.share = fresh ? +on : clamp(cross.share + (on ? dt / LAY : -dt / TAKE), 0, 1);
}

/**
 * Lays the leg `side` over the other one. Both are bent already, with their feet on the floor; foot = place of the ankle
 * in the model, at `o`.
 */
export function crossLeg(rig, pose, { side, share }, foot, o) {
  const { wp, q } = pose;
  const { p } = rig;
  const upper = side ? rig.bone.thighR : rig.bone.thighL, lower = side ? rig.bone.thighL : rig.bone.thighR;
  const h = upper * 3, k = h + 3, n = (lower + 1) * 3;
  const out = side ? 1 : -1;
  const thigh = norm(p[k], p[k + 1], p[k + 2]), shin = norm(p[h + 6], p[h + 7], p[h + 8]);
  // where the knee belongs, and the shin that passes the other knee
  const x = wp[n] + PAST * out, y = wp[n + 1] + THICK;
  const z = wp[h + 2] + Math.sqrt(Math.max(0.01, thigh * thigh - (x - wp[h]) ** 2 - (y - wp[h + 1]) ** 2));
  const dx = wp[n] + ASIDE * out - x, dy = wp[n + 1] - y, dz = wp[n + 2] + AHEAD - z;
  const down = shin / norm(dx, dy, dz);
  // the foot goes up and ahead first, then over to the other side
  const up = smooth(0.1, 0.8, share), over = smooth(0.4, 1, share), arc = Math.sin(Math.PI * up) * 0.05;
  pole[0] = lerp(wp[k], x, over) - wp[h];
  pole[1] = lerp(wp[k + 1], y, up) + arc - wp[h + 1];
  pole[2] = lerp(wp[k + 2], z, up) - wp[h + 2];
  const ankle = (upper + 2) * 4;
  reach(rig, pose, upper, lerp(foot[o], x + dx * down, over), lerp(foot[o + 1], y + dy * down, up) + arc, lerp(foot[o + 2], z + dz * down, up) + arc, pole, 1);
  axisQuat(t, 4, 0, 0, 1, TOES);
  mulQuat(t, 0, rig.q, ankle, t, 4);
  mixQuat(q, ankle, q, ankle, t, 0, up);
  solve(rig, pose, upper + 2, rig.end[upper + 2]);
}
