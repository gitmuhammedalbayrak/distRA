// Pictures for the people picker: head and chest in soft studio light, drawn by a headless browser with the three.js
// that distRA ships.
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const DISTRA = fileURLToPath(new URL("../../../../distra/", import.meta.url));
const SIZE = 192;
const DRAWN = 768;  // larger and scaled down, for smooth hair
const TYPES = { ".js": "text/javascript", ".glb": "model/gltf-binary", ".html": "text/html" };

/** Writes <id>.webp for each of `looks` next to the models in `dir`. */
export async function drawPortraits(looks, dir) {
  const { chromium } = createRequire(import.meta.url)("playwright");  // require also finds a global installation
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  try {
    const page = await browser.newPage({ viewport: { width: DRAWN, height: DRAWN } });
    page.on("pageerror", (err) => { throw err; });
    await page.route("**/*", (route) => {
      const file = new URL(route.request().url()).pathname;
      if (file === "/") return route.fulfill({ contentType: TYPES[".html"], body: "<body style='margin:0'></body>" });
      const at = file.startsWith("/humans/") ? path.join(dir, file.slice(8)) : path.join(DISTRA, file);
      return route.fulfill({ path: at, contentType: TYPES[path.extname(at)] });
    });
    await page.goto("http://studio.local/");
    await page.addScriptTag({ url: "/three.min.js" });
    await page.evaluate(openStudio, DRAWN);
    for (const look of looks) {
      await page.evaluate((l) => globalThis.portrait(l), look);
      await sharp(await page.screenshot()).resize(SIZE).webp({ quality: 84, effort: 6 }).toFile(path.join(dir, look.thumb));
    }
  } finally {
    await browser.close();
  }
}

/** Runs in the browser: builds the studio and defines portrait(look). */
async function openStudio(size) {
  const { GLTFLoader } = await import("/web/js/vendor/three/loaders/GLTFLoader.js");
  const { MeshoptDecoder } = await import("/web/js/vendor/three/libs/meshopt_decoder.module.js");
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(size, size);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  document.body.style.background = "radial-gradient(circle at 50% 38%, #eef1f3, #c3ccd3 75%, #aeb9c2)";
  document.body.append(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(16, 1, 0.1, 10);
  const lamp = (color, power, x, y, z) => {
    const light = new THREE.DirectionalLight(color, power);
    light.position.set(x, y, z);
    scene.add(light, light.target);
    return light;
  };
  const key = lamp(0xfff1e2, 2.6, -1.1, 1.1, 1.8);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -0.4, right: 0.4, top: 0.4, bottom: -0.4, near: 0.5, far: 5 });
  Object.assign(key.shadow, { bias: -0.0004, normalBias: 0.004, radius: 5 });
  const rims = [lamp(0xdfeaff, 2.2, 1.5, 0.9, -1.3), lamp(0xffffff, 1.2, -1.6, 0.7, -1.2)];
  const lights = [key, ...rims].map(light => ({ light, offset: light.position.clone() }));
  scene.environment = softBoxes(renderer);

  const clips = {};
  let shown = null;
  globalThis.portrait = async (look) => {
    shown?.removeFromParent();
    clips[look.set] ??= (await loader.loadAsync(`/humans/clips_${look.set}.glb`)).animations;
    shown = (await loader.loadAsync(`/humans/${look.file}`)).scene;
    shown.traverse((o) => {
      if (!o.isMesh) return;
      o.visible = o.name.startsWith("lod0");
      o.castShadow = o.receiveShadow = true;
      o.frustumCulled = false;
      for (const map of ["map", "normalMap"]) if (o.material[map]) o.material[map].anisotropy = 8;
    });
    scene.add(shown);
    const mixer = new THREE.AnimationMixer(shown);
    mixer.clipAction(THREE.AnimationClip.findByName(clips[look.set], "idle_1")).play();
    mixer.setTime(0);
    shown.rotation.y = 0.2;
    shown.updateMatrixWorld(true);
    // From just above the hair or cap down to the chest.
    const head = new THREE.Vector3().setFromMatrixPosition(shown.getObjectByName("Bip01_Head").matrixWorld);
    const target = new THREE.Vector3(head.x, look.height - 0.235, head.z);
    lights.forEach(({ light, offset }) => {
      light.target.position.copy(target);
      light.position.copy(target).add(offset);
    });
    camera.position.set(target.x, target.y + 0.06, target.z + 1.86);
    camera.lookAt(target);
    renderer.render(scene, camera);
  };

  /** Light of a photo studio: a bright ceiling, a dim floor and two soft boxes that also shine in the eyes. */
  function softBoxes(target) {
    const room = new THREE.Scene();
    const wall = (color, power) => new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide });
    room.add(new THREE.Mesh(new THREE.BoxGeometry(6, 6, 6), [0.2, 0.2, 0.6, 0.1, 0.2, 0.2].map(p => wall(0xf4f1ee, p))));
    for (const [x, y, z, w, h, power] of [[-2.2, 1.4, 2.2, 1.4, 1.8, 7], [2.6, 0.8, 1.4, 1.2, 2, 2.2]]) {
      const box = new THREE.Mesh(new THREE.PlaneGeometry(w, h), wall(0xffffff, power));
      box.position.set(x, y, z);
      box.lookAt(0, 0, 0);
      room.add(box);
    }
    const pmrem = new THREE.PMREMGenerator(target);
    return pmrem.fromScene(room, 0.02).texture;
  }
}
