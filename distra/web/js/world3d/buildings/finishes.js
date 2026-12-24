// Materials of the buildings. They come from the shared library and get small additions in the shader:
//  - "room": the light in a room comes from the baked picture on uv1 (light.js) instead of one constant value;
//  - "weather": uv1 holds stains (colour) and how much sky a spot of the wall sees (alpha);
//  - "surf": roughness, metalness and glow per vertex, so that all untextured parts are one draw call.
import { loadTexture } from "../assets.js";

/** Radiance that a full texel of the baked room light stands for. */
export const LIGHT_RANGE = 2.6;
const GLOW = 5.5;
/** Windows come to the shader in lists of a multiple of this length, so that all houses share a few programs. */
const WINDOW_STEP = 24;
/** What a mirrored window shows, low and high. Much brighter than the room, as in a photograph of it. */
const OUTSIDE = { ground: [1.5, 1.45, 1.2], sky: [2.7, 2.95, 3.3] };
/** An eye that is used to a room sees a sunlit spot in it brighter than the same spot outside. */
const SUN_INDOORS = 1.6;

/** Textures that only buildings use (tools/assets/buildings): file, size in metres ([width, height]), roughness, normal map. */
const OWN = {
  "stone.kufeki": { file: "kufeki", size: [3.6, 3.6], rough: 0.9, bumps: true },
  "stone.almasik": { file: "almasik", size: [3.6, 3.6], rough: 0.9, bumps: true },
  "stone.marble": { file: "mermer", size: [1.3, 1.3], rough: 0.36 },
  "roof.tiles": { file: "kiremit", size: [1.464, 2.48], rough: 0.9, bumps: true },
  "roof.lead": { file: "kursun", size: [2.4, 2.4], rough: 0.5, bumps: true },
  ornament: { file: "suslemeler", size: [1, 1], rough: 0.78 },
};
/** Neutral picture that takes the plastic look from plain colours outside; `mean` is its average brightness. */
const PATINA = { file: "boya", size: 1.2, mean: 0.7 };
/** Light that the sunlit ground throws back at what looks down or sideways, brightest on the sides that face the sun. */
const BOUNCE = { color: [0.3, 0.262, 0.2], sun: [0.826, 0.563] };
/** On the low tier it is the same on all sides, and what a surface mirrors of the sky is one faint tone. */
const PLAIN = { bounce: [0.25, 0.22, 0.17], mirror: [0.02, 0.023, 0.028] };

/** Linear components of a colour. */
export const tone = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };

/** Look of an untextured part. */
export const paint = (hex, rough = 0.6, metal = 0, glow = 0) => ({ bucket: "paint", color: tone(hex), rough, metal, glow });
/** Look of a textured part: `hex` tints the texture (neutral textures take it as their colour). */
export const cloth = (bucket, hex = 0xffffff, more = {}) => ({ bucket, color: tone(hex), ...more });
export const shaded = (skin, k) => ({ ...skin, color: skin.color.map(v => v * k) });

/**
 * What is polished mirrors the windows of its room: windowIn() follows the mirrored ray from p along r to the wall of
 * each window and says how much of the blurred picture there is window. Two vectors describe a window: [centre along
 * the wall, height of the centre, half width, half height] and [line of the wall, 1 if it runs along x, room from x, to x].
 */
const WINDOWS = `
uniform vec4 windowAt[ 2 * WINDOWS ];
float windowIn( vec3 p, vec3 r, vec2 blur ) {
  float sum = 0.0;
  for ( int i = 0; i < WINDOWS; i ++ ) {
    vec4 pane = windowAt[ 2 * i ], wall = windowAt[ 2 * i + 1 ];
    if ( p.x < wall.z || p.x > wall.w ) continue;
    vec2 from = wall.y > 0.5 ? p.zx : p.xz, way = wall.y > 0.5 ? r.zx : r.xz;
    if ( ( wall.x - from.x ) * way.x < 1e-4 ) continue;
    float t = ( wall.x - from.x ) / way.x;
    vec2 at = vec2( from.y + t * way.y, p.y + t * r.y ) - pane.xy, soft = 0.03 + t * blur / vec2( abs( way.x ), 1.0 );
    vec2 part = smoothstep( - soft, soft, at + pane.zw ) - smoothstep( - soft, soft, at - pane.zw );
    sum += part.x * part.y;
  }
  return min( sum, 1.0 );
}
`;
const vec = (list) => `vec${list.length}( ${list.map(v => v.toFixed(3)).join(", ")} )`;
const ROOM_LIGHT = `
#if defined( RE_IndirectDiffuse )
  vec3 roomLight = texture2D( aoMap, vAoMapUv ).rgb * ${LIGHT_RANGE.toFixed(2)};
  iblIrradiance += PI * roomLight;
#endif
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
  // The surroundings in the picture library are not this room. Varnish and stone mirror its walls or, where the ray goes
  // down, its floor, both darker than the light here; metal shows some of that and the library's picture.
  vec3 way = inverseTransformDirection( reflect( - geometryViewDir, geometryNormal ), viewMatrix );
  vec3 mirrored = getIBLRadiance( geometryViewDir, geometryNormal, material.roughness ) * clamp( dot( roomLight, vec3( 0.42 ) ), 0.1, 1.2 );
  radiance += roomLight * mix( mix( 0.3, 0.75, smoothstep( - 0.4, 0.4, way.y ) ), 0.25, metalnessFactor ) + mirrored * metalnessFactor;
  #ifdef WINDOWS
    vec3 spot = cameraPosition - ( vec4( vViewPosition, 0.0 ) * viewMatrix ).xyz;
    // Seen at a flat angle a floor blurs the picture towards the viewer much more than sideways.
    float level = abs( inverseTransformDirection( geometryNormal, viewMatrix ).y );
    vec2 blur = 3.2 * material.roughness * material.roughness * vec2( mix( 1.0, saturate( dot( geometryNormal, geometryViewDir ) ), level ), 1.0 );
    radiance = mix( radiance, mix( ${vec(OUTSIDE.ground)}, ${vec(OUTSIDE.sky)}, smoothstep( 0.0, 0.35, way.y ) ), windowIn( spot, way, blur ) );
  #endif
#endif`;
const WEATHER_SHADE = `
#ifndef STANDARD
  reflectedLight.indirectDiffuse += material.diffuseColor * ${vec(PLAIN.bounce)} + ${vec(PLAIN.mirror)};
#endif
reflectedLight.indirectDiffuse *= weather.a;
#ifdef STANDARD
  reflectedLight.indirectSpecular *= weather.a;
  vec3 facing = inverseTransformDirection( normal, viewMatrix );
  reflectedLight.indirectDiffuse += material.diffuseColor * ${vec(BOUNCE.color)} * ( 1.0 - facing.y ) * ( 0.68 + 0.32 * dot( facing.xz, ${vec(BOUNCE.sun)} ) );
#endif`;

/** Rewrites the standard (or, on the low tier, Lambert) shader of a material. */
function adapt(mat, { surf = false, map = "", windows = null }) {
  if (!mat.aoMap) map = "";  // the additions read the picture on uv1
  mat.onBeforeCompile = (sh) => {
    let [v, f] = [sh.vertexShader, sh.fragmentShader];
    const swap = (chunk, text) => { f = f.replace(`#include <${chunk}>`, text); };
    if (surf) {
      v = v.replace("#include <color_pars_vertex>", "#include <color_pars_vertex>\nattribute vec3 surf;\nvarying vec3 vSurf;")
        .replace("#include <color_vertex>", "#include <color_vertex>\nvSurf = surf;");
      swap("color_pars_fragment", "#include <color_pars_fragment>\nvarying vec3 vSurf;");
      swap("roughnessmap_fragment", "float roughnessFactor = vSurf.x;");
      swap("metalnessmap_fragment", "float metalnessFactor = vSurf.y;");
      // glass with a light in it is brightest where one looks straight at it and shows its round shape towards the rim
      swap("emissivemap_fragment", `totalEmissiveRadiance += diffuseColor.rgb * vSurf.z * ${GLOW.toFixed(1)} * mix( 0.3, 1.0, saturate( dot( normal, normalize( vViewPosition ) ) ) );`);
    }
    if (map === "weather") {
      swap("color_fragment", "#include <color_fragment>\nvec4 weather = texture2D( aoMap, vAoMapUv );\ndiffuseColor.rgb *= weather.rgb;");
      swap("aomap_fragment", WEATHER_SHADE);
    }
    if (map === "room" && mat.isMeshStandardMaterial) {
      swap("lights_fragment_begin", THREE.ShaderChunk.lights_fragment_begin.replace("directionalLight = directionalLights[ i ];", `$&\ndirectionalLight.color *= ${SUN_INDOORS.toFixed(2)};`));
      swap("lights_fragment_maps", ROOM_LIGHT);
      swap("aomap_fragment", "");
      if (windows) {
        sh.uniforms.windowAt = { value: windows };
        f = `#define WINDOWS ${windows.length / 2}\n${f.replace("void main() {", `${WINDOWS}void main() {`)}`;
      }
    } else if (map === "room") {  // no shadows on this tier: the baked picture is all the light there is
      ["lights_lambert_fragment", "lights_fragment_begin", "lights_fragment_maps", "lights_fragment_end"].forEach(c => swap(c, ""));
      swap("aomap_fragment", `reflectedLight.indirectDiffuse = diffuseColor.rgb * texture2D( aoMap, vAoMapUv ).rgb * ${LIGHT_RANGE.toFixed(2)};`);
    }
    sh.vertexShader = v;
    sh.fragmentShader = f;
  };
  mat.customProgramCacheKey = () => `building|${surf}|${map}|${windows ? windows.length : 0}`;
  return mat;
}

/** Glass seen from the street: mirrors the sky more the flatter one looks, and lets little of the dark room through. */
function windowGlass(materials) {
  const mat = materials.plain({ color: 0x0c1214, roughness: 0.05, transparent: true, opacity: 0.5, depthWrite: false, variant: "window" });
  if (!mat.isMeshStandardMaterial) { mat.color.set(0x5c6e7a); return mat; }
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace("#include <opaque_fragment>", `
      float mirror = 0.09 + 0.91 * pow( 1.0 - saturate( dot( geometryNormal, geometryViewDir ) ), 5.0 );
      float veil = 1.0 - ( 1.0 - mirror ) * ( 1.0 - opacity );
      gl_FragColor = vec4( ( radiance * mirror + reflectedLight.directSpecular ) / veil, veil );`);
  };
  mat.customProgramCacheKey = () => "building|glass";
  return mat;
}

export function createFinishes({ materials, quality }) {
  const s = quality.settings;
  const own = new Map();
  const waiting = [];
  const patina = loadTexture(`buildings/${PATINA.file}_c.webp`, { size: s.textureSize, anisotropy: s.anisotropy, srgb: true });
  patina.then(t => t.repeat.set(1 / PATINA.size, 1 / PATINA.size)).catch(err => console.warn("building texture", PATINA.file, err.message));

  /** Material with a picture of our own (see OWN) instead of one from the library. */
  function dressed(name, params, tail) {
    const def = OWN[name];
    const key = `${name}|${tail}`;
    if (own.has(key)) return own.get(key);
    const mat = materials.plain({ color: 0xffffff, roughness: def.rough, ...params, variant: `building|${key}` });
    own.set(key, mat);
    const opt = { size: s.textureSize, anisotropy: s.anisotropy };
    waiting.push(Promise.all([
      loadTexture(`buildings/${def.file}_c.webp`, { ...opt, srgb: true }),
      s.normalMaps && def.bumps ? loadTexture(`buildings/${def.file}_n.jpg`, opt) : null,
    ]).then(([map, bumps]) => {
      for (const t of [map, bumps]) t?.repeat.set(1 / def.size[0], 1 / def.size[1]);
      mat.map = map;
      mat.normalMap = bumps;
      mat.needsUpdate = true;
    }).catch(err => console.warn("building texture", name, err.message)));
    return mat;
  }

  const api = {
    /** Outside wall, plinth or roof: a library texture (or an own one, see OWN) with the weather of one building. */
    outdoor(name, building, weather, opts = {}) {
      const mat = OWN[name] ? dressed(name, { vertexColors: true }, building) : materials.surface(name, { ao: false, variant: `building|${building}`, ...opts });
      mat.vertexColors = true;
      mat.aoMap = weather;
      return adapt(mat, { map: "weather" });
    },
    /** The list of windows for indoor() and paint(): [{along, y, w, h, line, alongX, from, to}], see WINDOWS above. */
    windowList(list) {
      const all = list.flatMap(q => [new THREE.Vector4(q.along, q.y, q.w / 2, q.h / 2), new THREE.Vector4(q.line, q.alongX ? 1 : 0, q.from, q.to)]);
      while (all.length % (2 * WINDOW_STEP) || !all.length) all.push(new THREE.Vector4(0, 0, 0, 0), new THREE.Vector4(0, 0, 1, 0));
      return all;
    },
    /** Surface of a room, lit by the baked picture `light`; windows: what it mirrors of them, see windowList(). */
    indoor(name, key, light, { windows, ...opts } = {}) {
      const mat = OWN[name] ? dressed(name, { vertexColors: true, indoor: true }, key) : materials.surface(name, { indoor: true, ao: false, variant: `building|${key}`, ...opts });
      mat.vertexColors = true;
      mat.aoMap = light;
      return adapt(mat, { map: "room", windows });
    },
    /** All untextured parts; map: "weather" outside, "room" inside (then with the windows of the storey), with the picture for it. */
    paint(key, map, picture, windows) {
      const mat = materials.plain({ color: 0xffffff, indoor: map === "room", vertexColors: true, variant: `building-paint|${key}` });
      mat.aoMap = picture;
      if (map === "weather") waiting.push(patina.then((t) => { mat.map = t; mat.color.setScalar(1 / PATINA.mean); mat.needsUpdate = true; }).catch(() => {}));
      return adapt(mat, { surf: true, map, windows });
    },
    /** Boards, plates, curtains and flowers: a picture drawn for one building. */
    print(building, picture, weather) {
      const mat = materials.plain({ color: 0xffffff, roughness: 0.62, vertexColors: true, variant: `building-print|${building}` });
      mat.map = picture;
      mat.aoMap = weather;
      mat.alphaTest = 0.3;  // low, so that blossoms do not vanish in the small versions of the picture
      return adapt(mat, { surf: true, map: "weather" });
    },
    glass: windowGlass(materials),
    /** Plain colour that no light changes: the cut faces of walls in the top view. */
    caps: new THREE.MeshBasicMaterial({ color: 0x23262b }),
    /** Occluder inside walls and roofs: it only exists for the shadow map. */
    core: new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide }),
    /** Resolves when our own pictures are there. */
    get ready() { return Promise.all(waiting); },
    dispose() {  // the library owns the rest
      api.caps.dispose();
      api.core.dispose();
    },
  };
  return api;
}
