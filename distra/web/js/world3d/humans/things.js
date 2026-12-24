// What people hold while they use it: a phone, a cup, a sheet of paper, a fishing rod. The clips only know the hands;
// where the thing is follows from them after the pose is worked out.
import { axesQuat, axisQuat, mulQuat, norm, rotate, smooth } from "./math.js";
import { ROD } from "./grip.js";
import { inReach } from "./hands.js";
import { rise } from "./rig.js";

/** Shapes and materials that all people share. */
export function makeThings(core) {
  const shapes = { phone: makePhone(), cup: makeCup(), page: makePage(), rod: makeRod() };
  const [day, room] = ["day", "room"].map((place) => {
    const mat = core.quality.settings.pbr
      ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55 }) : new THREE.MeshLambertMaterial({ vertexColors: true });
    core.useEnvironment(mat, place);
    return mat;
  });
  return {
    shapes, day, room,
    dispose() { Object.values(shapes).forEach(g => g.dispose()); day.dispose(); room.dispose(); },
  };
}

const v = new Float32Array(3);
const t = new Float32Array(4);

/**
 * Writes place (0-2) and rotation (3-6) of a thing in the space of the model to `out` and returns its size: things
 * grow while the hand comes up, as if they were taken out of a pocket.
 */
export function placeThing(me, name, out) {
  const { set, pose, plan } = me;
  const { handR, head } = set.rig.bone;
  const { wp, wq } = pose;
  if (name === "rod") {
    out[0] = -ROD.side / me.scale; out[1] = ROD.up / me.scale; out[2] = ROD.ahead / me.scale;
    axisQuat(out, 3, 1, 0, 0, Math.PI / 2 - ROD.lift);
    return smooth(0, 1, me.rod);
  }
  if (name === "page") {
    if (!inReach(plan)) {
      out.set(me.sheet.at);
      return smooth(0.3, 0.9, me.sheet.share);
    }
    // it lies on the table in front of the hips
    out[0] = 0; out[1] = (plan.desk.surface + 0.002) / me.scale; out[2] = (plan.desk.edge + 0.2) / me.scale;
    axesQuat(out, 3, 0.06, 0, 0.998, 0, 1, 0);
    return me.stage === "seated" ? smooth(0.3, 0.8, me.hands.at) : 0;
  }
  const up = rise(pose, handR) - set.hanging[1];
  const o = handR * 4;
  if (name === "cup") {
    // the fist closes around it, its lid is on the side of the thumb
    hold(out, wp, wq, handR, 0.088, 0.045, 0.004);
    axisQuat(t, 0, 1, 0, 0, Math.PI / 2);
    mulQuat(out, 3, wq, o, t, 0);
    return smooth(0.03, 0.12, up);
  }
  // a phone follows the fingers and shows its face to the reader
  hold(out, wp, wq, handR, 0.085, 0.045, 0.008);
  let nx = wp[head * 3] - out[0], ny = wp[head * 3 + 1] + 0.09 - out[1], nz = wp[head * 3 + 2] + 0.08 - out[2];
  let n = norm(nx, ny, nz);
  nx /= n; ny /= n; nz /= n;
  rotate(v, 0, wq, o, 1, 0, 0);
  const along = v[0] * nx + v[1] * ny + v[2] * nz;
  const ux = v[0] - nx * along, uy = v[1] - ny * along, uz = v[2] - nz * along;
  n = norm(ux, uy, uz);
  axesQuat(out, 3, ux / n, uy / n, uz / n, nx, ny, nz);
  return smooth(0.05, 0.16, up);
}

/** A point in the frame of a hand: x along the fingers, y out of the palm. */
function hold(out, wp, wq, hand, x, y, z) {
  rotate(out, 0, wq, hand * 4, x, y, z);
  for (let k = 0; k < 3; k += 1) out[k] += wp[hand * 3 + k];
}

// ---- shapes: y is up or the long side, z the side that is read; metres -----------------------------------------

/** One geometry from pairs of a geometry and its colour. */
function join(parts) {
  const all = parts.map(([geometry, color]) => {
    const flat = geometry.index ? geometry.toNonIndexed() : geometry;
    const { position, normal } = flat.attributes;
    return { position: position.array, normal: normal.array, color: Float32Array.from(position.array, (_, i) => color[i % 3]) };
  });
  const out = new THREE.BufferGeometry();
  for (const name of ["position", "normal", "color"]) {
    const array = new Float32Array(all.reduce((n, a) => n + a[name].length, 0));
    let at = 0;
    for (const a of all) { array.set(a[name], at); at += a[name].length; }
    out.setAttribute(name, new THREE.BufferAttribute(array, 3));
  }
  return out;
}

function roundRect(w, h, r) {
  const s = new THREE.Shape();
  s.moveTo(-w / 2 + r, -h / 2);
  s.absarc(w / 2 - r, -h / 2 + r, r, -Math.PI / 2, 0);
  s.absarc(w / 2 - r, h / 2 - r, r, 0, Math.PI / 2);
  s.absarc(-w / 2 + r, h / 2 - r, r, Math.PI / 2, Math.PI);
  s.absarc(-w / 2 + r, -h / 2 + r, r, Math.PI, Math.PI * 1.5);
  return s;
}

function makePhone() {
  const body = new THREE.ExtrudeGeometry(roundRect(0.072, 0.15, 0.011), { depth: 0.008, bevelEnabled: false, curveSegments: 4 });
  const screen = new THREE.ShapeGeometry(roundRect(0.066, 0.144, 0.008), 4).translate(0, 0, 0.0083);
  const line = (y, w, x = 0) => new THREE.PlaneGeometry(w, 0.009).translate(x, y, 0.0086);
  return join([
    [body, [0.02, 0.021, 0.024]], [screen, [0.62, 0.72, 0.86]], [line(0.05, 0.04, -0.008), [1, 1, 1]], [line(0.032, 0.036, 0.01), [0.18, 0.5, 0.35]],
    [line(0.014, 0.044, -0.006), [1, 1, 1]], [line(-0.004, 0.03, 0.013), [0.18, 0.5, 0.35]], [line(-0.06, 0.056), [1, 1, 1]],
  ]);
}

/** A paper cup with a sleeve and a lid. */
function makeCup() {
  const turned = (points) => new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), 18);
  return join([
    [turned([[0, -0.055], [0.028, -0.055], [0.038, 0.05]]), [0.86, 0.84, 0.8]],
    [turned([[0.0312, -0.03], [0.0322, -0.03], [0.0368, 0.018], [0.0358, 0.018]]), [0.27, 0.15, 0.075]],
    [turned([[0.0405, 0.048], [0.0405, 0.054], [0.0375, 0.056], [0.036, 0.066], [0.031, 0.066], [0.03, 0.062], [0, 0.062]]), [0.05, 0.05, 0.055]],
  ]);
}

/** A printed sheet, a little curled as paper is; its lines are thin shapes, so that it needs no picture. */
function makePage() {
  const curled = (geometry) => {
    const { position } = geometry.attributes;
    for (let i = 0; i < position.count; i += 1) position.setZ(i, position.getZ(i) + 0.8 * position.getX(i) ** 2);
    geometry.computeVertexNormals();
    return geometry;
  };
  const sheet = () => new THREE.PlaneGeometry(0.21, 0.297, 8, 1);
  const back = curled(sheet().rotateY(Math.PI));
  // light shines through paper: its back is as bright as the side that faces the sky
  back.attributes.normal.array.forEach((n, i, all) => { all[i] = -n; });
  const ink = [0.22, 0.23, 0.26];
  const parts = [[curled(sheet()), [0.9, 0.9, 0.88]], [back, [0.72, 0.72, 0.69]]];
  const line = (y, w, h, x) => parts.push([curled(new THREE.PlaneGeometry(w, h, 4, 1).translate(x, y, 0.0006)), ink]);
  line(0.118, 0.1, 0.007, -0.03);
  for (let i = 0; i < 17; i += 1) {
    const w = i % 5 === 4 ? 0.09 : 0.152 + 0.008 * Math.sin(i * 7);
    line(0.092 - i * 0.0125, w, 0.0034, -0.08 + w / 2);
  }
  return join(parts);
}

function makeRod() {
  const tube = (r0, r1, from, to) => new THREE.CylinderGeometry(r1, r0, to - from, 8).translate(0, (from + to) / 2, 0);
  const cork = [0.5, 0.33, 0.18], blank = [0.035, 0.04, 0.05], metal = [0.4, 0.42, 0.45];
  return join([
    [tube(0.0135, 0.0125, 0, 0.2), cork], [tube(0.008, 0.008, 0.2, 0.35), blank], [tube(0.0125, 0.0105, 0.35, 0.49), cork],
    [tube(0.006, 0.0014, 0.49, 2.1), blank], [new THREE.CylinderGeometry(0.024, 0.024, 0.03, 12).rotateZ(Math.PI / 2).translate(0, 0.29, -0.045), metal],
  ]);
}
