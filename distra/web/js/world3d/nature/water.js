// The river: a strip of water between the banks. It is clear at the edge and dark in the middle, carries small
// moving waves and mirrors the sky; near the far bank it mirrors the dark green of the shore instead.
import { DISSOLVE, REACH_OUT, after, instead, patch } from "./shade.js";
import { BED_Y, LAND, WATER_Y } from "./site.js";

const FLOW = 0.32;  // metres per second

/** Normals of small waves that repeat without a seam: many short waves in all directions. */
function waveTexture(size = 128) {
  const waves = [];
  for (let i = 0; i < 34; i += 1) {
    const a = 0.8 * Math.sin(i * 12.9898) + (i % 2 ? Math.PI : 0);
    const k = 3 + ((i * 7) % 15);
    const [fx, fy] = [Math.round(Math.cos(a) * k), Math.round(Math.sin(a) * k)];
    if (fx || fy) waves.push([fx, fy, i * 2.4, 1 / Math.hypot(fx, fy) ** 1.1]);
  }
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let dx = 0;
      let dy = 0;
      for (const [fx, fy, p, amp] of waves) {
        const c = Math.cos((2 * Math.PI * (fx * x + fy * y)) / size + p) * amp;
        dx += c * fx;
        dy += c * fy;
      }
      const i = (y * size + x) * 4;
      data[i] = 127.5 + 127.5 * Math.max(-1, Math.min(1, dx * 0.16));
      data[i + 1] = 127.5 + 127.5 * Math.max(-1, Math.min(1, dy * 0.16));
      data[i + 2] = 255;
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** The strip; uv = metres along and across the current, aDepth = water above the ground. */
function stripGeometry(site, plan, fine) {
  const { bounds, river } = plan;
  const xs = [];
  for (let x = bounds.minX - LAND; x < bounds.maxX + LAND; x += x > bounds.minX - 6 && x < bounds.maxX + 6 ? fine : fine * 2.5) xs.push(x);
  const wide = river.width / 2 + 2.2;
  const rows = fine < 2 ? 18 : 8;
  const pos = [];
  const uv = [];
  const depth = [];
  const index = [];
  xs.forEach((x, i) => {
    const slope = (site.riverZ(x + 0.5) - site.riverZ(x - 0.5));
    for (let j = 0; j <= rows; j += 1) {
      const across = (j / rows) * 2 - 1;
      const z = site.riverZ(x) + across * wide * Math.hypot(1, slope);
      pos.push(x, WATER_Y, z);
      uv.push(x, -across * wide);
      depth.push(WATER_Y - site.heightAt(x, z));
      if (i + 1 < xs.length && j < rows) {
        const a = i * (rows + 1) + j;
        index.push(a, a + 1, a + rows + 1, a + 1, a + rows + 2, a + rows + 1);
      }
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute("aDepth", new THREE.Float32BufferAttribute(depth, 1));
  geo.setIndex(index);
  return geo;
}

export function createWater({ core, plan, quality }, site, shared) {
  const s = quality.settings;
  const group = new THREE.Group();
  group.name = "water";
  const waves = waveTexture();
  const uniforms = { uTime: shared.uTime, uNoise: shared.uNoise, uFar: shared.uFar, uLand: shared.uLand, uWaves: { value: waves } };
  const flat = s.water === "flat";
  const mat = flat ? new THREE.MeshBasicMaterial() : new THREE.MeshStandardMaterial({ roughness: 0.07, metalness: 0 });
  mat.transparent = true;
  mat.depthWrite = false;
  core.useEnvironment(mat, "day", 1.15);
  // Three sizes of waves. Each one fades out where it gets smaller than a pixel; `rough` keeps what is lost.
  const ripples = `
    vec2 flow = vec2(uTime * ${FLOW.toFixed(2)}, 0.0);
    float texel = max(length(dFdx(vFlow)), length(dFdy(vFlow)));
    vec3 seen = 1.0 - smoothstep(vec3(0.02, 0.008, 0.003), vec3(0.2, 0.07, 0.03), vec3(texel));
    vec2 w1 = texture2D(uWaves, (vFlow - flow) * vec2(0.19, 0.26)).rg * 2.0 - 1.0;
    vec2 w2 = texture2D(uWaves, (vFlow.yx * vec2(1.0, -1.0) - flow.yx * 1.5) * 0.57 + 0.4).rg * 2.0 - 1.0;
    vec2 w3 = texture2D(uWaves, (mat2(0.8, 0.6, -0.6, 0.8) * vFlow - flow * 1.9) * 1.45 + 0.7).rg * 2.0 - 1.0;
    float calm = 0.35 + 0.65 * smoothstep(0.3, 0.7, texture2D(uNoise, (vFlow - flow * 0.6) * 0.031).r);
    vec2 tilt = (w1 * 0.3 * seen.x + w2.yx * 0.4 * seen.y + w3 * 0.45 * seen.z) * calm;
    float rough = calm * (1.0 - dot(seen, vec3(0.2, 0.35, 0.45)));`;
  const head = `varying float vDepth; varying vec2 vFlow; varying vec3 vWater; uniform float uTime; uniform vec4 uLand; uniform sampler2D uWaves, uNoise;
    #define vGround vWater.xz
    // A flat glance does not meet the sky but the bushes and trees on the other bank. Along the river the sky is open
    // further down than across it. mirror: direction of the mirrored light in the world; 1 = sky.
    float openSky(vec3 mirror) {
      float bank = abs(mirror.z) / max(length(mirror.xz), 0.01);
      float edge = mix(0.02, 0.14, bank) + 0.26 * smoothstep(0.1, 0.8, bank) * texture2D(uNoise, vec2(atan(mirror.z, mirror.x) * 1.4, 0.3)).g;
      return smoothstep(edge - 0.08, edge + 0.08, mirror.y);
    }`;
  patch(mat, `water-${s.water}`, uniforms, {
    vertexShader: [["", "attribute float aDepth; varying float vDepth; varying vec2 vFlow; varying vec3 vWater; uniform float uFar;"],
      after("begin_vertex", "vDepth = aDepth; vFlow = uv; vWater = position;"), REACH_OUT],
    fragmentShader: flat ? [
      ["", head], ...DISSOLVE,
      instead("map_fragment", `${ripples}
        vec3 look = normalize(vWater - cameraPosition);
        float up = clamp(-look.y + dot(tilt, look.xz) * 0.25, 0.0, 1.0), facing = pow(1.0 - up, 3.0);
        float deep = smoothstep(0.0, 0.6, vDepth);
        vec3 mirror = mix(vec3(0.13, 0.17, 0.09), vec3(0.3, 0.42, 0.46), openSky(vec3(look.x, up, look.z)));
        diffuseColor.rgb = mix(mix(vec3(0.12, 0.13, 0.07), vec3(0.05, 0.085, 0.055), deep), mirror, clamp(facing * 0.85 + 0.04, 0.0, 0.8));
        diffuseColor.a = smoothstep(0.0, 0.1, vDepth) * mix(0.6, 0.94, max(deep, facing));`),
    ] : [
      ["", head], ...DISSOLVE,
      instead("normal_fragment_maps", `
        normal = normalize((viewMatrix * vec4(tilt.x * 0.15, 1.0, -tilt.y * 0.15, 0.0)).xyz);`),
      after("map_fragment", `${ripples}
        float deep = smoothstep(0.0, ${(WATER_Y - BED_Y).toFixed(2)}, vDepth);
        // Light that comes back out of the water: brownish over the gravel, green where it is deep.
        diffuseColor.rgb = mix(vec3(0.1, 0.1, 0.055), vec3(0.036, 0.06, 0.036), deep);`),
      instead("roughnessmap_fragment", "float roughnessFactor = roughness + 0.16 * rough;"),
      after("lights_fragment_maps", `
        #if defined( RE_IndirectSpecular )
        {
          float sky = openSky(inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix));
          radiance = mix(vec3(0.1, 0.14, 0.055) * (0.6 + sky), radiance, sky);
        }
        #endif`),
      instead("opaque_fragment", `
        float glance = pow(1.0 - saturate(dot(normalize(vViewPosition), normal)), 4.0);
        float cover = smoothstep(0.0, 0.07, vDepth) * mix(mix(0.34, 0.86, deep), 1.0, glance);
        gl_FragColor = vec4(outgoingLight, cover);`),
    ],
  });
  const mesh = new THREE.Mesh(stripGeometry(site, plan, flat ? 4 : 1.3), mat);
  mesh.name = "river";
  mesh.receiveShadow = !flat;
  mesh.renderOrder = 1;
  group.add(mesh);
  return { group, dispose() { mesh.geometry.dispose(); mat.dispose(); waves.dispose(); } };
}
