// The land: a height mesh with grass, soil and gravel blended by a painted mask, and the paved streets on it.
import { loadTexture } from "../assets.js";
import { BEYOND, DISSOLVE, MASK, REACH_OUT, RIM, after, instead, patch } from "./shade.js";
import { WATER_Y, clamp01, distance, edgeDistance, lerp, noise, smooth } from "./site.js";

/** Mean colour of nature/grass_c.webp, linear. */
export const LAWN_MEAN = "vec3(0.122, 0.181, 0.047)";
/** Colour of the lawn from place to place: fresh, dark and dry patches. Blades and ground use the same. */
export const LAWN = `
  vec3 lawnTint(vec2 p) {
    vec4 far = texture2D(uNoise, p * 0.0113);
    vec4 mid = texture2D(uNoise, p * 0.067 + 0.37);
    float fresh = smoothstep(0.36, 0.64, far.r * 0.5 + mid.g * 0.5);
    float dry = smoothstep(0.46, 0.7, far.g * 0.5 + mid.b * 0.5);
    float clump = smoothstep(0.3, 0.7, mid.a * 0.4 + texture2D(uNoise, p * 0.021 + 0.7).b * 0.6);
    return mix(mix(vec3(0.62, 0.68, 0.6), vec3(0.94, 0.95, 0.72), fresh), vec3(1.38, 1.04, 0.9), dry * 0.7) * mix(0.8, 1.12, clump);
  }`;

/**
 * Paints soil, gravel, far shadows and grass height for the whole town, about five points per metre.
 * sunDir: where the light comes from. The shadows are those of buildings and trees, for places without shadow map.
 */
export function paintMask(site, plan, sunDir, maxSize) {
  const pad = 34;
  const x0 = plan.bounds.minX - pad;
  const z0 = plan.bounds.minZ - pad;
  const sizeX = plan.bounds.maxX + pad - x0;
  const sizeZ = plan.bounds.maxZ + pad - z0;
  const per = Math.min(5, maxSize / Math.max(sizeX, sizeZ));
  const w = Math.round(sizeX * per);
  const h = Math.round(sizeZ * per);
  const px = sizeX / w;
  const pz = sizeZ / h;
  const layer = () => new Float32Array(w * h);
  const soil = layer();
  const gravel = layer();
  const shade = layer();
  const grass = layer();
  /** Calls fn(x, z, index) for every point of the mask inside the rectangle grown by `by`. */
  const over = (r, by, fn) => {
    const i0 = Math.max(0, Math.floor((r.minX - by - x0) / px));
    const i1 = Math.min(w - 1, Math.ceil((r.maxX + by - x0) / px));
    const j0 = Math.max(0, Math.floor((r.minZ - by - z0) / pz));
    const j1 = Math.min(h - 1, Math.ceil((r.maxZ + by - z0) / pz));
    for (let j = j0; j <= j1; j += 1) for (let i = i0; i <= i1; i += 1) fn(x0 + (i + 0.5) * px, z0 + (j + 0.5) * pz, j * w + i);
  };
  const all = { minX: x0, maxX: x0 + sizeX, minZ: z0, maxZ: z0 + sizeZ };
  const more = (map, i, v) => { if (v > map[i]) map[i] = v; };
  // The land beyond the mask repeats its edge, which is right for the straight country road alone. Whatever else would
  // go on there as a stripe, the winding river, worn patches and shadows, ends before the edge.
  const ends = (x, z) => smooth(1, 5, Math.min(x - all.minX, all.maxX - x, z - all.minZ, all.maxZ - z));

  over(all, 0, (x, z, i) => {
    grass[i] = 0.62 + 0.38 * noise(x / 5, z / 5, 81);
    // Worn patches here and there.
    soil[i] = ends(x, z) * 0.55 * smooth(0.7, 0.9, noise(x / 7.5, z / 7.5, 82) * 0.75 + noise(x / 1.3, z / 1.3, 83) * 0.3);
  });
  site.level.forEach(r => over(r, 7, (x, z, i) => { grass[i] = Math.min(grass[i], lerp(0.42, 1, smooth(1, 7, distance(r, x, z)))); }));
  site.gravel.forEach(g => over(g, g.soft * 2, (x, z, i) => {
    const edge = edgeDistance(g, x, z);
    if (!g.tracks) {
      more(gravel, i, 1 - smooth(-g.soft, g.soft, edge + (noise(x / 0.7, z / 0.7, 84) - 0.5) * g.soft * 1.6));
      return;
    }
    const [long, off] = g.tracks === "z" ? [x, z - (g.minZ + g.maxZ) / 2] : [z, x - (g.minX + g.maxX) / 2];
    const rut = Math.abs(Math.abs(off + (noise(long / 9, 3, 84) - 0.5) * 0.7) - 0.8) + (noise(x / 1.1, z / 1.1, 84) - 0.5) * 0.45;
    more(soil, i, 1 - smooth(0.42, 0.85, rut));
    more(gravel, i, 0.62 * (1 - smooth(0.1, 0.5, rut)));
    grass[i] = Math.min(grass[i], 0.35 + 0.5 * smooth(0, g.soft * 2, edge));
  }));
  // Shore of the river: gravel, then trampled soil.
  over(all, 0, (x, z, i) => {
    const d = Math.abs(z - site.riverZ(x));
    if (d > 7) return;
    const rough = (noise(x / 1.4, z / 1.4, 85) - 0.5) * 1.5;
    more(gravel, i, ends(x, z) * (1 - smooth(3.3, 4.3, d + rough)));
    more(soil, i, ends(x, z) * 0.7 * (1 - smooth(3.9, 5.3, d + rough)));
  });
  site.beds.forEach(b => over(b, 0.2, (x, z, i) => more(soil, i, 1 - smooth(-0.05, 0.16, distance(b, x, z)))));
  site.hedges.forEach(e => over({ minX: e.x, maxX: e.x, minZ: e.z, maxZ: e.z }, 0.7, (x, z, i) => {
    const [a, b] = e.turn ? [Math.abs(z - e.z), Math.abs(x - e.x)] : [Math.abs(x - e.x), Math.abs(z - e.z)];
    if (a < 0.55) more(soil, i, 1 - smooth(0.3, 0.55, b));
  }));
  const pavings = [...site.paved.cobble, ...site.paved.slab, site.plaza];
  pavings.forEach(r => over(r, 0.9, (x, z, i) => {
    const d = distance(r, x, z);
    more(soil, i, (1 - smooth(0.1, 0.85, d + 0.5 * noise(x / 0.8, z / 0.8, 86))) * 0.8);
  }));
  site.trees.forEach(t => over({ minX: t.x, maxX: t.x, minZ: t.z, maxZ: t.z }, t.r, (x, z, i) => {
    const d = Math.hypot(x - t.x, z - t.z) + (noise(x / 0.9, z / 0.9, 87) - 0.5) * 0.9;
    more(soil, i, Math.max(1 - smooth(t.trunk + 0.25, t.trunk + 1, d), 0.5 * (1 - smooth(t.r * 0.35, t.r * 0.9, d))));
  }));

  // Shadows on level ground: a box moved along the light, a crown as an ellipse.
  const sx = -sunDir.x / sunDir.y;
  const sz = -sunDir.z / sunDir.y;
  const box = (f, low, high) => {
    const area = { minX: Math.min(f.minX, f.minX + sx * high), maxX: Math.max(f.maxX, f.maxX + sx * high), minZ: Math.min(f.minZ, f.minZ + sz * high), maxZ: Math.max(f.maxZ, f.maxZ + sz * high) };
    over(area, 0.6, (x, z, i) => {
      // Entry and exit of the ray towards the sun through the box, in metres of height.
      let from = low;
      let to = high;
      for (const [p, s, lo, hi] of [[x, sx, f.minX, f.maxX], [z, sz, f.minZ, f.maxZ]]) {
        const a = (p - lo) / s;
        const c = (p - hi) / s;
        from = Math.max(from, Math.min(a, c));
        to = Math.min(to, Math.max(a, c));
      }
      more(shade, i, 0.95 * smooth(-0.25, 0.25, to - from));
    });
  };
  plan.houses.forEach(b => box({ minX: b.minX - 0.35, maxX: (b.stairs || b).maxX + 0.35, minZ: b.minZ - 0.35, maxZ: b.maxZ + 0.35 }, 0, b.height + 0.5));
  // Roof and poster case of the bus shelter, eaves of the fountain house (its dome stays within their shade).
  const { stop, fountain } = site;
  box({ minX: stop.x - 2.15, maxX: stop.x + 2.15, minZ: stop.z - 1, maxZ: stop.z + 0.85 }, 2.38, 2.58);
  box({ minX: stop.x + 1.85, maxX: stop.x + 1.95, minZ: stop.z - 0.58, maxZ: stop.z + 0.62 }, 0.2, 2.2);
  const eaves = { x: fountain.x + sx * 3.2, z: fountain.z + sz * 3.2 };
  over({ minX: eaves.x, maxX: eaves.x, minZ: eaves.z, maxZ: eaves.z }, 3.1, (x, z, i) => more(shade, i, 0.95 * (1 - smooth(2.55, 2.95, Math.hypot(x - eaves.x, z - eaves.z)))));
  site.trees.forEach((t) => {
    const flat = t.kind === "servi" ? 1.5 : t.kind === "cam" ? 7.9 / 10.4 * t.h : t.h * 0.58;
    if (t.kind === "servi") {
      over({ minX: Math.min(t.x, t.x + sx * t.h), maxX: Math.max(t.x, t.x + sx * t.h), minZ: Math.min(t.z, t.z + sz * t.h), maxZ: Math.max(t.z, t.z + sz * t.h) }, 1, (x, z, i) => {
        const len = Math.hypot(sx, sz);
        const along = ((x - t.x) * sx + (z - t.z) * sz) / (len * len * t.h);
        const off = Math.abs((x - t.x) * sz - (z - t.z) * sx) / len;
        more(shade, i, 0.9 * (1 - smooth(-0.2, 0.2, off - t.r * Math.sin(Math.PI * clamp01(along * 0.9 + 0.08)) ** 0.6)) * (along > 0 && along < 1 ? 1 : 0));
      });
      return;
    }
    const cx = t.x + sx * flat;
    const cz = t.z + sz * flat;
    const long = t.kind === "cam" ? 1.08 : 1.3;
    over({ minX: cx, maxX: cx, minZ: cz, maxZ: cz }, t.r * 1.5, (x, z, i) => {
      const a = ((x - cx) * sx + (z - cz) * sz) / Math.hypot(sx, sz) / long;
      const c = ((x - cx) * sz - (z - cz) * sx) / Math.hypot(sx, sz);
      const away = Math.hypot(a, c) || 1;
      // The outline waves with the direction only: a dark island beside the shade would look like a stain.
      const wave = (k, seed) => noise(t.x + (k * a) / away, t.z + (k * c) / away, seed) - 0.5;
      const d = (away / t.r) * (1 + 0.4 * wave(2.2, 88) + 0.16 * wave(6.5, 90));
      more(shade, i, (t.kind === "erguvan" || t.kind === "zeytin" ? 0.72 : 0.86) * (1 - smooth(0.72, 1.02, d)) * lerp(0.7, 1, smooth(0.25, 0.5, noise(x / 0.45, z / 0.45, 89))));
    });
  });

  over(all, 0, (x, z, i) => { shade[i] *= ends(x, z); });

  // Blades grow neither on paving nor in the house or the river.
  pavings.forEach(r => over(r, 0.3, (x, z, i) => { if (distance(r, x, z) < 0.22) grass[i] = 0; }));
  site.kerbs.forEach(k => over({ minX: Math.min(k.x0, k.x1), maxX: Math.max(k.x0, k.x1), minZ: Math.min(k.z0, k.z1), maxZ: Math.max(k.z0, k.z1) }, 0.2, (x, z, i) => { grass[i] = 0; }));
  site.footprints.forEach(f => over(f, 0.1, (x, z, i) => { grass[i] = 0; }));
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    data[i * 4] = soil[i] * 255;
    data[i * 4 + 1] = gravel[i] * 255;
    data[i * 4 + 2] = shade[i] * 255;
    data[i * 4 + 3] = grass[i] * (1 - gravel[i]) * (1 - 0.85 * smooth(0.3, 0.8, soil[i])) * 255;
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  /** Height and density of the grass at a place, 0..1. */
  const grassAt = (x, z) => {
    const i = Math.floor((x - x0) / px);
    const j = Math.floor((z - z0) / pz);
    return i < 0 || j < 0 || i >= w || j >= h ? 0.7 : data[(j * w + i) * 4 + 3] / 255;
  };
  return { tex, rect: [x0, z0, 1 / sizeX, 1 / sizeZ], grassAt };
}

function landGeometry({ xs, zs, ys, rows, shape }) {
  const n = xs.length;
  const pos = new Float32Array(ys.length * 3);
  const nor = new Float32Array(ys.length * 3);
  const uv = new Float32Array(ys.length * 2);
  ys.forEach((y, k) => {
    const [x, z] = [xs[k % n], zs[k]];
    const e = 0.35;
    const dx = (shape(x + e, z) - shape(x - e, z)) / (2 * e);
    const dz = (shape(x, z + e) - shape(x, z - e)) / (2 * e);
    const l = Math.hypot(dx, 1, dz);
    pos.set([x, y, z], k * 3);
    nor.set([-dx / l, 1 / l, -dz / l], k * 3);
    uv.set([x, -z], k * 2);
  });
  // Two meshes with common points: the land, and the strip at its end that dissolves.
  const [inner, outer] = [[], []];
  const solid = (k) => Math.min(xs[k % n] - xs[0], xs[n - 1] - xs[k % n], zs[k] - zs[0], zs[zs.length - 1] - zs[k]) > RIM;
  for (let j = 0; j + 1 < rows; j += 1) {
    for (let i = 0; i + 1 < n; i += 1) {
      const a = j * n + i;
      (solid(a) && solid(a + 1) && solid(a + n) && solid(a + n + 1) ? inner : outer).push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
    }
  }
  const attributes = { position: new THREE.BufferAttribute(pos, 3), normal: new THREE.BufferAttribute(nor, 3), uv: new THREE.BufferAttribute(uv, 2) };
  return [inner, outer].map((index) => {
    const geo = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(attributes)) geo.setAttribute(name, attribute);
    geo.setIndex(index);
    return geo;
  });
}

/** Flat rectangles with UVs in metres of the world, so the pattern runs on from one to the next. */
function flatGeometry(rects, y) {
  const pos = [];
  const uv = [];
  const index = [];
  for (const r of rects) {
    const at = pos.length / 3;
    for (const [x, z] of [[r.minX, r.minZ], [r.minX, r.maxZ], [r.maxX, r.maxZ], [r.maxX, r.minZ]]) {
      pos.push(x, y, z);
      uv.push(x, -z);
    }
    index.push(at, at + 1, at + 2, at, at + 2, at + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(index);
  return geo;
}

/** Kerb stones with the gutter in front of them; u runs along the street, v across. */
function kerbGeometry(kerbs) {
  const pos = [];
  const nor = [];
  const uv = [];
  const index = [];
  // Profile from the street outwards: [offset towards the street, height].
  const raised = [[0.42, 0.013], [0.09, 0.006], [0.08, 0.045], [0.062, 0.056], [-0.075, 0.054], [-0.085, -0.03]];
  const level = [[0.1, 0.014], [-0.1, 0.014]];
  for (const k of kerbs) {
    const profile = k.flat ? level : raised;
    const len = Math.hypot(k.x1 - k.x0, k.z1 - k.z0);
    const alongX = k.x1 - k.x0 > k.z1 - k.z0;
    const point = (t, off, y) => (alongX ? [k.x0 + t * len, y, k.z0 + off * k.side] : [k.x0 + off * k.side, y, k.z0 + t * len]);
    let across = 0;
    for (let i = 0; i + 1 < profile.length; i += 1) {
      const [a, b] = [profile[i], profile[i + 1]];
      const wide = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const [out, up] = [(b[1] - a[1]) / wide * k.side, (a[0] - b[0]) / wide];
      const normal = alongX ? [0, up, out] : [out, up, 0];
      const at = pos.length / 3;
      for (const [t, p, v] of [[0, a, across], [1, a, across], [1, b, across + wide], [0, b, across + wide]]) {
        pos.push(...point(t, p[0], p[1]));
        nor.push(...normal);
        uv.push(t * len, v);
      }
      const turn = alongX === (k.side > 0);
      index.push(...(turn ? [at, at + 1, at + 2, at, at + 2, at + 3] : [at, at + 2, at + 1, at, at + 3, at + 2]));
      across += wide;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(index);
  return geo;
}

export function createGround({ core, materials, quality, plan }, site, shared) {
  const s = quality.settings;
  const group = new THREE.Group();
  group.name = "ground";
  const mask = paintMask(site, plan, core.sunDir, s.pbr ? 1536 : 768);
  shared.uMask.value = mask.tex;
  shared.uMaskRect.value.fromArray(mask.rect);
  site.grassAt = mask.grassAt;
  const tex = (rel, opts) => loadTexture(rel, { size: s.textureSize, anisotropy: s.anisotropy, ...opts });
  const { uNoise, uMask, uMaskRect, uFar, uLand } = shared;
  const uniforms = {
    uNoise, uMask, uMaskRect, uFar, uLand, uSoil: { value: null }, uPebbles: { value: null }, uSoilN: { value: null }, uPebblesN: { value: null },
  };

  const rich = s.normalMaps;
  // Without anisotropic filtering the ground blurs a few steps from the eye: a finer level of the pictures is taken.
  const finer = s.anisotropy > 1 ? "" : ", -0.8";
  // The picture of the sky lacks the light that sunny walls and streets throw into the shade; the plain light from
  // above, used without it, is as strong under a crown as beside it: `less` and `sheen` are what is missing there.
  const dim = (less, sheen) => (s.env ? "reflectedLight.indirectDiffuse *= vec3(1.28, 1.22, 1.08) * (1.0 - 0.15 * dark);" : `
    reflectedLight.indirectDiffuse *= 1.0 - ${less} * dark;
    // The pale sky mirrored in rough ground, most of all at a flat angle; without it the colours are too pure.
    reflectedLight.indirectDiffuse += vec3(1.0, 0.95, 0.8) * (0.03 + 0.045 * pow(1.0 - saturate(dot(geometryNormal, geometryViewDir)), 3.0)) * (1.0 - ${sheen} * dark);`);
  const landMaterial = () => {
    const mat = s.pbr ? new THREE.MeshStandardMaterial({ roughness: 0.94, metalness: 0 }) : new THREE.MeshLambertMaterial();
    mat.color.set(0x7c8a4c);
    core.useEnvironment(mat, "day");
    return mat;
  };
  const edits = {
    vertexShader: [["", "varying vec3 vLand; uniform float uFar;"], after("begin_vertex", "vLand = position;"), REACH_OUT],
    fragmentShader: [
      ["", "varying vec3 vLand; uniform vec4 uLand; uniform sampler2D uSoil, uPebbles, uSoilN, uPebblesN;\n#define vGround vLand.xz"],
      after("shadowmap_pars_fragment", BEYOND + MASK + LAWN),
      instead("map_fragment", `
        vec2 spot = vLand.xz;
        vec4 mask4 = groundMask(spot);
        vec4 fine = texture2D(uNoise, spot * 0.31);
        float soilPart = 0.0, pebblePart = 0.0;
        #ifdef USE_MAP
          vec3 lawn = texture2D(map, spot * 0.625${finer}).rgb;
          ${rich ? `
          // A second, turned and larger copy takes over in patches: the eye finds no repeat.
          vec3 lawn2 = texture2D(map, mat2(0.8, 0.6, -0.6, 0.8) * spot * 0.27 + 0.3).rgb;
          lawn = mix(lawn, lawn2, smoothstep(0.38, 0.62, texture2D(uNoise, spot * 0.09).g));` : ""}
          vec3 soil = texture2D(uSoil, spot * 0.53${finer}).rgb;
          vec3 pebbles = texture2D(uPebbles, spot * 0.4545${finer}).rgb;
          ${rich ? "pebbles *= mix(0.7, 1.35, texture2D(uPebbles, mat2(0.6, -0.8, 0.8, 0.6) * spot * 0.093).g / 0.45);" : ""}
          float bright = dot(lawn, vec3(0.4, 0.5, 0.1));
          soilPart = smoothstep(0.34, 0.62, mask4.r + (fine.a - 0.5) * 0.3 + (0.12 - bright) * 1.2);
          float shore = 1.0 - smoothstep(${(WATER_Y + 0.08).toFixed(2)}, ${(WATER_Y + 0.34).toFixed(2)}, vLand.y);
          pebblePart = smoothstep(0.36, 0.6, max(mask4.g, shore) + (fine.a - 0.5) * 0.25 + (dot(pebbles, vec3(0.33)) - 0.3) * 0.35);
          lawn *= lawnTint(spot) * mix(0.82, 1.16, fine.b);
          soil *= mix(0.78, 1.1, fine.g);
          diffuseColor.rgb = mix(mix(lawn, soil, soilPart), pebbles * mix(vec3(0.86, 0.84, 0.78), vec3(1.05, 1.03, 0.98), fine.g), pebblePart);
        #endif
        float wet = 1.0 - smoothstep(${(WATER_Y + 0.03).toFixed(2)}, ${(WATER_Y + 0.2).toFixed(2)}, vLand.y + (fine.g - 0.5) * 0.12);
        diffuseColor.rgb *= mix(1.0, 0.42, wet);
      `),
      ...(s.pbr ? [after("roughnessmap_fragment", "roughnessFactor = mix(roughnessFactor, 0.42, wet);")] : []),
      ...(rich ? [after("normal_fragment_maps", `
        {
          vec3 bump = mix((texture2D(uSoilN, spot * 0.53).xyz * 2.0 - 1.0) * mix(0.35, 0.8, soilPart), (texture2D(uPebblesN, spot * 0.4545).xyz * 2.0 - 1.0) * 1.1, pebblePart);
          normal = normalize(normal + mat3(viewMatrix) * vec3(bump.x, 0.0, -bump.y));
        }`)] : []),
      after("lights_fragment_begin", `
        float dark = groundShade(mask4.b, fine.ba), far = beyondShadowMap() * dark;
        reflectedLight.directDiffuse *= 1.0 - far;
        ${s.pbr ? "reflectedLight.directSpecular *= (1.0 - far) * (1.0 - 0.5 * wet);" : ""}`),
      after("lights_fragment_end", dim(0.1, 0.65)),
    ],
  };
  const land = patch(landMaterial(), `land-${rich}`, uniforms, edits);
  const rim = patch(landMaterial(), `land-rim-${rich}`, uniforms, { ...edits, fragmentShader: [...edits.fragmentShader, ...DISSOLVE] });
  rim.transparent = true;
  landGeometry(site.land).forEach((geo, i) => {
    const mesh = new THREE.Mesh(geo, [land, rim][i]);
    mesh.receiveShadow = true;
    mesh.name = ["land", "land rim"][i];
    if (i) mesh.renderOrder = -899;   // right after the picture of the horizon, before all other transparent things
    group.add(mesh);
  });
  // The mask is stored from the smallest z upwards, like the texture coordinates of the sampler.
  const loading = Promise.all([
    tex("nature/grass_c.webp", { srgb: true }), tex("nature/soil_c.webp", { srgb: true }), tex("materials/ground_pebbles_c.webp", { srgb: true }),
    ...(rich ? [tex("nature/soil_n.jpg"), tex("materials/ground_pebbles_n.jpg")] : []),
  ]).then(([grass, soil, pebbles, soilN, pebblesN]) => {
    for (const mat of [land, rim]) {
      mat.map = grass;
      mat.color.set(0xffffff);
      mat.needsUpdate = true;
    }
    uniforms.uSoil.value = soil;
    uniforms.uPebbles.value = pebbles;
    uniforms.uSoilN.value = soilN || null;
    uniforms.uPebblesN.value = pebblesN || null;
  }).catch(err => console.warn("ground", err.message));

  /** Paving: library stone with dust, wear and the far shadows. `level` puts one layer reliably above another. */
  function paving(name, key, opts, tint, level, extra = "") {
    const mat = materials.surface(name, { variant: `paving-${key}`, ...opts });
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = -level;
    mat.polygonOffsetUnits = -level * 3;
    return patch(mat, `paving-${key}`, { uNoise, uMask, uMaskRect }, {
      vertexShader: [["", "varying vec2 vSpot;"], after("begin_vertex", "vSpot = position.xz;")],
      fragmentShader: [
        ["", "varying vec2 vSpot;"], after("shadowmap_pars_fragment", BEYOND + MASK),
        instead("map_fragment", `
          #ifdef USE_MAP
            diffuseColor *= texture2D(map, vMapUv${finer});
            // Lighter and darker places larger than a few stones would show from above how often the picture repeats.
            diffuseColor.rgb *= textureLod(map, vMapUv, 20.0).rgb / textureLod(map, vMapUv, log2(float(textureSize(map, 0).x)) - 3.0).rgb;
          #endif
          vec4 fine = texture2D(uNoise, vSpot * 0.23 + 0.5);
          float grime = texture2D(uNoise, vSpot * 0.037).r * 0.6 + fine.g * 0.4;
          diffuseColor.rgb *= ${tint} * mix(0.74, 1.2, smoothstep(0.25, 0.75, grime));
          ${extra}`),
        after("lights_fragment_begin", `
          float dark = groundShade(groundMask(vSpot).b, fine.ba), far = beyondShadowMap() * dark;
          reflectedLight.directDiffuse *= 1.0 - far;
          ${s.pbr ? "reflectedLight.directSpecular *= 1.0 - far;" : ""}`),
        after("lights_fragment_end", dim("vec3(0.4, 0.4, 0.27)", 0.88)),
      ],
    });
  }
  const add = (geo, mat, name) => {
    const m = new THREE.Mesh(geo, mat);
    m.receiveShadow = true;
    m.name = name;
    group.add(m);
  };
  shared.cobbles = paving("ground.cobble", "cobble", {}, "vec3(0.9, 0.88, 0.86)", 1);   // the bridge takes it too
  add(flatGeometry(site.paved.cobble, 0.01), shared.cobbles, "cobbles");
  add(flatGeometry([site.plaza], 0.01), paving("ground.plaza", "plaza", {}, "vec3(1.62, 1.72, 2.15)", 1), "plaza");
  // Cut stones of 0.9 x 0.5 m in courses, none quite like the next. Joints finer than a pixel fade instead of growing.
  const slabs = `
    vec2 stone = vec2(0.9, 0.5), pixel = fwidth(vSpot), at = vSpot / stone;
    at.x += 0.5 * mod(floor(at.y), 2.0);
    vec2 edge = (0.5 - abs(fract(at) - 0.5)) * stone;
    vec2 joint = (1.0 - smoothstep(vec2(0.003), 0.006 + pixel, edge)) * min(vec2(1.0), 0.014 / pixel);
    diffuseColor.rgb *= (1.0 - 0.55 * max(joint.x, joint.y)) * mix(0.86, 1.08, fract(sin(dot(floor(at), vec2(12.99, 78.23))) * 43758.5));`;
  // Joints between the kerb stones, one about every metre and a half.
  const joints = `
    #ifdef USE_MAP
      float u = vMapUv.x * 1.6, pixel = fwidth(u);
      diffuseColor.rgb *= 1.0 - 0.5 * (1.0 - smoothstep(0.003, 0.006 + pixel, abs(fract(u) - 0.5))) * min(1.0, 0.014 / pixel);
    #endif`;
  add(flatGeometry(site.paved.slab, 0.012), paving("floor.stone", "slab", { roughness: 1 }, "vec3(2.9, 2.75, 2.5)", 2, slabs), "pavement");
  add(kerbGeometry(site.kerbs), paving("floor.stone", "kerb", { roughness: 1 }, "vec3(3.3, 3.15, 2.85)", 3, s.pbr ? joints : ""), "kerbs");

  return { group, ready: loading, dispose() { mask.tex.dispose(); land.dispose(); rim.dispose(); group.children.forEach(m => m.geometry.dispose()); } };
}
