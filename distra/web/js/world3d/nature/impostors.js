// Trees in the distance: pictures of the light tree models from eight sides, taken once at the start with the
// graphics card itself, and shown on one upright card per tree that always faces the viewer. The pictures hold colour,
// normal and the light inside the crown, so far trees are lit by the same sun as the near ones. Where a picture is
// empty it holds zeros: divided by the share of the tree, a filtered value is the mean of the tree alone, without a rim.
import { DISTANT } from "./backdrop.js";
import { CROWN_LIGHT, DITHER, KEEP_ALPHA, LEAF_TONE, REACH_OUT, cutout, instead, patch } from "./shade.js";
import { tintOf, widthOf } from "./trees.js";

const SIDES = 8;
const CELL = 192;       // pixels of one picture

const BAKE_VERTEX = `
  attribute vec4 color; attribute vec4 _light;
  varying vec2 vUv; varying vec3 vN, vView; varying vec4 vColor, vLight;
  void main() {
    vUv = uv; vN = normal; vColor = color; vLight = _light;
    vec4 at = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    vView = at.xyz;
    gl_Position = projectionMatrix * at;
  }`;
const BAKE_FRAGMENT = `
  uniform sampler2D uLeaves; uniform int uWhat; uniform vec3 uCell;
  varying vec2 vUv; varying vec3 vN, vView; varying vec4 vColor, vLight;
  void main() {
    vec4 c = texture2D(uLeaves, vUv);
    vec3 flat3 = normalize(cross(dFdx(vView) * uCell, dFdy(vView) * uCell));
    if (vColor.a > 0.5) c.a *= smoothstep(0.1, 0.34, abs(flat3.z));
    if (c.a < 0.45) discard;
    float tone = vColor.b;
    // Colour as its square root: the eight bits then serve the dark tones as well.
    if (uWhat == 0) gl_FragColor = vec4(sqrt(c.rgb * ${LEAF_TONE}), 1.0);
    else if (uWhat == 1) gl_FragColor = vec4(normalize(vN) * 0.5 + 0.5, vColor.r);
    else gl_FragColor = vec4(vLight.x, vLight.yzw * 0.5 + 0.5);
  }`;

/** The three pictures; one row per species, one column per side. */
function bake(renderer, models, leaves) {
  const size = [CELL * SIDES, CELL * models.length];
  const camera = new THREE.OrthographicCamera(0, SIDES, models.length, 0, 0.1, 100);
  camera.position.z = 50;
  const scene = new THREE.Scene();
  const uniforms = { uLeaves: { value: leaves }, uWhat: { value: 0 }, uCell: { value: new THREE.Vector3(1, 1, 1) } };
  const mat = new THREE.ShaderMaterial({ uniforms, vertexShader: BAKE_VERTEX, fragmentShader: BAKE_FRAGMENT, side: THREE.DoubleSide });
  const m = new THREE.Matrix4();
  const inset = 1 - 12 / CELL;
  models.forEach(({ geometry, half, low, high }, row) => {
    const sides = new THREE.InstancedMesh(geometry, mat, SIDES);
    sides.frustumCulled = false;
    const [sx, sy] = [(0.5 * inset) / half, inset / (high - low)];
    for (let k = 0; k < SIDES; k += 1) {
      m.makeScale(sx, sy, sx).multiply(new THREE.Matrix4().makeRotationY((k / SIDES) * 2 * Math.PI));
      m.setPosition(k + 0.5, row + (1 - inset) / 2 - low * sy, 0);
      sides.setMatrixAt(k, m);
    }
    scene.add(sides);
  });
  const before = { target: renderer.getRenderTarget(), color: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha(), xr: renderer.xr.enabled, shadows: renderer.shadowMap.autoUpdate };
  renderer.xr.enabled = false;
  renderer.shadowMap.autoUpdate = false;
  renderer.setClearColor(0x000000, 0);
  const pictures = [0, 1, 2].map((what) => {
    const target = new THREE.WebGLRenderTarget(...size, { minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 2 });
    uniforms.uWhat.value = what;
    renderer.setRenderTarget(target);
    renderer.clear();
    renderer.render(scene, camera);
    return target;
  });
  renderer.setRenderTarget(before.target);
  renderer.setClearColor(before.color, before.alpha);
  renderer.xr.enabled = before.xr;
  renderer.shadowMap.autoUpdate = before.shadows;
  scene.children.forEach((c) => { c.geometry.dispose(); c.dispose(); });
  mat.dispose();
  return { pictures, size, inset };
}

export function createFarTrees({ core, quality }, site, shared, kinds, leaves) {
  const s = quality.settings;
  const models = kinds.map(({ kind, geometry }) => {
    const p = geometry.attributes.position;
    let half = 0;
    for (let i = 0; i < p.count; i += 1) half = Math.max(half, Math.hypot(p.getX(i), p.getZ(i)));
    geometry.computeBoundingBox();
    return { kind, geometry, half, low: Math.max(geometry.boundingBox.min.y, -0.1), high: geometry.boundingBox.max.y };
  });
  const { pictures, size, inset } = bake(core.renderer, models, leaves);

  const all = [...site.trees, ...site.forest];
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const place = new Float32Array(all.length * 4);
  const shape = new Float32Array(all.length * 4);
  const tint = new Float32Array(all.length * 3);
  all.forEach((t, i) => {
    const row = models.findIndex(m => m.kind === t.kind);
    const { half, low, high } = models[row];
    place.set([t.x, t.y, t.z, t.turn], i * 4);
    shape.set([half * t.s * widthOf(t), low * t.s, (high - low) * t.s, row], i * 4);
    tint.set(tintOf(t), i * 3);
  });
  geo.setAttribute("aPlace", new THREE.InstancedBufferAttribute(place, 4));
  geo.setAttribute("aShape", new THREE.InstancedBufferAttribute(shape, 4));
  geo.setAttribute("aTint", new THREE.InstancedBufferAttribute(tint, 3));
  // Trees near enough for a model start hidden; those of the forest always show their picture.
  const fades = new THREE.InstancedBufferAttribute(new Float32Array(all.length).fill(1), 1).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute("aFade", fades);
  geo.instanceCount = all.length;

  const mat = s.pbr ? new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0 }) : new THREE.MeshLambertMaterial();
  mat.alphaToCoverage = true;
  core.useEnvironment(mat, "day");
  const uniforms = { uTime: shared.uTime, uSun: shared.uSun, uViewer: shared.uEye, uFar: shared.uFar, uLand: shared.uLand, uOpen: shared.uOpen, uHorizon: shared.uHorizon, uColour: { value: pictures[0].texture }, uNormals: { value: pictures[1].texture }, uLights: { value: pictures[2].texture } };
  const two = (name) => `mix(texture2D(${name}, vCell.xy), texture2D(${name}, vCell.zw), vBlend)`;
  patch(mat, "far-trees", uniforms, {
    vertexShader: [
      ["", "attribute vec4 aPlace, aShape; attribute vec3 aTint; attribute float aFade; uniform vec3 uViewer, uSun; uniform float uTime, uFar;\n  varying vec4 vCell; varying vec2 vGround; varying vec3 vTint, vSunLocal; varying vec2 vTurn; varying float vBlend, vFade;"],
      instead("begin_vertex", `
        vec2 toEye = uViewer.xz - aPlace.xz;
        float away = length(toEye);
        toEye /= max(away, 0.001);
        // The card leans back a little when it is seen from above, as a wide crown shows more of its top then.
        float lean = clamp((uViewer.y - aPlace.y - aShape.z) / max(away, 1.0), 0.0, 1.2) * 0.45 * min(1.0, 2.0 * aShape.x / aShape.z);
        vec3 up = normalize(vec3(-toEye.x * lean, 1.0, -toEye.y * lean));
        float sway = position.y * position.y * aShape.z * 0.006 * sin(uTime * 0.9 + aPlace.x * 0.13 + aPlace.z * 0.17);
        vec3 transformed = aPlace.xyz + vec3(toEye.y, 0.0, -toEye.x) * (position.x * aShape.x + sway) + up * (aShape.y + position.y * aShape.z);
        vFade = aFade;
        vGround = aPlace.xz;
        if (vFade == 0.0) transformed = vec3(0.0, -1e4, 0.0);
        float side = fract((aPlace.w - atan(toEye.x, toEye.y)) / 6.2831853) * ${SIDES.toFixed(1)};
        vBlend = smoothstep(0.2, 0.8, fract(side));
        vec2 inCell = 0.5 + vec2(position.x * 0.5, position.y - 0.5) * ${inset.toFixed(5)};
        vec2 cell = vec2(${(1 / SIDES).toFixed(5)}, ${(1 / models.length).toFixed(5)});
        vCell = vec4((vec2(floor(side), aShape.w) + inCell) * cell, (vec2(mod(floor(side) + 1.0, ${SIDES.toFixed(1)}), aShape.w) + inCell) * cell);
        vTint = aTint;
        vTurn = vec2(cos(aPlace.w), sin(aPlace.w));
        vSunLocal = vec3(uSun.x * vTurn.x - uSun.z * vTurn.y, uSun.y, uSun.x * vTurn.y + uSun.z * vTurn.x);`),
      REACH_OUT,
    ],
    fragmentShader: [
      ["", `varying vec4 vCell; varying vec3 vTint, vSunLocal; varying vec2 vTurn; varying float vBlend, vFade; varying vec2 vGround;
        uniform sampler2D uColour, uNormals, uLights; uniform vec4 uLand; ${DITHER}`],
      instead("map_fragment", `
        if (fadedOut(vFade) || inTheWay(vViewPosition)) discard;
        vec4 picture = ${two("uColour")};
        float share = max(picture.a, 0.01);
        vec3 root = picture.rgb / share;
        diffuseColor = vec4(root * root * vTint, picture.a);
        ${cutout(size, { uv: "vCell.xy" })}
        vec4 facing = ${two("uNormals")} / share;
        vec4 inside = ${two("uLights")} / share;
        float skyReach = facing.a, sunReach = clamp(inside.x + dot(inside.yzw * 2.0 - 1.0, vSunLocal), 0.0, 1.0);
        // Bark lets no light through: it is less green than leaves, and less blue than pink blossoms.
        vec2 hue = root.rb / max(root.g, 0.01);
        float leafy = 1.0 - smoothstep(0.92, 1.0, hue.x) * (1.0 - smoothstep(0.92, 1.05, hue.y));`),
      instead("normal_fragment_begin", `
        vec3 grown = facing.xyz * 2.0 - 1.0;
        vec3 normal = normalize(mat3(viewMatrix) * vec3(grown.x * vTurn.x + grown.z * vTurn.y, grown.y, -grown.x * vTurn.y + grown.z * vTurn.x));
        vec3 nonPerturbedNormal = normal;
        float faceDirection = 1.0;`),
      KEEP_ALPHA, ...DISTANT, ...CROWN_LIGHT,
    ],
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "far trees";
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  /** Function (index in list, share of pixels) that shows or hides the pictures of these trees. */
  function fader(list) {
    const index = list.map(t => all.indexOf(t));
    return (i, share) => {
      if (fades.array[index[i]] === Math.fround(share)) return;
      fades.array[index[i]] = share;
      fades.needsUpdate = true;
    };
  }
  return { mesh, fader, dispose() { geo.dispose(); mat.dispose(); pictures.forEach(p => p.dispose()); } };
}
