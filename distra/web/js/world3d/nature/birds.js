// A few gulls that circle over the river. The graphics card moves them: each bird only stores its round.
import { instead, patch } from "./shade.js";
import { hash } from "./site.js";

const COUNT = 7;
const WHITE = [0.85, 0.85, 0.83];
const GREY = [0.42, 0.45, 0.48];
const BLACK = [0.03, 0.03, 0.035];
const BEAK = [0.75, 0.42, 0.06];

/** Gull with spread wings, 1.35 m from tip to tip. It flies towards -z. */
function gull() {
  const pos = [];
  const nor = [];
  const col = [];
  const index = [];
  const point = (p, n, c) => { pos.push(...p); nor.push(...n); col.push(...c); return pos.length / 3 - 1; };
  // Body: rings around the line of flight [z, radius, height, colour].
  const rings = [[-0.31, 0.003, -0.012, BEAK], [-0.255, 0.014, 0, BEAK], [-0.25, 0.024, 0.004, WHITE], [-0.2, 0.043, 0.008, WHITE], [-0.13, 0.048, 0, WHITE], [-0.02, 0.072, -0.012, WHITE], [0.1, 0.062, -0.008, WHITE], [0.22, 0.026, 0.004, WHITE]];
  const seg = 7;
  rings.forEach(([z, r, y, c]) => { for (let i = 0; i < seg; i += 1) { const a = (i / seg) * 2 * Math.PI; point([Math.sin(a) * r, y + Math.cos(a) * r * 0.9, z], [Math.sin(a), Math.cos(a), 0], c); } });
  for (let k = 0; k + 1 < rings.length; k += 1) {
    for (let i = 0; i < seg; i += 1) {
      const [a, b] = [k * seg + i, k * seg + ((i + 1) % seg)];
      index.push(a, a + seg, b, b, a + seg, b + seg);
    }
  }
  const flat = (points, colours, faces) => {
    const ids = points.map((p, i) => point([p[0], 0.012, p[1]], [0, 1, 0], colours[i]));
    faces.forEach(f => index.push(...f.map(i => ids[i])));
  };
  flat([[-0.025, 0.18], [0.025, 0.18], [0.075, 0.36], [0, 0.375], [-0.075, 0.36]], [WHITE, WHITE, WHITE, WHITE, WHITE], [[0, 4, 3], [0, 3, 1], [1, 3, 2]]);
  for (const s of [-1, 1]) {
    // Front and back edge of the wing from the shoulder over elbow and wrist to the tip.
    const wing = [[0.03, -0.11], [0.03, 0.08], [0.26, -0.15], [0.26, 0.05], [0.44, -0.12], [0.44, 0.04], [0.57, -0.04], [0.55, 0.05], [0.675, 0.07]].map(([x, z]) => [x * s, z]);
    const faces = [[0, 1, 2], [2, 1, 3], [2, 3, 4], [4, 3, 5], [4, 5, 6], [6, 5, 7], [6, 7, 8]];
    flat(wing, [WHITE, GREY, GREY, GREY, GREY, GREY, BLACK, GREY, BLACK], s > 0 ? faces : faces.map(([a, b, c]) => [a, c, b]));
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(index);
  return geo;
}

export function createBirds({ core, plan, quality }, site, shared) {
  const group = new THREE.Group();
  group.name = "birds";
  const geo = gull();
  const round = new Float32Array(COUNT * 4);   // middle x, middle z, radius, height
  const pace = new Float32Array(COUNT * 3);    // metres per second (the sign is the direction), phase, size
  for (let i = 0; i < COUNT; i += 1) {
    const x = plan.bridge.x + (hash(i, 1, 201) - 0.45) * 70;
    round.set([x, site.riverZ(x) + (hash(i, 2, 201) - 0.5) * 16, 11 + 16 * hash(i, 3, 201), 11 + 9 * hash(i, 4, 201)], i * 4);
    pace.set([(8 + 3 * hash(i, 5, 201)) * (i % 3 ? 1 : -1), hash(i, 6, 201) * 6.28, 0.92 + 0.2 * hash(i, 7, 201)], i * 3);
  }
  geo.setAttribute("aRound", new THREE.InstancedBufferAttribute(round, 4));
  geo.setAttribute("aPace", new THREE.InstancedBufferAttribute(pace, 3));
  geo.instanceCount = COUNT;

  const params = { vertexColors: true, side: THREE.DoubleSide };
  const mat = quality.settings.pbr ? new THREE.MeshStandardMaterial({ ...params, roughness: 0.8, metalness: 0 }) : new THREE.MeshLambertMaterial(params);
  core.useEnvironment(mat, "day");
  patch(mat, "birds", { uTime: shared.uTime }, {
    vertexShader: [
      ["", "attribute vec4 aRound; attribute vec3 aPace; uniform float uTime;"],
      instead("beginnormal_vertex", `
        float turn = aPace.y + uTime * aPace.x / aRound.z, way = sign(aPace.x);
        vec3 out3 = vec3(cos(turn), 0.0, sin(turn)), ahead = vec3(-sin(turn), 0.0, cos(turn)) * way;
        // They lean into the curve; every few seconds some wing beats, gliding in between.
        vec3 upward = normalize(vec3(0.0, 1.0, 0.0) - out3 * 0.45), aside = cross(ahead, upward);
        float beat = uTime * 9.5 + aPace.y * 7.0, power = smoothstep(0.35, 0.75, sin(uTime * 0.55 + aPace.y * 3.0)) * 0.5 + 0.03;
        vec3 objectNormal = aside * normal.x + upward * normal.y - ahead * normal.z;`),
      instead("begin_vertex", `
        float reach = abs(position.x), inner = min(reach, 0.26), outer = max(reach - 0.26, 0.0);
        bool wing = reach > 0.1;
        float lift = 0.2 + power * sin(beat), bend = lift - 0.32 + power * sin(beat - 1.1);
        vec3 body = wing ? vec3(sign(position.x) * (inner * cos(lift) + outer * cos(bend)), position.y + inner * sin(lift) + outer * sin(bend), position.z) : position;
        body *= aPace.z;
        vec3 transformed = vec3(aRound.x, aRound.w + 1.6 * sin(turn * 1.7 + aPace.y), aRound.y) + out3 * aRound.z + aside * body.x + upward * body.y - ahead * body.z;`),
    ],
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "birds";
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  group.add(mesh);
  return { group, dispose() { geo.dispose(); mat.dispose(); } };
}
