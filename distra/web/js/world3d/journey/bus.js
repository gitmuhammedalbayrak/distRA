// The midibus of the town lines as a thing in the city: finishes, the line on its sign, wheels, door, driver and shade.
// The model comes from tools/assets/journey/bus.py; the pictures of the ride show the same one.
import { loadGLB } from "../assets.js";
import { evenShade } from "../materials.js";
import { BOUNCE, after, instead, patch } from "../nature/shade.js";
import { BUS, FLOOR, leafAt } from "./drive.js";

const PLATE = "00 DRA 26";             // no province has the number 00, so nobody drives with this one
const DRIVER = "m04";                  // his look: a white shirt
/** What his hands lie on, seen from his seat: the steering wheel, as humans/seat.js describes a table. */
const WHEEL = { edge: 0.4, surface: 0.5, keys: null, mouse: null, screen: null, apart: true };

/** Loads the model; the clothes of the driver come after it. */
export function loadBus() {
  const bus = loadGLB("journey/bus.glb");
  bus.then(() => loadGLB(`humans/${DRIVER}.glb`)).catch(() => {});      // the scenes go on without him
  return bus;
}

/** The lamps of the sign over the windscreen (upper half) and the number plate (lower left corner). */
function printed(line) {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 256;
  const g = canvas.getContext("2d");
  g.fillStyle = "#070706";
  g.fillRect(0, 0, 1024, 256);
  g.textAlign = "center";
  g.textBaseline = "middle";
  const text = line.toLocaleUpperCase("tr");
  g.font = "700 104px Ubuntu, Cantarell, Inter, system-ui, sans-serif";
  g.fillStyle = "#ffb43a";
  g.fillText(text, 512, 68, 940);
  g.fillStyle = "rgba(7, 7, 6, .62)";        // the gaps between the lamps
  for (let x = 0; x < 1024; x += 8) g.fillRect(x, 0, 2.5, 128);
  for (let y = 0; y < 128; y += 8) g.fillRect(0, y, 1024, 2.5);
  g.fillStyle = "#f2f2ee";
  g.fillRect(0, 141, 512, 115);
  g.fillStyle = "#1f4fa3";
  g.fillRect(0, 141, 46, 115);
  g.fillStyle = "#ffffff";
  g.font = "700 30px sans-serif";
  g.fillText("TR", 23, 236);
  g.fillStyle = "#16181a";
  g.font = "700 86px 'DejaVu Sans Condensed', 'Arial Narrow', sans-serif";
  g.fillText(PLATE, 280, 203, 440);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** The daylight that the bus keeps away from the road under it. */
function shadePicture() {
  const [w, h] = [96, 48];
  const data = new Uint8Array(w * h * 4);
  const edge = (v, soft) => { const k = Math.min(1, Math.min(v, 1 - v) / soft); return k * k * (3 - 2 * k); };
  for (let i = 0; i < w * h; i += 1) data[i * 4 + 3] = 255 * edge(((i % w) + 0.5) / w, 0.13) * edge((Math.floor(i / w) + 0.5) / h, 0.34);
  const tex = new THREE.DataTexture(data, w, h);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** gltf: the loaded model. line: what stands on the sign. */
export function createBus(world, gltf, line) {
  const { core, quality, scene } = world;
  const s = quality.settings;
  const model = gltf.scene.clone(true);
  const group = new THREE.Group();
  const hull = new THREE.Group();        // sways on its springs, the wheels do not
  group.name = "bus";
  group.add(hull);

  // --- finishes ------------------------------------------------------------------------------------------------
  const make = (params, physical = {}, shine = 1) => {
    const mat = s.pbr ? new THREE.MeshStandardMaterial({ ...params, ...physical }) : new THREE.MeshLambertMaterial(params);
    core.useEnvironment(mat, "day", shine);
    return mat;
  };
  // Every vertex of the paint knows how rough and how metallic it is.
  const paint = patch(make({ vertexColors: true }), `bus-paint-${s.pbr}`, {}, {
    vertexShader: [["", "varying vec2 vFinish;"], after("begin_vertex", "vFinish = uv;")],
    fragmentShader: [["", "varying vec2 vFinish;"], BOUNCE,
      ...(s.pbr ? [instead("roughnessmap_fragment", "float roughnessFactor = vFinish.x;"), instead("metalnessmap_fragment", "float metalnessFactor = vFinish.y;")] : [])],
  });
  const finishes = {
    paint,
    glass: make({ color: 0x10171a, transparent: true, opacity: s.pbr ? 0.74 : 0.82, depthWrite: false }, { roughness: 0.05, metalness: 0 }, 1.5),
    clear: make({ color: 0xbfd2d2, transparent: true, opacity: 0.2, depthWrite: false }, { roughness: 0.04, metalness: 0 }, 1.5),
    lamp: new THREE.MeshBasicMaterial({ vertexColors: true }),
    print: new THREE.MeshBasicMaterial({ map: printed(line) }),
  };
  model.traverse((o) => {
    if (!o.isMesh) return;
    const slot = o.material.name;
    o.material = finishes[slot];
    o.castShadow = s.shadows > 0 && slot === "paint";
    o.receiveShadow = s.shadows > 0 && slot === "paint";
  });
  const shade = evenShade(new THREE.MeshBasicMaterial({
    color: 0x0a0c08, map: shadePicture(), transparent: true, opacity: s.shadows > 0 ? 0.6 : 0.8, depthWrite: false, fog: false, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -24,
  }));
  const under = new THREE.Mesh(new THREE.PlaneGeometry(9.3, 3.7).rotateX(-Math.PI / 2), shade);
  under.position.y = 0.02;
  under.renderOrder = -9;
  group.add(under);

  // --- moving parts --------------------------------------------------------------------------------------------
  const leaf = model.getObjectByName("kapi");
  const shut = leaf.position.clone();
  // The driver is one of the people of the city. The simple figure of the model sits there until one sees him.
  const figure = model.getObjectByName("sofor");
  const driver = world.humans.spawn({ actor: "Şoför", kind: "agent", look: DRIVER });
  const seat = new THREE.Vector3();
  const before = new THREE.Vector3();
  hull.add(model.getObjectByName("govde"), figure, leaf);
  const wheels = ["teker_on_sag", "teker_on_sol", "teker_arka_sag", "teker_arka_sol"].map((name, i) => {
    const node = model.getObjectByName(name);
    group.add(node);
    return { node, home: node.quaternion.clone(), side: i % 2 ? -1 : 1, front: i < 2 };
  });
  const [up, axle] = [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
  const spin = new THREE.Quaternion();
  const steer = new THREE.Quaternion();
  let rolled = 0;
  scene.add(group);

  return {
    group, driver,
    /** Puts the middle of the bus at (x, z). yaw: 0 looks along +x. */
    place(x, z, yaw) {
      const at = (d) => world.nature.heightAt(x + d * Math.cos(yaw), z - d * Math.sin(yaw));
      const [front, rear] = BUS.axles.map(at);
      const slope = (front - rear) / (BUS.axles[0] - BUS.axles[1]);
      group.position.set(x, rear - slope * BUS.axles[1], z);
      group.rotation.set(0, yaw, Math.atan(slope), "YZX");
      group.updateMatrix();
      before.copy(seat);
      seat.set(2.58, FLOOR, -0.62).applyMatrix4(group.matrix);
      driver.sit({ id: "bus", kind: "chair", x: seat.x, y: seat.y, z: seat.z, yaw: yaw - Math.PI / 2, height: 0.46, table: WHEEL }, { instant: true });
      // People have been placed for this picture already, and he must not stay behind the bus.
      driver.root.position.add(seat).sub(before);
      figure.visible = !driver.root.children.some(part => part.visible);
    },
    /** Turns the wheels by the way they have rolled; `turn` steers the front ones. */
    roll(metres, turn) {
      rolled = (rolled + metres / BUS.wheel) % (2 * Math.PI);
      for (const { node, home, side, front } of wheels) {
        node.quaternion.copy(home).multiply(spin.setFromAxisAngle(axle, -rolled * side));
        if (front) node.quaternion.premultiply(steer.setFromAxisAngle(up, turn));
      }
    },
    /** The body on its springs: nod in radians, positive lifts the front. */
    sway(nod) { hull.rotation.z = nod; },
    /** It goes somewhere else now. */
    show(next) {
      finishes.print.map.dispose();
      finishes.print.map = printed(next);
    },
    /** 0 shut, 1 open. */
    door(open) {
      const { x, z } = leafAt(open);
      leaf.position.set(shut.x + x, shut.y, shut.z + z);
    },
    dispose() {
      driver.dispose();
      group.removeFromParent();
      under.geometry.dispose();
      shade.map.dispose();
      finishes.print.map.dispose();
      [...Object.values(finishes), shade].forEach(m => m.dispose());
    },
  };
}
