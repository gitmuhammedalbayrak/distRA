// Picture quality of the 3D world: three tiers, picked from the graphics driver and then adjusted to
// the frame rate that this computer really reaches. "low" must stay usable without a GPU (the ISO
// kiosk and the browser tests draw with a software renderer).

export const TIERS = {
  low: {
    name: "low", label: "Düşük", pixelRatio: 0.75, minPixelRatio: 0.5, post: false,
    shadows: 0, shadowRange: 0, shadowEvery: 3, pbr: false, normalMaps: false, env: false, textureSize: 512, anisotropy: 1,
    grass: 0, trees: 26, lamps: 0, humanFps: 15, fullHumans: 4, water: "flat", drawDistance: 150,
  },
  medium: {
    name: "medium", label: "Orta", pixelRatio: 1.25, minPixelRatio: 0.7, post: false,
    shadows: 2048, shadowRange: 26, shadowEvery: 1, pbr: true, normalMaps: true, env: true, textureSize: 1024, anisotropy: 4,
    grass: 9000, trees: 60, lamps: 3, humanFps: 30, fullHumans: 10, water: "fresnel", drawDistance: 240,
  },
  high: {
    name: "high", label: "Yüksek", pixelRatio: 2, minPixelRatio: 0.8, post: true,
    shadows: 4096, shadowRange: 34, shadowEvery: 1, pbr: true, normalMaps: true, env: true, textureSize: 1024, anisotropy: 8,
    grass: 30000, trees: 90, lamps: 6, humanFps: 60, fullHumans: 24, water: "full", drawDistance: 320,
  },
};
const ORDER = ["low", "medium", "high"];
/**
 * What a running view changes when it falls to a lower tier. The rest is what its world is made of and stays until the next
 * view: a room or a person that comes later has to match the light of those that are there, and without shadows the sun would
 * shine through the walls. So they are only drawn less often, once for every `shadowEvery` pictures (render.js).
 */
const CHANGEABLE = ["label", "minPixelRatio", "post", "shadowEvery", "humanFps", "fullHumans"];
const STORE_KEY = "distra.quality";
const FALL_KEY = "distra.quality.fell";
const USABLE = 27;             // pictures per second: below this the picture gets coarser than the page
const SMOOTH = 48;             // what a picture that is finer than the pixels of the page must not cost

/** Tier for a graphics driver name (WEBGL_debug_renderer_info). */
export function tierForDriver(driver, { mobile = false } = {}) {
  const d = String(driver || "").toLowerCase();
  if (/swiftshader|llvmpipe|softpipe|software|basic render|virgl|vmware|virtualbox/.test(d)) return "low";
  if (mobile || /mali|adreno [1-5]|powervr|videocore/.test(d)) return "medium";
  if (/nvidia|geforce|quadro|rtx|radeon (rx|pro)|arc\(tm\)|arc a\d|apple m\d/.test(d)) return "high";
  return "medium";
}

/** Graphics driver name, read from a throw-away context; "" without WebGL. */
function probeDriver(doc = globalThis.document) {
  try {
    const gl = doc.createElement("canvas").getContext("webgl2") || doc.createElement("canvas").getContext("webgl");
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || "";
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return name;
  } catch (_) {
    return "";
  }
}

const read = (storage) => { try { return storage.getItem(STORE_KEY); } catch (_) { return null; } };

/** What the user asked for: ?quality=low|medium|high, else the saved choice, else "auto". */
export function chosenQuality(search = globalThis.location?.search || "", storage = globalThis.localStorage) {
  const fromUrl = new URLSearchParams(search).get("quality");
  if (TIERS[fromUrl]) return fromUrl;
  const saved = storage ? read(storage) : null;
  return TIERS[saved] ? saved : "auto";
}

/** Tier in which "auto" ended on this graphics card within the last day, so that nobody waits for it again. */
function lastFall(storage, driver) {
  try {
    const fall = JSON.parse(storage.getItem(FALL_KEY));
    return fall.driver === driver && Date.now() - fall.at < 864e5 && TIERS[fall.tier] ? fall.tier : null;
  } catch (_) { return null; }
}

export function createQuality({ driver = probeDriver(), search, storage = globalThis.localStorage } = {}) {
  const choice = chosenQuality(search, storage);
  const auto = choice === "auto";
  const mobile = /android|iphone|ipad|mobile/i.test(globalThis.navigator?.userAgent || "");
  let tier = auto ? lastFall(storage, driver) || tierForDriver(driver, { mobile }) : choice;
  const listeners = new Set();
  const device = globalThis.devicePixelRatio || 1;
  const startRatio = (t) => Math.min(TIERS[t].pixelRatio, Math.max(device, TIERS[t].minPixelRatio));

  let last = 0;                  // when the last picture was drawn, ms
  let beat = 1000;               // ms: shortest time between two pictures, which is the pace of the screen
  let time = 0;                  // of the running window, ms
  let frames = 0;
  let windows = 0;
  let step = null;               // the last change: {from, hope}; from: ratio before, hope: what a coarser picture has to bring
  let rest = 0;                  // windows without a coarser picture, because the last one was no help
  let pause = 5;                 // the next rest
  let tooFine = { ratio: Infinity, windows: 0, span: 0 };   // a ratio that was too slow, and for how long it is remembered
  let slow = 0;

  function setRatio(v) {
    q.pixelRatio = Math.round(v * 100) / 100;
    listeners.forEach(cb => cb("pixelRatio"));
  }
  /** Decides after every window. The picture may be finer than the pixels of the page only while everything runs smoothly. */
  function judge() {
    const { fps, pixelRatio: ratio, settings: { minPixelRatio: min } } = q;
    const goal = ratio > 1 ? SMOOTH : USABLE;
    const finer = Math.min(startRatio(tier), ratio * 1.12);
    const tried = step;
    step = null;
    rest = Math.max(0, rest - 1);
    tooFine.windows -= 1;
    if (tried?.hope > fps) {                 // the processor or the screen sets the pace, not the size of the picture
      rest = pause;
      pause = Math.min(300, pause * 2);
      setRatio(tried.from);
      return;
    }
    if (fps < goal && ratio > min + 0.01 && !rest) {
      const span = Math.abs(ratio - tooFine.ratio) < 0.01 ? Math.min(150, tooFine.span * 2) : 30;
      tooFine = { ratio, windows: span, span };
      const coarser = tried?.from < ratio ? tried.from : Math.max(ratio > 1 ? 1 : min, ratio * Math.min(0.9, Math.max(0.7, Math.sqrt(fps / goal / 1.25))));
      step = { from: ratio, hope: fps * (1 + ((ratio / coarser) ** 2 - 1) * 0.3) };   // a third of what fewer pixels can bring
      setRatio(coarser);
    } else if (fps > Math.min(55, 950 / beat) && finer > ratio + 0.01 && (tooFine.windows <= 0 || finer < tooFine.ratio - 0.01)) {
      step = { from: ratio };
      setRatio(finer);
    }
    slow = fps < 20 && !step ? slow + 1 : 0;
    if (slow < 3 || !auto || tier === "low") return;
    slow = rest = 0;
    tier = ORDER[ORDER.indexOf(tier) - 1];
    try { storage.setItem(FALL_KEY, JSON.stringify({ driver, tier, at: Date.now() })); } catch (_) { /* private mode */ }
    for (const key of CHANGEABLE) q.settings[key] = TIERS[tier][key];
    q.pixelRatio = startRatio(tier);
    listeners.forEach(cb => cb("tier"));
  }

  const q = {
    driver,
    auto,
    get tier() { return tier; },
    settings: { ...TIERS[tier] },
    pixelRatio: startRatio(tier),
    fps: 0,
    /** cb(what) with "pixelRatio" or "tier"; returns a function that stops it. */
    on(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    /** Save the user's choice ("auto" or a tier). Takes full effect when the 3D view is rebuilt. */
    choose(name) {
      try { storage.setItem(STORE_KEY, name); storage.removeItem(FALL_KEY); } catch (_) { /* private mode */ }
    },
    /** Call once per drawn picture with its time stamp. Lowers or raises the resolution, and lowers the tier as a last resort. */
    frame(stamp) {
      const gap = stamp - last;
      last = stamp;
      if (!(gap < 3000) || document.hidden) { time = frames = 0; return; }   // the page slept
      if (gap > 3) beat = Math.min(beat, gap);
      time += gap;
      frames += 1;
      if (time < 2000) return;
      q.fps = frames / time * 1000;
      time = frames = 0;
      windows += 1;
      if (windows > 1) judge();  // the first seconds load textures and compile shaders
    },
  };
  return q;
}
