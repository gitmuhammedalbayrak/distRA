// The skeleton of a person as flat arrays: rest pose, forward kinematics and bending limbs to a target.
// All positions are in the space of the model: metres at scale 1, feet at y = 0, looking along +z.
import { betweenQuat, axisQuat, clamp, copyQuat, localQuat, mulQuat, norm, rotate } from "./math.js";

const HEAD = "Bip01_Head";
const NAMES = {
  hips: "Bip01", pelvis: "Bip01_Pelvis", spine: "Bip01_Spine", spine1: "Bip01_Spine1", chest: "Bip01_Spine2",
  neck: "Bip01_Neck", head: HEAD, jaw: "Bip01_MJaw", eyeL: "Bip01_LEye", eyeR: "Bip01_REye",
  lidTopL: "Bip01_LEyeBlinkTop", lidTopR: "Bip01_REyeBlinkTop", lidLowL: "Bip01_LEyeBlinkBottom", lidLowR: "Bip01_REyeBlinkBottom",
  thighL: "Bip01_L_Thigh", calfL: "Bip01_L_Calf", footL: "Bip01_L_Foot", toeL: "Bip01_L_Toe0",
  thighR: "Bip01_R_Thigh", calfR: "Bip01_R_Calf", footR: "Bip01_R_Foot", toeR: "Bip01_R_Toe0",
  clavicleL: "Bip01_L_Clavicle", armL: "Bip01_L_UpperArm", forearmL: "Bip01_L_Forearm", handL: "Bip01_L_Hand",
  clavicleR: "Bip01_R_Clavicle", armR: "Bip01_R_UpperArm", forearmR: "Bip01_R_Forearm", handR: "Bip01_R_Hand",
};

/**
 * nodes: [{name, parent (name or null), q: [x, y, z, w], p: [x, y, z]}], parents before children.
 * The bones of the face go to the end, so that far people can leave them out; the bones below a shoulder,
 * a thigh or the head stay neighbours.
 */
export function makeRig(nodes) {
  const face = new Set();
  for (const n of nodes) if (n.parent === HEAD || face.has(n.parent)) face.add(n.name);
  const order = [...nodes.filter(n => !face.has(n.name)), ...nodes.filter(n => face.has(n.name))];
  const at = new Map(order.map((n, i) => [n.name, i]));
  const rig = {
    count: order.length, body: order.length - face.size, at, names: order.map(n => n.name),
    parent: Int16Array.from(order, n => (at.has(n.parent) ? at.get(n.parent) : -1)),
    q: Float32Array.from(order.flatMap(n => n.q)), p: Float32Array.from(order.flatMap(n => n.p)),
    bone: Object.fromEntries(Object.entries(NAMES).map(([key, name]) => [key, at.get(name) ?? -1])),
  };
  rig.end = Int16Array.from(order, (_, i) => {
    let last = i + 1;
    while (last < rig.body && rig.parent[last] >= i) last += 1;
    return last;
  });
  return rig;
}

/** Local rotations and positions (q, p) and where the bones then are in the model (wq, wp). */
export function makePose(rig) {
  const q = Float32Array.from(rig.q);
  return {
    q, p: Float32Array.from(rig.p), body: q.subarray(0, rig.body * 4),
    wq: new Float32Array(rig.count * 4), wp: new Float32Array(rig.count * 3),
  };
}

/** Turns a bone about one of its own axes; for spine, neck and head x is a turn to the left, z a nod. */
export function twist(pose, bone, x, y, z, angle) {
  axisQuat(turned, 0, x, y, z, angle);
  mulQuat(pose.q, bone * 4, pose.q, bone * 4, turned, 0);
}
const turned = new Float32Array(4);

/** Works out wq and wp of the bones from..to; their parents must be up to date. */
export function solve(rig, pose, from = 0, to = rig.count) {
  const { q, p, wq, wp } = pose;
  const { parent } = rig;
  for (let i = from; i < to; i += 1) {
    const u = parent[i];
    const a = i * 4, c = i * 3;
    if (u < 0) {
      copyQuat(wq, a, q, a);
      wp[c] = p[c]; wp[c + 1] = p[c + 1]; wp[c + 2] = p[c + 2];
      continue;
    }
    const b = u * 4, d = u * 3;
    mulQuat(wq, a, wq, b, q, a);
    rotate(wp, c, wq, b, p[c], p[c + 1], p[c + 2]);
    wp[c] += wp[d]; wp[c + 1] += wp[d + 1]; wp[c + 2] += wp[d + 2];
  }
}

/** Height of a hand above its shoulder. */
export const rise = (pose, hand) => pose.wp[hand * 3 + 1] - pose.wp[(hand - 2) * 3 + 1];

const t = new Float32Array(16);
/** Angle of a triangle between `side` and `base`, opposite to `other`. */
const corner = (side, other, base) => Math.acos(clamp((side * side + base * base - other * other) / (2 * side * base), -1, 1));

/** Gives a bone an orientation in the model and moves everything below it along. */
export function orient(rig, pose, bone, quat, o = 0) {
  localQuat(pose.q, bone * 4, pose.wq, rig.parent[bone] * 4, quat, o);
  solve(rig, pose, bone, rig.end[bone]);
}

/**
 * Bends a limb (upper, lower, end = thigh, calf, foot or arm, forearm, hand) so that its end reaches the
 * point (x, y, z). Knee or elbow keep pointing where they point now (or get closer to the direction
 * pole), the end keeps its orientation. A point out of reach stretches the limb almost straight.
 */
export function reach(rig, pose, upper, x, y, z, pole = null, poleShare = 0) {
  const lower = upper + 1, end = upper + 2;
  const { wq, wp } = pose;
  const a = upper * 3, b = lower * 3, c = end * 3;
  const ax = wp[a], ay = wp[a + 1], az = wp[a + 2];
  const ux = wp[b] - ax, uy = wp[b + 1] - ay, uz = wp[b + 2] - az;
  const lx = wp[c] - wp[b], ly = wp[c + 1] - wp[b + 1], lz = wp[c + 2] - wp[b + 2];
  const long = norm(ux, uy, uz), short = norm(lx, ly, lz);
  copyQuat(t, 12, wq, end * 4);

  // the line from the root to the end, now and wanted
  let nx = wp[c] - ax, ny = wp[c + 1] - ay, nz = wp[c + 2] - az;
  const now = norm(nx, ny, nz) || 1e-6;
  nx /= now; ny /= now; nz /= now;
  let gx = x - ax, gy = y - ay, gz = z - az;
  const far = norm(gx, gy, gz) || 1e-6;
  gx /= far; gy /= far; gz /= far;
  const want = clamp(far, Math.abs(long - short) + 0.02, (long + short) * 0.999);

  // where the joint points: its offset from the line; a straight limb has none, there the bone's own y axis tells
  rotate(t, 8, wq, upper * 4, 0, 0.03, 0);
  let px = ux + t[8], py = uy + t[9], pz = uz + t[10];
  const along = px * nx + py * ny + pz * nz;
  px -= nx * along; py -= ny * along; pz -= nz * along;
  betweenQuat(t, 0, nx, ny, nz, gx, gy, gz);
  rotate(t, 8, t, 0, px, py, pz);
  px = t[8]; py = t[9]; pz = t[10];
  let size = norm(px, py, pz) || 1e-6;
  px /= size; py /= size; pz /= size;
  if (pole) {
    // turn the whole limb about the line, so that the joint points more to the pole
    const off = pole[0] * gx + pole[1] * gy + pole[2] * gz;
    const qx = pole[0] - gx * off, qy = pole[1] - gy * off, qz = pole[2] - gz * off;
    size = norm(qx, qy, qz);
    if (size > 0.05) {
      const sin = (gy * pz - gz * py) * qx + (gz * px - gx * pz) * qy + (gx * py - gy * px) * qz;
      axisQuat(t, 4, gx, gy, gz, Math.atan2(sin, px * qx + py * qy + pz * qz) * poleShare);
      mulQuat(t, 0, t, 4, t, 0);
      rotate(t, 8, t, 4, px, py, pz);
      px = t[8]; py = t[9]; pz = t[10];
    }
  }

  // angles of both bones against the line, now and wanted; the turn is about line x joint direction
  const axisX = gy * pz - gz * py, axisY = gz * px - gx * pz, axisZ = gx * py - gy * px;
  const near = clamp(now, Math.abs(long - short) + 1e-4, long + short - 1e-6);
  const bendUpper = corner(long, short, want) - corner(long, short, near);
  const bendLower = corner(short, long, near) - corner(short, long, want);
  axisQuat(t, 4, axisX, axisY, axisZ, bendUpper);
  mulQuat(t, 4, t, 4, t, 0);
  mulQuat(t, 4, t, 4, wq, upper * 4);
  axisQuat(t, 8, axisX, axisY, axisZ, bendLower);
  mulQuat(t, 8, t, 8, t, 0);
  mulQuat(t, 8, t, 8, wq, lower * 4);
  localQuat(pose.q, upper * 4, wq, rig.parent[upper] * 4, t, 4);
  localQuat(pose.q, lower * 4, t, 4, t, 8);
  localQuat(pose.q, end * 4, t, 8, t, 12);
  solve(rig, pose, upper, rig.end[upper]);
}

/**
 * Matrices for the graphics card: `out` gets one 4x4 matrix per joint of a mesh. bones = bone of each joint,
 * inverse = matrices that take a vertex from the mesh into the bone at rest.
 */
export function skinBones(pose, bones, inverse, count, out) {
  const { wq, wp } = pose;
  for (let j = 0; j < count; j += 1) {
    const b = bones[j] * 4, p = bones[j] * 3, m = j * 16;
    const x = wq[b], y = wq[b + 1], z = wq[b + 2], w = wq[b + 3];
    const xx = 2 * x * x, yy = 2 * y * y, zz = 2 * z * z, xy = 2 * x * y, xz = 2 * x * z, yz = 2 * y * z;
    const wx = 2 * w * x, wy = 2 * w * y, wz = 2 * w * z;
    const a = 1 - yy - zz, c = xy - wz, d = xz + wy;
    const e = xy + wz, f = 1 - xx - zz, g = yz - wx;
    const h = xz - wy, i = yz + wx, k = 1 - xx - yy;
    for (let col = m; col < m + 16; col += 4) {
      const u = inverse[col], v = inverse[col + 1], n = inverse[col + 2];
      out[col] = a * u + c * v + d * n;
      out[col + 1] = e * u + f * v + g * n;
      out[col + 2] = h * u + i * v + k * n;
    }
    out[m + 3] = out[m + 7] = out[m + 11] = 0;
    out[m + 12] += wp[p];
    out[m + 13] += wp[p + 1];
    out[m + 14] += wp[p + 2];
    out[m + 15] = 1;
  }
}
