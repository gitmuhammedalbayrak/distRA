// Arm movements that Rocketbox does not have, as paths for lib/arms.mjs. moves.mjs lays them over recorded clips.
// Each function gets the length of the clip in seconds and returns guide(t).

/** The table for which `typing` is made: its height and the distance from the hips to its edge, in metres. */
export const DESK = { height: 0.75, edge: 0.36 };

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const ease = (from, to, t) => { const f = clamp01((t - from) / (to - from)); return f * f * (3 - 2 * f); };
/** 0 before `from`, 1 between `on` and `off`, 0 after `to`. */
const hold = (t, from, on, off, to) => ease(from, on, t) * (1 - ease(off, to, t));
const same = (weight) => [weight, weight, weight, weight];

/** Always the same numbers, so that every build gives the same file. */
function randomNumbers(seed) {
  let a = seed;
  return () => {
    a = (a * 1664525 + 1013904223) >>> 0;
    return a / 2 ** 32;
  };
}

/** Slow wandering of `size` that repeats after `length` seconds. */
const drift = (t, length, size, turns, shift) => size * (Math.sin((2 * Math.PI * turns * t) / length + shift)
  + 0.6 * Math.sin((2 * Math.PI * (2 * turns + 1) * t) / length + 2.3 * shift)) / 1.6;

/** Key strokes: bursts with short breaks. [{t, side, finger, x, z}]: x, z is how far the hand goes to that key. */
function strokes(length) {
  const random = randomNumbers(7);
  const out = [];
  let t = 0.35;
  let side = 0;
  while (t < length - 0.5) {
    for (let n = 6 + Math.floor(random() * 13); n > 0 && t < length - 0.35; n -= 1) {
      side = random() < 0.75 ? 1 - side : side;
      const space = random() < 0.16;
      out.push({
        t, side: "LR"[side], finger: space ? 0 : 1 + Math.floor(random() ** 1.4 * 4),
        x: (random() - 0.5) * 0.02, z: space ? 0 : (random() - 0.45) * 0.03,
      });
      t += 0.1 + random() * 0.1;
    }
    t += 0.35 + random() * 0.8;
  }
  return out;
}

/** Ten fingers on a keyboard, eyes on the screen. lean: degrees by which the trunk bends toward the desk. */
export function typing(length, lean = 0) {
  const score = strokes(length);
  const REST = [[0, 12, 12], [24, 34, 20], [27, 37, 22], [27, 36, 22], [24, 32, 20]];
  const arm = (side, t) => {
    const s = side === "L" ? 1 : -1;
    const mine = score.filter(k => k.side === side && Math.abs(k.t - t) < 0.2);
    const near = (k) => Math.cos(clamp01(Math.abs(k.t - t) / 0.2) * (Math.PI / 2)) ** 2;
    const sum = (axis) => mine.reduce((v, k) => v + k[axis] * near(k), 0);
    const press = (finger) => mine.filter(k => k.finger === finger).reduce((v, k) => {
      const d = t - k.t;
      return v + (d < 0 ? -9 * hold(d, -0.14, -0.08, -0.06, -0.01) : 0) + 15 * hold(d, -0.045, 0, 0.02, 0.09);
    }, 0);
    return {
      at: [
        s * 0.092 + sum("x") + drift(t, length, 0.004, 2, s),
        DESK.height + 0.078 + drift(t, length, 0.002, 3, 2 * s),
        DESK.edge - 0.026 + sum("z") + drift(t, length, 0.004, 1, s + 1),
      ],
      fingers: [-s * 0.16, -0.08, 1], palm: [-s * 0.16, -1, -0.08], elbow: [s * 0.45, -1, -0.5],
      curl: REST.map((joints, finger) => joints.map((v, k) => v + press(finger) * [1, 0.4, 0.2][k])), weight: same(1),
    };
  };
  // Now and then a look at the keys.
  const down = (t) => hold(t, length * 0.42, length * 0.45, length * 0.52, length * 0.56);
  const bent = [0, 0, lean / 3];
  return (t) => ({
    L: arm("L", t), R: arm("R", t),
    turn: {
      Bip01_Spine: bent, Bip01_Spine1: bent, Bip01_Spine2: bent,
      Bip01_Neck: [0, 0, 6 * down(t) - lean * 0.3], Bip01_Head: [0, 0, 14 * down(t) - lean * 0.4],
    },
  });
}

/** A sheet of paper in both hands, read line by line. */
export function reading(length) {
  const arm = (side, t) => {
    const s = side === "L" ? 1 : -1;
    return {
      at: [s * 0.118, 1.085 + drift(t, length, 0.004, 1, 0), 0.268 + drift(t, length, 0.004, 1, 1)],
      fingers: [-s * 0.28, 0.42, 0.86], palm: [-s * 0.75, 0.55, 0.1], elbow: [s * 0.5, -1, -0.35],
      curl: [[4, 16, 10], [34, 44, 26], [38, 48, 28], [40, 50, 28], [40, 50, 28]], weight: same(1),
    };
  };
  // Degrees: the head follows six lines from left to right, sinks with them and goes back to the first.
  const along = (t) => { const f = (t / length) * 6 % 1; return f < 0.85 ? -4 + 8 * (f / 0.85) : 4 - 8 * ((f - 0.85) / 0.15); };
  const down = (t) => { const f = t / length; return 15 + 5 * (f > 0.98 ? 1 - (f - 0.98) / 0.02 : f); };
  return (t) => ({
    L: arm("L", t), R: arm("R", t),
    turn: { Bip01_Neck: [0, 0, 9], Bip01_Head: [-along(t), 0, down(t)] },
  });
}

/** Hand on the heart and a slight bow. */
export function heart() {
  return (t) => {
    const share = (delay) => hold(t, 0.1 + delay, 0.75 + delay, 1.75 + delay * 0.5, 2.6);
    const bow = hold(t, 0.35, 1, 1.45, 2.3);
    return {
      R: {
        at: [-0.045, 1.285 - 0.02 * bow, 0.175 + 0.05 * bow], fingers: [0.93, 0.36, -0.05], palm: [0.1, 0.05, -1], elbow: [-1, -0.75, -0.1],
        curl: [[8, 12, 8], [10, 14, 8], [12, 15, 8], [13, 16, 8], [14, 16, 8]], weight: [0, 0.03, 0.06, 0.08].map(share),
      },
      turn: { Bip01_Spine1: [0, 0, 5 * bow], Bip01_Spine2: [0, 0, 5 * bow], Bip01_Neck: [0, 0, 5 * bow], Bip01_Head: [0, 0, 7 * bow] },
    };
  };
}

/** The right arm points straight ahead. */
export function pointing() {
  return (t) => {
    const share = (delay) => hold(t, 0.05 + delay, 0.6 + delay, 1.75, 2.5 + delay * 0.4);
    const on = share(0.05);
    return {
      R: {
        at: [-0.13, 1.4, 0.47], fingers: [0.1, 0.04, 1], palm: [0.55, -0.8, 0], elbow: [-0.6, -1, 0],
        curl: [[18, 28, 34], [2, 5, 4], [62, 78, 42], [68, 82, 44], [70, 82, 44]], weight: [0, 0.03, 0.06, 0.02].map(share),
      },
      turn: { Bip01_Spine2: [7 * on, 0, 0], Bip01_Head: [-5 * on, 0, 0] },
    };
  };
}
