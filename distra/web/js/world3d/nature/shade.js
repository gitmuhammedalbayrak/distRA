// Shader pieces that the outdoor materials share: wind, cut-out leaves with soft edges, light inside crowns, and
// the ground mask with the shadows that lie beyond the reach of the shadow map. They are patched into three.js'
// own materials, so sun, sky light, fog and exposure stay the same for everything on screen.
import { LAND, noise } from "./site.js";
import { createView } from "./view.js";

/** edits: {vertexShader | fragmentShader: [[text to find ("" = put in front), replacement], ...]}. */
export function patch(mat, key, uniforms, edits) {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    for (const [stage, list] of Object.entries(edits)) {
      for (const [find, code] of list) shader[stage] = find ? shader[stage].replace(find, code) : `${code}\n${shader[stage]}`;
    }
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}
export const after = (chunk, code) => [`#include <${chunk}>`, `#include <${chunk}>\n${code}`];
export const instead = (chunk, code) => [`#include <${chunk}>`, code];

/** Repeating noise with four independent channels: large soft clouds, medium, fine, and speckles. */
function noiseTexture(size = 128) {
  const data = new Uint8Array(size * size * 4);
  const wrapped = (x, y, cells, salt) => {
    // Value noise on a ring of `cells` cells, so that the picture repeats without a seam.
    const u = (x / size) * cells;
    const v = (y / size) * cells;
    const i = Math.floor(u);
    const j = Math.floor(v);
    const at = (a, b) => noise((a + cells) % cells, (b + cells) % cells, salt);
    const s = (t) => t * t * (3 - 2 * t);
    const fu = s(u - i);
    const fv = s(v - j);
    const top = at(i, j) * (1 - fu) + at(i + 1, j) * fu;
    const low = at(i, j + 1) * (1 - fu) + at(i + 1, j + 1) * fu;
    return top * (1 - fv) + low * fv;
  };
  const sum = (x, y, first, salt) => (wrapped(x, y, first, salt) * 4 + wrapped(x, y, first * 2, salt + 1) * 2 + wrapped(x, y, first * 4, salt + 2)) / 7;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = (y * size + x) * 4;
      data[i] = 255 * sum(x, y, 4, 101);
      data[i + 1] = 255 * sum(x, y, 8, 111);
      data[i + 2] = 255 * sum(x, y, 16, 121);
      data[i + 3] = 255 * wrapped(x, y, 64, 131);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/** What all parts share: uniforms, whose values update() of nature.js changes, and the view of the camera. */
export function createShared(world) {
  const { core, camera, plan: { bounds } } = world;
  return {
    view: createView(world),
    uTime: { value: 0 },
    uEye: { value: new THREE.Vector3() },
    uSun: { value: core.sunDir },
    uNoise: { value: noiseTexture() },
    uMask: { value: null },
    uMaskRect: { value: new THREE.Vector4(0, 0, 1, 1) },   // min x, min z, 1 / width, 1 / depth
    uFar: { value: camera.far },
    uOpen: { value: new THREE.Vector4() },                 // see DITHER
    uLand: { value: new THREE.Vector4(bounds.minX - LAND, bounds.minZ - LAND, bounds.maxX + LAND, bounds.maxZ + LAND) },
    uHorizon: { value: null },                             // picture of the hills behind the land (backdrop.js)
  };
}

/**
 * Things beyond the reach of the camera are not cut off: their points move towards the eye along the line of sight,
 * which changes nothing on screen and keeps their order. Needs uFar.
 */
export const REACH_OUT = after("project_vertex", `
  {
    float z = -mvPosition.z, start = uFar * 0.8, room = uFar * 0.19;
    if (z > start) {
      float u = (z - start) / room;
      gl_Position = projectionMatrix * vec4(mvPosition.xyz * ((start + room * u / (1.0 + u)) / z), 1.0);
    }
  }`);
/** Width of the strip at the end of the land in which it gives way to the picture of the horizon. */
export const RIM = 46;
/** 0 in the middle, 1 at the end of the land. Needs uLand (min x, min z, max x, max z) and the place `vGround` in the plane. */
export const AT_RIM = `
  float atRim() {
    vec4 d = vec4(vGround - uLand.xy, uLand.zw - vGround);
    return 1.0 - smoothstep(2.0, ${RIM.toFixed(1)}, min(min(d.x, d.y), min(d.z, d.w)));
  }`;
/** The land and the river dissolve in front of that picture. For transparent materials. */
export const DISSOLVE = [after("fog_pars_fragment", AT_RIM), after("fog_fragment", "gl_FragColor.a *= 1.0 - atRim();")];

/** Sunlight that the bright ground throws back onto walls and undersides; the picture of the sky knows nothing of it. */
export const BOUNCE = after("lights_fragment_end", `
  {
    float upward = dot(normal, (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
    reflectedLight.indirectDiffuse *= mix(vec3(1.95, 1.8, 1.5), vec3(1.0), smoothstep(-0.2, 0.9, upward));
  }`);

/**
 * What a century of rain leaves on hewn stone: grey crusts in clouds, streaks below the edges, small pits, and pale
 * and rust-coloured lichen on what faces the sky. Needs uNoise.
 */
export const WEATHERED = {
  vertexShader: [
    ["", "varying vec3 vStone, vFace;"],
    after("begin_vertex", "vStone = position; vFace = normal;"),
  ],
  fragmentShader: [
    ["", "uniform sampler2D uNoise; varying vec3 vStone, vFace;"],
    after("color_fragment", `
      {
        vec3 face = abs(vFace);
        float up = smoothstep(0.5, 0.9, vFace.y);
        vec2 at = face.y > max(face.x, face.z) ? vStone.xz : vec2(face.x > face.z ? vStone.z : vStone.x, vStone.y);
        vec4 broad = texture2D(uNoise, at * 0.31);
        vec4 fine = texture2D(uNoise, at * 1.9);
        float streak = texture2D(uNoise, vec2(at.x * 1.3, at.y * 0.09)).b * (1.0 - up) * smoothstep(0.3, 0.55, broad.r);
        float crust = smoothstep(0.46, 0.72, broad.g * 0.6 + fine.g * 0.4) * 0.65 + smoothstep(0.5, 0.8, streak) * 0.5;
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.6, 0.6, 0.57), min(crust, 0.85));
        diffuseColor.rgb *= 0.9 + 0.2 * fine.b - 0.22 * smoothstep(0.7, 0.86, texture2D(uNoise, at * 3.1).a);
        float spots = smoothstep(0.56, 0.66, texture2D(uNoise, at * 2.6 + 0.37).b) * smoothstep(0.42, 0.62, broad.r);
        diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.5, 0.5, 0.4), vec3(0.5, 0.3, 0.09), smoothstep(0.5, 0.6, fine.r)), spots * mix(0.22, 0.5, up));
      }`),
    BOUNCE,
  ],
};

/** 0 where the shadow map is in use, 1 beyond it (or without one). Needs the shadow varyings. */
export const BEYOND = `
  float beyondShadowMap() {
    #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
      vec2 c = abs(vDirectionalShadowCoord[0].xy / vDirectionalShadowCoord[0].w - 0.5);
      return smoothstep(0.4, 0.49, max(c.x, c.y));
    #else
      return 1.0;
    #endif
  }`;

/** Mask of the ground: r soil, g gravel, b shade of houses and trees, a height of the grass. */
export const MASK = `
  uniform sampler2D uMask; uniform vec4 uMaskRect; uniform sampler2D uNoise;
  vec4 groundMask(vec2 p) { return texture2D(uMask, (p - uMaskRect.xy) * uMaskRect.zw); }
  // Houses throw whole shadows (b > 0.94), crowns let patches of sun through. grain: two fine channels of the noise there.
  float groundShade(float b, vec2 grain) {
    float broken = 1.1 * smoothstep(0.3, 0.55, b) * (1.0 - smoothstep(0.88, 0.94, b));
    return 0.95 * smoothstep(0.34, 0.6, b + (grain.x * 0.65 + grain.y * 0.35 - 0.5) * broken);
  }`;

/**
 * One level of detail takes over from another pixel by pixel. v: 0..1 = share of the pixels that this one draws;
 * negative: it draws the pixels that the other one with share -v leaves out.
 * Leaves in the way are left out, so that a crown never hides me from my camera. uOpen: up to which distance from it, the
 * radius of the opening there, and its middle, in the terms of vViewPosition (toEye).
 */
export const DITHER = `
  uniform vec4 uOpen;
  float grain() { return fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))); }
  bool fadedOut(float v) { return v >= 1.0 ? false : v > 0.0 ? grain() >= v : grain() < -v; }
  bool inTheWay(vec3 toEye) {
    return toEye.z < uOpen.x && distance(toEye.xy * uOpen.x / toEye.z, uOpen.zw) < uOpen.y * (0.75 + 0.4 * grain());
  }`;

/** Alpha of a cut-out picture: kept solid in the distance, sharp but smooth at the edge with multisampling (soft). */
export const cutout = (size, { uv = "vMapUv", soft = true } = {}) => `
  {
    vec2 px = ${uv} * vec2(${size[0].toFixed(1)}, ${size[1].toFixed(1)});
    vec2 ddx = dFdx(px), ddy = dFdy(px);
    float level = max(0.0, 0.5 * log2(max(dot(ddx, ddx), dot(ddy, ddy))));
    diffuseColor.a *= 1.0 + level * 0.24;
    ${soft ? `
    diffuseColor.a = clamp((diffuseColor.a - 0.5) / max(fwidth(diffuseColor.a), 0.0001) + 0.5, 0.0, 1.0);
    if (diffuseColor.a < 0.03) discard;` : "if (diffuseColor.a < 0.5) discard;"}
  }`;
/** three.js r160 writes alpha 1 for opaque materials; coverage needs the real value. */
export const KEEP_ALPHA = instead("opaque_fragment", "gl_FragColor = vec4( outgoingLight, diffuseColor.a );");

/** Normals of leaves point away from the crown on both sides of a card. */
export const softNormal = () => instead("normal_fragment_begin", THREE.ShaderChunk.normal_fragment_begin.replace("normal *= faceDirection;", ""));

/**
 * Light in a crown. The shader has to define skyReach and sunReach (how much of the sky and of the sun gets
 * there, 0..1) and leafy (1 for leaves, 0 for bark) before this.
 */
export const CROWN_LIGHT = [
  after("shadowmap_pars_fragment", BEYOND),
  // Sun through the crown, light shining through thin leaves, and little of the hard mirror light.
  after("lights_fragment_begin", `
    {
      float reach = mix(mix(1.0, sunReach, 0.3), sunReach, beyondShadowMap());
      reflectedLight.directDiffuse *= reach;
      #ifdef STANDARD
        reflectedLight.directSpecular *= reach * 0.2;
      #endif
      #if NUM_DIR_LIGHTS > 0
        float back = pow(saturate(dot(geometryViewDir, -directLight.direction)), 3.0);
        float side = saturate(0.55 - 0.6 * dot(geometryNormal, directLight.direction));
        vec3 thin = RECIPROCAL_PI * diffuseColor.rgb * vec3(1.1, 1.25, 0.55) * leafy;
        reflectedLight.directDiffuse += directLight.color * reach * thin * side * (0.4 + 0.5 * back);
        // Light that has bounced from leaf to leaf also reaches the ones in the shade.
        reflectedLight.directDiffuse += directionalLights[0].color * sunReach * thin * 0.22;
      #endif
    }`),
  after("lights_fragment_end", `
    // Ground and leaves around throw light back onto the bark, as on the trunks near the eye (trees.js). Without the
    // picture of the sky the light from above knows no shade and is too strong for a trunk under its crown.
    #ifdef STANDARD
      vec3 bark = vec3(1.55, 1.5, 1.2), leaf = vec3(1.3, 1.45, 1.1);
    #else
      vec3 bark = vec3(0.88, 0.9, 0.88), leaf = vec3(0.95, 1.08, 0.86);
    #endif
    reflectedLight.indirectDiffuse *= mix(mix(0.62, 1.0, skyReach) * bark, skyReach * leaf, leafy);
    #ifdef STANDARD
      reflectedLight.indirectSpecular *= skyReach * skyReach * 0.5;
    #else
      // The pale sky mirrored in the leaves; without it their green is too pure.
      reflectedLight.indirectDiffuse += skyReach * skyReach * vec3(0.017, 0.019, 0.022);
    #endif`),
];
/** Colour of a leaf: every tuft and every tree a little different, `tone` 0..1. */
export const LEAF_TONE = "mix(vec3(0.8, 0.86, 0.82), vec3(1.22, 1.13, 0.9), tone)";
