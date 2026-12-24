// Plants on upright cards: the blades of the lawn around the viewer, reeds at the river, flowers and tufts of long
// grass in the meadows. The lawn is sown cell by cell from the ground mask, denser near the eye than further away.
import { loadJSON, loadTexture } from "../assets.js";
import { LAWN, LAWN_MEAN } from "./ground.js";
import { CROWN_LIGHT, KEEP_ALPHA, after, cutout, instead, patch, softNormal } from "./shade.js";
import { WATER_Y, hash, noise } from "./site.js";

const ATLAS = [2048, 1024];
const KINDS = ["cim_a", "cim_b", "ot", "saz", "papatya", "gelincik", "mor"];
const [SHORT, LONG, TUFT, REED] = [0, 1, 2, 3];
const KIND = Object.fromEntries(KINDS.map((name, i) => [name, i]));
/** How far each kind of clump is drawn, in metres. */
const REACH = { ot: 58, saz: 130, papatya: 42, gelincik: 46, mor: 42 };
/** Lawn: reach in metres, clumps per square metre in front of the feet. */
const SOWN = { medium: { reach: 23, density: 34 }, high: { reach: 34, density: 52 } };
const STRIPS = 3;           // strips of a card in one clump of the lawn
const CELL = 2.5;
const SQUARE = 16;          // the other plants are drawn or left out in squares of this size
const SIZE = 8;             // numbers per instance: x, y, z, turn, kind, scale, rank, tone

/**
 * One instance is one whole card, or a clump of `parts` narrow strips of the card in different directions.
 * position.z tells the strips apart. room: how many instances fit in.
 */
function cardGeometry(room, parts = 1) {
  const geo = new THREE.InstancedBufferGeometry();
  const strips = Array.from({ length: parts }, (_, i) => i);
  geo.setAttribute("position", new THREE.Float32BufferAttribute(strips.flatMap(i => [0, 0, i, 1, 0, i, 1, 1, i, 0, 1, i]), 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(strips.flatMap(() => [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
  geo.setIndex(strips.flatMap(i => [0, 1, 2, 0, 2, 3].map(k => k + i * 4)));
  const buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(room * SIZE), SIZE).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute("aSpot", new THREE.InterleavedBufferAttribute(buffer, 4, 0));
  geo.setAttribute("aLook", new THREE.InterleavedBufferAttribute(buffer, 4, 4));
  geo.instanceCount = 0;
  return geo;
}

/** Fills the instances with lists of plants, one behind the other, as far as there is room. */
function plantInto(geo, lists) {
  const { data } = geo.attributes.aSpot;   // the buffer behind both attributes
  let used = 0;
  for (const list of lists) {
    const part = list.subarray(0, data.array.length - used);
    data.array.set(part, used);
    used += part.length;
  }
  geo.instanceCount = used / SIZE;
  data.clearUpdateRanges();
  data.addUpdateRange(0, used);
  data.needsUpdate = true;
}

/** Everything that stays where it is: reeds, flower beds, planters, and the wild plants of the meadows. */
function clumps(site, plan, share) {
  const out = [];
  const add = (kind, x, z, y, scale, turn, count = 2) => {
    for (let k = 0; k < count; k += 1) out.push(x, y, z, turn + (k * Math.PI) / count + 0.3 * k, KIND[kind], scale, -REACH[kind], hash(x * 50, z * 50, k + 90));
  };
  site.reeds.forEach(r => add("saz", r.x, r.z, r.y, r.s, r.turn));
  site.flowers.forEach(f => add(f.kind, f.x, f.z, site.heightAt(f.x, f.z) + (f.up || 0), f.s, hash(f.x * 90, f.z * 90, 91) * 6.28));
  const { bounds } = plan;
  const step = 2.6;
  for (let i = Math.floor((bounds.minX - 24) / step); i * step < bounds.maxX + 24; i += 1) {
    for (let j = Math.floor((bounds.minZ - 24) / step); j * step < bounds.maxZ + 24; j += 1) {
      if (hash(i, j, 92) > share) continue;
      const x = (i + hash(i, j, 93)) * step;
      const z = (j + hash(i, j, 94)) * step;
      const wild = noise(x / 9, z / 9, 95) * 0.7 + noise(x / 31, z / 31, 96) * 0.5;
      const grass = site.grassAt(x, z);
      if (grass < 0.62 || hash(i, j, 97) > (wild - 0.42) * 2.4) continue;
      const bloom = noise(x / 13 + 40, z / 13, 98);
      const pick = hash(i, j, 99);
      const kind = pick > 0.5 || bloom < 0.55 ? "ot" : bloom < 0.68 ? "papatya" : bloom < 0.8 ? "gelincik" : "mor";
      const near = kind === "ot" ? 1 : 3;
      for (let k = 0; k < near; k += 1) {
        const [px, pz] = [x + (hash(i, j, 100 + k) - 0.5) * 1.3 * (near - 1), z + (hash(i, j, 104 + k) - 0.5) * 1.3 * (near - 1)];
        if (site.grassAt(px, pz) > 0.5) add(kind, px, pz, site.heightAt(px, pz) - 0.03, 0.75 + 0.55 * hash(i, j, 108 + k), pick * 6.28 + k);
      }
    }
  }
  return out;
}

/** The plants of clumps() by the square they stand in, each with the ball around it and how far its plants are drawn. */
function squaresOf(numbers) {
  const squares = new Map();
  for (let at = 0; at < numbers.length; at += SIZE) {
    const plant = numbers.slice(at, at + SIZE);
    const [i, j] = [Math.floor(plant[0] / SQUARE), Math.floor(plant[2] / SQUARE)];
    const key = `${i},${j}`;
    if (!squares.has(key)) squares.set(key, { x: (i + 0.5) * SQUARE, z: (j + 0.5) * SQUARE, low: Infinity, high: -Infinity, reach: 0, plants: [] });
    const square = squares.get(key);
    square.low = Math.min(square.low, plant[1]);
    square.high = Math.max(square.high, plant[1] + 2.2);
    square.reach = Math.max(square.reach, -plant[6]);
    square.plants.push(...plant);
  }
  return Array.from(squares.values(), ({ x, z, low, high, reach, plants }, id) => (
    { id, x, y: (low + high) / 2, z, r: Math.hypot(SQUARE * 0.71 + 0.8, (high - low) / 2), reach, plants: new Float32Array(plants) }));
}

export function createPlants({ core, plan, quality }, site, shared) {
  const s = quality.settings;
  const group = new THREE.Group();
  group.name = "plants";
  const sown = SOWN[s.name] || null;
  const uniforms = {
    uTime: shared.uTime, uViewer: shared.uEye, uNoise: shared.uNoise, uReach: { value: sown ? sown.reach : 1 },
    uCardUv: { value: KINDS.map(() => new THREE.Vector4()) }, uCardSize: { value: KINDS.map(() => new THREE.Vector4()) },
    uCards: { value: null },       // here before the picture is there: three.js reads this list only when it makes the shader
  };

  const mat = s.pbr ? new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.6, metalness: 0 }) : new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  mat.alphaToCoverage = true;
  core.useEnvironment(mat, "day");
  patch(mat, "plants", uniforms, {
    vertexShader: [
      ["", `attribute vec4 aSpot, aLook; uniform vec3 uViewer; uniform float uTime, uReach; uniform sampler2D uNoise;
        uniform vec4 uCardUv[${KINDS.length}], uCardSize[${KINDS.length}];
        varying vec2 vCard; varying vec3 vTone; varying float vUp, vAbove;
        ${LAWN}`],
      instead("begin_vertex", `
        int kind = int(aLook.x + 0.5);
        vec4 area = uCardUv[kind], size = uCardSize[kind];
        float away = distance(uViewer.xz, aSpot.xz);
        bool lawn = aLook.z >= 0.0;
        // Lawn: a card grows out of the ground when its turn comes on the way towards the eye.
        float grown = lawn ? smoothstep(0.0, 0.16, 1.0 - away / uReach - aLook.z) : 1.0 - smoothstep(0.82, 1.0, away / -aLook.z);
        float scale = aLook.y * grown;
        float strip = position.z, wide = lawn ? ${(1 / STRIPS).toFixed(4)} : 1.0;
        float turn = aSpot.w + strip * 2.2;
        vec2 along = vec2(cos(turn), sin(turn));
        vec2 root = aSpot.xz;
        if (lawn) root += 0.13 * vec2(cos(turn * 1.7 + strip), sin(turn * 2.3 - strip));
        float lean = (lawn ? 0.5 : 0.3) * (fract(turn * 7.13) - 0.5);
        // Gusts wander over the meadow; between them the blades only tremble.
        float gust = texture2D(uNoise, root * 0.016 - uTime * vec2(0.031, 0.012)).r;
        float push = (gust - 0.32) * 0.85 + 0.12 * sin(uTime * 2.7 + root.x * 1.7 + root.y * 2.3);
        float high = position.y * size.y * scale * (lawn ? 0.8 + 0.5 * fract(turn * 3.7) : 1.0);
        float across = lawn ? (position.x - 0.5) * wide * size.x * aLook.y : (size.z + position.x * size.x) * scale;
        vec3 transformed = vec3(root.x, aSpot.y, root.y) + vec3(along.x, 0.0, along.y) * across
          + vec3(-along.y * lean, 1.0 - 0.5 * lean * lean, along.x * lean) * high;
        transformed.xz += vec2(0.78, 0.36) * push * position.y * high * ${s.pbr ? "0.5" : "0.3"};
        if (scale <= 0.001) transformed = vec3(0.0, -1e4, 0.0);
        vCard = vec2(mix(area.x, area.z, lawn ? (mod(strip + floor(aSpot.w * 9.0), ${STRIPS.toFixed(1)}) + position.x) * wide : position.x), mix(area.y, area.w, position.y));
        vUp = position.y;
        vAbove = transformed.y - ${WATER_Y.toFixed(3)};
        vTone = lawn ? ${LAWN_MEAN} * lawnTint(aSpot.xz) * (0.86 + 0.34 * aLook.w) / vec3(0.077, 0.104, 0.027) : mix(vec3(0.82, 0.86, 0.8), vec3(1.2, 1.14, 1.0), aLook.w) * size.w;`),
    ],
    fragmentShader: [
      ["", "varying vec2 vCard; varying vec3 vTone; varying float vUp, vAbove; uniform sampler2D uCards;"],
      instead("map_fragment", `
        diffuseColor = texture2D(uCards, vCard);
        // Reeds end at the surface: the foot of a card, seen through the water, looks like a pane of glass.
        diffuseColor.a = min(diffuseColor.a, 0.5 + 8.0 * vAbove);
        ${cutout(ATLAS, { uv: "vCard" })}
        diffuseColor.rgb *= vTone;
        float skyReach = mix(0.5, 0.92, smoothstep(0.0, 0.75, vUp)), sunReach = mix(0.45, 0.95, smoothstep(0.0, 0.8, vUp)), leafy = 0.5;`),
      softNormal(), KEEP_ALPHA, ...CROWN_LIGHT,
      // All blades share the upright normal, so against the sun the whole lawn would mirror it at once.
      ...(s.pbr ? [after("lights_fragment_begin", "reflectedLight.directSpecular *= 0.25;")] : []),
    ],
  });

  const add = (geo, name) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  // ---- reeds, flowers and tufts ----
  const numbers = clumps(site, plan, s.pbr ? 1 : 0.35);
  const squares = squaresOf(numbers);
  const wild = add(cardGeometry(numbers.length / SIZE), "clumps");
  let shown = "";
  function gather(eye) {
    if (shown && !shared.view.moved) return;
    const wanted = squares.filter(q => Math.hypot(q.x - eye.x, q.z - eye.z) < q.reach + q.r && shared.view.sees(q.x, q.y, q.z, q.r));
    const now = `${wanted.map(q => q.id)}`;
    if (now === shown) return;
    shown = now;
    plantInto(wild.geometry, wanted.map(q => q.plants));
  }

  // ---- lawn ----
  const lawn = sown ? add(cardGeometry(s.grass, STRIPS), "lawn") : null;
  const cells = new Map();
  /** The cards of one cell, sorted by rank: the first ones stay longest when the eye moves away. */
  function sow(i, j) {
    const key = `${i},${j}`;
    if (cells.has(key)) return cells.get(key);
    const out = [];
    const n = Math.round(sown.density * CELL * CELL);
    for (let k = 0; k < n; k += 1) {
      const x = (i + hash(i * 71 + k, j, 111)) * CELL;
      const z = (j + hash(i, j * 71 + k, 112)) * CELL;
      const grass = site.grassAt(x, z);
      if (grass < 0.12 || hash(i * 13 + k, j * 7, 113) > grass * 1.5) continue;
      const wild = grass > 0.6 && noise(x / 4.5, z / 4.5, 114) > 0.5;
      const turn = hash(i + k * 5, j * 3, 115) * 6.283;
      out.push(x, site.heightAt(x, z) - 0.008, z, turn, wild ? LONG : SHORT, (0.75 + 0.6 * hash(k, i * 9 + j, 116)) * (0.55 + 0.5 * grass), k / n, hash(k * 3, i + j * 11, 117));
    }
    const cards = new Float32Array(out);
    if (cells.size > 1200) cells.clear();
    cells.set(key, cards);
    return cards;
  }

  let last = "";
  function mow(eye) {
    const ground = site.heightAt(eye.x, eye.z);
    lawn.visible = eye.y - ground < 11;
    if (!lawn.visible || (last && !shared.view.moved)) return;
    const wanted = [];
    const n = Math.ceil(sown.reach / CELL);
    const [ci, cj] = [Math.floor(eye.x / CELL), Math.floor(eye.z / CELL)];
    for (let i = ci - n; i <= ci + n; i += 1) {
      for (let j = cj - n; j <= cj + n; j += 1) {
        const [x, z] = [(i + 0.5) * CELL, (j + 0.5) * CELL];
        const near = Math.max(0, Math.hypot(x - eye.x, z - eye.z) - CELL * 0.71);
        if (near >= sown.reach) continue;
        // The ball grows with the distance to leave room for the slope of the land.
        if (shared.view.sees(x, ground, z, CELL * 0.8 + near * 0.12)) wanted.push([near, i, j, Math.ceil((1 - near / sown.reach) * 12) / 12]);
      }
    }
    const now = wanted.map(w => `${w[1]},${w[2]},${w[3]}`).join(";");
    if (now === last) return;
    last = now;
    wanted.sort((a, b) => a[0] - b[0]);
    plantInto(lawn.geometry, wanted.map(([, i, j, share]) => {
      const cards = sow(i, j);
      let use = cards.length / SIZE;
      while (use > 0 && cards[(use - 1) * SIZE + 6] > share) use -= 1;
      return cards.subarray(0, use * SIZE);
    }));
  }

  group.visible = false;
  const ready = Promise.all([loadJSON("nature/cards.json"), loadTexture("nature/leaves.webp", { srgb: true, wrap: "clamp", anisotropy: Math.min(4, s.anisotropy) })]).then(([cards, tex]) => {
    uniforms.uCards.value = tex;
    KINDS.forEach((name, i) => {
      const { uv, size, left } = cards[name];
      uniforms.uCardUv.value[i].fromArray(uv);
      uniforms.uCardSize.value[i].set(size[0], size[1], left, i === TUFT ? 0.9 : i === REED ? 1.15 : 1);
    });
    group.visible = true;
  }).catch(err => console.warn("plants", err.message));

  return {
    group, ready,
    update(dt, now, eye) {
      if (!group.visible) return;
      gather(eye);
      if (lawn) mow(eye);
    },
    dispose() { group.children.forEach(m => m.geometry.dispose()); mat.dispose(); },
  };
}
