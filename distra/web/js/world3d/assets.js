// Loads and caches everything the 3D world needs from /web/assets (models, textures, skies).
// Loaded files stay in memory, so reopening the 3D view or rebuilding a room costs no download.
// Needs the global THREE (three.min.js); the addons are therefore imported on first use.

const ASSET_ROOT = "/web/assets/";
const AGAIN = [1000, 3000, 10000];   // ms until a file that got lost on the way is asked for once more

const cache = new Map();
const drawable = new Set();          // loaded pictures and models: what can lie on a graphics card
const listeners = new Set();
let started = 0;
let finished = 0;

const notify = () => listeners.forEach(cb => cb({ loaded: finished, total: started }));

/** Calls cb({loaded, total}) while files arrive. Returns a function that stops it. */
export function onProgress(cb) {
  listeners.add(cb);
  cb({ loaded: finished, total: started });
  return () => listeners.delete(cb);
}

function once(key, make) {
  if (!cache.has(key)) {
    started += 1;
    notify();
    const job = Promise.resolve().then(make).finally(() => { finished += 1; notify(); });
    job.catch(() => cache.delete(key));  // a later call may try again
    cache.set(key, job);
  }
  return cache.get(key);
}

/** Resolves after so many ms, or as soon as the browser is back on the net. */
const rest = (ms) => new Promise((resolve) => {
  const wake = () => {
    clearTimeout(timer);
    globalThis.removeEventListener("online", wake);
    resolve();
  };
  const timer = setTimeout(wake, ms);
  globalThis.addEventListener("online", wake);
});

/**
 * Asks again for what got lost on the way. Whoever needs a file waits for it only once, so a line that breaks for a moment
 * would otherwise leave the city without trees or people until the view is opened anew. ask(turn): 0 for the first time.
 */
async function insist(ask) {
  for (let turn = 0; ; turn += 1) {
    try {
      return await ask(turn);
    } catch (error) {
      if (error.missing || turn === AGAIN.length) throw error;
    }
    await rest(AGAIN[turn]);
  }
}

/** Contents of a file; how: "text", "blob" or "arrayBuffer". */
const get = (rel, how) => insist(async () => {
  const res = await fetch(ASSET_ROOT + rel);
  if (!res.ok) throw Object.assign(new Error(`${rel}: ${res.status}`), { missing: res.status < 500 });   // from 500 on it is a bad moment
  return res[how]();
});

let slashes = "/";
/**
 * three.js addon module by path, e.g. addon("postprocessing/RenderPass.js"). Some browsers never ask again for a module that did
 * not come, nor for one that such a module imports. With one more slash it is the same file, but a new address for all of them.
 */
export const addon = (path) => insist((turn) => {
  if (turn) slashes += "/";
  return import(`../vendor/three${slashes}${path}`);
});

export function loadJSON(rel) {
  return once(`json:${rel}`, async () => JSON.parse(await get(rel, "text")));
}

/**
 * Texture from an image file. opts: srgb (colour data), size (largest side in pixels), wrap
 * ("repeat"|"clamp"), anisotropy, channel (uv set). Decoding happens off the main thread.
 */
export function loadTexture(rel, opts = {}) {
  const { srgb = false, size = 0, wrap = "repeat", anisotropy = 4, channel = 0 } = opts;
  return once(`tex:${rel}|${srgb}|${size}|${wrap}|${channel}`, async () => {
    const blob = await get(rel, "blob");
    const how = { imageOrientation: "flipY", premultiplyAlpha: "none", colorSpaceConversion: "none" };
    let image = await createImageBitmap(blob, how);
    if (size && Math.max(image.width, image.height) > size) {
      const k = size / Math.max(image.width, image.height);
      const small = await createImageBitmap(blob, {
        ...how, resizeWidth: Math.round(image.width * k), resizeHeight: Math.round(image.height * k), resizeQuality: "medium",
      });
      image.close();
      image = small;
    }
    const tex = new THREE.Texture(image);
    tex.flipY = false;  // already flipped while decoding
    tex.wrapS = tex.wrapT = wrap === "clamp" ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.anisotropy = anisotropy;
    tex.channel = channel;
    tex.needsUpdate = true;
    drawable.add(tex);
    return tex;
  });
}

/** Radiance .hdr picture as an equirectangular texture. */
export function loadHDR(rel) {
  return once(`hdr:${rel}`, async () => {
    const [{ RGBELoader }, buf] = await Promise.all([
      addon("loaders/RGBELoader.js"), get(rel, "arrayBuffer"),
    ]);
    const img = new RGBELoader().parse(buf);
    const tex = new THREE.DataTexture(img.data, img.width, img.height, THREE.RGBAFormat, img.type);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.LinearSRGBColorSpace;
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.flipY = true;
    tex.needsUpdate = true;
    drawable.add(tex);
    return tex;
  });
}

let gltfLoader = null;
function getGLTFLoader() {
  if (!gltfLoader) {
    gltfLoader = Promise.all([addon("loaders/GLTFLoader.js"), addon("libs/meshopt_decoder.module.js")])
      .then(([{ GLTFLoader }, { MeshoptDecoder }]) => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder));
    gltfLoader.catch(() => { gltfLoader = null; });
  }
  return gltfLoader;
}

/**
 * Parsed .glb ({scene, animations, ...}). The result is shared: clone `scene` before adding it and never dispose
 * its geometry.
 */
export function loadGLB(rel) {
  return once(`glb:${rel}`, async () => {
    const [loader, buf] = await Promise.all([getGLTFLoader(), get(rel, "arrayBuffer")]);
    const model = await loader.parseAsync(buf, ASSET_ROOT + rel.replace(/[^/]*$/, ""));
    drawable.add(model);
    return model;
  });
}

/**
 * Takes all loaded files off the graphics card; they stay in memory for the next view. Call it before a renderer ends: a file
 * that still lies on its card keeps the closed renderer in memory, and with it everything else on that card.
 */
export function clearCard() {
  for (const file of drawable) {
    if (file.isTexture) file.dispose();
    file.scene?.traverse((o) => {
      o.geometry?.dispose();
      if (!o.material) return;
      Object.values(o.material).forEach((value) => { if (value?.isTexture) value.dispose(); });
      o.material.dispose();
    });
  }
}
