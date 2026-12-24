// Trees, bushes and hedges: detailed models near the eye, light ones further away, pictures of the same models beyond
// (impostors.js). The models carry their own light: every vertex knows how much sky and how much sun reaches it
// from any side, so a crown shades itself at any distance.
import { loadGLB, loadJSON, loadTexture } from "../assets.js";
import { createFarTrees } from "./impostors.js";
import { BEYOND, CROWN_LIGHT, DITHER, KEEP_ALPHA, LEAF_TONE, after, cutout, instead, patch, softNormal } from "./shade.js";

const ATLAS = [2048, 1024];
const BARK = 1.3;          // metres that the picture of the plane tree's bark covers

/** near, light: how far the detailed and the light model are used, in metres. shadow: reach of shadow casters. */
const REACH = {
  low: { near: 0, light: 22, shadow: 0 },
  medium: { near: 23, light: 56, shadow: 37 },
  high: { near: 34, light: 92, shadow: 45 },
};
/** bark: surface of the trunk ("own" = the pale flakes of the plane tree). size: small plants change earlier. */
const PLANTS = {
  cinar: { bark: "own", size: 1 }, cam: { bark: "bark.pine", size: 1 }, servi: { bark: "bark.pine", size: 0.85 },
  zeytin: { bark: "bark.plane", size: 0.7 }, erguvan: { bark: "bark.plane", size: 0.7 }, cali: { size: 0.42 }, cit: { size: 0.42 },
};
const TREES = ["cinar", "cam", "servi", "zeytin", "erguvan"];

const VERTEX_HEAD = `
  attribute vec4 color; attribute vec4 _light; attribute float aFade;
  uniform float uTime; uniform vec3 uSun;
  varying vec4 vShade; varying float vLeaf; varying float vFade;`;
/** Slow sway of the whole tree, quick flutter of the leaves. */
const WIND = `
  #include <begin_vertex>
  {
    float phase = dot(instanceMatrix[3].xz, vec2(0.13, 0.17));
    float gust = 0.62 + 0.38 * sin(uTime * 0.43 + phase);
    transformed.xz += gust * 0.0009 * position.y * position.y * vec2(sin(uTime * 0.93 + phase), cos(uTime * 0.71 + phase * 1.3));
    transformed += color.g * gust * 0.032 * vec3(sin(uTime * 2.3 + position.y * 1.9 + phase), 0.6 * sin(uTime * 3.1 + position.x * 2.3), cos(uTime * 2.7 + position.z * 2.1));
  }`;
const VERTEX_LIGHT = `
  {
    vec3 sun = normalize(transpose(mat3(instanceMatrix)) * uSun);
    vShade = vec4(color.r, clamp(_light.x + dot(_light.yzw, sun), 0.0, 1.0), color.b, position.y);
    vLeaf = color.a;
    vFade = aFade;
  }`;
const FRAGMENT_HEAD = `varying vec4 vShade; varying float vLeaf; varying float vFade;${DITHER}`;
/** Trunks are darker near the ground. */
const FOOT = "mix(vec3(0.72, 0.68, 0.6), vec3(1.0), smoothstep(0.0, 1.8, vShade.w))";

/** Each tree is a little slimmer or wider, cooler and darker or warmer and lighter than the next one. */
export const widthOf = (t) => 0.94 + 0.12 * ((t.tint * 7.3) % 1);
export const tintOf = ({ tint: k }) => [0.86 + 0.26 * k, 0.9 + 0.17 * k, 0.94 - 0.08 * k];
/** A tree changes its level of detail within a third of a second, and only after some way, so nothing flickers. */
const CHANGE = 3;
const SLACK = 2.5;

/** Model data (quantized and interleaved in the file) as plain floats in metres, moved to where the file puts the mesh. */
function geometryOf(gltf, name) {
  const node = gltf.scene.getObjectByName(name);
  node.updateWorldMatrix(true, false);
  const geo = new THREE.BufferGeometry();
  for (const [key, from] of Object.entries(node.geometry.attributes)) {
    const size = from.itemSize;
    const get = ["getX", "getY", "getZ", "getW"].slice(0, size);
    const out = new Float32Array(from.count * size);
    for (let i = 0; i < from.count; i += 1) for (let k = 0; k < size; k += 1) out[i * size + k] = from[get[k]](i);
    geo.setAttribute(key, new THREE.BufferAttribute(out, size));
  }
  geo.setIndex(node.geometry.index);
  return geo.applyMatrix4(node.matrixWorld);
}

/** Puts b behind a in the same buffers; `split` is the first index of b. */
function joined(a, b) {
  const geo = new THREE.BufferGeometry();
  const count = a.attributes.position.count;
  for (const [key, { array, itemSize }] of Object.entries(a.attributes)) {
    const both = new Float32Array(array.length + b.attributes[key].array.length);
    both.set(array);
    both.set(b.attributes[key].array, array.length);
    geo.setAttribute(key, new THREE.BufferAttribute(both, itemSize));
  }
  geo.setIndex([...a.index.array, ...Array.from(b.index.array, i => i + count)]);
  return { geo, split: a.index.count };
}

export function createTrees({ core, materials, quality }, site, shared) {
  const s = quality.settings;
  const reach = REACH[s.name] || REACH.medium;
  const group = new THREE.Group();
  group.name = "trees";
  const uniforms = { uTime: shared.uTime, uSun: shared.uSun, uOpen: shared.uOpen };
  const stands = [];        // one per species
  const own = [];           // materials that the library does not know
  let leaves = null;
  let far = null;
  let gone = false;

  /** Leaves, and the bark of the light models; barks: pictures of the pale, the dark and the pine bark. */
  function leafMaterial(cards, barks) {
    const params = { map: leaves, side: THREE.DoubleSide, color: 0xffffff };
    const mat = s.pbr ? new THREE.MeshStandardMaterial({ ...params, roughness: 0.62, metalness: 0 }) : new THREE.MeshLambertMaterial(params);
    mat.alphaToCoverage = true;
    core.useEnvironment(mat, "day");
    own.push(mat);
    // A strip of bark in the picture of the leaves is too coarse near the eye, so it only tells which bark is meant.
    // times: how often the real picture goes around a trunk; metres: height that it covers.
    const [u0, , u1] = cards.bark_cinar.uv;
    const real = (name, times, metres) => `texture2D(${name}, vec2(vMapUv.x * ${(times / (u1 - u0)).toFixed(2)}, vShade.w * ${(1 / metres).toFixed(3)})).rgb`;
    const upTo = (strip) => `vMapUv.x < ${(cards[strip].uv[2] + 0.002).toFixed(4)}`;
    const [uPale, uDark, uPine] = barks.map(value => ({ value }));
    return patch(mat, "leaf", { ...uniforms, uPale, uDark, uPine }, {
      vertexShader: [["", VERTEX_HEAD], instead("begin_vertex", WIND), after("fog_vertex", VERTEX_LIGHT)],
      fragmentShader: [
        ["", `${FRAGMENT_HEAD} uniform sampler2D uPale, uDark, uPine;`], KEEP_ALPHA, softNormal(), ...CROWN_LIGHT,
        // A card seen from its edge would show as a streak, so it fades out there; the large cards of the light
        // models need that earlier where they stand close to the eye.
        after("map_fragment", `
          if (fadedOut(vFade) || (vLeaf > 0.5 && inTheWay(vViewPosition))) discard;
          if (vLeaf > 0.5) {
            vec3 flatNormal = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
            diffuseColor.a *= smoothstep(${reach.near ? "0.2, 0.48" : "0.24, 0.52"}, abs(dot(flatNormal, normalize(vViewPosition))));
          }
          ${cutout(ATLAS)}
          if (vLeaf < 0.5) {
            diffuseColor.rgb = ${upTo("bark_cinar")} ? ${real("uPale", 2, BARK)} : ${upTo("bark_dark")} ? ${real("uDark", 1, 2.2)} : ${real("uPine", 1, 2)};
            diffuseColor.rgb *= ${FOOT};
          }
          float skyReach = vShade.x, sunReach = vShade.y, leafy = vLeaf, tone = vShade.z;
          diffuseColor.rgb *= mix(vec3(1.0), ${LEAF_TONE}, leafy);`),
      ],
    });
  }

  /** The plane tree has its own bark: pale flakes above, darker and rougher near the ground. */
  function planeBark(map, normalMap) {
    for (const t of [map, normalMap]) t?.repeat.set(1 / BARK, 1 / BARK);
    const mat = materials.copyOf(materials.plain({ color: 0xffffff, roughness: 0.88, variant: "plane-bark" }), { map, normalMap });
    core.useEnvironment(mat, "day");
    return mat;
  }

  function barkMaterial(mat) {
    return patch(mat, "bark", uniforms, {
      vertexShader: [["", VERTEX_HEAD], instead("begin_vertex", WIND), after("fog_vertex", VERTEX_LIGHT)],
      fragmentShader: [
        ["", FRAGMENT_HEAD], after("shadowmap_pars_fragment", BEYOND),
        after("map_fragment", `
          if (fadedOut(vFade)) discard;
          diffuseColor.rgb *= ${FOOT};`),
        // Trunks stand in the green twilight of the crown: the ground and the leaves around throw light back.
        after("lights_fragment_begin", `
          reflectedLight.directDiffuse *= mix(1.0, vShade.y, beyondShadowMap());
          ${s.pbr ? "reflectedLight.directSpecular *= vShade.y * 0.6;" : ""}`),
        after("lights_fragment_end", `
          reflectedLight.indirectDiffuse *= mix(0.62, 1.0, vShade.x) * vec3(1.55, 1.5, 1.2);
          ${s.pbr ? "reflectedLight.indirectSpecular *= vShade.x;" : ""}`),
      ],
    });
  }

  /** Depth picture of the leaves for the shadow map, with the same wind. */
  function leafDepth() {
    const mat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: leaves, side: THREE.DoubleSide });
    own.push(mat);
    return patch(mat, "leaf-depth", uniforms, {
      vertexShader: [["", "attribute vec4 color; uniform float uTime;"], instead("begin_vertex", WIND)],
      fragmentShader: [after("map_fragment", cutout(ATLAS, { soft: false }))],
    });
  }

  /** One species: `near` draws the detailed model and casts the shadows of the light one, `light` the light model. */
  function plant(kind, list, gltf, mats) {
    const n = list.length;
    const { bark, size } = PLANTS[kind];
    const { geo, split } = joined(geometryOf(gltf, `${kind}_leaf`), geometryOf(gltf, `${kind}_light`));
    const all = geo.index.count;
    const matrices = new Float32Array(n * 16);
    const tints = new Float32Array(n * 3);
    const m = new THREE.Matrix4();
    const turn = new THREE.Quaternion();
    list.forEach((t, i) => {
      turn.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, t.turn);
      const wide = t.s * widthOf(t);
      m.compose(new THREE.Vector3(t.x, t.y, t.z), turn, new THREE.Vector3(wide, t.s, wide)).toArray(matrices, i * 16);
      tints.set(tintOf(t), i * 3);
    });

    function mesh(geometry, material, from, to, share = null) {
      const g = new THREE.BufferGeometry();
      Object.entries(geometry.attributes).forEach(([name, a]) => g.setAttribute(name, a));
      g.setIndex(geometry.index);
      g.setDrawRange(from, to - from);
      g.setAttribute("aFade", share?.geometry.attributes.aFade || new THREE.InstancedBufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage));
      const out = new THREE.InstancedMesh(g, material, share ? 0 : n);
      if (share) {
        out.instanceMatrix = share.instanceMatrix;
        out.instanceColor = share.instanceColor;
      } else {
        out.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        out.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
      }
      out.count = 0;
      out.frustumCulled = false;
      out.receiveShadow = true;
      out.matrixAutoUpdate = false;
      out.name = kind;
      group.add(out);
      return out;
    }
    // level: 0 detailed, 1 light, 2 picture; blend: how far the change to it has come, 1 = done; from: level before.
    const stand = { kind, list, near: null, bark: null, light: mesh(geo, mats.leaf, split, all), casters: 0, drawn: 0, state: list.map(() => ({ level: -1, from: -1, blend: 1 })) };
    if (reach.near) {
      stand.near = mesh(geo, mats.leaf, 0, split);
      if (bark) stand.bark = mesh(geometryOf(gltf, `${kind}_bark`), mats.bark(bark), 0, Infinity, stand.near);
      stand.near.castShadow = s.shadows > 0;
      stand.near.customDepthMaterial = mats.depth;
      // The shadow map also takes trees that the camera does not see, and always the light model.
      stand.near.onBeforeShadow = () => { stand.near.count = stand.casters; stand.near.geometry.setDrawRange(split, all - split); };
      stand.near.onAfterShadow = () => { stand.near.count = stand.drawn; stand.near.geometry.setDrawRange(0, split); };
    }

    /** Fills a mesh with the trees `ids`; fades[k] belongs to ids[k]. */
    function fill(target, ids, fades) {
      const to = target.instanceMatrix.array;
      const colour = target.instanceColor.array;
      const fade = target.geometry.attributes.aFade;
      ids.forEach((id, k) => {
        for (let j = 0; j < 16; j += 1) to[k * 16 + j] = matrices[id * 16 + j];
        for (let j = 0; j < 3; j += 1) colour[k * 3 + j] = tints[id * 3 + j];
        fade.array[k] = fades[k];
      });
      target.instanceMatrix.needsUpdate = true;
      target.instanceColor.needsUpdate = true;
      fade.needsUpdate = true;
    }
    stand.nearReach = reach.near * size;
    stand.lightReach = kind === "cali" || kind === "cit" ? reach.light * 1.5 : reach.light;
    stand.fill = fill;
    return stand;
  }

  const before = new THREE.Vector3(1e6, 0, 0);
  let ready = false;
  let changing = true;      // some tree is between two levels of detail

  /** Level that suits a tree at this distance; a tree keeps its level for some metres beyond the border. */
  function levelAt(stand, flat, lifted, now) {
    const slack = (level) => (now >= 0 && now <= level ? SLACK : 0);
    if (stand.near && flat + lifted < stand.nearReach + slack(0)) return 0;
    return flat < stand.lightReach + slack(1) ? 1 : 2;
  }

  /** Decides how each tree is drawn and fills the lists of the meshes. */
  function sort(stand, eye, dt, jumped) {
    const { list, near, light, state } = stand;
    const lifted = Math.max(0, eye.y - 6);  // from above everything is far away
    const drawn = [];
    const drawnFade = [];
    const hidden = [];
    const lit = [];
    const litFade = [];
    for (let i = 0; i < list.length; i += 1) {
      const t = list[i];
      const s1 = state[i];
      const flat = Math.hypot(t.x - eye.x, t.z - eye.z);
      const level = levelAt(stand, flat, lifted, s1.level);
      if (level !== s1.level) Object.assign(s1, { from: s1.level, level, blend: s1.level < 0 || jumped ? 1 : 0 });
      s1.blend = Math.min(1, s1.blend + dt * CHANGE);
      if (s1.blend < 1) changing = true;
      // The coming level draws a growing share of the pixels, the one before the rest (negative).
      const share = (l) => (s1.level === l ? s1.blend : s1.from === l && s1.blend < 1 ? -s1.blend : 0);
      stand.onPicture?.(i, share(2));
      if (level === 2 && s1.blend === 1 && flat > reach.shadow) continue;
      const seen = shared.view.sees(t.x, t.y + t.h * 0.5, t.z, Math.max(t.r, t.h * 0.5) * 1.15);
      const inner = near ? share(0) : 0;
      const middle = share(1);
      if (seen && inner) { drawn.push(i); drawnFade.push(inner); } else if (near && flat < reach.shadow) hidden.push(i);
      if (seen && middle) { lit.push(i); litFade.push(middle); }
    }
    if (near) {
      stand.casters = drawn.length + hidden.length;
      stand.fill(near, [...drawn, ...hidden], [...drawnFade, ...hidden.map(() => 1)]);
      near.count = drawn.length;
      if (stand.bark) stand.bark.count = drawn.length;
    }
    stand.drawn = drawn.length;
    stand.fill(light, lit, litFade);
    light.count = lit.length;
  }

  const loading = Promise.all([
    loadGLB("nature/trees.glb"), loadTexture("nature/leaves.webp", { srgb: true, wrap: "clamp", anisotropy: Math.min(4, s.anisotropy) }),
    loadJSON("nature/cards.json"), s.normalMaps ? loadTexture("nature/bark_n.jpg", { anisotropy: s.anisotropy }) : null,
    ...["nature/bark_c.webp", "materials/bark_plane_c.webp", "materials/bark_pine_c.webp"].map(rel => loadTexture(rel, { srgb: true, size: s.textureSize, anisotropy: s.anisotropy })),
  ])
    .then(([gltf, tex, cards, relief, ...pictures]) => {
      if (gone) return;       // closed while loading: nobody would clear away what is made here
      leaves = tex;
      const barks = new Map();
      const mats = {
        leaf: leafMaterial(cards, pictures), depth: s.shadows ? leafDepth() : undefined,
        bark: (name) => {
          if (!barks.has(name)) barks.set(name, barkMaterial(name === "own" ? planeBark(pictures[0], relief) : materials.surface(name, { variant: "tree" })));
          return barks.get(name);
        },
      };
      const lists = { cali: site.bushes.map(b => ({ ...b, y: site.heightAt(b.x, b.z) + (b.up ? b.up - 0.03 : -0.3 * b.s), r: 0.7 * b.s, h: 1.1 * b.s, tint: (b.turn * 1.7) % 1 })),
        cit: site.hedges.map((b, i) => ({ ...b, y: 0, s: 1, r: 0.7, h: 0.95, turn: b.turn + (i % 2) * Math.PI, tint: 0.35 + 0.3 * ((b.x * 0.37 + b.z * 0.61) % 1) })) };
      for (const kind of TREES) lists[kind] = site.trees.filter(t => t.kind === kind);
      for (const [kind, list] of Object.entries(lists)) if (list.length) stands.push(plant(kind, list, gltf, mats));
      far = createFarTrees({ core, quality }, site, shared, TREES.map(kind => ({ kind, geometry: geometryOf(gltf, `${kind}_light`) })), leaves);
      group.add(far.mesh);
      for (const stand of stands) if (TREES.includes(stand.kind)) stand.onPicture = far.fader(stand.list);
      ready = true;
    }).catch(err => console.warn("trees", err.message));

  return {
    group, ready: loading,
    update(dt, now, eye) {
      if (!ready || !(shared.view.moved || changing)) return;
      const jumped = before.distanceTo(eye) > 6;
      before.copy(eye);
      changing = false;
      stands.forEach(stand => sort(stand, eye, dt, jumped));
    },
    dispose() {
      gone = true;
      far?.dispose();
      own.forEach(m => m.dispose());
      stands.forEach(({ near, bark, light }) => [near, bark, light].forEach(m => { m?.geometry.dispose(); m?.dispose(); }));
    },
  };
}
