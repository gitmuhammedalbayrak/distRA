// The assistant at my side: where it stands while I sit, and that it keeps out of the picture.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { openPage } from "./page.mjs";

globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
openPage();
const load = name => import(`../../distra/web/js/world3d/${name}.js`);
const { createCompanion } = await load("companion3d");
const { createPlayer } = await load("player");
const { createBus } = await load("world");
const { planColliders, planWorld, roomAt } = await load("layout");
const { createNav, createSolids } = await load("physics");

/** I sit in the corner of a room behind two desks. One gets in between them, but nobody has room beside me. */
async function atTheDesk(t) {
  const bus = createBus();
  const plan = planWorld([{ id: "ev", name: "ev", node_type: "bina", land_index: 0, floors: [{ id: "k0", name: "k0", rooms: [{ id: "ofis", name: "ofis", masas: [], dolaps: [], decor: [] }] }] }]);
  const room = plan.rooms.ofis;
  const solids = createSolids();
  solids.setGroup("plan", planColliders(plan));
  const x = room.maxX - 1.1;
  const z = room.minZ + 0.6;
  const box = (x0, x1, z0, z1, high) => ({ minX: x + x0, maxX: x + x1, minZ: z + z0, maxZ: z + z1, yMin: room.y, yMax: room.y + high });
  solids.setGroup("items", [box(-0.8, 0.8, 0.35, 1.15, 0.76), box(-3.1, -1.5, 0.35, 1.15, 0.76), box(-2.6, -2, -0.3, 0.3, 0.9), box(-1.9, -0.9, -0.6, -0.3, 2)]);
  const seat = { id: "m1:0", roomId: "ofis", kind: "desk", desk: "m1", height: 0.46, x, y: room.y, z, yaw: Math.PI, approach: { x: x - 0.9, z } };
  const world = {
    bus, plan, solids, walls: solids, terrain: () => 0, nav: createNav(plan, solids), items: { seats: new Map([[seat.id, seat]]) },
    camera: new THREE.PerspectiveCamera(60, 1.6, 0.1, 100), dom: document.createElement("canvas"), core: { size: { x: 1280, y: 800 } }, api: async () => ({}), state: {},
    sync: { you: "ben", room: "ofis", seats: new Map(), takeSeat: async () => true, leaveSeat: async () => {}, pose() {}, act() {} },
    input: { bind: () => () => {}, down: () => false }, people: { list: () => [], sitsOn: () => false, find: () => null, freeLook: () => "m01" }, topview: { shows: () => true },
    labels: { attach: () => ({ setName() {}, say() {}, dispose() {} }) }, interact: { on: () => () => {} }, toast() {},
    hud: {
      root: document.createElement("div"), curtain: async () => {}, button: () => Object.assign(document.createElement("button"), { setPressed() {} }),
      panel: () => ({ isOpen: false, el: document.createElement("section"), body: document.createElement("div"), open() {}, close() {} }),
    },
  };
  const human = () => ({ hit: new THREE.Object3D(), sit: async () => {}, head: to => to, place() {}, move() {}, setVisible() {}, setIndoor() {}, lookAt() {}, dispose() {} });
  world.humans = { ready: Promise.resolve(), spawn: human };
  const player = world.player = createPlayer(world);
  player.entry = { human: human() };
  player.setHuman(player.entry.human);
  player.teleport({ ...seat.approach, y: room.y, yaw: 0 });
  const done = player.sit(seat.id);
  let now = 1000;
  const go = async (seconds) => {
    for (let s = 0; s < seconds; s += 1 / 20) {
      now += 50;
      player.update(1 / 20);
      companion?.update(1 / 20, now);
      for (let i = 0; i < 4; i += 1) await null;
    }
  };
  let companion = null;
  await go(4);
  assert.equal(await done, true);
  companion = createCompanion(world);
  t.after(() => companion.dispose());
  return { world, room, player, companion, go };
}

test("I sit at a desk in the corner: the assistant comes to me and stands where it leaves the view to me free", async (t) => {
  const { world, room, player, companion, go } = await atTheDesk(t);
  await go(20);                        // it comes in from the street
  for (const yaw of [0, -Math.PI / 2, 0.5, -0.5, 0]) {
    player.yaw = yaw;                  // the camera turns around me; it stands on the free side of the desk
    await go(6);
    const { entry } = companion;
    const eye = world.camera.position;
    const [mine, its] = [player.position, entry].map(p => ({ far: Math.hypot(p.x - eye.x, p.z - eye.z), at: Math.atan2(p.x - eye.x, p.z - eye.z) }));
    assert.ok(its.far > mine.far - 0.4 || its.far > 0.5 && Math.cos(mine.at - its.at) < 0.8, `${yaw}: ${JSON.stringify([mine, its])}`);
    assert.equal(roomAt(world.plan, entry.x, entry.y, entry.z)?.id, room.id, "in my room");
    const still = [entry.x, entry.z];
    await go(3);
    assert.deepEqual([entry.x, entry.z], still, "and there it stays");
  }
});
