// Photographs for the page "Yapı" of the catalogue (distra/web/js/world3d/found3d.js): what one can build, as it looks.
//
//   node places/photograph.mjs ../../distra/web/assets/places
//
// Starts distRA with an empty city, has everything built there and puts the camera in front of it. Needs Python 3.11 and
// Chromium for Playwright. With a third argument only the pictures with these names are taken, for example "oda,kafe": houses
// and trees are different in every new city, so that a tree can stand in the way.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const REPOSITORY = fileURLToPath(new URL("../../../", import.meta.url));
const WIDTH = 336;               // of a picture in pixels, twice its size on the page
const HEIGHT = 248;
const DRAWN = 3;                 // times larger, for smooth edges
const PORT = 8497;
const BASE = `http://127.0.0.1:${PORT}`;
const ACTOR = "egemen";

/** Where the camera stands and what it looks at, in metres from the middle of a room or of the front of a house. */
const VIEWS = {
  oda: { room: "Toplantı odası", from: [2.5, 2.2, 3.9], to: [-0.6, 0.8, -0.8], fov: 50 },
  kat: { house: "Şube", from: [10.5, 6.2, 14.5], to: [0.6, 3.7, -1], fov: 40 },
  bina: { house: "Ofis", from: [10.5, 4.6, 14.7], to: [0.6, 2, -1], fov: 38 },
  kafe: { house: "Kafe", from: [13, 3.6, 15.5], to: [0.4, 1.9, -1], fov: 38 },
  kutuphane: { house: "Kütüphane", from: [14.8, 4.6, 20.8], to: [1.2, 3.4, -1.8], fov: 33 },
};

async function api(route, body) {
  const answer = await fetch(`${BASE}/api/gui/${route}`, body && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ actor: ACTOR, ...body }),
  });
  const data = await answer.json();
  if (!answer.ok) throw new Error(`${route}: ${data.error}`);
  return data;
}

async function until(check, what) {
  for (const end = Date.now() + 180000; Date.now() < end; await pause(250)) if (await check().catch(() => false)) return;
  throw new Error(`waited too long for ${what}`);
}

/** A city with one house of every kind. */
async function build() {
  const main = await api("layout/build", { kind: "ilk-bina", name: "Merkez" });
  await api("layout/build", { kind: "oda", name: "Toplantı odası", parent_id: main.floor_id });
  const [land] = (await api(`layout/land?actor=${ACTOR}`)).lands;
  for (const [kind, name] of [["bina", "Ofis"], ["kafe", "Kafe"], ["kutuphane", "Kütüphane"]]) await api("layout/build", { kind, name, parent_id: land.id });
  const branch = await api("layout/build", { kind: "bina", name: "Şube", parent_id: land.id });
  await api("layout/build", { kind: "kat", name: "Yönetim", parent_id: branch.building_id });
}

/** Runs in the page: stands me next to the place, out of the picture, and holds the camera there. */
function pose({ room, house, from, to, fov }) {
  const { plan, player, core, camera } = window.__distraScene.world;
  const at = room ? Object.values(plan.rooms).find(r => r.name === room) : plan.buildings.find(b => b.name === house);
  const middle = room ? [at.x, at.y, at.z] : [(at.minX + at.maxX) / 2, 0, at.maxZ];
  const place = ([x, y, z]) => new THREE.Vector3(middle[0] + x, middle[1] + y, middle[2] + z);
  const eye = place(from);
  player.teleport({ x: eye.x, y: middle[1], z: eye.z });
  player.setCamMode("fps");
  window.__view = { eye, goal: place(to), fov };
  window.__draw ||= core.render;
  core.render = (...now) => {
    camera.fov = window.__view.fov;
    camera.updateProjectionMatrix();
    camera.position.copy(window.__view.eye);
    camera.lookAt(window.__view.goal);
    window.__draw(...now);
  };
}

const [out, only] = [path.resolve(process.argv[2]), process.argv[3]?.split(",")];
const root = await mkdtemp(path.join(tmpdir(), "distra-places-"));
const city = spawn("python3", ["-m", "distra", "--root", root, "gui", "--port", String(PORT)], { cwd: REPOSITORY, stdio: ["ignore", "ignore", "inherit"] });
const { chromium } = createRequire(import.meta.url)("playwright");  // require also finds a global installation
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  await until(() => api("state"), "the city");
  await build();
  await mkdir(out, { recursive: true });
  const page = await browser.newPage({ viewport: { width: WIDTH * DRAWN, height: HEIGHT * DRAWN } });
  await page.goto(`${BASE}/?mode=3d&quality=high`);
  await until(() => page.evaluate("window.__distraScene.frames > 3 && !document.querySelector('.w3-loading')"), "the 3D view");
  await page.addStyleTag({ content: ".w3-hud, .w3-labels, .view-cycle { visibility: hidden !important; }" });
  await page.evaluate("window.__distraScene.world.companion.sendAway()");
  for (const [name, view] of Object.entries(VIEWS)) {
    if (only && !only.includes(name)) continue;
    await page.evaluate(pose, view);
    await pause(20000);          // until everything that comes into the picture is loaded and the eye is used to the light
    await sharp(await page.screenshot({ timeout: 120000 })).resize(WIDTH, HEIGHT).webp({ quality: 84, effort: 6 }).toFile(path.join(out, `${name}.webp`));
  }
} finally {
  await browser.close();
  city.kill();
  await rm(root, { recursive: true, force: true });
}
