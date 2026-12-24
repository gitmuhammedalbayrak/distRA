// Moving water of the fountain house: the pool, the thin sheets that fall from bowl to bowl and a small jet on top.
import { after, instead, patch } from "./shade.js";

/** Sizes of the marble in tools/assets/nature/props.py. */
const POOL = { r: 1.25, y: 0.9 };
const LOWER = { from: 0.07, level: 1.489, rim: 0.53, top: 1.514, r: 0.553, y: 1.504 };
const UPPER = { from: 0.045, level: 1.804, rim: 0.243, top: 1.819, r: 0.258, y: 1.807 };
const JET = { y: 1.93, up: 2.1, out: 0.3 };
const G = 9.81;
/** Where the lower sheet meets the pool. */
const LANDING = LOWER.r + 0.3 * Math.sqrt((2 * (LOWER.y - POOL.y)) / G);

/** Surface of revolution as a list of rings [r, y, value]; aWater = [turn 0..1, value, 1 for falling water]. */
function rings(out, list, seg, falling, radius = (r) => r) {
  const at = out.pos.length / 3;
  list.forEach(([r, y, value], k) => {
    const [r0, y0] = list[Math.max(0, k - 1)];
    const [r1, y1] = list[Math.min(list.length - 1, k + 1)];
    const long = Math.hypot(r1 - r0, y1 - y0) || 1;
    const [nr, ny] = falling ? [(y0 - y1) / long, (r1 - r0) / long] : [0, 1];
    for (let i = 0; i <= seg; i += 1) {
      const a = (i / seg) * 2 * Math.PI;
      const wide = radius(r, a);
      out.pos.push(Math.sin(a) * wide, y, Math.cos(a) * wide);
      out.nor.push(Math.sin(a) * nr, ny, Math.cos(a) * nr);
      out.water.push(i / seg, value, falling ? 1 : 0);
    }
  });
  for (let k = 0; k + 1 < list.length; k += 1) {
    for (let i = 0; i < seg; i += 1) {
      const [a, b] = [at + k * (seg + 1) + i, at + (k + 1) * (seg + 1) + i];
      out.index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
}

function waterGeometry(seg) {
  const out = { pos: [], nor: [], water: [], index: [] };
  // The basin has eight sides with corners at 0, 45, 90 ... degrees.
  const eight = (r, a) => (r > 1 ? (r * Math.cos(Math.PI / 8)) / Math.cos((a % (Math.PI / 4)) - Math.PI / 8) : r);
  rings(out, [[0.12, POOL.y, 0], [0.5, POOL.y, 0], [LANDING, POOL.y, 0], [0.9, POOL.y, 0], [POOL.r, POOL.y, 0]], seg, false, eight);
  for (const b of [LOWER, UPPER]) rings(out, [[b.from, b.level, 0], [b.rim * 0.88, b.level, 0], [b.rim, b.top, 0], [b.r, b.y, 0]], seg, false);
  // Free fall; the value is the time since the edge, so the pattern speeds up like real water.
  const fall = (r, y, out0, up, end, steps) => {
    const time = (up + Math.sqrt(up * up + 2 * G * (y - end))) / G;
    return Array.from({ length: steps + 1 }, (_, i) => { const t = (time * i) / steps; return [r + out0 * t, y + up * t - (G * t * t) / 2, t]; });
  };
  rings(out, fall(LOWER.r, LOWER.y, 0.3, 0, POOL.y, 5), seg, true);
  rings(out, fall(UPPER.r, UPPER.y, 0.3, 0, LOWER.level, 4), seg, true);
  rings(out, fall(0.006, JET.y, JET.out, JET.up, UPPER.level, 8), 8, true);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(out.pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(out.nor, 3));
  geo.setAttribute("aWater", new THREE.Float32BufferAttribute(out.water, 3));
  geo.setIndex(out.index);
  return geo;
}

export function createFountain({ core, quality }, site, shared) {
  const s = quality.settings;
  const group = new THREE.Group();
  group.name = "fountain";
  const mat = s.pbr ? new THREE.MeshStandardMaterial({ roughness: 0.08, metalness: 0, envMapIntensity: 0.45 }) : new THREE.MeshLambertMaterial();
  Object.assign(mat, { transparent: true, depthWrite: false, side: THREE.DoubleSide });
  core.useEnvironment(mat, "day", 0.45);
  patch(mat, `fountain-${s.pbr}`, { uTime: shared.uTime, uNoise: shared.uNoise }, {
    vertexShader: [["", "attribute vec3 aWater; varying vec3 vWater; varying vec2 vFlat;"], after("begin_vertex", "vWater = aWater; vFlat = position.xz;")],
    fragmentShader: [
      ["", "varying vec3 vWater; varying vec2 vFlat; uniform float uTime; uniform sampler2D uNoise;"],
      instead("map_fragment", `
        float r = length(vFlat), ring = r - ${LANDING.toFixed(3)};
        bool falls = vWater.z > 0.5;
        if (falls) {
          // Strands that tear apart on the way down; they move with the water, so only time minus time of fall counts.
          float along = (vWater.y - uTime) * 0.32;
          float strand = texture2D(uNoise, vec2(vWater.x * 3.0, along * 0.5)).a * 0.6 + texture2D(uNoise, vec2(vWater.x * 2.0 + 0.37, along)).b * 0.4;
          float torn = 0.36 + vWater.y * 0.55;
          diffuseColor = vec4(vec3(0.86, 0.9, 0.92), smoothstep(torn, torn + 0.22, strand) * 0.55);
        } else {
          float foam = r > 0.56 ? smoothstep(0.16, 0.0, abs(ring)) * smoothstep(0.42, 0.75, texture2D(uNoise, vFlat * 1.9 + vec2(0.0, uTime * 0.23)).a) : 0.0;
          diffuseColor = mix(vec4(0.11, 0.17, 0.16, 0.6), vec4(0.75, 0.8, 0.8, 0.85), foam);
        }`),
      ...(s.pbr ? [after("normal_fragment_maps", `
        if (!falls) {
          // Rings run outwards and inwards from where the water lands.
          float wave = cos(abs(ring) * 42.0 - uTime * 11.0) * exp(-abs(ring) * 3.0);
          vec2 small = texture2D(uNoise, vFlat * 0.7 + vec2(uTime * 0.11, uTime * 0.07)).rg - texture2D(uNoise, vFlat * 0.8 - vec2(uTime * 0.09, 0.4)).gr;
          vec2 tilt = vFlat / max(r, 0.01) * sign(ring) * wave * 0.16 + small * 0.35;
          normal = normalize(mat3(viewMatrix) * vec3(tilt.x, 1.0, tilt.y));
        }`)] : []),
    ],
  });
  const mesh = new THREE.Mesh(waterGeometry(s.pbr ? 32 : 16), mat);
  mesh.name = "fountain water";
  mesh.position.set(site.fountain.x, 0, site.fountain.z);
  mesh.receiveShadow = true;
  mesh.renderOrder = 2;
  group.add(mesh);
  return { group, dispose() { mesh.geometry.dispose(); mat.dispose(); } };
}
