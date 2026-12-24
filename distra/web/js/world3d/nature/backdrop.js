// Mountains and woods on the horizon: a picture ring around the viewer, behind everything that has a real place.
import { loadTexture } from "../assets.js";
import { AT_RIM, after } from "./shade.js";

/** Lower and upper edge of the picture, 3 degrees below and 15 above the horizon (as in tools/assets/nature/horizon.mjs). */
const [LOW, HIGH] = [-3, 15].map(d => Math.tan((d * Math.PI) / 180));
/** The picture holds light like everything else in the scene, 1 stands for this much. */
const LIGHT = 2;

/** Trees near the end of the land take on what the picture shows behind them. In a haze of their own they would look like ghosts. */
export const DISTANT = [
  after("fog_pars_fragment", `${AT_RIM} uniform sampler2D uHorizon;`),
  after("fog_fragment", `
    if (atRim() > 0.0 && textureSize(uHorizon, 0).x > 1) {   // one pixel: the picture has not come
      vec3 ray = (vec4(-vViewPosition, 0.0) * viewMatrix).xyz;
      vec2 at = vec2(atan(ray.x, -ray.z) / 6.2831853, (ray.y / length(ray.xz) - ${LOW.toFixed(5)}) / ${(HIGH - LOW).toFixed(5)});
      vec3 hills = textureLod(uHorizon, at, 0.0).rgb * ${LIGHT.toFixed(1)};
      // Colours of the screen when it is drawn directly, colours of light when post-processing comes after.
      #ifdef TONE_MAPPING
        hills = linearToOutputTexel(vec4(toneMapping(hills), 1.0)).rgb;
      #endif
      gl_FragColor.rgb = mix(gl_FragColor.rgb, hills, atRim() * 0.85);
    }`),
];

export function createBackdrop(world, site, shared) {
  const group = new THREE.Group();
  group.name = "backdrop";
  const mat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.BackSide });
  mat.color.setScalar(LIGHT);
  // As far away as the depth buffer allows, wherever the viewer stands.
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace("#include <project_vertex>", `
      vec4 mvPosition = viewMatrix * vec4(transformed + cameraPosition, 1.0);
      gl_Position = projectionMatrix * mvPosition;
      gl_Position.z = gl_Position.w * 0.999999;`);
  };
  const r = 50;
  const geo = new THREE.CylinderGeometry(r, r, (HIGH - LOW) * r, 72, 1, true).translate(0, ((HIGH + LOW) / 2) * r, 0);
  // Left end of the picture = -z, then clockwise; the cylinder counts from +z the other way.
  const { uv } = geo.attributes;
  for (let i = 0; i < uv.count; i += 1) uv.setX(i, 0.5 - uv.getX(i));
  const ring = new THREE.Mesh(geo, mat);
  ring.name = "horizon";
  ring.frustumCulled = false;
  ring.matrixAutoUpdate = false;
  ring.renderOrder = -900;    // first of the transparent things
  ring.visible = false;
  group.add(ring);
  // Never made smaller while loading: that would mix black into the colours above the skyline, which the trees take on.
  const ready = loadTexture("nature/horizon.webp", { srgb: true, anisotropy: 1 }).then((map) => {
    map.wrapT = THREE.ClampToEdgeWrapping;
    mat.map = map;
    mat.needsUpdate = true;
    shared.uHorizon.value = map;
    ring.visible = true;
  }).catch(err => console.warn("horizon", err.message));
  return { group, ready, dispose() { geo.dispose(); mat.dispose(); } };
}
