// The visible side of people: meshes and materials of a look, shared by everybody who wears it, and the
// one thing each person has alone: a set of bone matrices.
import { loadGLB } from "../assets.js";
import { evenShade } from "../materials.js";
import { studyLap } from "./lap.js";
import { makeRig } from "./rig.js";

/** Skeleton of a loaded clip file or look. */
export function readRig(scene) {
  const root = scene.getObjectByName("Bip01");
  const nodes = [];
  root.traverse(o => nodes.push({ name: o.name, parent: o === root ? null : o.parent.name, q: o.quaternion.toArray(), p: o.position.toArray() }));
  return makeRig(nodes);
}

/**
 * Hair is made of thin cards with a cut-out picture. The edge of the cut goes into the coverage of the pixel
 * (smooth hair with multisampling); three.js would write full opacity for materials that are not transparent.
 */
function softEdges(mat) {
  mat.alphaToCoverage = true;
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <alphatest_fragment>", "float cut = diffuseColor.a; if (cut < alphaTest * 0.4) discard;")
      .replace("#include <opaque_fragment>", `gl_FragColor = vec4(outgoingLight,
        clamp((cut - alphaTest) / max(fwidth(cut), 0.0001) + 0.5, 0.0, 1.0));`);
  };
  mat.customProgramCacheKey = () => "soft-edges";
}

/** Light goes a little way through skin: the edge of a shadow is soft and reddish. */
function softSkin(mat) {
  mat.onBeforeCompile = (shader) => {
    const chunk = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
      "reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );",
      `vec3 reach = vec3(0.34, 0.14, 0.08);
       vec3 through = saturate((dot(geometryNormal, directLight.direction) + reach) / (1.0 + reach));
       reflectedLight.directDiffuse += through * through * directLight.color * BRDF_Lambert(material.diffuseColor);`,
    );
    shader.fragmentShader = shader.fragmentShader.replace("#include <lights_physical_pars_fragment>", chunk);
  };
  mat.customProgramCacheKey = () => "soft-skin";
}

/** Light from all around, stronger than on houses: one should see the faces of people who stand in the shade. */
const FILL = { day: 1.55, room: 1.15 };

/** Material for one kind of light; every look has one for the open and one for rooms. */
function dress(source, part, place, core) {
  const s = core.quality.settings;
  const hair = source.alphaTest > 0;
  if (!s.pbr) {
    const plain = new THREE.MeshLambertMaterial({ map: source.map, alphaTest: source.alphaTest, side: source.side });
    if (hair) softEdges(plain);
    return plain;
  }
  const mat = source.clone();
  mat.metalness = 0;
  for (const map of [mat.map, mat.normalMap, mat.roughnessMap]) if (map) map.anisotropy = s.anisotropy;
  if (!s.normalMaps) mat.normalMap = null;
  if (hair) softEdges(mat);
  if (part === "head") softSkin(mat);
  core.useEnvironment(mat, place, FILL[place]);
  return mat;
}

/** Loads a look: {facts, near, far: [{geometry, day, room}], bones, inverse, joints, farJoints, lap}. */
export async function loadLook(facts, set, core) {
  const { rig } = set;
  const gltf = await loadGLB(`humans/${facts.file}`);
  const near = [];
  const far = [];
  let skeleton = null;
  gltf.scene.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    skeleton = o.skeleton;
    const part = o.name.replace(/^lod\d_?/, "");
    (o.name.startsWith("lod1") ? far : near).push({
      part, geometry: o.geometry, day: dress(o.material, part, "day", core), room: dress(o.material, part, "room", core),
    });
  });
  if (!skeleton || !near.length) throw new Error(`${facts.file}: no person in it`);
  const bones = Int16Array.from(skeleton.bones, b => rig.at.get(b.name));
  const inverse = new Float32Array(bones.length * 16);
  skeleton.boneInverses.forEach((m, i) => m.toArray(inverse, i * 16));
  return {
    facts, near, far: far.length ? far : near, bones, inverse, joints: bones.length,
    farJoints: bones.findLastIndex(b => b < rig.body) + 1,
    lap: studyLap(set, near.find(p => p.part === "body").geometry, bones, inverse),
    dispose() { for (const p of [...near, ...far]) { p.day.dispose(); p.room.dispose(); } },
  };
}

const noRay = () => {};
const STILL = { toArray() {} };   // stands for bones that three.js need not know

/** The meshes of one person. They hang in `fit`; the bone matrices are relative to it. */
export function wearLook(look, room) {
  const fit = new THREE.Group();
  fit.scale.setScalar(look.facts.scale ?? 1);
  // three.js sees an ordinary skeleton whose matrices are already worked out
  const skeleton = new THREE.Skeleton(Array.from({ length: look.joints }, () => null), Array.from({ length: look.joints }, () => STILL));
  skeleton.computeBoneTexture();
  let changed = true;
  skeleton.update = () => {
    if (changed) skeleton.boneTexture.needsUpdate = true;
    changed = false;
  };
  const sphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0.1), 1.25);
  const mesh = (part, name) => {
    const m = new THREE.SkinnedMesh(part.geometry, room ? part.room : part.day);
    m.name = name;
    m.bindMode = THREE.DetachedBindMode;
    m.skeleton = skeleton;
    m.boundingSphere = sphere;
    m.raycast = noRay;
    m.castShadow = m.receiveShadow = true;
    fit.add(m);
    return m;
  };
  const near = look.near.map(p => mesh(p, `near_${p.part}`));
  const far = look.far === look.near ? near : look.far.map(p => mesh(p, "far"));
  return {
    look, fit, matrices: skeleton.boneMatrices,
    touch() { changed = true; },
    setFar(on) {
      for (const m of near) m.visible = !on || far === near;
      if (far !== near) for (const m of far) m.visible = on;
    },
    setRoom(on) {
      near.forEach((m, i) => { m.material = on ? look.near[i].room : look.near[i].day; });
      if (far !== near) far.forEach((m, i) => { m.material = on ? look.far[i].room : look.far[i].day; });
    },
    dispose() { fit.removeFromParent(); skeleton.dispose(); },
  };
}

/** Soft dark spots under the feet: one draw call for everybody. */
export function makeSpots(count) {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const r = Math.hypot((x + 0.5) / size - 0.5, (y + 0.5) / size - 0.5) * 2;
      data[(y * size + x) * 4 + 3] = 255 * Math.max(0, 1 - r * r) ** 2;
    }
  }
  const map = new THREE.DataTexture(data, size, size);
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const geometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  material.onBeforeCompile = (shader) => {   // the red of an instance says how dark it is
    shader.fragmentShader = shader.fragmentShader.replace("#include <color_fragment>", "diffuseColor.a *= vColor.r;");
  };
  const spots = new THREE.InstancedMesh(geometry, evenShade(material), count);
  spots.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
  spots.frustumCulled = false;
  spots.raycast = noRay;
  spots.count = 0;
  spots.renderOrder = 1;
  return spots;
}

