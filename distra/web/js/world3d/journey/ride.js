// The picture of the ride to another city: a bus on a country road or a ferry on the strait, between the old city and
// the new one. Building the new city blocks the page for up to a second at a time, so nothing here is moved by the
// program: layers of pictures run past as CSS animations, which the browser's compositor plays on its own
// (world3d-journey.css). The pictures come from tools/assets/journey/.
import { el } from "../hud.js";

const wait = (ms) => new Promise(done => setTimeout(done, ms));
const nextFrame = () => new Promise(done => requestAnimationFrame(done));

const SEA = ["sea_far", "sea_beyond", "sea_mid", "sea_near", "sea_front"];
/** Layers from far to near; the vehicle stands between `behind` and `before`. */
const SCENES = {
  bus: {
    far: ["sky", "mountains", "ridge"], behind: ["field", "grove", "wall", "road"], before: ["verge", "front", "close", "closer"],
    pictures: (name) => ["sky", "mountains", "ridge", "field", "grove", "wall", "road", "verge", "front", "rim", "mirror", name, `${name}_under`, `${name}_shine`],
  },
  ferry: {
    far: ["sky", "coast", "deep"], behind: SEA.slice(0, 3), before: [...SEA.slice(3), "sea_close", "sea_closer"],
    pictures: () => ["sky", "coast", ...SEA.flatMap(name => [`${name}_a`, `${name}_b`]), "ferry", "ferry_water", "foam", "smoke", "gull", "flag"],
  },
};

const kindOf = ({ ship }) => (ship ? "ferry" : "bus");
/** Files that the ride of a trip needs. The way home shows the other side of the bus. */
export const picturesOf = (trip) => SCENES[kindOf(trip)].pictures(trip.home ? "bus_home" : "bus").map(name => `/web/assets/journey/${name}.webp`);

const loading = new Map();
/** Loads and decodes the pictures of a ride once. Resolves to false if one of them cannot be had. */
export function prepareRide(trip) {
  const key = `${kindOf(trip)}${trip.home ? " home" : ""}`;
  if (!loading.has(key)) {
    const images = picturesOf(trip).map(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return image;                      // kept, so that the decoded pictures stay in memory until the ride
    });
    loading.set(key, Promise.all(images).catch((err) => {
      console.warn("ride pictures", err.message);
      loading.delete(key);
      return null;
    }));
  }
  return loading.get(key);
}

const layer = (name, ...children) => el("i", { class: `w3-ride-${name}` }, ...children);
// A strip of sea holds its second moment, which comes and goes over the first one.
const strips = (names) => names.map(name => (name.startsWith("sea") ? layer(name, el("i")) : layer(name)));

/** Tells the stylesheet how many letters have to find room. */
function letters(node, count) {
  node.style.setProperty("--n", count);
  return node;
}
const longestWord = (name) => Math.max(1, ...name.split(/[\s-]+/).map(word => word.length));

const bus = ({ to }) => el("div", { class: "w3-ride-car" },
  layer("frame w3-ride-under"),
  [0, 1].map(k => layer(`wheel w3-ride-wheel-${k}`, el("i"))),
  el("div", { class: "w3-ride-body" },
    letters(layer("sign", to.toLocaleUpperCase("tr")), to.length || 1), layer("frame w3-ride-hull"), layer("frame w3-ride-shine", el("i"))));

const ferry = () => el("div", { class: "w3-ride-car" },
  layer("frame w3-ride-water"),
  el("div", { class: "w3-ride-land" }, layer("wash", el("i"))),
  el("div", { class: "w3-ride-body" }, layer("smoke", el("i")), layer("flag", el("i")), layer("frame w3-ride-hull")),
  el("div", { class: "w3-ride-land" }, layer("wake", el("i"))),
  ["a", "b", "c"].map(k => layer(`gull w3-ride-gull-${k}`, el("i"))));

/** Full-screen picture of the ride. trip: {from, to, line, ship, home}. */
export function rideScreen(trip) {
  const { from, to, line, home } = trip;
  const { far, behind, before } = SCENES[kindOf(trip)];
  return el("div", { class: `w3-ride w3-ride-by-${kindOf(trip)}${home ? " w3-ride-home" : ""}`, role: "status" },
    el("div", { class: "w3-ride-scene", "aria-hidden": "true" },
      el("div", { class: "w3-ride-far" }, strips(far)),
      el("div", { class: "w3-ride-land" }, strips(behind)),
      trip.ship ? ferry() : bus(trip),
      el("div", { class: "w3-ride-land" }, strips(before)),
      layer("shade")),
    letters(el("div", { class: "w3-ride-card" },
      el("span", {}, home ? "Eve dönülüyor" : line),
      el("div", {}, el("strong", {}, from), el("i"), el("strong", {}, to))), longestWord(from) + longestWord(to)));
}

/** The new city is on screen (or has failed with its own message). */
async function arrived() {
  for (let i = 0; i < 160 && document.querySelector("#twin3d-canvas .w3-loading:not(.w3-gone):not(.w3-failed)"); i += 1) await wait(120);
}

/** Plays the ride while enter() replaces the whole 3D view, so nothing in here may use `world`. Resolves when it has faded away. */
export async function ride(trip, ms, enter) {
  const screen = rideScreen(trip);
  const ready = prepareRide(trip).then(async (images) => {
    if (images) screen.classList.add("w3-ride-ready");
    // Two frames later the animations belong to the compositor.
    await nextFrame();
    await nextFrame();
  });
  document.getElementById("twin3d-view").append(screen);
  await Promise.all([wait(420), Promise.race([ready, wait(700)])]);      // let it cover the old city first
  // The first pictures of the new city keep the page busy: a timer could take the ride away before one has seen it fade.
  const fade = () => {
    screen.classList.add("w3-gone");
    return Promise.allSettled(screen.getAnimations().map(a => a.finished)).then(() => screen.remove());
  };
  try {
    await Promise.all([wait(ms), Promise.resolve(enter()).then(arrived)]);
  } catch (error) {
    fade();
    throw error;
  }
  await fade();
}
