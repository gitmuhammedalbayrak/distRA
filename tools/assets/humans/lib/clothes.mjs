// Clothes in layers: what is worn below must not come through what is worn above it.
import * as THREE from "three";
import { islands, setWeights, vertexCount, weld } from "./mesh.mjs";

const REACH = 0.1;  // metres in which a cloth counts as lying above another one
const ease = (lo, hi, v) => THREE.MathUtils.smoothstep(v, lo, hi);

/** Directions within 50 degrees around +z, spread evenly. */
const CONE = Array.from({ length: 48 }, (_, i) => {
  const z = 1 - ((i + 0.5) / 48) * (1 - Math.cos(THREE.MathUtils.degToRad(50)));
  const r = Math.sqrt(1 - z * z);
  return new THREE.Vector3(r * Math.cos(i * 2.399963), r * Math.sin(i * 2.399963), z);
});

/**
 * Trousers and the jacket or shirt that hangs over them are weighted apart: on a chair the thighs come through the hem, in
 * a stride the waistband comes through the front. So where the upper cloth covers the trousers (or the skirt), they move
 * like it and keep a distance.
 */
export function tuckTrousers(part) {
  const DEPTH = 0.02;  // metres they lie below the upper cloth
  const isle = islands(part);
  const [bottom, top] = [isle.bottom, isle.top].map(heights => (i) => heights.get(isle.of(i)));
  const isTrousers = (i) => bottom(i) < 0.5 && top(i) > 0.8 && top(i) < 1.2;
  const waist = part.index.reduce((y, i) => (isTrousers(i) ? Math.max(y, top(i)) : y), 0);
  const upper = facesOf(part, i => bottom(i) < waist - 0.05 && top(i) > waist + 0.03);  // neither belt nor tucked in shirt
  const places = new Map();
  weld(part).forEach((place, i) => places.set(place, [...(places.get(place) || []), i]));
  const [p, n] = [new THREE.Vector3(), new THREE.Vector3()];
  for (const list of places.values()) {  // the lining of the jacket is sewn to the trousers and moves with them
    const own = list.filter(isTrousers);
    if (!own.length) continue;
    p.fromArray(part.position, own[0] * 3);
    n.set(0, 0, 0);
    for (const i of own) n.add(new THREE.Vector3().fromArray(part.normal, i * 3));
    n.normalize();
    const near = upper.filter(f => f.sphere.distanceToPoint(p) < REACH && f.normal.dot(n) > 0);
    const covered = near.length && ease(0.3, 0.8, coverage(near, p, n));
    if (covered) follow(part, list, own[0], p, near, covered, DEPTH * covered);
  }
}

/** The triangles of the parts for which test(vertex) holds. */
function facesOf(part, test) {
  const faces = [];
  for (let t = 0; t < part.index.length; t += 3) {
    const v = [...part.index.subarray(t, t + 3)];
    if (!test(v[0])) continue;
    const triangle = new THREE.Triangle(...v.map(i => new THREE.Vector3().fromArray(part.position, i * 3)));
    const sphere = new THREE.Box3().setFromPoints([triangle.a, triangle.b, triangle.c]).getBoundingSphere(new THREE.Sphere());
    faces.push(Object.assign(triangle, { v, sphere, normal: triangle.getNormal(new THREE.Vector3()) }));
  }
  return faces;
}

/** Share of the cone around n in which the faces hide the point p: 1 well below a cloth, about 0.5 below its hem. */
function coverage(faces, p, n) {
  const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  const hit = new THREE.Vector3();
  const hidden = CONE.filter((d) => {
    const ray = new THREE.Ray(p, d.clone().applyQuaternion(turn));
    return faces.some(f => ray.intersectTriangle(f.a, f.b, f.c, false, hit) && hit.distanceTo(p) < REACH);
  });
  return hidden.length / CONE.length;
}

/**
 * The vertices `list` at the point p (one of them: i) take `share` of their weights from the nearest point of the cloth
 * above and lie at least `depth` below it.
 */
function follow(part, list, i, p, faces, share, depth) {
  const [q, best] = [new THREE.Vector3(), new THREE.Vector3()];
  let face = null;
  for (const f of faces) {
    f.closestPointToPoint(p, q);
    if (face && q.distanceToSquared(p) >= best.distanceToSquared(p)) continue;
    face = f;
    best.copy(q);
  }
  const at = face.getBarycoord(best, new THREE.Vector3()).toArray();
  const mix = (v, w) => [0, 1, 2, 3].map(k => [part.weights[v * 4 + k] * w, part.joints[v * 4 + k]]);
  const weights = [...mix(i, 1 - share), ...face.v.flatMap((v, k) => mix(v, at[k] * share))];
  p.addScaledVector(face.normal, -Math.max(0, depth - best.sub(p).dot(face.normal)));
  for (const j of list) {
    p.toArray(part.position, j * 3);
    setWeights(part, j, weights);
  }
}

/**
 * A long tunic comes weighted like the trousers below it: in a stride the legs cut it, and on a seated body it stands
 * off like a board in which the hands on the lap disappear. So it becomes narrower, its front hangs from the hips as
 * well and sinks onto the thighs when they rise, and above the hem (its height in metres), where nobody sees them, the
 * legs make room.
 */
export function drapeTunic(part, skeleton, hem) {
  const SLIM = 0.02;  // metres by which the tunic comes closer
  const HANG = 0.25;  // share of the thighs in its weights that goes to the hips
  const ROOM = 0.45;  // share of their thickness that the legs lose
  const isle = islands(part);
  const bone = (name) => skeleton.findIndex(b => b.name === name);
  const joint = (name) => new THREE.Vector3().setFromMatrixPosition(skeleton[bone(name)].world);
  const [pelvis, ...thighs] = ["Bip01_Pelvis", "Bip01_L_Thigh", "Bip01_R_Thigh"].map(bone);
  for (let i = 0; i < vertexCount(part); i += 1) {
    const [x, y, z] = part.position.subarray(i * 3, i * 3 + 3);
    const bottom = isle.bottom.get(isle.of(i));
    const tunic = Math.abs(bottom - hem) < 0.1;
    const leg = bottom < 0.2 && y > hem - 0.08;
    if (!tunic && !leg) continue;
    const side = x < 0 ? "R" : "L";
    const [hip, knee] = [joint(`Bip01_${side}_Thigh`), joint(`Bip01_${side}_Calf`)];
    const axis = hip.clone().lerp(knee, (hip.y - y) / (hip.y - knee.y));
    const out = new THREE.Vector3(x - axis.x, 0, z - axis.z);
    const hang = HANG * ease(0, 0.6, out.z / out.length()) * ease(hem, hem + 0.25, y);
    if (leg) out.multiplyScalar(ROOM * ease(hem - 0.08, hem + 0.02, y));
    else out.set(x, 0, z).setLength(SLIM * ease(hem, hem + 0.15, y) * (1 - ease(1.1, 1.3, y)));
    part.position[i * 3] -= out.x;
    part.position[i * 3 + 2] -= out.z;
    // The legs sink like the tunic, or they would come through it.
    setWeights(part, i, [0, 1, 2, 3].flatMap((k) => {
      const [w, j] = [part.weights[i * 4 + k], part.joints[i * 4 + k]];
      return thighs.includes(j) ? [[w * (1 - hang), j], [w * hang, pelvis]] : [[w, j]];
    }));
  }
}
