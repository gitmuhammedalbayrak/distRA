import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { createBody, yawTo } from "../../distra/web/js/world3d/body.js";
import { createCompanion, placesNextTo } from "../../distra/web/js/world3d/companion3d.js";
import { inReach } from "../../distra/web/js/world3d/humans/hands.js";
import { tableAt } from "../../distra/web/js/world3d/humans/seat.js";
import { BUS, FLOOR, freeAhead, inLane, isAside, laneOf, leafAt, pace, solidsOf, stepsAt } from "../../distra/web/js/world3d/journey/drive.js";
import { picturesOf, rideScreen } from "../../distra/web/js/world3d/journey/ride.js";
import { planWorld } from "../../distra/web/js/world3d/layout.js";
import { createSite, siteColliders } from "../../distra/web/js/world3d/nature/site.js";
import { createNav, createSolids } from "../../distra/web/js/world3d/physics.js";
import { createBus as createEvents } from "../../distra/web/js/world3d/world.js";
import { openPage } from "./page.mjs";

const WEB = new URL("../../distra/web/", import.meta.url);
const file = (path) => new URL(path.replace(/^\/web\//, ""), WEB);
const STOP = { x: -10, z: 30 };
const TRIPS = { bus: {}, "bus, way home": { home: true }, ferry: { ship: true }, "ferry, way home": { ship: true, home: true } };

/** A street with so many houses, their rooms so deep. */
function city(houses, depth) {
  const bounds = { width: 6, depth, min_x: -3, max_x: 3, min_z: -depth / 2, max_z: depth / 2 };
  const room = (id) => ({ id, name: id, main_masa_id: null, masas: [], dolaps: [], evraks: [], decor: [], agents: [], bounds });
  const map = Array.from({ length: houses }, (_, i) => ({
    id: `b${i}`, name: `b${i}`, node_type: i ? "kafe" : "saray", site: { x: (i % 2 ? 1 : -1) * (11 + Math.floor(i / 2) * 15), z: 0 }, floorplan: null,
    floors: [{ id: `k${i}`, name: "kat1", rooms: [room(`r${i}a`), room(`r${i}b`)] }],
  }));
  return planWorld(map, { river_z: -20 - depth, front_z: Math.max(4.4, depth / 2) });
}

/** Drives to the stop from `way` metres before it. Returns how long that takes and what happened on the way. */
function drive(way, v, people = () => [], dt = 1 / 30) {
  const lane = laneOf(STOP);
  let [x, time, hardest] = [lane.x - way, 0, 0];
  while (lane.x - x > 0.25 && time < 60) {
    const before = v;
    v = pace(v, Math.min(lane.x - x, freeAhead(people(time), x, lane.zAt)), dt);
    hardest = Math.max(hardest, (before - v) / dt);
    x += v * dt;
    time += dt;
  }
  return { x, v, time, hardest, lane };
}

test("the bus runs along the street, swings into the bay and stands with its front door at the shelter", () => {
  const lane = laneOf(STOP);
  assert.equal(lane.x + BUS.door, STOP.x);
  assert.equal(lane.zAt(-60), lane.zAt(60));
  assert.ok(lane.zAt(lane.x) > lane.zAt(-60), "nearer to the kerb at the stop");
  for (let x = -60; x < 60; x += 0.25) assert.ok(Math.abs(lane.zAt(x + 0.25) - lane.zAt(x)) < 0.05, `no jump at ${x}`);
  // I wait on the kerb, not where the bus drives.
  assert.ok(lane.wait.z > lane.zAt(lane.x) + BUS.half + 0.45);
  assert.ok(lane.inside.z < lane.zAt(lane.x) + BUS.half && lane.inside.z > lane.zAt(lane.x) - BUS.half);
});

test("nothing stands on the way of the bus, in small and large cities", () => {
  for (const [houses, depth] of [[1, 5], [2, 6], [5, 8], [9, 7], [16, 12]]) {
    const plan = city(houses, depth);
    const lane = laneOf(plan.busStop);
    const things = siteColliders(createSite(plan)).filter(b => b.yMax > 0.25);
    for (let x = -65; x < 65; x += 0.5) {
      const z = lane.zAt(x);
      const hit = things.find(b => b.minX < x + 0.5 && b.maxX > x && b.minZ < z + BUS.half + 0.15 && b.maxZ > z - BUS.half - 0.15);
      assert.equal(hit, undefined, `${houses} houses, at ${x}: ${JSON.stringify(hit)}`);
    }
    assert.ok(!things.some(b => lane.wait.x > b.minX - 0.25 && lane.wait.x < b.maxX + 0.25 && lane.wait.z > b.minZ - 0.25 && lane.wait.z < b.maxZ + 0.25), "room to wait");
  }
});

test("it brakes softly, never passes the stop and is there in time", () => {
  for (const [way, v, longest] of [[19, 10, 3.8], [14, 8.7, 3.3], [8, 5, 2.6]]) {
    const run = drive(way, v);
    assert.ok(run.x <= run.lane.x, `${way} m: stops before the end`);
    assert.ok(run.time < longest, `${way} m take ${run.time.toFixed(2)} s`);
    assert.ok(run.hardest < 4.5, `${way} m: brakes with ${run.hardest.toFixed(1)} m/s²`);
  }
  // Slow machines draw few pictures: it still stops where it should.
  assert.ok(Math.abs(drive(19, 10, () => [], 0.1).x - laneOf(STOP).x) < 0.3);
});

test("it waits for people on its way and passes those beside it", () => {
  const lane = laneOf(STOP);
  const inTheWay = { x: lane.x - 2, z: lane.zAt(lane.x) };
  const run = drive(25, 10, (time) => (time < 8 ? [inTheWay] : []));
  assert.ok(run.time > 8 && run.time < 14, `${run.time}`);
  let [x, v] = [lane.x - 25, 10];
  for (let t = 0; t < 8; t += 1 / 30) { v = pace(v, freeAhead([inTheWay], x, lane.zAt), 1 / 30); x += v / 30; }
  assert.ok(v < 0.05 && x + BUS.front < inTheWay.x - 1, "stands more than a metre before them");
  assert.equal(freeAhead([{ x: 0, z: lane.wait.z }], -20, lane.zAt), Infinity);
  assert.equal(freeAhead([{ x: -30, z: lane.zAt(-30) }], -20, lane.zAt), Infinity, "nobody behind it matters");
});

test("whoever walks with me keeps the way of the bus free, not the places behind and beside it", () => {
  const lane = laneOf(STOP);
  for (const dx of [-4, 0, 4, 30]) assert.ok(inLane({ x: lane.x + dx, z: lane.zAt(lane.x + dx) + 1 }, lane.x, lane), `${dx} m ahead of its middle`);
  assert.ok(!inLane({ x: lane.x - 6, z: lane.zAt(lane.x) }, lane.x, lane) && !inLane(lane.wait, lane.x, lane));
});

test("who walks with me finds a place next to me that is neither in the way of the bus nor before the camera", () => {
  for (const [houses, depth] of [[1, 5], [2, 6], [5, 8], [9, 7], [16, 12]]) {
    const plan = city(houses, depth);
    const lane = laneOf(plan.busStop);
    const solids = createSolids();
    solids.setGroup("nature", siteColliders(createSite(plan)));
    const nav = createNav(plan, solids, () => 0);
    const wait = { ...lane.wait, y: 0 };
    assert.ok(!isAside(lane.step, lane) && !isAside(lane.eye, lane) && !isAside({ x: lane.x, z: lane.zAt(lane.x) }, lane));
    for (let yaw = 0; yaw < 6; yaw += 0.5) {
      const places = placesNextTo(wait, yaw).filter(p => isAside(p, lane) && nav.free(p.x, 0, p.z) && nav.straight(wait, p));
      assert.ok(places.length, `${houses} houses, looking to ${yaw}`);
    }
  }
});

test("the door moves outwards before it slides, and what stands leaves only the doorway open", () => {
  assert.deepEqual([leafAt(0).x, leafAt(0).z].map(Math.abs), [0, 0]);
  assert.ok(leafAt(0.18).z > 0.05 && Math.abs(leafAt(0.18).x) < 1e-9);
  assert.ok(leafAt(1).x < -0.7);
  const lane = laneOf(STOP);
  const inside = (x, z, open = true) => solidsOf(lane, lane.x, open).some(b => x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ);
  const z = lane.zAt(lane.x);
  assert.ok(inside(lane.x, z) && inside(lane.x + 3.7, z) && inside(lane.x - 3.9, z));
  assert.ok(!inside(lane.step.x, lane.step.z) && !inside(lane.inside.x, lane.inside.z) && !inside(lane.wait.x, lane.wait.z));
  assert.ok(inside(lane.inside.x, lane.inside.z, false) && !inside(lane.step.x, lane.step.z, false), "closed");
  // Steps lead up behind the door and nowhere else. The body glides up over them, without a jump where I wait.
  const at = (inwards, dx = 0) => stepsAt(lane, lane.step.x + dx, lane.step.z - inwards);
  const from = lane.step.z - lane.wait.z + 0.001;
  assert.ok(at(from).way < 0.01 && at(from).top === 0);
  for (let inwards = from; inwards < 1.98; inwards += 0.01) {
    const [now, next] = [at(inwards), at(inwards + 0.01)];
    assert.ok(next.way >= now.way && next.way - now.way < 0.012 && next.top >= now.top, `${inwards}`);
    if (now.depth) assert.ok(now.depth > 0.3 && stepsAt(lane, lane.step.x, now.middle).top === now.top, "a foot finds room on every step");
  }
  assert.deepEqual([at(1.55).way, at(1.55).top], [FLOOR, FLOOR]);
  for (const [inwards, dx] of [[-0.4, 0], [1, 0.6], [1, -0.6], [3, 0]]) assert.equal(at(inwards, dx), undefined);
});

test("each ride has its pictures, and they stay small", () => {
  for (const [name, trip] of Object.entries(TRIPS)) {
    const pictures = picturesOf(trip);
    assert.equal(new Set(pictures).size, pictures.length);
    const missing = pictures.filter(p => !existsSync(file(p)));
    assert.deepEqual(missing, [], name);
    const size = pictures.reduce((sum, p) => sum + statSync(file(p)).size, 0);
    assert.ok(size <= 600 * 1024, `${name}: ${Math.round(size / 1024)} KB`);
  }
});

/** Width and height of a webp file. */
function sizeOf(name) {
  const bytes = readFileSync(file(`assets/journey/${name}.webp`));
  const kind = bytes.toString("latin1", 12, 16);
  if (kind === "VP8X") return [24, 27].map(at => 1 + bytes.readUIntLE(at, 3));
  assert.equal(kind, "VP8 ", name);
  return [26, 28].map(at => bytes.readUInt16LE(at) & 0x3fff);
}
const css = readFileSync(file("world3d-journey.css"), "utf8");

test("pictures that lie on each other have the shape of their frame, so that every wheel is whole", () => {
  const frames = Object.fromEntries([...css.matchAll(/^(\S.*?) \{ --x0: (\S+); --y0: (\S+); --x1: (\S+); --y1: (\S+);/gm)].map(([, rule, ...edges]) => [rule, edges.map(Number)]));
  for (const [rule, names] of Object.entries({
    ".w3-ride-by-bus .w3-ride-car": ["bus", "bus_under", "bus_shine"],
    ".w3-ride-by-bus.w3-ride-home .w3-ride-car": ["bus_home", "bus_home_under", "bus_home_shine"],
    ".w3-ride-by-ferry .w3-ride-car": ["ferry"], ".w3-ride-water": ["ferry_water"],
  })) {
    const [x0, y0, x1, y1] = frames[rule];
    for (const name of names) {
      const [width, height] = sizeOf(name);
      assert.ok(Math.abs((width * (y1 - y0)) / (x1 - x0) - height) < 1, `${name}: ${width}x${height}`);
    }
  }
});

test("the stylesheet shows only pictures that are loaded before the ride, and all of them", () => {
  const shown = new Set([...css.matchAll(/url\((assets\/journey\/[\w-]+\.webp)\)/g)].map(m => `/web/${m[1]}`));
  const loaded = new Set(Object.values(TRIPS).flatMap(picturesOf));
  assert.deepEqual([...shown].sort(), [...loaded].sort());
});

test("the bus is a small file with all its moving parts", () => {
  const glb = readFileSync(file("assets/journey/bus.glb"));
  assert.ok(glb.length <= 350 * 1024, `${glb.length} bytes`);
  const { nodes, materials } = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8"));
  const names = nodes.map(n => n.name);
  for (const part of ["govde", "sofor", "kapi", "teker_on_sag", "teker_on_sol", "teker_arka_sag", "teker_arka_sol"]) assert.ok(names.includes(part), part);
  assert.deepEqual(materials.map(m => m.name).sort(), ["clear", "glass", "lamp", "paint", "print"]);
});

// ------------------------------------------------------------ the scenes at the stop, in a city without a picture
const page = openPage();
page.append(Object.assign(document.createElement("div"), { id: "twin3d-view" }));
const written = [];                    // on canvases: the signs of the buses
let clock = 1000;
let fading = Promise.resolve();        // as long as the ride needs to fade away
HTMLElement.prototype.getContext = () => ({ fillRect() {}, fillText: (text) => { written.push(text); } });
HTMLElement.prototype.getAnimations = () => [{ finished: fading }];
Object.assign(globalThis, {
  THREE: createRequire(import.meta.url)("../../distra/three.min.js"),
  fetch: async (url) => new Response(readFileSync(file(url))),
  Image: class { async decode() {} },
});
performance.now = () => clock;
const { createJourney } = await import("../../distra/web/js/world3d/journey3d.js");
await (await import("../../distra/web/js/world3d/journey/bus.js")).loadBus();      // on a busy computer nobody waits for it long enough
const settle = async () => { for (let i = 0; i < 8; i += 1) await null; };
const breathe = (ms) => new Promise(done => setTimeout(done, ms));
/** Resolves when the bus is there. */
const comes = async (world) => {
  for (let i = 0; !world.vehicle(); i += 1) {
    assert.ok(i < 1000, "the bus does not come");
    await breathe(5);
  }
};
const TRIP = { from: "Marmara", to: "Taşkent", line: "Taşkent Otobüsü", ship: false };
const SIZES = [[1, 5], [2, 6], [5, 8], [9, 7], [16, 12]];      // houses, depth of their rooms

const towns = [];
afterEach(() => { towns.splice(0).forEach(w => w.close()); });      // the clock of a scene would keep the tests from ending

/** A city in which I stand `dx`, `dz` metres beside the bus stop. others: people on the street; companion: the assistant is with me; aspect: of the picture. */
function town({ dx = 4, dz = -0.5, others = [], enter = async () => {}, plan = city(3, 7), companion = false, aspect = 1.6 } = {}) {
  const solids = createSolids();
  solids.setGroup("nature", siteColliders(createSite(plan)));
  const terrain = (x, z) => world.steps?.(x, z)?.way ?? 0;
  const nav = createNav(plan, solids, () => 0);
  const body = createBody({ plan, solids, terrain });
  const player = {
    body, roomId: null, seat: null, scene: null, camMode: "tps", settings: { camera: "tps" }, position: body, yaw: 0, entry: {},
    setCamMode(mode) { player.camMode = mode; },
    walkTo: async (p, { run, reach }) => body.follow(nav.path(body, p, { reach }), { run }),
    teleport(p) { body.place(p); player.yaw = p.yaw; },
  };
  player.teleport({ x: plan.busStop.x + dx, y: 0, z: plan.busStop.z + dz, yaw: 0 });
  const calls = { gone: [], blocked: 0 };
  const human = () => ({
    root: new THREE.Group(), hit: new THREE.Object3D(), sit(seat) { calls.seat = seat; }, lookAt() {}, act() {}, place() {}, move() {}, setVisible() {}, setIndoor() {},
    dispose() { calls.seat = null; },
  });
  const world = {
    plan, player, solids, walls: solids, terrain, nav, calls, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(60, aspect, 0.1, 100), dom: document.createElement("canvas"),
    nature: { heightAt: () => 0 }, quality: { settings: { pbr: true, shadows: 1024 } }, core: { useEnvironment() {}, size: { x: 1280, y: 800 } }, bus: createEvents(), travel: { enter },
    hud: {
      root: document.createElement("div"), button: () => Object.assign(document.createElement("button"), { setPressed() {} }),
      panel: () => ({ isOpen: false, el: document.createElement("section"), body: document.createElement("div"), open() {}, close() {} }),
    },
    people: { list: () => others, find: () => null, freeLook: () => "m01" }, sync: { silent: false, seats: new Map(), gone: () => { calls.gone.push({ ...player.position }); } },
    input: { block: () => { calls.blocked += 1; return () => { calls.blocked -= 1; }; }, bind: () => () => {} }, items: { seats: new Map() },
    labels: { attach: () => ({ setName() {}, dispose() {} }) }, interact: { on: () => () => {} }, topview: { shows: () => true },
    humans: { ready: Promise.resolve(), spawn: human },
  };
  world.vehicle = () => world.scene.getObjectByName("bus");
  world.journey = world.places = createJourney(world);
  world.journey.update(clock);
  if (world.journey.start) player.teleport(world.journey.start);
  if (companion) world.companion = createCompanion(world);
  /** Plays on with so many pictures a second until `until()` holds; returns the seconds that took. */
  world.play = async (fps, until, longest = 12) => {
    const from = clock;
    while (!until() && clock - from < longest * 1000) {
      clock += 1000 / fps;
      body.step(1 / fps, {});
      world.companion?.update?.(1 / fps, clock);
      if (player.scene?.lead) player.scene.lead(world.camera, 1 / fps);
      else {                           // the camera behind me, over the right shoulder
        const [s, c] = [Math.sin(player.yaw), Math.cos(player.yaw)];
        world.camera.position.set(body.x + s * 2.8 + c * 0.4, body.y + 1.9, body.z + c * 2.8 - s * 0.4);
        world.camera.rotation.set(0, player.yaw, 0);
      }
      world.camera.updateMatrixWorld();
      world.journey.update(clock);
      await settle();
    }
    return (clock - from) / 1000;
  };
  world.close = () => { world.companion?.dispose?.(); world.journey.dispose(); };
  towns.push(world);
  return world;
}
/** The city at home into which a bus has just brought me, while the ride still covers it; riding: resolves when it has faded away. first: what I do before the bus is loaded. */
async function broughtHome(more, first = () => {}) {
  let home = null;
  const abroad = town({ enter: async () => { home = town(more); first(home); } });
  const riding = abroad.journey.leave({ from: "Taşkent", to: "Marmara", line: "Marmara Otobüsü", ship: false, home: true }, 0);
  while (!home) await breathe(5);
  return { abroad, home, riding };
}
const staged = (w) => w.hud.root.classList.contains("w3-staged");

test("the bus comes, I get on and it closes its door, in time at every speed of the machine", async () => {
  for (const [dx, dz] of [[4, -0.5], [-3, 1.5], [9, -0.8], [0.3, -1]]) {
    for (const fps of [60, 12, 3]) {
      const w = town({ dx, dz });
      const { player, calls, sync } = w;
      const lane = laneOf(w.plan.busStop);
      const name = `${dx}/${dz} at ${fps} pictures`;
      assert.ok(w.journey.boards(TRIP));
      const clicked = clock;
      let on = false;
      w.journey.board(TRIP, clicked).then(() => { on = true; });
      await comes(w);
      const seen = [];
      let waits = 0;
      const took = await w.play(fps, () => {
        const { x } = w.vehicle().position;
        seen.push(x);
        waits = Math.hypot(player.position.x - lane.wait.x, player.position.z - lane.wait.z) < 0.1 && lane.x - x < 1 ? waits + 1 / fps : 0;
        if (waits > 0.7) assert.ok(Math.cos(player.body.yaw - yawTo(x + BUS.door - player.position.x, lane.zAt(x) - player.position.z)) > 0.8, `${name}: I look at the bus that has come`);
        return on;
      });
      assert.ok(took < 5.65, `${name}: ${took.toFixed(1)} s`);
      assert.ok(sync.silent && player.position.z < lane.zAt(lane.x) + 0.7 && player.position.y > 0.5, `${name}: I am inside, up the steps`);
      assert.equal(calls.gone.length, 1, `${name}: the others see me leave once`);
      assert.ok(Math.hypot(calls.gone[0].x - lane.wait.x, calls.gone[0].z - lane.wait.z) < 0.1 && calls.gone[0].y < 0.01, `${name}: at the stop, not in the air`);
      assert.ok(seen.every((x, i) => !i || x >= seen[i - 1] - 1e-6), "it never rolls back");
      assert.ok(Math.abs(seen.at(-1) - lane.x) < 0.3, "it stands at the stop");
      await w.play(fps, () => w.vehicle().position.x > lane.x + 5, 6);
      assert.ok(w.vehicle().position.x > lane.x + 5, `${name}: drives off`);
      assert.ok(Math.abs(player.position.x - w.vehicle().position.x - BUS.door) < 0.3 && Math.abs(player.position.y - FLOOR) < 0.05, `${name}: and takes me along`);
      assert.ok(Math.abs(w.vehicle().position.y) < 0.01, "on the street, not on its own steps");
      const ahead = new THREE.Vector3(-Math.sin(calls.seat.yaw), 0, -Math.cos(calls.seat.yaw)).dot(new THREE.Vector3(1, 0, 0).applyEuler(w.vehicle().rotation));
      assert.ok(Math.abs(calls.seat.x - w.vehicle().position.x - 2.58) < 0.15 && ahead > 0.99, "with its driver, who looks ahead");
      assert.ok(inReach({ desk: tableAt(calls.seat, null) }), "and has his hands on the wheel");
      w.journey.dispose();
      assert.deepEqual([w.vehicle(), calls.seat, w.steps, w.player.scene, calls.blocked], [undefined, null, null, null, 0], "nothing stays behind");
    }
  }
});

test("the camera stands free and sees the door in every city; it cuts if the bus would appear before my eyes", async () => {
  for (const [houses, depth] of SIZES) {
    for (const looking of [Math.PI, Math.PI / 2]) {               // along +z, and along -x to where the bus starts
      const w = town({ plan: city(houses, depth) });
      const { camera } = w;
      camera.position.set(w.player.position.x, 1.9, w.player.position.z);
      camera.rotation.set(0, looking, 0);
      camera.updateMatrixWorld();
      const before = camera.position.clone();
      w.journey.board(TRIP, clock);
      await comes(w);
      await w.play(60, () => false, 0.1);
      assert.equal(camera.position.distanceTo(before) > 0.9, looking === Math.PI / 2);
      await w.play(60, () => false, 1.2);
      const { x, y, z } = camera.position;
      assert.ok(!w.solids.blocked(x, z, 0, 0.3), `${houses} houses: room for the camera`);
      const { step } = laneOf(w.plan.busStop);
      const way = new THREE.Vector3(step.x - x, 1.2 - y, step.z - z);
      const far = way.length();
      assert.ok(w.solids.ray({ x, y, z }, way.normalize(), far) > far - 0.3, `${houses} houses: the door is in sight`);
      camera.updateMatrixWorld();
      const door = new THREE.Vector3(step.x, 1.2, step.z).project(camera);
      assert.ok(Math.abs(door.x) < 0.8 && Math.abs(door.y) < 0.8 && door.z < 1, `${door.toArray()}`);
    }
  }
});

test("the bus comes while the host is being asked, but nobody gets in before the yes", async () => {
  const w = town();
  const lane = laneOf(w.plan.busStop);
  let yes = null;
  let on = false;
  w.journey.board(TRIP, clock, new Promise((resolve) => { yes = resolve; })).then(() => { on = true; });
  await comes(w);
  await w.play(30, () => false, 3.4);
  assert.ok(lane.x - w.vehicle().position.x < 0.3 && w.player.position.z > lane.wait.z - 0.1 && !w.sync.silent && !on, "it stands there with its door open, I wait before it");
  yes();
  const took = await w.play(30, () => on);
  assert.ok(w.sync.silent && w.player.position.y > 0.5 && took < 2.2, `${took}`);
});

test("without an answer in time the window comes back that tells about it, and after a no the bus drives on without me", async () => {
  const w = town();
  let no = null;
  let on = false;
  w.journey.board(TRIP, clock, new Promise((_, reject) => { no = reject; })).then(() => { on = true; });
  await comes(w);
  await w.play(30, () => false, 5.7);
  await breathe(150);
  assert.ok(on && !staged(w) && w.player.position.y < 0.01, "I stand before the open door");
  no(new Error("Davet geri çevrildi"));
  await settle();
  w.journey.stay();
  assert.deepEqual([w.player.scene, w.sync.silent, w.calls.gone.length, w.calls.blocked], [null, false, 0, 0]);
  await w.play(20, () => !w.vehicle(), 30);
  assert.equal(w.vehicle(), undefined);
});

test("who is in a hurry leaves at once; who does not travel after all stands at the stop", async () => {
  const w = town();
  let on = false;
  w.journey.board(TRIP, clock).then(() => { on = true; });
  await comes(w);
  await w.play(30, () => false, 0.5);
  assert.ok(staged(w) && w.hud.root.children.length === 1 && !on);
  assert.equal(page.dispatchEvent(new CustomEvent("keydown", { key: "Enter" })), false, "no other part of the page hears the key");
  await settle();
  assert.ok(on);
  assert.equal(w.hud.root.children.length, 0);
  w.journey.stay();
  assert.ok(!w.player.scene && !staged(w) && !w.calls.blocked);
  assert.ok(Math.hypot(w.player.position.x - w.plan.busStop.x, w.player.position.z - w.plan.busStop.z) < 5);
  await w.play(20, () => !w.vehicle(), 30);
  assert.equal(w.vehicle(), undefined, "the bus has driven on");
});

test("whose new city cannot be shown stands at the stop again and is seen by the others", async () => {
  for (const [trip, seconds] of [[TRIP, 0.5], [TRIP, 5], [TRIP, 0], [{ ...TRIP, home: true }, 0.5]]) {
    const w = town({ enter: async () => { throw new Error("502"); } });
    if (seconds) {
      w.journey.board(trip, clock);
      await comes(w);
      await w.play(30, () => false, seconds);
    }
    const inside = !!w.steps;
    const before = { ...w.player.position };
    await assert.rejects(w.journey.leave(trip, 0), /502/);
    assert.deepEqual([w.sync.silent, w.player.scene, staged(w), w.steps ?? null], [false, null, false, null]);
    const { x, z } = w.player.position;
    assert.equal(inside, seconds === 5);
    assert.ok(inside ? Math.abs(x - w.plan.busStop.x) < 0.1 : x === before.x && z === before.z);
    await w.play(20, () => !w.vehicle(), 30);
    assert.equal(w.vehicle(), undefined, "the bus has driven on");
    assert.equal(town().vehicle(), undefined, "no bus has brought anybody");
  }
});

test("whoever closes the view before the journey begins gets neither a bus nor a ride", async () => {
  const entered = [];
  const w = town({ enter: async (trip) => { entered.push(trip); } });
  w.journey.dispose();
  await w.journey.board(TRIP, clock);
  await w.journey.leave(TRIP, 3000);
  assert.deepEqual([entered, w.calls.gone, w.vehicle(), w.hud.root.children.length], [[TRIP], [], undefined, 0]);
});

test("somebody who stands in the street is not run over, and the journey begins all the same", async () => {
  for (const who of ["others", "companion"]) {
    const inTheWay = { x: 0, z: 0, roomId: null, human: {} };
    const w = town(who === "others" ? { others: [inTheWay] } : {});
    if (who === "companion") w.companion = { entry: inTheWay, giveWay: () => false };
    const lane = laneOf(w.plan.busStop);
    Object.assign(inTheWay, { x: lane.x - 1, z: lane.zAt(lane.x) });
    let on = false;
    w.journey.board(TRIP, clock).then(() => { on = true; });
    await comes(w);
    assert.ok(w.journey.needs(inTheWay));
    await w.play(30, () => false, 5.7);
    assert.ok(w.vehicle().position.x + BUS.front < inTheWay.x, `waits before them: ${who}`);
    await breathe(150);
    assert.ok(on && w.player.position.y < 0.01, "I am not on it, but on my way");
  }
});

test("no bus comes for a ship, into a house, from far away, or if things should not move", async () => {
  const w = town();
  assert.equal(w.journey.boards({ ...TRIP, ship: true }), false);
  w.player.roomId = "r";
  assert.equal(w.journey.boards(TRIP), false);
  w.player.roomId = null;
  assert.equal(town({ dx: 40 }).journey.boards(TRIP), false);
  const { matchMedia } = globalThis;
  globalThis.matchMedia = () => ({ matches: true });
  assert.equal(w.journey.boards(TRIP), false);
  await w.journey.board(TRIP, clock);
  globalThis.matchMedia = matchMedia;
  await w.journey.board(TRIP, clock - 4000);
  assert.equal(w.vehicle(), undefined, "too late to wait for it");
  assert.equal(w.player.scene, null);
});

test("after the way home the bus stands at the stop and drives off when the ride is over; nobody else finds one there", async () => {
  const { abroad, home, riding } = await broughtHome();
  assert.ok(abroad.sync.silent && abroad.calls.gone.length === 1);
  const lane = laneOf(home.plan.busStop);
  assert.ok(Math.hypot(home.player.position.x - lane.wait.x, home.player.position.z - lane.wait.z) < 0.01);
  await comes(home);
  await home.play(20, () => false, 0.3);
  assert.equal(home.vehicle().position.x, lane.x, "stands as long as the ride covers it");
  await riding;
  const solid = (x) => home.solids.blocked(x, lane.zAt(x), 0);
  for (const metres of [0.5, 3, 6]) {
    await home.play(20, () => home.vehicle().position.x > lane.x + metres, 8);
    const { x } = home.vehicle().position;
    assert.ok(solid(x) && solid(x + 3) && solid(x - 3), "nobody walks through it, also while it moves");
  }
  await home.play(20, () => home.vehicle().position.x > lane.x + 14, 8);
  assert.ok(!solid(lane.x) && !solid(home.vehicle().position.x), "far from everybody it costs nothing");
  await home.play(20, () => !home.vehicle(), 40);
  assert.equal(home.vehicle(), undefined, "is gone");
  assert.ok(home.journey.boards(TRIP));
  assert.equal(town().journey.start, null);
});

test("a picture held upright shows the bus that has brought me and how it drives off, until I turn or walk myself", async () => {
  const phone = { aspect: 390 / 844 };
  const { home, riding } = await broughtHome(phone);
  await comes(home);
  await riding;
  const { player, camera } = home;
  const lane = laneOf(home.plan.busStop);
  /** How much of the picture beside me the side of the bus fills: 0..1. */
  const shown = () => {
    const { x } = home.vehicle().position;
    const side = Array.from({ length: 81 }, (_, i) => new THREE.Vector3(x - BUS.rear + i * 0.1, 1.2, lane.zAt(x) + BUS.half));
    const seen = side.map(p => p.applyMatrix4(camera.matrixWorldInverse)).filter(p => p.z < -0.1).map(p => p.applyMatrix4(camera.projectionMatrix).x);
    const me = new THREE.Vector3(player.position.x, 1.2, player.position.z).project(camera).x + 0.45;
    return seen.some(at => at > me && at < 1) ? (Math.min(1, Math.max(...seen)) - Math.max(me, Math.min(...seen))) / (1 - me) : 0;
  };
  await home.play(30, () => false, 0.05);
  assert.ok(shown() > 0.4, `at the start: ${shown()}`);
  await home.play(30, () => { assert.ok(shown() > 0.15, `${home.vehicle().position.x - lane.x} m on its way: ${shown()}`); return home.vehicle().position.x > lane.x + 14; });
  assert.ok(Math.abs(player.yaw + Math.PI / 2) < 0.25, "in the end I look along the street");

  const turn = (w) => { w.player.yaw += 0.5; };
  const walk = (w) => { w.player.body.place({ ...w.player.position, x: w.player.position.x + 1 }); };
  for (const [first, then] of [[turn], [undefined, turn], [undefined, walk]]) {
    const { home: w, riding: over } = await broughtHome(phone, first);
    await comes(w);
    await over;
    await w.play(30, () => w.vehicle().position.x > lane.x + 2);
    then?.(w);
    const { yaw } = w.player;
    await w.play(30, () => w.vehicle().position.x > lane.x + 9);
    assert.equal(w.player.yaw, yaw, "the view is mine");
  }
  const wide = await broughtHome();
  assert.equal(wide.home.player.yaw, -Math.PI / 2, "a wide picture shows the bus beside me");
  await wide.riding;
});

test("the ride stays until its fading has been played, however busy the page is; whoever cannot travel hears of it at once", async (t) => {
  let played = null;
  fading = new Promise((done) => { played = done; });
  t.after(() => { fading = Promise.resolve(); });
  const { home, riding } = await broughtHome();
  await comes(home);
  while (!page.querySelector(".w3-ride.w3-gone")) await breathe(5);
  await breathe(800);
  await home.play(20, () => false, 1);
  assert.ok(page.querySelector(".w3-ride") && home.vehicle().position.x === laneOf(home.plan.busStop).x);
  played();
  await riding;
  assert.equal(page.querySelector(".w3-ride"), null);
  await home.play(20, () => false, 1);
  assert.ok(home.vehicle().position.x > laneOf(home.plan.busStop).x, "now the bus drives off");

  fading = new Promise(() => {});
  const w = town({ enter: async () => { throw new Error("502"); } });
  await assert.rejects(w.journey.leave(TRIP, 0), /502/);
  page.querySelector(".w3-ride.w3-gone").remove();
});

test("the assistant that is with me at home never stands before the bus, which drives off", async () => {
  for (const [houses, depth] of SIZES) {
    const { home, riding } = await broughtHome({ plan: city(houses, depth), companion: true });
    const lane = laneOf(home.plan.busStop);
    const { entry } = home.companion;
    const free = () => {
      assert.ok(!entry.human || !home.journey.needs(entry), `${houses} houses: it stands at ${(entry.x - lane.x).toFixed(1)}/${(entry.z - lane.zAt(entry.x)).toFixed(1)}`);
      return false;
    };
    assert.ok(home.journey.needs({ x: lane.x + 5, z: lane.zAt(lane.x + 5) }), "before the bus is loaded, too");
    await comes(home);
    await home.play(30, free, 1);
    assert.ok(entry.human && Math.hypot(entry.x - home.player.position.x, entry.z - home.player.position.z) < 6, "it is with me");
    await riding;
    const took = await home.play(30, () => free() || home.vehicle().position.x > lane.x + 15, 9);
    assert.ok(took < 7, `${houses} houses: after ${took} s it is still there`);
  }
});

test("the assistant leaves the place of the bus and of the camera before I look, wherever we come from", async () => {
  for (const [houses, depth] of SIZES) {
    for (const [dx, dz] of [[3.9, -0.8], [1, -1.2], [-4, -1]]) {
      const w = town({ dx, dz, plan: city(houses, depth), companion: true });
      const { entry } = w.companion;
      await settle();
      await w.play(30, () => false, 1);
      assert.ok(entry.human);
      const was = w.journey.needs(entry);
      let on = false;
      w.journey.board(TRIP, clock).then(() => { on = true; });
      await comes(w);
      const name = `${houses} houses, from ${dx}/${dz}`;
      const eye = laneOf(w.plan.busStop).eye;
      const took = await w.play(30, () => {
        assert.ok(!w.journey.needs(entry), `${name}: at ${entry.x}/${entry.z}, needed before: ${was}`);
        assert.ok(Math.hypot(entry.x - eye.x, entry.z - eye.z) > 2.5, name);
        return on;
      });
      assert.ok(took < 5.65 && w.player.position.y > 0.5, `${name}: I am on the bus after ${took}`);
    }
  }
});

test("the bus that has brought me home takes me along if I leave again at once, with another sign", async () => {
  const { home, riding } = await broughtHome();
  const lane = laneOf(home.plan.busStop);
  await comes(home);
  await riding;
  await home.play(30, () => false, 0.3);
  const it = home.vehicle();
  assert.ok(home.journey.boards(TRIP));
  let on = false;
  home.journey.board(TRIP, clock).then(() => { on = true; });
  await breathe(20);
  const took = await home.play(30, () => { assert.ok(Math.abs(it.position.x - lane.x) < 0.01); return on; });
  assert.ok(took < 3 && home.player.position.y > 0.5, `${took}`);
  assert.deepEqual(home.scene.children.filter(o => o.name === "bus"), [it]);
  assert.ok(written.slice(-3).some(text => text.toLocaleUpperCase("tr").includes("TAŞKENT")), written.slice(-3).join());
});

test("the card of the ride reads from where to where, on both ways", () => {
  for (const home of [false, true]) {
    const screen = rideScreen({ from: "Kahramanmaraş", to: "Yeni Afyonkarahisar", line: "Afyonkarahisar Otobüsü", home });
    assert.deepEqual(screen.querySelectorAll("strong").map(n => n.textContent), ["Kahramanmaraş", "Yeni Afyonkarahisar"]);
    assert.equal(screen.querySelector(".w3-ride-card").style["--n"], 13 + 14, "the longest words must fit without a break");
    assert.equal(screen.querySelector(".w3-ride-sign").textContent, "YENİ AFYONKARAHİSAR");
  }
});
