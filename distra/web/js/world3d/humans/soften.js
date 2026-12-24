// Smooth changes between movements. When a person switches to another clip, the difference between the
// pose that was just seen and the new one is put on top of the new one and fades out, starting with the
// speed the limbs had. No second clip has to be sampled, and a change in the middle of a change is as smooth.
import { clamp, mulQuat, quatToTurn, smooth, turnToQuat } from "./math.js";

const LN2 = 0.6931;
const FASTEST = 9;     // radians per second
const FADE = 0.4;      // seconds
const t = new Float32Array(12);

export function makeSoftener(rig) {
  const n = rig.body;
  return {
    n, left: 0, half: 0.1, seen: 0, dt: 1 / 60,
    gap: new Float32Array(n * 3 + 3), speed: new Float32Array(n * 3 + 3),
    last: new Float32Array(n * 4), older: new Float32Array(n * 4),
    hips: new Float32Array(3), hipsOlder: new Float32Array(3),
  };
}

/** Call before `soften` when the pose now comes from another source; `half` = seconds in which half of the gap closes. */
export function splice(soft, pose, half = 0.09) {
  if (!soft.seen) return;
  const { gap, speed, last, older } = soft;
  for (let i = 0; i < soft.n; i += 1) {
    const q = i * 4, v = i * 3;
    difference(gap, v, last, pose.q, q);
    if (soft.seen > 1) {
      difference(speed, v, last, older, q);
      for (let k = v; k < v + 3; k += 1) speed[k] = clamp(speed[k] / soft.dt, -FASTEST, FASTEST);
    } else speed[v] = speed[v + 1] = speed[v + 2] = 0;
  }
  const h = soft.n * 3;
  for (let k = 0; k < 3; k += 1) {
    gap[h + k] = soft.hips[k] - pose.p[k];
    speed[h + k] = soft.seen > 1 ? clamp((soft.hips[k] - soft.hipsOlder[k]) / soft.dt, -2, 2) : 0;
  }
  soft.half = half;
  soft.left = half * 9;
}

/** out = turn from b[q] to a[q] in the frame of the parent. */
function difference(out, o, a, b, q) {
  t[0] = -b[q]; t[1] = -b[q + 1]; t[2] = -b[q + 2]; t[3] = b[q + 3];
  mulQuat(t, 0, a, q, t, 0);
  quatToTurn(out, o, t, 0);
}

/** Adds what is left of the gap (a critically damped spring brings it to zero) and remembers the result. */
export function soften(soft, pose, dt) {
  const { gap, speed, last, older, n } = soft;
  const { q, p } = pose;
  if (soft.left > 0) {
    soft.left -= dt;
    const y = (2 * LN2) / soft.half;
    const e = Math.exp(-y * dt);
    for (let k = 0; k < n * 3 + 3; k += 1) {
      const j = speed[k] + gap[k] * y;
      gap[k] = e * (gap[k] + j * dt);
      speed[k] = e * (speed[k] - j * y * dt);
    }
    for (let i = 0; i < n; i += 1) {
      turnToQuat(t, 0, gap, i * 3);
      mulQuat(q, i * 4, t, 0, q, i * 4);
    }
    for (let k = 0; k < 3; k += 1) p[k] += gap[n * 3 + k];
  }
  older.set(last);
  last.set(pose.body);
  for (let k = 0; k < 3; k += 1) { soft.hipsOlder[k] = soft.hips[k]; soft.hips[k] = p[k]; }
  soft.dt = Math.max(dt, 1e-3);
  soft.seen = Math.min(2, soft.seen + 1);
}

/** The next pose stands for itself: nothing was shown before it. */
export function harden(soft) {
  soft.seen = 0;
  soft.left = 0;
}

/**
 * The same for what is worked out after the clips, like hands on a table: the finished pose that was just seen fades out
 * on top of the new one, for the bones from `from` on.
 */
export const makeFade = ({ body }, from) => ({ from, to: body, left: 0, was: new Float32Array(body * 4), gap: new Float32Array(body * 3) });

/** Call when the next pose will jump, while `pose` still is the one that is seen. */
export function startFade(fade, pose) {
  fade.left = FADE;
  fade.was.set(pose.body);
}

/** Adds what is left of the old pose to the finished new one, and returns its share. The bones must be solved again afterwards. */
export function fadeOut(fade, { q }, dt) {
  const { from, to, was, gap } = fade;
  const share = smooth(0, FADE, fade.left - dt);
  for (let i = from; i < to; i += 1) {
    if (fade.left === FADE) difference(gap, i * 3, was, q, i * 4);
    for (let k = 0; k < 3; k += 1) t[8 + k] = gap[i * 3 + k] * share;
    turnToQuat(t, 0, t, 8);
    mulQuat(q, i * 4, t, 0, q, i * 4);
  }
  fade.left -= dt;
  return share;
}
