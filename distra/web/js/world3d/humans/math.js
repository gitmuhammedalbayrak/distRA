// Small vector and quaternion helpers for the animation of people. Poses are flat arrays, so every
// function takes an array and an offset; `out` may be one of the inputs.

export const TAU = Math.PI * 2;
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
/** Length of a vector. Math.hypot would ask for memory in every call. */
export const norm = (x, y, z = 0) => Math.sqrt(x * x + y * y + z * z);
/** Share of the remaining way that is covered in dt when `rate` parts per second are covered. */
export const ease = (rate, dt) => 1 - Math.exp(-rate * dt);
/** Critically damped spring, exact for steps of any length: s[k] = distance from rest, s[k + 1] = its speed. */
export function relax(s, k, rate, dt) {
  const pull = s[k + 1] + s[k] * rate;
  const fade = Math.exp(-rate * dt);
  s[k] = (s[k] + pull * dt) * fade;
  s[k + 1] = (s[k + 1] - pull * rate * dt) * fade;
}
export const wrap = (v, size) => v - Math.floor(v / size) * size;
/** Shortest turn from one angle to another, -PI..PI. */
export const turn = (from, to) => wrap(to - from + Math.PI, TAU) - Math.PI;

/** Stable number for a text (FNV-1a): people get their looks and habits from their name. */
export function hash(text) {
  let h = 2166136261;
  for (const c of String(text)) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return h >>> 0;
}

/** Repeatable random numbers 0..1. */
export function dice(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function setQuat(out, o, x, y, z, w) {
  out[o] = x; out[o + 1] = y; out[o + 2] = z; out[o + 3] = w;
}

export function copyQuat(out, o, a, i) {
  out[o] = a[i]; out[o + 1] = a[i + 1]; out[o + 2] = a[i + 2]; out[o + 3] = a[i + 3];
}

/** out = a * b (first b, then a). */
export function mulQuat(out, o, a, i, b, j) {
  const ax = a[i], ay = a[i + 1], az = a[i + 2], aw = a[i + 3];
  const bx = b[j], by = b[j + 1], bz = b[j + 2], bw = b[j + 3];
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

/** out = inverse(a) * b: turns a rotation in space into one relative to the parent a. */
export function localQuat(out, o, a, i, b, j) {
  const ax = -a[i], ay = -a[i + 1], az = -a[i + 2], aw = a[i + 3];
  const bx = b[j], by = b[j + 1], bz = b[j + 2], bw = b[j + 3];
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

export function axisQuat(out, o, x, y, z, angle) {
  const s = Math.sin(angle / 2);
  out[o] = x * s; out[o + 1] = y * s; out[o + 2] = z * s; out[o + 3] = Math.cos(angle / 2);
}

/** Blend on the short way; good enough for the small steps between keys and poses. */
export function mixQuat(out, o, a, i, b, j, t) {
  const dot = a[i] * b[j] + a[i + 1] * b[j + 1] + a[i + 2] * b[j + 2] + a[i + 3] * b[j + 3];
  const u = dot < 0 ? -t : t;
  const k = 1 - t;
  const x = a[i] * k + b[j] * u, y = a[i + 1] * k + b[j + 1] * u;
  const z = a[i + 2] * k + b[j + 2] * u, w = a[i + 3] * k + b[j + 3] * u;
  const n = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
  out[o] = x * n; out[o + 1] = y * n; out[o + 2] = z * n; out[o + 3] = w * n;
}

/** Rotation that takes the direction a to the direction b (both of length 1). */
export function betweenQuat(out, o, ax, ay, az, bx, by, bz) {
  const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx;
  const w = 1 + ax * bx + ay * by + az * bz;
  const n = Math.sqrt(x * x + y * y + z * z + w * w);
  if (n < 1e-6) return setQuat(out, o, 0, 1, 0, 0);
  return setQuat(out, o, x / n, y / n, z / n, w / n);
}

/** Rotation of a thing whose y axis points to u and whose z axis points to n (at right angles, length 1). */
export function axesQuat(out, o, ux, uy, uz, nx, ny, nz) {
  const xx = uy * nz - uz * ny, xy = uz * nx - ux * nz, xz = ux * ny - uy * nx;
  if (xx + uy + nz > 0) {
    const s = 2 * Math.sqrt(1 + xx + uy + nz);
    setQuat(out, o, (uz - ny) / s, (nx - xz) / s, (xy - ux) / s, 0.25 * s);
  } else if (xx > uy && xx > nz) {
    const s = 2 * Math.sqrt(1 + xx - uy - nz);
    setQuat(out, o, 0.25 * s, (ux + xy) / s, (nx + xz) / s, (uz - ny) / s);
  } else if (uy > nz) {
    const s = 2 * Math.sqrt(1 + uy - xx - nz);
    setQuat(out, o, (ux + xy) / s, 0.25 * s, (ny + uz) / s, (nx - xz) / s);
  } else {
    const s = 2 * Math.sqrt(1 + nz - xx - uy);
    setQuat(out, o, (nx + xz) / s, (ny + uz) / s, 0.25 * s, (xy - ux) / s);
  }
}

/** out = v turned by q. */
export function rotate(out, o, q, i, x, y, z) {
  const qx = q[i], qy = q[i + 1], qz = q[i + 2], qw = q[i + 3];
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  out[o] = x + qw * tx + qy * tz - qz * ty;
  out[o + 1] = y + qw * ty + qz * tx - qx * tz;
  out[o + 2] = z + qw * tz + qx * ty - qy * tx;
}

const back = new Float32Array(4);
/** out = v turned back by q. */
export function rotateBack(out, o, q, i, x, y, z) {
  setQuat(back, 0, -q[i], -q[i + 1], -q[i + 2], q[i + 3]);
  rotate(out, o, back, 0, x, y, z);
}

/** Rotation as axis times angle (the short way). */
export function quatToTurn(out, o, q, i) {
  const s = q[i + 3] < 0 ? -1 : 1;
  const x = q[i] * s, y = q[i + 1] * s, z = q[i + 2] * s;
  const len = Math.sqrt(x * x + y * y + z * z);
  const k = len < 1e-7 ? 2 : 2 * Math.atan2(len, q[i + 3] * s) / len;
  out[o] = x * k; out[o + 1] = y * k; out[o + 2] = z * k;
}

export function turnToQuat(out, o, v, i) {
  const angle = Math.sqrt(v[i] * v[i] + v[i + 1] * v[i + 1] + v[i + 2] * v[i + 2]);
  const k = angle < 1e-7 ? 0.5 : Math.sin(angle / 2) / angle;
  out[o] = v[i] * k; out[o + 1] = v[i + 1] * k; out[o + 2] = v[i + 2] * k; out[o + 3] = Math.cos(angle / 2);
}
