// Fishing at the river: a rod in the hands, a float on the water, a bite, a short tug of war with the fish and a bag
// for the catch. All of this is only seen on this screen; others see the pose of somebody who holds a rod.
import { turnTo, yawTo } from "./body.js";
import { finePointer, glyph } from "./glyphs.js";
import { el } from "./hud.js";
import { WATER_Y } from "./nature/site.js";

const BANK = 6.5;                // metres from the middle of the river from which one can reach the water
const ZONE = 56 / 220;           // height of the green zone; the track is 1 high
const REST = 0.86;               // elevation of the rod while waiting
const HANG = 0.42;               // line between the tip and the float before the cast
const REACH = 2.35;              // length of the rod
const PAST = { wide: 0.62, narrow: 0.5 };   // radians by which the camera looks past me, so that rod, float and catch are in the picture

/** kg: usual weight; wild: how hard it fights. */
export const SPECIES = [
  { name: "Alabalık", kg: 1.2, wild: 1, back: 0x58623c, belly: 0xe2d3a4 },
  { name: "Dere sazanı", kg: 2.4, wild: 1.15, back: 0x5e4a24, belly: 0xd9b563 },
  { name: "Gümüş levrek", kg: 1.8, wild: 1.25, back: 0x4d5a63, belly: 0xe9eef0 },
  { name: "Yayın balığı", kg: 3.6, wild: 1.35, back: 0x33352f, belly: 0xb9b3a0 },
  { name: "Altın balık", kg: 0.9, wild: 1.6, back: 0xd8791c, belly: 0xffd98a, rare: true },
];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const onBridge = ({ bridge: b }, p) => Math.abs(p.x - b.x) < b.width / 2 && Math.abs(p.z - b.z) < b.length / 2;

/** Can somebody at p cast a line from here? */
export const atWater = (plan, p) => Math.abs(p.z - plan.river.z) < BANK;

/** Where the float lands for somebody at p who looks along yaw: open water, clear of the bridge. */
export function castSpot(plan, p, yaw, random = Math.random) {
  const { river, bridge } = plan;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  if (onBridge(plan, p)) {
    const side = (Math.abs(fx) > 0.25 ? fx : p.x - bridge.x) >= 0 ? 1 : -1;
    return { x: bridge.x + side * (bridge.width / 2 + 1.7 + random() * 1.3), z: river.z + clamp(p.z - river.z + fz * 1.5, -1.6, 1.6) };
  }
  const near = p.z > river.z ? 1 : -1;
  const z = river.z + near * (0.1 + random() * 1.2);
  const ahead = -near * fz;      // how much of the look goes toward the river
  const x = p.x + (ahead > 0.2 ? clamp((fx / ahead) * Math.abs(p.z - z), -2.5, 2.5) : 0);
  const free = bridge.width / 2 + 1;
  return { x: Math.abs(x - bridge.x) < free ? bridge.x + (p.x >= bridge.x ? free : -free) : x, z };
}

/**
 * The tug of war: the green zone rises while one pulls and has to stay on the fish. Until the first pull the fish only
 * nibbles, for `nibble` seconds: time to read what to do.
 */
export const newFight = (fish) => ({ fish, zone: 0.14, speed: 0, at: 0.41, goal: 0.55, turn: 0.6, done: 0.35, on: true, nibble: 5 });
/** Returns "caught", "lost" or null while it goes on. */
export function stepFight(f, dt, pulling, random = Math.random) {
  if (f.nibble > 0) {
    f.nibble = pulling ? 0 : f.nibble - dt;
    if (!pulling) return f.nibble > 0 ? null : "lost";
  }
  f.speed = clamp(f.speed + (pulling ? 2.9 : -2.2) * dt, -1.27, 1.27);
  f.zone += f.speed * dt;
  if (f.zone < 0 || f.zone > 1 - ZONE) {
    f.zone = clamp(f.zone, 0, 1 - ZONE);
    f.speed = 0;
  }
  f.turn -= dt;
  if (f.turn <= 0) {
    f.goal = 0.05 + random() * 0.86;
    f.turn = (0.5 + random() * 0.9) / f.fish.wild;
  }
  f.at += (f.goal - f.at) * Math.min(1, dt * 2.4 * f.fish.wild);
  f.on = f.at >= f.zone - 0.027 && f.at <= f.zone + ZONE - 0.01;
  f.done += (f.on ? 0.26 : -0.16) * dt;
  if (f.done >= 1) return "caught";
  return f.done <= 0 ? "lost" : null;
}

/** "3 balık, 5,1 kg" */
export const bagSummary = (bag) => (bag.length ? `${bag.length} balık, ${kilos(bag.reduce((s, f) => s + f.kg, 0))}` : "Çantanız boş");
const kilos = (kg) => `${kg.toLocaleString("tr-TR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} kg`;

const bag = [];                  // {name, kg, time, rare}; survives a rebuilt view

// ------------------------------------------------------------------------------------------------------- models

/** One geometry out of several with a colour each: [[geometry, colour or (x, y, z) => colour], ...]. */
function merge(parts) {
  const position = [];
  const normal = [];
  const color = [];
  const c = new THREE.Color();
  for (const [part, paint] of parts) {
    const g = part.index ? part.toNonIndexed() : part;
    const { position: p, normal: n } = g.attributes;
    for (let i = 0; i < p.count; i += 1) {
      position.push(p.getX(i), p.getY(i), p.getZ(i));
      normal.push(n.getX(i), n.getY(i), n.getZ(i));
      c.set(typeof paint === "function" ? paint(p.getX(i), p.getY(i), p.getZ(i)) : paint);
      color.push(c.r, c.g, c.b);
    }
    g.dispose();
    part.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3));
  out.setAttribute("color", new THREE.Float32BufferAttribute(color, 3));
  return out;
}

/** Cork handle and reel; the rod runs along +y from the butt. */
function gripGeometry() {
  const cork = (r0, r1, h, y) => new THREE.CylinderGeometry(r1, r0, h, 12).translate(0, y, 0);
  return merge([
    [cork(0.014, 0.0125, 0.2, 0.1), 0xb98a5c], [cork(0.0165, 0.0165, 0.018, 0.009), 0x2a2623], [cork(0.0105, 0.0095, 0.16, 0.28), 0x24282c],
    [cork(0.0125, 0.011, 0.14, 0.42), 0xb98a5c],
    [new THREE.CylinderGeometry(0.004, 0.004, 0.07, 6).rotateX(Math.PI / 2).translate(0, 0.27, 0.04), 0x8f969c],
    [new THREE.CylinderGeometry(0.026, 0.026, 0.034, 16).translate(0, 0.27, 0.088), 0x8f969c],
    [new THREE.CylinderGeometry(0.021, 0.021, 0.036, 16).translate(0, 0.306, 0.088), 0xd8c27a],
    [new THREE.CylinderGeometry(0.0032, 0.0032, 0.06, 6).rotateZ(Math.PI / 2).translate(-0.045, 0.268, 0.088), 0x2a2d30],
    [new THREE.SphereGeometry(0.0095, 8, 6).translate(-0.076, 0.268, 0.088), 0x2a2623],
  ]);
}

/** The blank of the rod: rings that `bend` moves toward +z, more and more toward the tip. */
function createBlank(material) {
  const RINGS = 14;
  const SIDES = 6;
  const from = 0.48;
  const step = (REACH - from) / (RINGS - 1);
  const pos = new Float32Array(RINGS * SIDES * 3);
  const nor = new Float32Array(pos.length);
  const col = new Float32Array(pos.length);
  const index = [];
  const shell = new THREE.Color();
  for (let i = 0; i < RINGS; i += 1) {
    shell.set(i % 4 === 3 || i === RINGS - 1 ? 0xb5bcc2 : 0x1d3a33);   // the guides shine
    for (let k = 0; k < SIDES; k += 1) {
      shell.toArray(col, (i * SIDES + k) * 3);
      if (i === RINGS - 1) continue;
      const [a, b] = [i * SIDES + k, i * SIDES + ((k + 1) % SIDES)];
      index.push(a, a + SIDES, b, b, a + SIDES, b + SIDES);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setIndex(index);
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  const tip = new THREE.Vector3();
  let shown = null;
  function bend(amount) {
    if (shown !== null && Math.abs(amount - shown) < 0.002) return;
    shown = amount;
    let y = from;
    let z = 0;
    for (let i = 0; i < RINGS; i += 1) {
      const s = i / (RINGS - 1);
      const a = amount * s * s;
      if (i) { y += Math.cos(a) * step; z += Math.sin(a) * step; }
      const r = 0.0068 * (1 - s) + 0.0016;
      for (let k = 0; k < SIDES; k += 1) {
        const w = (k / SIDES) * Math.PI * 2;
        const n = [Math.cos(w), -Math.sin(a) * Math.sin(w), Math.cos(a) * Math.sin(w)];
        const at = (i * SIDES + k) * 3;
        nor.set(n, at);
        pos.set([n[0] * r, y + n[1] * r, z + n[2] * r], at);
      }
    }
    tip.set(0, y, z);
    g.attributes.position.needsUpdate = g.attributes.normal.needsUpdate = true;
  }
  bend(0.1);
  return { mesh, tip, bend };
}

const floatGeometry = () => merge([[new THREE.LatheGeometry([
  [0, -0.075], [0.004, -0.07], [0.006, -0.05], [0.02, -0.035], [0.031, -0.012], [0.034, 0.006], [0.028, 0.026], [0.012, 0.042], [0.0045, 0.05], [0.0045, 0.125], [0, 0.128],
].map(([x, y]) => new THREE.Vector2(x, y)), 14), (x, y) => (y > 0.09 ? 0xffc53d : y > 0.004 ? 0xd8381f : 0xf4efe4)]]);

/** A fish of 1 m length along +y (nose up, as it hangs on the line); scaled to its weight. */
function fishGeometry({ back, belly }) {
  const profile = [[0, 0.5], [0.035, 0.485], [0.07, 0.44], [0.112, 0.34], [0.128, 0.2], [0.118, 0.04], [0.086, -0.13], [0.05, -0.27], [0.034, -0.35], [0, -0.36]];
  const shade = (x) => new THREE.Color(belly).lerp(new THREE.Color(back), smooth(-0.05, 0.06, x));
  const body = new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x, y)), 18).scale(1, 1, 0.5);
  body.computeVertexNormals();
  const flat = (points) => {
    const s = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
    return new THREE.ExtrudeGeometry(s, { depth: 0.012, bevelEnabled: false }).translate(0, 0, -0.006);
  };
  const fin = new THREE.Color(back).lerp(new THREE.Color(belly), 0.35);
  return merge([
    [body, shade],
    [flat([[-0.02, -0.33], [0.13, -0.5], [0.1, -0.44], [0, -0.41], [-0.1, -0.44], [-0.13, -0.5]]), fin],
    [flat([[0.11, 0.2], [0.185, 0.1], [0.15, -0.02], [0.1, -0.04]]), fin],
    [flat([[-0.09, -0.04], [-0.15, -0.14], [-0.07, -0.16]]), fin],
    [new THREE.SphereGeometry(0.014, 8, 6).translate(0.035, 0.42, 0.034), 0x14161a], [new THREE.SphereGeometry(0.014, 8, 6).translate(0.035, 0.42, -0.034), 0x14161a],
  ]);
}

// ------------------------------------------------------------------------------------------------------- game

export function createFishing(world) {
  const { scene, camera, dom, hud, input, plan } = world;
  const offs = [];
  let state = "idle";            // idle | cast | wait | fight | show
  let time = 0;                  // seconds in this state
  let bite = 0;
  let twitch = 0;
  let fight = null;
  let pulling = false;
  let place = null;              // where I stood when I started
  let flying = false;            // the float has left the tip of the rod
  let near = false;
  let nextLook = 0;
  let freeEscape = null;

  // --- things in the world -------------------------------------------------------------------------------------
  const paint = world.materials.plain({ color: 0xffffff, vertexColors: true, roughness: 0.38, metalness: 0.05, variant: "fishing" });
  const rod = new THREE.Group();
  const blank = createBlank(paint);
  const grip = new THREE.Mesh(gripGeometry(), paint);
  rod.add(grip, blank.mesh);
  const bob = new THREE.Mesh(floatGeometry(), paint);
  const POINTS = 16;
  const cord = new THREE.Line(
    new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(POINTS * 3), 3)),
    new THREE.LineBasicMaterial({ color: 0xf2f5f7, transparent: true, opacity: 0.62 }),
  );
  cord.frustumCulled = false;
  const ringShape = new THREE.RingGeometry(0.86, 1, 40).rotateX(-Math.PI / 2);
  const rings = Array.from({ length: 4 }, () => {
    const m = new THREE.Mesh(ringShape, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
    m.visible = false;
    return { mesh: m, age: 9, size: 1 };
  });
  const all = [rod, bob, cord, ...rings.map(r => r.mesh)];
  [grip, blank.mesh, bob].forEach((m) => { m.castShadow = world.quality.settings.shadows > 0; });
  all.forEach((o) => { o.visible = false; scene.add(o); });
  let fish = null;               // mesh of the fish on the line

  const spot = new THREE.Vector3();
  const tip = new THREE.Vector3();
  const from = new THREE.Vector3();
  const end = new THREE.Vector3();
  const X = new THREE.Vector3();
  const Y = new THREE.Vector3();
  const Z = new THREE.Vector3();
  const UP = new THREE.Vector3(0, 1, 0);
  const basis = new THREE.Matrix4();
  const waterAt = (x, z) => Math.max(WATER_Y, world.terrain(x, z));

  function ripple(size) {
    const r = rings.reduce((a, b) => (a.age > b.age ? a : b));
    Object.assign(r, { age: 0, size });
    r.mesh.position.set(bob.position.x, waterAt(spot.x, spot.z) + 0.012, bob.position.z);
  }
  function moveRings(dt) {
    for (const r of rings) {
      r.age += dt;
      r.mesh.visible = r.age < 1.6;
      if (!r.mesh.visible) continue;
      r.mesh.scale.setScalar(0.06 + r.age * 0.52 * r.size);
      r.mesh.material.opacity = 0.55 * (1 - r.age / 1.6) ** 1.6;
    }
  }

  /** Puts the rod into the hands: `lift` is its angle above the horizon. */
  function holdRod(lift) {
    const { player } = world;
    const mine = player.camMode === "fps";
    const yaw = mine ? player.yaw : player.body.yaw;
    const f = Z.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    X.crossVectors(UP, f);
    if (mine) {
      lift += player.pitch * 0.55;
      const low = Math.tan((camera.fov * Math.PI) / 360) * 0.6;       // lower edge of the picture, where the hands would be
      rod.position.set(Math.min(0.24, low * camera.aspect * 0.55), -low - 0.05, -0.6).applyQuaternion(camera.quaternion).add(camera.position);
    } else {
      rod.position.copy(player.position).addScaledVector(f, 0.36).addScaledVector(X, -0.1);
      rod.position.y += 0.98;
    }
    Y.copy(f).multiplyScalar(Math.cos(lift));
    Y.y = Math.sin(lift);
    Z.copy(f).multiplyScalar(Math.sin(lift));
    Z.y = -Math.cos(lift);
    rod.quaternion.setFromRotationMatrix(basis.makeBasis(X, Y, Z));
    rod.updateMatrixWorld();
    tip.copy(blank.tip).applyMatrix4(rod.matrixWorld);
  }

  function drawCord(to, sag) {
    const p = cord.geometry.attributes.position;
    for (let i = 0; i < POINTS; i += 1) {
      const t = i / (POINTS - 1);
      p.setXYZ(i, tip.x + (to.x - tip.x) * t, tip.y + (to.y - tip.y) * t - sag * 4 * t * (1 - t), tip.z + (to.z - tip.z) * t);
    }
    p.needsUpdate = true;
  }

  // --- the game ------------------------------------------------------------------------------------------------
  function go(next) {
    state = next;
    time = 0;
    showBar();
  }

  async function start() {
    const { player } = world;
    const toward = state === "show" || player.camMode === "topdown" ? player.body.yaw : player.yaw;
    stop();
    if (!near) {
      world.toast("Balık tutmak için nehir kıyısına ya da köprüye gelin.");
      return;
    }
    if (player.seat && !(await player.stand())) return;
    const { x, z } = castSpot(plan, player.position, toward);
    spot.set(x, waterAt(x, z), z);
    player.body.stop();
    place = { x: player.position.x, z: player.position.z };
    all.forEach((o) => { o.visible = !rings.some(r => r.mesh === o); });
    bite = 2 + Math.random() * 2.6;
    twitch = 0;
    freeEscape ||= input.bind("Escape", stop);     // bound now, so it comes before "close the panel"
    go("cast");
    player.mode = "fish";
  }

  /** Puts the rod away. */
  function stop() {
    if (state === "idle") return;
    if (fish) {
      scene.remove(fish);
      fish.geometry.dispose();
      fish = null;
    }
    all.forEach((o) => { o.visible = false; });
    if (world.player.mode === "fish") world.player.mode = "stand";
    freeEscape?.();
    freeEscape = null;
    fight = null;
    pulling = flying = false;
    go("idle");
  }

  function land() {
    const { fish: kind } = fight;
    const kg = Math.round((kind.kg + Math.random() * 1.1) * 10) / 10;
    bag.push({ name: kind.name, kg, rare: !!kind.rare, time: new Date().toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" }) });
    fish = new THREE.Mesh(fishGeometry(kind), paint);
    fish.scale.setScalar(0.43 * Math.cbrt(kg));      // as long as a fish of this weight is
    fish.castShadow = grip.castShadow;
    scene.add(fish);
    ripple(1.8);
    fight = null;
    pulling = false;
    drawBag();
    go("show");
    world.companion?.say(`Elinize sağlık. ${kind.name}, hem de ${kilos(kg)}.`);
  }

  /** Lift of the rod and how far it bends, for the moment. */
  function swing() {
    if (state === "cast") {
      const back = smooth(0, 0.34, time);
      const front = smooth(0.36, 0.62, time);
      const settle = smooth(0.75, 1.25, time);
      return { lift: REST + 0.95 * back - 1.35 * front + 0.4 * settle, bend: -0.35 * back * (1 - front) + 0.5 * front * (1 - settle) + 0.1 };
    }
    if (state === "fight") return { lift: REST + (pulling ? 0.16 : 0) + Math.sin(time * 9) * 0.012, bend: 0.75 + (pulling ? 0.4 : 0) + Math.sin(time * 13) * 0.05 };
    if (state === "show") return { lift: REST + 0.3 * smooth(0, 0.5, time), bend: 0.75 };
    return { lift: REST + Math.sin(time * 1.1) * 0.01, bend: 0.1 + twitch * 0.25 };
  }

  const held = { lift: REST, bend: 0.1 };
  function draw(dt) {
    const goal = swing();
    const k = state === "cast" ? 1 : 1 - Math.exp(-9 * dt);
    held.lift += (goal.lift - held.lift) * k;
    held.bend += (goal.bend - held.bend) * k;
    blank.bend(held.bend);
    holdRod(held.lift);
    const level = spot.y;
    const now = time * 1000;
    if (state === "cast") {
      const t = clamp((time - 0.5) / 0.75, 0, 1);
      if (t === 0) bob.position.set(tip.x, tip.y - HANG, tip.z);
      else {
        if (!flying) { flying = true; from.copy(bob.position); }
        bob.position.lerpVectors(from, spot, t);
        bob.position.y += Math.sin(t * Math.PI) * 1.3;
      }
      drawCord(bob.position, 0.12 + t * 0.35);
      if (t === 1) { bob.position.copy(spot); ripple(1.3); go("wait"); }
    } else if (state === "wait") {
      bob.position.set(spot.x, level + Math.sin(now * 0.0031) * 0.012 - twitch * 0.05, spot.z);
      drawCord(bob.position, 0.3);
    } else if (state === "fight") {
      const side = Math.sin(time * 2.1) * 0.5 + (fight.at - 0.5) * 1.2;
      bob.position.set(spot.x + side, level - 0.07 + Math.sin(now * 0.021) * 0.035, spot.z + Math.sin(time * 1.6) * 0.35);
      drawCord(bob.position, 0);
    } else if (state === "show") {
      // Out of the water and into the hand: the line gets shorter while the fish swings.
      const t = smooth(0, 0.7, time);
      const drop = 0.75 + 0.2 * Math.sin(Math.min(time, 0.9) * 3);
      const wave = Math.sin(time * 5.2) * 0.16 * Math.exp(-time * 0.7);
      end.set(tip.x + wave, tip.y - drop, tip.z + wave * 0.5);
      bob.position.lerpVectors(spot, end, t);
      bob.position.y += Math.sin(t * Math.PI) * 0.5;
      drawCord(bob.position, 0);
      fish.position.copy(bob.position);
      fish.position.y -= fish.scale.x * 0.5 + 0.06;
      fish.rotation.set(Math.sin(time * 21) * 0.09 * Math.exp(-time * 0.8), time * 1.3, wave * 1.1);
    }
    bob.rotation.set(state === "wait" ? Math.sin(now * 0.0023) * 0.08 : state === "fight" ? 0.7 : 0, 0, state === "wait" ? Math.cos(now * 0.0019) * 0.08 : 0);
  }

  // --- controls ------------------------------------------------------------------------------------------------
  const zone = el("i", { id: "fg-bar" });
  const mark = el("i", { id: "fg-fish" }, glyph("fish"));
  const progress = el("i", { id: "fg-prog" });
  const game = el("div", { id: "twin3d-fish-game", class: "w3-tug", hidden: true, role: "img", "aria-label": "Kutuyu balığın üstünde tutun" },
    el("div", { id: "fg-track" }, zone, mark), el("div", { class: "w3-tug-done" }, progress));
  hud.root.append(game);

  const words = el("span");
  const castKey = el("kbd", {}, "H");
  const castText = el("span");
  const cast = el("button", { type: "button", class: "w3-btn", id: "btn-fish-3d", onclick: () => { cast.blur(); toggle(); } }, glyph("fish"), castText, castKey);
  const count = el("span");
  const open = el("button", { type: "button", class: "w3-btn", id: "btn-bag-3d", title: "Balık çantası (C)", "aria-label": "Balık çantası", icon: "bag", onclick: () => { open.blur(); panel.toggle(); } }, count);
  const bar = el("div", { class: "w3-fishing", id: "twin3d-fish-hud", role: "status", hidden: true }, words, cast, open);
  hud.slots["bottom-center"].append(bar);

  const TEXTS = {
    idle: "", cast: "", wait: "Olta suda, bekleyin",
    get fight() {
      return fight.nibble > 0 ? `Balık vurdu, ${finePointer() ? "fareyi ya da R tuşunu" : "ekrana"} basılı tutun` : "Basıp bırakarak kutuyu balığın üstünde tutun";
    },
    get show() { const f = bag[bag.length - 1]; return f ? `${f.name}, ${kilos(f.kg)}` : ""; },
  };
  function showBar() {
    bar.hidden = state === "idle" && (!near || !!world.edit?.active);
    if (bar.hidden) { game.hidden = true; return; }
    words.textContent = TEXTS[state];
    words.classList.toggle("w3-strong", state === "show" || state === "fight");
    castText.textContent = state === "idle" ? "Balık tut" : state === "show" ? "Bir daha at" : "Oltayı topla";
    cast.hidden = state === "fight";
    count.textContent = bag.length || "";
    open.hidden = !bag.length || state === "fight" || state === "wait" || state === "cast";
    game.hidden = state !== "fight";
  }
  function drawFight() {
    zone.style.bottom = `${(fight.zone * 100).toFixed(1)}%`;
    mark.style.bottom = `${(fight.at * 100).toFixed(1)}%`;
    progress.style.height = `${(clamp(fight.done, 0, 1) * 100).toFixed(1)}%`;
    game.classList.toggle("w3-on", fight.on);
  }
  const toggle = () => (state === "idle" || state === "show" ? start() : stop());

  // While the fish pulls, the mouse and fingers hold the line instead of turning the camera.
  const grab = (e) => {
    if (state !== "fight") return;
    pulling = true;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const loose = () => { pulling = false; };
  dom.addEventListener("pointerdown", grab, true);
  window.addEventListener("pointerup", loose);
  window.addEventListener("pointercancel", loose);

  // --- the bag -------------------------------------------------------------------------------------------------
  const panel = hud.panel({ id: "twin3d-bag-modal", title: "Balık çantası", side: "right", width: 330, onOpen: drawBag });
  function drawBag() {
    const best = Math.max(...bag.map(f => f.kg));
    panel.body.replaceChildren(
      el("p", { class: "w3-muted" }, bag.length ? bagSummary(bag) : "Çantanız boş. Nehir kıyısında ya da köprüde “Balık tut” ile olta atabilirsiniz."),
      el("ul", { class: "w3-list", id: "bag-list" }, bag.slice().reverse().map(f => el("li", { class: `w3-item w3-catch${f.rare ? " w3-rare" : ""}` }, glyph("fish"),
        el("span", {}, el("strong", {}, f.name), el("small", {}, [f.time, f.kg === best && bag.length > 1 ? "en ağır" : "", f.rare ? "nadir" : ""].filter(Boolean).join(" · "))), el("b", {}, kilos(f.kg))))));
  }
  offs.push(
    input.bind("KeyH", toggle, { label: "Balık tut (nehir kıyısında)" }),
    input.bind("KeyC", () => panel.toggle(), { label: "Balık çantası" }),
  );

  return {
    get active() { return state !== "idle"; },
    get state() { return state; },
    /** Where the float lies. */
    spot,
    bag,
    toggle, stop,
    update(dt, now) {
      const { player } = world;
      if (now > nextLook) {
        nextLook = now + 300;
        const was = near;
        near = !player.roomId && atWater(plan, player.position);
        if (near !== was || (bar.hidden === near && state === "idle")) showBar();
      }
      moveRings(dt);
      if (state === "idle") return;
      if (Math.hypot(player.position.x - place.x, player.position.z - place.z) > 0.7 || player.seat) { stop(); return; }
      if (player.mode === "stand") player.mode = "fish";
      time += dt;
      if (state === "cast") {
        const yaw = yawTo(spot.x - player.position.x, spot.z - player.position.z);
        player.body.yaw = turnTo(player.body.yaw, yaw, 9, dt);
        if (player.camMode !== "topdown") player.yaw = turnTo(player.yaw, yaw + (player.camMode === "tps" ? (camera.aspect > 1 ? PAST.wide : PAST.narrow) : 0), 4, dt);
      }
      twitch = Math.max(0, twitch - dt * 4);
      if (state === "wait") {
        if (time > bite - 1.1 && twitch === 0 && Math.random() < dt * 3) { twitch = 1; ripple(0.7); }
        if (time > bite) {
          fight = newFight(SPECIES[Math.floor(Math.random() * SPECIES.length)]);
          ripple(1.6);
          drawFight();
          go("fight");
        }
      } else if (state === "fight") {
        const nibbling = fight.nibble > 0;
        const over = stepFight(fight, dt, pulling || input.down("KeyR"));
        if (nibbling && fight.nibble <= 0) showBar();
        drawFight();
        if (Math.random() < dt * 2.2) ripple(0.9);
        if (over === "caught") land();
        else if (over === "lost") {
          world.toast("Balık kaçtı.");
          stop();
          return;
        }
      } else if (state === "show" && time > 6) { stop(); return; }
      draw(dt);
    },
    dispose() {
      stop();
      offs.forEach(off => off());
      dom.removeEventListener("pointerdown", grab, true);
      window.removeEventListener("pointerup", loose);
      window.removeEventListener("pointercancel", loose);
      panel.close();
      panel.el.remove();
      game.remove();
      bar.remove();
      all.forEach(o => scene.remove(o));
      [grip.geometry, blank.mesh.geometry, bob.geometry, cord.geometry, cord.material, ringShape, ...rings.map(r => r.mesh.material)].forEach(x => x.dispose());
    },
  };
}
