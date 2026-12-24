// Drawing core of the 3D world: renderer, camera, daylight with shadows, image based lighting, sky, fog,
// lamps, post-processing and exposure. One instance lives as long as the 3D view is open; the world inside
// `scene` may be rebuilt without touching it.
import { addon, clearCard, loadHDR, loadJSON, loadTexture } from "./assets.js";
import { createQuality } from "./quality.js";

const OUTDOOR_EXPOSURE = 0.62;
const INDOOR_EXPOSURE = 0.92;
const HORIZON = 0xc9d9e6;
const JUMP = 2;                  // metres: nobody runs that far while a shadow map is in use

// The sky photo is display-referred, everything else is lit in scene units. These invert the ACES curve of
// three.js, so the sky survives tone mapping unchanged (at outdoor exposure) and still reacts to exposure.
const ACES_IN = new THREE.Matrix3().set(0.59719, 0.35458, 0.04823, 0.076, 0.90834, 0.01566, 0.0284, 0.13383, 0.83777);
const ACES_OUT = new THREE.Matrix3().set(1.60475, -0.53108, -0.07367, -0.10208, 1.10813, -0.00605, -0.00327, -0.07276, 1.07602);
const ACES_IN_INV = ACES_IN.clone().invert();
const ACES_OUT_INV = ACES_OUT.clone().invert();
const UNTONEMAP_GLSL = `
  uniform mat3 acesInInv, acesOutInv; uniform float baseExposure;
  vec3 untonemap(vec3 c) {
    vec3 y = clamp(acesOutInv * c, 0.0, 0.93);
    vec3 a = 1.0 - 0.983729 * y, b = 0.0245786 - 0.432951 * y, k = 0.000090537 + 0.238081 * y;
    return max(acesInInv * ((-b + sqrt(b * b + 4.0 * a * k)) / (2.0 * a)), vec3(0.0)) * 0.6 / baseExposure;
  }`;
const mapEach = (v, f) => v.set(f(v.x), f(v.y), f(v.z));
function untonemap(color) {
  const v = new THREE.Vector3(color.r, color.g, color.b).applyMatrix3(ACES_OUT_INV);
  mapEach(v, y0 => {
    const y = Math.min(0.93, Math.max(0, y0));
    const a = 1 - 0.983729 * y;
    const b = 0.0245786 - 0.432951 * y;
    return (-b + Math.sqrt(b * b + 4 * a * (0.000090537 + 0.238081 * y))) / (2 * a);
  });
  return v.applyMatrix3(ACES_IN_INV).multiplyScalar(0.6 / OUTDOOR_EXPOSURE);
}
function tonemap(v, exposure) {
  const c = v.clone().multiplyScalar(exposure / 0.6).applyMatrix3(ACES_IN);
  mapEach(c, x => (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.432951) + 0.238081));
  return mapEach(c.applyMatrix3(ACES_OUT), x => Math.min(1, Math.max(0, x)));
}

/** onLost: called when the graphics card has dropped everything (sleep, a driver that crashed); onBack: when it can draw again. */
export function createRenderCore(container, { quality = createQuality(), onLost, onBack } = {}) {
  const s = quality.settings;
  const renderer = new THREE.WebGLRenderer({ antialias: !s.post, powerPreference: "high-performance" });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = OUTDOOR_EXPOSURE;
  // Asking for the messages of the shader compiler makes the page wait for it: only with ?debug.
  renderer.debug.checkShaderErrors = new URLSearchParams(location.search).has("debug");
  renderer.shadowMap.enabled = s.shadows > 0;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;           // render() says when
  renderer.domElement.style.display = "block";
  // The soft edges of hair and leaves (alpha to coverage) leave see-through pixels; a light page behind them would sparkle.
  renderer.domElement.style.background = "#000";
  renderer.domElement.addEventListener("webglcontextlost", onLost);
  renderer.domElement.addEventListener("webglcontextrestored", onBack);
  container.append(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(HORIZON);
  const camera = new THREE.PerspectiveCamera(62, 1, 0.06, s.drawDistance);

  // Daylight. The direction matches the sun in the sky picture.
  const sunDir = new THREE.Vector3(0.553, 0.743, 0.377).normalize();
  const sun = new THREE.DirectionalLight(0xfff0d8, s.pbr ? 5.2 : 3.4);
  sun.castShadow = s.shadows > 0;
  if (sun.castShadow) {
    const r = s.shadowRange;
    sun.shadow.mapSize.set(s.shadows, s.shadows);
    Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 1, far: 140 });
    sun.shadow.bias = -0.00025;
    sun.shadow.normalBias = 0.022;
  }
  scene.add(sun, sun.target);
  // Without image based lighting the sky and ground light come from here.
  const hemi = new THREE.HemisphereLight(0xdbe9f7, 0x7a7355, s.env ? 0 : 2.4);
  scene.add(hemi);

  // ---- environment pictures ----
  const env = { day: null, room: null };
  let envTargets = [];
  const waiting = { day: new Set(), room: new Set() };
  function useEnvironment(mat, place = "day", intensity = 1) {
    if (!s.env || !mat.isMeshStandardMaterial) return;
    mat.envMapIntensity = intensity * (place === "room" ? 0.9 : 1);
    if (!env[place]) {
      Object.keys(waiting).forEach(k => waiting[k].delete(mat));
      waiting[place].add(mat);
    } else if (mat.envMap !== env[place]) {
      mat.envMap = env[place];
      mat.needsUpdate = true;
    }
  }

  // ---- sky ----
  const horizon = new THREE.Color(HORIZON);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    uniforms: {
      map: { value: null }, has: { value: 0 }, bottom: { value: 0.53 }, drift: { value: 0 },
      zenith: { value: new THREE.Color(0x3f77b8) }, horizon: { value: horizon },
      acesInInv: { value: ACES_IN_INV }, acesOutInv: { value: ACES_OUT_INV }, baseExposure: { value: OUTDOOR_EXPOSURE },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * mat4(mat3(modelViewMatrix)) * vec4(position, 1.0);
        gl_Position.z = gl_Position.w;
      }`,
    fragmentShader: `${UNTONEMAP_GLSL}
      uniform sampler2D map; uniform float has, bottom, drift; uniform vec3 zenith, horizon;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float up = clamp(d.y, 0.0, 1.0);
        vec3 col = mix(horizon, zenith, pow(up, 0.55));
        if (has > 0.5) {
          float v = 0.5 - asin(clamp(d.y, -1.0, 1.0)) / 3.14159265;   // 0 at the zenith
          float u = atan(d.z, d.x) / 6.2831853 + 0.5 + drift;
          // The seam of atan would pick a tiny mip level; derivatives of a continuous angle avoid that.
          float u2 = fract(u + 0.5) - 0.5;
          vec2 dx = vec2(min(abs(dFdx(u)), abs(dFdx(u2))), dFdx(v));
          vec2 dy = vec2(min(abs(dFdy(u)), abs(dFdy(u2))), dFdy(v));
          vec3 pic = textureGrad(map, vec2(u, 1.0 - min(v / bottom, 0.999)), dx, -dy).rgb;
          col = mix(horizon, pic, smoothstep(-0.004, 0.055, d.y));
        }
        gl_FragColor = vec4(untonemap(col), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  sky.name = "sky";
  scene.add(sky);

  const ready = loadJSON("sky/manifest.json").then(async (m) => {
    sunDir.fromArray(m.day.sunDir).normalize();
    const picture = loadTexture(m.day.sky, { srgb: true, wrap: "clamp", size: s.pbr ? 4096 : 2048 }).then(t => {
      t.wrapS = THREE.RepeatWrapping;
      skyMat.uniforms.map.value = t;
      skyMat.uniforms.bottom.value = m.day.skyBottomV;
      skyMat.uniforms.has.value = 1;
    });
    if (s.env) {
      const [day, room] = await Promise.all([loadHDR(m.day.env), loadHDR(m.room.env)]);
      if (disposed) return;
      const pmrem = new THREE.PMREMGenerator(renderer);
      envTargets = [day, room].map(picture => pmrem.fromEquirectangular(picture));
      [env.day, env.room] = envTargets.map(target => target.texture);
      pmrem.dispose();
      scene.environment = env.day;
      for (const place of Object.keys(waiting)) {
        waiting[place].forEach(mat => { mat.envMap = env[place]; mat.needsUpdate = true; });
        waiting[place].clear();
      }
    }
    await picture;
  }).catch(err => console.warn("sky", err.message));

  // ---- lamps: a few real lights follow the lamps nearest to the viewer ----
  const pool = Array.from({ length: s.lamps }, () => {
    const l = new THREE.PointLight(0xffd9a8, 0, 8, 1.7);
    scene.add(l);
    return { light: l, lamp: null };
  });
  let lamps = [];
  let lampTimer = 0;
  function updateLamps(dt) {
    if (!pool.length) return;
    lampTimer -= dt;
    if (lampTimer <= 0) {
      lampTimer = 0.4;
      const eye = view;
      const near = lamps.map(l => [Math.hypot(l.x - eye.x, (l.y - eye.y) * 2, l.z - eye.z), l])
        .filter(([d]) => d < 22).sort((a, b) => a[0] - b[0]).slice(0, pool.length).map(([, l]) => l);
      const free = pool.filter(p => !near.includes(p.lamp));
      near.filter(l => !pool.some(p => p.lamp === l)).forEach(l => {
        const p = free.find(q => q.light.intensity < 0.05);
        if (p) { p.lamp = l; p.light.position.set(l.x, l.y, l.z); p.light.color.set(l.color ?? 0xffd9a8); p.light.distance = l.distance ?? 8; }
      });
      pool.forEach(p => { p.goal = near.includes(p.lamp) ? (p.lamp.intensity ?? 9) : 0; });
    }
    pool.forEach(p => { p.light.intensity += ((p.goal || 0) - p.light.intensity) * Math.min(1, dt * 5); });
  }

  // ---- post-processing (high tier) ----
  let composer = null;
  async function buildComposer() {
    const [{ EffectComposer }, { RenderPass }, { UnrealBloomPass }, { OutputPass }] = await Promise.all([
      addon("postprocessing/EffectComposer.js"), addon("postprocessing/RenderPass.js"), addon("postprocessing/UnrealBloomPass.js"),
      addon("postprocessing/OutputPass.js"),
    ]);
    if (disposed || !s.post) return;
    const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
    const c = new EffectComposer(renderer, target);
    c.setPixelRatio(quality.pixelRatio);
    c.setSize(size.x, size.y);
    c.addPass(new RenderPass(scene, camera));
    c.addPass(new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.14, 0.45, 3.6));
    c.addPass(new OutputPass());
    composer = c;
  }
  function dropComposer() {
    composer?.passes.forEach(pass => pass.dispose());
    composer?.dispose();
    composer = null;
  }

  // ---- size ----
  const size = new THREE.Vector2(1, 1);
  function resize() {
    size.set(container.clientWidth || globalThis.innerWidth, container.clientHeight || globalThis.innerHeight - 48);
    camera.aspect = size.x / size.y;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(quality.pixelRatio);
    renderer.setSize(size.x, size.y);
    if (composer) { composer.setPixelRatio(quality.pixelRatio); composer.setSize(size.x, size.y); }
  }
  resize();
  globalThis.addEventListener("resize", resize);
  const offQuality = quality.on(() => {
    if (!s.post) dropComposer();
    resize();
  });

  // ---- per frame ----
  const view = new THREE.Vector3();
  const shadowAt = new THREE.Vector3();
  const drawnAt = new THREE.Vector3();     // shadowAt of the shadow map that is in use
  let shadowAge = Infinity;                // pictures since that one was drawn
  const right = new THREE.Vector3();
  const upDir = new THREE.Vector3();
  const horizonLight = untonemap(horizon);
  let indoor = 0;
  let indoorGoal = 0;
  let disposed = false;
  let time = 0;

  function followSun(focus) {
    if (!sun.castShadow) {
      sun.position.copy(focus).addScaledVector(sunDir, 60);
      sun.target.position.copy(focus);
      return;
    }
    // Move in whole shadow texels, otherwise the edges crawl while walking.
    const texel = (s.shadowRange * 2) / s.shadows;
    right.crossVectors(THREE.Object3D.DEFAULT_UP, sunDir).normalize();
    upDir.crossVectors(sunDir, right);
    const a = Math.round(focus.dot(right) / texel) * texel;
    const b = Math.round(focus.dot(upDir) / texel) * texel;
    const c = focus.dot(sunDir);
    shadowAt.set(0, 0, 0).addScaledVector(right, a).addScaledVector(upDir, b).addScaledVector(sunDir, c);
    sun.target.position.copy(shadowAt);
    sun.position.copy(shadowAt).addScaledVector(sunDir, 70);
  }

  const core = {
    renderer, scene, camera, quality, sun, sunDir, hemi, sky, env, size,
    /** Resolves when sky, environment light and post-processing are there (the scene may be drawn before that). */
    ready: s.post ? ready.then(buildComposer).catch(err => console.warn("post-processing", err.message)) : ready,
    useEnvironment,
    /** Lamps of the world: [{x, y, z, color, intensity, distance}]. The nearest few give real light. */
    setLamps(list) { lamps = list; pool.forEach(p => { p.lamp = null; p.goal = 0; }); lampTimer = 0; },
    /** 0 outdoors, 1 inside a building: exposure adapts like an eye. */
    setIndoor(v) { indoorGoal = v; },
    /** Roofs or walls have come or gone at once: the next picture gets new shadows, also where most pictures do without. */
    renewShadows() { shadowAge = Infinity; },
    get exposure() { return renderer.toneMappingExposure; },
    resize,
    /**
     * Has the shaders made for all that is in the scene by now, or for something that comes into it later, and resolves when
     * they are there. The browser makes them beside the page and several at a time; for a picture that needs a missing one,
     * the page has to wait.
     */
    async compile(what = scene) {
      if (disposed) return;
      renderer.setRenderTarget(composer?.renderTarget1 || null);   // a picture that is worked on afterwards needs others
      renderer.compile(what, camera, scene);
      renderer.setRenderTarget(null);
      while (!disposed && renderer.info.programs.some(p => !p.isReady())) await new Promise(resolve => setTimeout(resolve, 20));
    },
    /** Draw one frame. focus: what the shadows should be sharp around (usually the player); stamp: time of the picture, ms. */
    render(dt, focus, stamp = performance.now()) {
      time += dt;
      camera.getWorldPosition(view);
      followSun(focus || view);
      updateLamps(dt);
      indoor += (indoorGoal - indoor) * Math.min(1, dt * 2.2);
      renderer.toneMappingExposure = OUTDOOR_EXPOSURE + (INDOOR_EXPOSURE - OUTDOOR_EXPOSURE) * indoor;
      // Fog must meet the sky at the horizon. Drawn directly, three.js adds fog after tone mapping; with
      // the composer it comes before.
      scene.fog.density = composer ? 0.0029 : 0.0052;   // the same amount hides more before tone mapping
      if (composer) scene.fog.color.setRGB(horizonLight.x, horizonLight.y, horizonLight.z);
      else scene.fog.color.setRGB(...tonemap(horizonLight, renderer.toneMappingExposure).toArray());
      skyMat.uniforms.drift.value = time * 0.00012;
      quality.frame(stamp);
      // The last shadow map does for a few pictures, but not somewhere else: the walls there are not in it, and the sun would shine through.
      shadowAge += 1;
      if (shadowAge >= s.shadowEvery || drawnAt.distanceTo(shadowAt) > JUMP) {
        shadowAge = 0;
        drawnAt.copy(shadowAt);
      }
      renderer.shadowMap.needsUpdate = shadowAge === 0;
      // three.js sends what has moved to the card once per picture number, and a shadow map uses up the number of the next picture:
      // there people would keep their old pose, and a face that has just come near would be torn.
      if (shadowAge) renderer.info.render.frame += 1;
      if (composer && !renderer.xr.isPresenting) composer.render(dt);
      else renderer.render(scene, camera);
    },
    /** Gives everything on the graphics card back, and the card too: a page may have a few drawing contexts only. */
    dispose() {
      disposed = true;
      offQuality();
      globalThis.removeEventListener("resize", resize);
      renderer.setAnimationLoop(null);
      dropComposer();
      [...envTargets, sun, sky.geometry, skyMat].forEach(thing => thing.dispose());
      clearCard();
      renderer.dispose();
      // From here on nothing that happens to this canvas is the business of the view that comes next.
      renderer.domElement.removeEventListener("webglcontextlost", onLost);
      renderer.domElement.removeEventListener("webglcontextrestored", onBack);
      if (!renderer.getContext().isContextLost()) renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
  return core;
}
