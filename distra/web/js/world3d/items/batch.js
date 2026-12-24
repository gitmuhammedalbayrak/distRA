// Joins the furniture of a room into a few meshes: a room with forty things would otherwise cost some two hundred draw
// calls. "near" keeps the real surfaces, one mesh per surface: tints, shine and glow go into the vertices, so that all
// wood is one mesh and all paint, plastic and metal another. "far" is the light version of the models: wood, carpets, task
// boards, and one mesh with the average colours of the other surfaces and small copies of the pictures. Without a graphics
// card "near" is made in the same way.
import { loadJSON } from "../assets.js";
import { evenCloth, inFolds } from "./cloth.js";
import { touch } from "./plane.js";
import { createSheet } from "./sheet.js";

const HANDS = { akrep: 12, yelkovan: 1 };   // of a clock, with the hours of one turn
const CARPET = /hali-(usak|konya)/;
const SMOOTH = /^(masa|dolap|raf|koltuk|yatak|sandalye-ahsap)/;  // on their big faces one would see the edges of a light version
// Carpets come in other wool too: these matrices leave the cream of the woven pictures and turn their red and navy into
// blue and brown, green and brown, gold and navy.
const DYES = {
  lacivert: [-0.096, 0.738, 1.917, 0.125, 1.179, -0.214, 0.52, -0.037, 0.174],
  zumrut: [0.006, 1.247, 0.387, 0.256, 0.969, -0.212, 0.142, 0.531, -0.023],
  altin: [1.148, -0.042, 0.295, 0.468, 0.719, 0.023, 0.037, 0.344, 0.779],
};

const SLICE = 8;                         // milliseconds of work between two pictures of the page
const HURRY = 100;                       // the same while somebody looks into an empty room
let since = 0;                           // when the work of this moment has begun, 0 in between
/** Lets the page draw a picture when all rooms in work have taken their time. */
function pause(slice) {
  if (!since) {
    since = performance.now();
    setTimeout(() => { since = 0; }, 0);
  }
  return performance.now() - since < slice ? null : new Promise((resolve) => { setTimeout(resolve, 0); });
}

/** Plain arrays of a geometry; the models of the furniture store them packed. */
const unpacked = new WeakMap();
function arraysOf(geometry) {
  if (!unpacked.has(geometry)) {
    const read = (name, size, fallback) => {
      const a = geometry.attributes[name];
      const n = geometry.attributes.position.count;
      const out = new Float32Array(n * size).fill(fallback);
      if (a) {
        const get = [i => a.getX(i), i => a.getY(i), i => a.getZ(i)];
        for (let i = 0; i < n; i += 1) for (let c = 0; c < size; c += 1) out[i * size + c] = get[c](i);
      }
      return out;
    };
    unpacked.set(geometry, {
      count: geometry.attributes.position.count, index: geometry.index.array, position: read("position", 3, 0), normal: read("normal", 3, 0),
      uv: read("uv", 2, 0), uv1: geometry.attributes.uv1 ? read("uv1", 2, 0) : null, color: read("color", 3, 1),
    });
  }
  return unpacked.get(geometry);
}

/** The same arrays with a back: in a mesh of many things some are seen from both sides, but cloth has a back of its own. */
const backed = new WeakMap();
function withBack(a) {
  if (!backed.has(a)) {
    const twice = (list, sign = 1) => Float32Array.from({ length: list.length * 2 }, (_, i) => (i < list.length ? list[i] : sign * list[i - list.length]));
    const index = new Uint32Array(a.index.length * 2);
    index.set(a.index);
    for (let i = 0; i < a.index.length; i += 3) [0, 2, 1].forEach((c, k) => { index[a.index.length + i + k] = a.index[i + c] + a.count; });
    backed.set(a, { count: a.count * 2, index, position: twice(a.position), normal: twice(a.normal, -1), uv: twice(a.uv), uv1: null, color: twice(a.color) });
  }
  return backed.get(a);
}

/**
 * One geometry from parts {arrays, place: {x, y, z, cos, sin, scale}, tint, shine, frame (part of the picture that is
 * theirs), folds (is it the cloth of a curtain?), id}; `spans` tells which indices belong to whom.
 */
function join(parts) {
  const count = parts.reduce((n, p) => n + p.arrays.count, 0);
  const size = parts.reduce((n, p) => n + p.arrays.index.length, 0);
  const position = new Float32Array(count * 3);
  const normal = new Int8Array(count * 4);
  const uv = new Float32Array(count * 2);
  const uv1 = parts.some(p => p.arrays.uv1) ? new Float32Array(count * 2) : null;
  const color = new Uint16Array(count * 4).fill(65535);    // dark colours need more than eight bits
  const shine = parts[0].shine ? new Uint8Array(count * 4) : null;
  const index = count > 65535 ? new Uint32Array(size) : new Uint16Array(size);
  const spans = [];
  let v = 0;
  let n = 0;
  for (const { arrays: a, place: { x, y, z, cos, sin, scale: [sx, sy, sz] }, tint, shine: look, frame, folds, id } of parts) {
    for (let i = 0; i < a.count; i += 1) {
      const px = a.position[i * 3] * sx;
      const pz = a.position[i * 3 + 2] * sz;
      const o = v + i;
      position[o * 3] = px * cos + pz * sin + x;
      position[o * 3 + 1] = a.position[i * 3 + 1] * sy + y;
      position[o * 3 + 2] = pz * cos - px * sin + z;
      const nx = a.normal[i * 3] / sx;                       // stretching a thing makes its slopes flatter
      const ny = a.normal[i * 3 + 1] / sy;
      const nz = a.normal[i * 3 + 2] / sz;
      const full = 127 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      normal[o * 4] = (nx * cos + nz * sin) * full;
      normal[o * 4 + 1] = ny * full;
      normal[o * 4 + 2] = (nz * cos - nx * sin) * full;
      for (let c = 0; c < 3; c += 1) {
        const shade = a.color[i * 3 + c];
        color[o * 4 + c] = Math.min(1, (folds ? inFolds(shade, tint[c]) : shade) * tint[c]) * 65535;
      }
      if (shine) for (let c = 0; c < 3; c += 1) shine[o * 4 + c] = look[c] * 255;
      for (let c = 0; c < 2; c += 1) uv[o * 2 + c] = frame ? frame[c] + Math.min(1, Math.max(0, a.uv[i * 2 + c])) * frame[c + 2] : a.uv[i * 2 + c];
    }
    if (a.uv1) uv1.set(a.uv1, v * 2);
    for (let i = 0; i < a.index.length; i += 1) index[n + i] = a.index[i] + v;
    spans.push({ id, start: n, count: a.index.length });
    v += a.count;
    n += a.index.length;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normal, 4, true));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geometry.setAttribute("color", new THREE.BufferAttribute(color, 4, true));
  if (uv1) geometry.setAttribute("uv1", new THREE.BufferAttribute(uv1, 2));
  if (shine) geometry.setAttribute("shine", new THREE.BufferAttribute(shine, 4, true));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  return { geometry, spans };
}

const WHITE = [1, 1, 1];
const GLOW = 4;                          // greatest glow that `shine` can hold
const SCREEN = 0.25;                     // share of the light in the room that a screen throws back
const CLOTH = [0.9, 0, 0];               // its shine

/**
 * Makes a material read what comes from the vertices inside of the triangles. Beside a thin one, such as the flank of a
 * fold in a curtain, it would be far too much of a colour or of light: things get dark and bright dots.
 */
function readInside(shader) {
  shader.vertexShader = `#undef varying\n#define varying centroid out\n${shader.vertexShader}`;
  shader.fragmentShader = `#undef varying\n#define varying centroid in\n${shader.fragmentShader}`;
}

/**
 * The low tier has one sun and one sky for everything. In a room that sun would light one side of all things and leave the
 * other to the cold light of the sky; this makes it the soft and warm light that walls throw back.
 */
function lightOfRoom(shader) {
  shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
    reflectedLight.directDiffuse *= 0.55;
    reflectedLight.indirectDiffuse *= vec3(1.9, 1.65, 1.35);`);
}

/** Makes a material take roughness, metalness and glow from the attribute `shine` of the vertices; `before` changes it too. */
function shineFromVertices(mat, before) {
  mat.onBeforeCompile = (shader) => {
    before(shader);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec3 shine;\nvarying vec3 vShine;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvShine = shine;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vShine;")
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = vShine.x;")
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = vShine.y;")
      .replace("#include <emissivemap_fragment>", `totalEmissiveRadiance += diffuseColor.rgb * vShine.z * ${GLOW.toFixed(1)};`);
  };
  mat.customProgramCacheKey = () => "shine";
}

export function createBatcher(world) {
  const { core, materials, furniture } = world;
  const settings = world.quality.settings;
  const shadows = settings.shadows > 0;
  const simple = !settings.pbr;          // what the materials are made for, also if the page changes to the low tier later
  const adapt = simple ? (shader) => { readInside(shader); lightOfRoom(shader); } : readInside;
  const casterMaterial = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  const sheet = createSheet(settings.anisotropy);
  const plain = materials.plain({ indoor: true, vertexColors: true, alphaTest: 0.42, variant: "items" });   // one looks through between fringes
  plain.map = sheet.texture;
  shineFromVertices(plain, adapt);
  let library = {};
  const libraryReady = loadJSON("materials/manifest.json").then((m) => { library = m; }).catch(() => {});

  // --- which mesh a part goes to ----------------------------------------------------------------------------------------
  const alone = mat => ({ key: mat.uuid, mat, tint: WHITE, picture: true });
  /** The mesh of everything that needs no picture of its own or only a small one, which is on the sheet. */
  function together(mat, tint, image) {
    const screen = image && !mat.map;
    const glow = mat.emissive?.getHex() ? mat.emissiveIntensity : 0;
    return {
      key: "plain", mat: plain, frame: image ? sheet.frameOf(image) : sheet.blank, tint: screen ? [SCREEN, SCREEN, SCREEN] : tint,
      shine: [mat.roughness ?? 0.6, mat.metalness ?? 0, glow / (screen ? SCREEN : 1) / GLOW],
    };
  }

  /** Untinted twin of a surface of the library; the tint of the original goes into the vertices. */
  const twins = new Map();
  function untinted(mat) {
    const { neutral, mean } = library[mat.name];
    const id = [mat.name, mat.roughness, mat.normalScale?.x, mat.side].join("|");
    if (!twins.has(id)) {
      const twin = materials.copyOf(mat);
      twin.color.setScalar(neutral ? 1 / mean[0] : 1);
      twin.onBeforeCompile = adapt;
      twin.customProgramCacheKey = () => "inside";
      core.useEnvironment(twin, "room");
      twins.set(id, twin);
    }
    const twin = twins.get(id);
    return { key: id, mat: twin, tint: mat.color.toArray().map((c, i) => c / twin.color.toArray()[i]) };
  }
  function carpet(mat, dye) {
    if (!DYES[dye]) return alone(mat);
    const id = `${mat.uuid}|${dye}`;
    if (!twins.has(id)) {
      const twin = materials.copyOf(mat);
      twin.onBeforeCompile = (shader) => {
        mat.onBeforeCompile(shader);
        shader.uniforms.dye = { value: new THREE.Matrix3().set(...DYES[dye]) };
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nuniform mat3 dye;")
          .replace("#include <alphatest_fragment>", "diffuseColor.rgb = max(vec3(0.0), dye * diffuseColor.rgb);\n#include <alphatest_fragment>");
      };
      twin.customProgramCacheKey = () => `dye ${mat.customProgramCacheKey()}`;
      core.useEnvironment(twin, "room");
      twins.set(id, twin);
    }
    return alone(twins.get(id));
  }

  function bucketNear(mat, slot) {
    if (library[mat.name] && !/;(relief|motif)=/.test(slot)) return untinted(mat);
    if (mat.transparent || mat.map || mat.emissiveMap || mat.normalMap || /;(relief|motif|thin)=/.test(slot)) return alone(mat);
    return together(mat, mat.color.toArray());
  }
  function bucketFar(mat) {
    if (mat.map?.isCanvasTexture && simple) mat.onBeforeCompile = lightOfRoom;   // each of these pictures has its own material
    if (mat.transparent || mat.map?.isCanvasTexture) return alone(mat);
    if (mat.name.startsWith("wood.")) return untinted(mat);
    const own = mat.color.toArray();
    const surface = library[mat.name];
    if (surface) return { ...together(mat, own.map((c, i) => c * surface.mean[i])), shine: CLOTH };
    const image = (mat.map || mat.emissiveMap)?.image;
    const picked = together(mat, own, image);
    return picked.frame ? picked : alone(mat);
  }

  // --- models ----------------------------------------------------------------------------------------------------------
  /** Task boards and envelopes have a picture of their own; it is drawn again only when the text on it changes. */
  const faces = new Map();
  function faceOf(t) {
    const text = JSON.stringify([t.model, t.finish, t.data.pano || t.data.zarf_yuzu]);
    let face = faces.get(t.id);
    if (face?.text !== text) {
      if (face && !face.users) furniture.wipe(face.model);
      face = { id: t.id, text, users: 0, model: furniture.build(t.model, t.finish, { data: t.data, pano: t.data.pano }) };
      faces.set(t.id, face);
    }
    return face;
  }
  const hasFace = t => Boolean(t.data?.pano || t.data?.zarf_yuzu);

  /** The model of a thing with its parts at both levels of detail, all their pictures loaded: the sheet needs them. */
  async function modelOf(t) {
    const face = hasFace(t) ? faceOf(t) : null;
    const group = face?.model || furniture.build(t.model, t.finish, { data: t.data });
    await group.userData.loaded;
    const lod = group.children.find(o => o.isLOD);
    if (!lod) return null;
    const levels = lod.levels.slice(0, 2).map(l => l.object.children);
    await materials.preload([...new Set(levels.flat().map(m => m.material.name))]);
    const turn = t.rot + (t.turn || 0);
    const [w, d, h] = furniture.info(t.model)?.size || [];
    const scale = t.data ? lod.scale.toArray() : [t.w / w, t.h / h, t.d / d];
    return { t, face, levels, place: { x: t.x, y: t.y, z: t.z, turn, cos: Math.cos(turn), sin: Math.sin(turn), scale } };
  }

  async function meshes(models, near, urgent) {
    const out = new THREE.Group();
    const buckets = new Map();
    const bucketOf = near && settings.pbr ? bucketNear : bucketFar;
    for (const { t, place, levels } of models) {
      const light = !near || (!settings.pbr && !SMOOTH.test(t.model));
      // The plain light of the low tier knows no ceiling. Floors have their shade baked in, carpets get it here.
      const shade = simple && /^ek-hali/.test(t.model) ? 0.5 : 1;
      for (const { name: slot, material, geometry } of levels[light ? 1 : 0]) {
        // From afar nobody sees drinking glasses.
        if (slot === "golge" || HANDS[slot] || (!near && material.transparent)) continue;
        const { key, mat, picture, ...look } = CARPET.test(slot) ? carpet(material, t.finish) : bucketOf(material, slot);
        if (!buckets.has(key)) buckets.set(key, { mat, picture, parts: [] });
        const folds = t.model === "ek-perde" && slot.startsWith("p:fabric");
        const own = folds ? evenCloth(arraysOf(geometry)) : arraysOf(geometry);
        const arrays = mat === plain && material.side === THREE.DoubleSide ? withBack(own) : own;
        buckets.get(key).parts.push({ arrays, place, folds, ...look, tint: look.tint.map(c => c * shade), id: t.id });
      }
    }
    for (const [key, { mat, picture, parts }] of buckets) {
      await pause(urgent() ? HURRY : SLICE);
      const { geometry, spans } = join(parts);
      const mesh = new THREE.Mesh(geometry, mat);
      mesh.name = key;
      Object.assign(mesh.userData, { spans, picture });
      mesh.receiveShadow = shadows;
      // Indoors the sun only comes through the windows: apart from wood the light version throws the shadows, see draw().
      mesh.castShadow = shadows && !picture && (!near || key.startsWith("wood."));
      mesh.matrixAutoUpdate = false;
      out.add(mesh);
    }
    return out;
  }

  /** Soft dark places under the furniture. On a carpet they lie on top of it. */
  function contactShadows(models) {
    const carpets = models.map(m => m.t).filter(t => /^ek-hali/.test(t.model));
    const parts = [];
    let mat = null;
    for (const { t, place, levels } of models) {
      const mesh = levels[0].find(m => m.name === "golge");
      if (!mesh) continue;
      mat = mesh.material;
      const lift = t.stands === "floor" && carpets.some(c => touch(c, { ...t, w: t.w / 2, d: t.d / 2 })) ? 0.009 : 0;
      parts.push({ arrays: arraysOf(mesh.geometry), place: { ...place, y: place.y + lift, scale: WHITE }, tint: WHITE, id: t.id });
    }
    if (!parts.length) return null;
    const { geometry, spans } = join(parts);
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.name = "golge";
    mesh.userData.spans = spans;
    mesh.renderOrder = 1;
    return mesh;
  }

  /** The part of a joined mesh that belongs to some things, or null. It shares the vertices and cannot outlive them. */
  function partOf(mesh, ids) {
    const theirs = (mesh?.userData.spans || []).filter(s => ids.has(s.id));
    if (!theirs.length) return null;
    const { index, attributes, boundingSphere } = mesh.geometry;
    const own = new index.array.constructor(theirs.reduce((n, s) => n + s.count, 0));
    let end = 0;
    const spans = theirs.map(({ id, start, count, kept }) => {
      own.set(kept || index.array.subarray(start, start + count), end);
      end += count;
      return { id, start: end - count, count };
    });
    const geometry = Object.assign(new THREE.BufferGeometry(), { attributes: { ...attributes }, boundingSphere });
    geometry.setIndex(new THREE.BufferAttribute(own, 1));
    const { name, material, castShadow, receiveShadow, renderOrder } = mesh;
    return Object.assign(new THREE.Mesh(geometry, material), { name, castShadow, receiveShadow, renderOrder, matrixAutoUpdate: false, userData: { spans } });
  }

  /** Hands of the clocks. */
  function handsOf(models) {
    return models.flatMap(({ place, levels }) => levels[0].filter(m => HANDS[m.name]).map((m) => {
      const hand = new THREE.Mesh(m.geometry, m.material);
      hand.position.set(place.x, place.y, place.z);
      hand.rotation.y = place.turn;
      hand.userData.hours = HANDS[m.name];
      return hand;
    }));
  }

  return {
    /** Loads the model of a thing with its pictures, so that draw() has it at hand. */
    fetch: t => (hasFace(t) ? null : modelOf(t)),
    /**
     * Draws things (places as in arrange.js). Resolves to {near, far, shade, hands, dispose()}: `near` and `far` are
     * groups of which one is shown at a time, `shade` the contact shadows. Everything is in the coordinates of the room.
     * Without `detailed` near stays empty. The work is done bit by bit between the pictures of the page, in bigger bits
     * as long as it is urgent().
     */
    async draw(things, { detailed = true, urgent = () => true } = {}) {
      await libraryReady;
      const models = (await Promise.all(things.map(modelOf))).filter(Boolean);
      const far = await meshes(models, false, urgent);
      const near = detailed ? await meshes(models, true, urgent) : new THREE.Group();
      const solid = detailed && shadows && far.children.find(m => m.name === "plain");
      if (solid) {
        const caster = new THREE.Mesh(solid.geometry, casterMaterial);
        caster.name = "golge";
        caster.userData.spans = solid.userData.spans;
        caster.castShadow = true;
        near.add(caster);
      }
      const shade = contactShadows(models);
      const hands = detailed ? handsOf(models) : [];
      if (hands.length) near.add(...hands);
      const shown = models.map(m => m.face).filter(Boolean);
      shown.forEach((face) => { face.users += 1; });
      return {
        near, far, shade, hands,
        dispose() {
          [...near.children, ...far.children, shade].forEach(m => m?.userData.spans && m.geometry.dispose());
          shown.forEach((face) => {
            face.users -= 1;
            if (face.users) return;
            if (faces.get(face.id) === face) faces.delete(face.id);
            furniture.wipe(face.model);
          });
        },
      };
    },
    /**
     * Some of the things in a picture of draw() as a picture of their own: {near, far, shade, dispose()}. It costs next to
     * nothing, because it is made of the same vertices; so it has to go before the other one does.
     */
    cut(form, ids) {
      const [near, far] = [form.near, form.far].map((whole) => {
        const group = new THREE.Group();
        whole.children.map(m => partOf(m, ids)).filter(Boolean).forEach(m => group.add(m));
        return group;
      });
      const shade = partOf(form.shade, ids);
      return {
        near, far, shade,
        dispose() {
          for (const { geometry } of [...near.children, ...far.children, ...(shade ? [shade] : [])]) {
            geometry.attributes = {};        // else the graphics card would forget the vertices of the whole room
            geometry.dispose();
          }
        },
      };
    },
    /** Sets the hands of a room's clocks to the time of day. */
    setClock({ hands }) {
      const now = new Date();
      const hours = now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
      for (const hand of hands) hand.rotation.z = -Math.PI * 2 * (hours / hand.userData.hours);
    },
    dispose() {
      casterMaterial.dispose();
      sheet.dispose();
    },
  };
}
