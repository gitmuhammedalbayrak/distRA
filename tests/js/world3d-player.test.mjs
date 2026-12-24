// Me in the city: what happens to my chair, to my way there and to the place where I stand when somebody furnishes the room.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { openPage } from "./page.mjs";

globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
openPage();
const { createPlayer } = await import("../../distra/web/js/world3d/player.js");
const { createBus } = await import("../../distra/web/js/world3d/world.js");
const { mover } = await import("../../distra/web/js/world3d/city.js");
const { planColliders, planWorld, roomAt } = await import("../../distra/web/js/world3d/layout.js");
const { BODY_R, createNav, createSolids } = await import("../../distra/web/js/world3d/physics.js");

const house = (...rooms) => planWorld([{ id: "ev", name: "ev", node_type: "bina", land_index: 0,
  floors: [{ id: "k0", name: "k0", rooms: rooms.map(id => ({ id, name: id, masas: [], dolaps: [], decor: [] })) }] }]);

/** A house with two rooms. chairs: {id: [room, x, z, side]}, metres from the middle of the room; one sits down from the side of larger z (1) or of smaller z (-1). */
function city(chairs = {}, plan = house("giris", "ofis")) {
  const bus = createBus();
  const solids = createSolids();
  solids.setGroup("plan", planColliders(plan));
  const said = { poses: [], toasts: [], left: 0, sits: [] };
  const seats = new Map();
  const held = new Set();
  const sync = {
    you: "ben", room: null, seats: new Map(),
    takeSeat: async (id) => { sync.seats.set(id, "ben"); return true; },
    leaveSeat: async () => { said.left += 1; sync.seats.clear(); },
    pose: (p) => { said.poses.push(p); sync.room = p.room_id; }, act() {},
  };
  const world = {
    bus, plan, solids, sync, terrain: () => 0, nav: createNav(plan, solids), items: { seats },
    camera: new THREE.PerspectiveCamera(), dom: document.createElement("canvas"), hud: { root: document.createElement("div"), curtain: async () => {} },
    input: { bind: () => () => {}, down: (...codes) => codes.some(c => held.has(c)) }, people: { list: () => [], sitsOn: id => world.sitter === id }, sitter: null, topview: { shows: () => true },
    toast: (text) => { said.toasts.push(text); },
  };
  /** What the server tells: these chairs and boxes [room, minX, maxX, minZ, maxZ] are in the rooms now. */
  const furnish = (now, boxes = []) => {
    seats.clear();
    for (const [id, [roomId, x, z, side = 1]] of Object.entries(now)) {
      const r = plan.rooms[roomId];
      seats.set(id, { id, roomId, kind: "chair", height: 0.46, x: r.x + x, y: r.y, z: r.z + z, yaw: 0, approach: { x: r.x + x, z: r.z + z + 0.6 * side } });
    }
    solids.setGroup("items", boxes.map(([roomId, minX, maxX, minZ, maxZ]) => {
      const r = plan.rooms[roomId];
      return { minX: r.x + minX, maxX: r.x + maxX, minZ: r.z + minZ, maxZ: r.z + maxZ, yMin: r.y, yMax: r.y + 0.8 };
    }));
    bus.emit("items", null);
  };
  /** Somebody has built: the house has these rooms now. */
  const build = (...rooms) => {
    const before = { ...plan };
    Object.assign(plan, house(...rooms));
    solids.setGroup("plan", planColliders(plan));
    bus.emit("plan", { before, move: mover(before, plan) });
  };
  furnish(chairs);
  const player = world.player = createPlayer(world);
  player.setHuman({ sit: async (seat, { instant = false } = {}) => { said.sits.push([seat?.id ?? null, instant]); }, place() {}, move() {}, setVisible() {} });
  const go = async (seconds, until = () => false) => {
    for (let t = 0; t < seconds && !until(); t += 1 / 30) { player.update(1 / 30); for (let i = 0; i < 4; i += 1) await null; }
  };
  const at = (roomId, x, z) => { const r = plan.rooms[roomId]; player.teleport({ x: r.x + x, y: r.y, z: r.z + z, yaw: 0 }); };
  /** Where the city knows me: [room, x, z, seat]. */
  const known = () => { const p = said.poses.at(-1); return [p.room_id, +p.x.toFixed(1), +p.z.toFixed(1), p.seat]; };
  return { world, bus, plan, player, solids, said, furnish, build, go, at, known, held };
}
const free = ({ solids, player: { body } }) => !solids.blocked(body.x, body.z, body.y, BODY_R - 0.03);

async function seated(chairs) {
  const c = city(chairs);
  c.at("ofis", 0, 2);
  const done = c.player.sit("m1:0");
  await c.go(8, () => c.player.seat && c.player.mode === "sit" && c.known()[3]);
  assert.equal(await done, true);
  await c.go(1);
  return c;
}

test("somebody moves the chair I sit on: I go along, and the city hears it at once", async () => {
  const c = await seated({ "m1:0": ["ofis", 0, 0] });
  assert.deepEqual(c.known(), ["ofis", 0, 0, "m1:0"]);
  c.furnish({ "m1:0": ["ofis", 1.5, -1] });
  await c.go(0.05);
  assert.deepEqual(c.known(), ["ofis", 1.5, -1, "m1:0"]);
  assert.deepEqual([c.said.sits.at(-1), c.said.left, c.said.toasts], [["m1:0", true], 0, []]);
  c.furnish({ "m1:0": ["ofis", 1.5, -1], "yeni:0": ["ofis", -1, -1] });
  await c.go(0.2);
  assert.deepEqual([c.said.sits.at(-1), c.known()], [["m1:0", false], ["ofis", 1.5, -1, "m1:0"]], "I stay as I am; the body looks for the table in front of it");
});

test("the room is furnished while I sit down: I am seated all the same, and can get up again", async () => {
  const c = city({ "m1:0": ["ofis", 0, 0] });
  c.at("ofis", 0, 0.6);
  let down = () => {};
  c.player.setHuman({ sit: () => new Promise((done) => { down = done; }), place() {}, move() {}, setVisible() {} });
  const sitting = c.player.sit("m1:0");
  await c.go(1, () => c.player.seat);
  const last = down;
  c.furnish({ "m1:0": ["ofis", 0, 0], "yeni:0": ["ofis", -1, -1] });
  last(true);
  assert.equal(await sitting, true);
  assert.equal(c.player.seat, c.world.items.seats.get("m1:0"), "my chair as the room has it now");
  const up = c.player.stand();
  down(true);
  assert.equal(await up, true);
});

test("somebody else has got the chair on which I sit down: I get up and read who it is", async () => {
  const c = await seated({ "m1:0": ["ofis", 0, 0] });
  c.world.sync.seats.set("m1:0", "ayse_yilmaz");
  c.bus.emit("seat", { seat: "m1:0", actor: "ayse_yilmaz" });
  await c.go(0.5);
  assert.deepEqual([c.player.seat, c.said.toasts], [null, ["Bu yere Ayse Yilmaz oturdu."]]);
});

test("somebody else gets the chair that I walk to: I stop at once, stay standing and read who it is", async () => {
  const c = city({ "m1:0": ["ofis", 0, -2] });
  c.at("ofis", 0, 3.5);
  const done = c.player.sit("m1:0");
  await c.go(0.4);
  assert.equal(c.player.body.following, true);
  c.world.sync.seats.set("m1:0", "ayse_yilmaz");
  c.bus.emit("seat", { seat: "m1:0", actor: "ayse_yilmaz" });
  await c.go(0.2);
  assert.equal(await done, false);
  assert.deepEqual([c.player.seat, c.said.sits, c.said.toasts], [null, [], ["Bu yere Ayse Yilmaz oturdu."]]);
  // From then on what happens to that chair is none of my business.
  const way = c.player.walkTo({ x: c.player.body.x, y: c.player.body.y, z: c.player.body.z - 3 });
  c.bus.emit("seat", { seat: "m1:0", actor: "ayse_yilmaz" });
  await c.go(5, () => !c.player.body.following);
  assert.equal(await way, true);
  assert.equal(c.said.left, 0, "the chair is not mine to give back");
});

test("somebody takes my chair away or carries it to the next room: I get up and stand on a free place", async () => {
  for (const now of [{}, { "m1:0": ["giris", 0, 0] }]) {
    const c = await seated({ "m1:0": ["ofis", 0, 0] });
    c.furnish(now, [["ofis", -1, 1, 0.2, 1.2]]);             // a table stands where I would get up
    await c.go(1);
    assert.equal(c.player.seat, null);
    assert.deepEqual([c.said.sits.at(-1), c.said.left, c.said.toasts], [[null, false], 1, ["Oturduğunuz yer kaldırıldı."]]);
    const [roomId, , , seat] = c.known();
    assert.deepEqual([roomId, seat, free(c)], ["ofis", null, true]);
    c.furnish(now);
    await c.go(0.2);
    assert.equal(c.said.toasts.length, 1, "told once");
  }
});

test("whoever listens hears whether I have got up or lost my chair", async () => {
  const lost = {
    "it is taken away": c => c.furnish({}),
    "it stands in the next room": c => c.furnish({ "m1:0": ["giris", 0, 0] }),
    "somebody else has got it": (c) => { c.world.sync.seats.set("m1:0", "ayse_yilmaz"); c.bus.emit("hello", {}); },
    "it is gone with the walls behind it": (c) => { c.world.items.seats.clear(); c.build("giris", "yeni", "ofis"); },
    "my room is gone": c => c.build("giris"),
  };
  const left = {
    "a key to walk with": c => c.held.add("KeyW"),
    "the space bar": c => c.held.add("Space"),
    "a button": c => c.player.stand(),
    "a click on the floor": c => c.player.walkTo({ ...c.player.position, z: c.player.position.z + 2 }),
    "a place on the map": c => c.at("giris", 0, 0),
  };
  for (const [deeds, isLost] of [[lost, true], [left, false]]) {
    for (const [what, happens] of Object.entries(deeds)) {
      const c = await seated({ "m1:0": ["ofis", 0, 0] });
      const heard = [];
      c.bus.on("player:seat", e => heard.push(e));
      happens(c);
      await c.go(1);
      assert.deepEqual([c.player.seat, heard], [null, [{ seat: null, lost: isLost }]], what);
    }
  }
});

test("somebody puts a table before my chair: I stay seated, and get up where there is room now", async () => {
  const c = await seated({ "m1:0": ["ofis", 0, 0] });
  c.furnish({ "m1:0": ["ofis", 0, 0, -1] }, [["ofis", -1, 1, 0.3, 1.2]]);
  await c.go(1);
  assert.deepEqual([c.known(), c.said.left], [["ofis", 0, 0, "m1:0"], 0]);
  assert.equal(await c.player.stand(), true);
  assert.equal(free(c), true, "at once, not after a moment inside of the table");
  await c.go(0.1);
  assert.deepEqual(c.known(), ["ofis", 0, -0.6, null]);
});

test("staff sit on the chair I want: they get up first; if I walk off meanwhile the chair is free again", async () => {
  const c = city({ "m1:0": ["ofis", 0, -2.5] });
  c.at("ofis", 0, 0);
  c.world.sitter = "m1:0";
  let done = c.player.sit("m1:0");
  await c.go(2);
  assert.deepEqual([c.world.sync.seats.get("m1:0"), c.known()], ["ben", ["ofis", 0, 0, null]], "the chair is mine, and I wait");
  c.world.sitter = null;
  await c.go(8, () => c.player.seat);
  assert.equal(await done, true);
  await c.go(1);
  assert.deepEqual(c.known(), ["ofis", 0, -2.5, "m1:0"]);
  await c.player.stand();

  c.at("ofis", 0, 0);
  c.world.sitter = "m1:0";
  done = c.player.sit("m1:0");
  await c.go(0.5);
  c.held.add("KeyS");
  await c.go(0.5);
  c.held.clear();
  c.world.sitter = null;
  await c.go(3);
  assert.equal(await done, false);
  assert.deepEqual([c.player.seat, c.world.sync.seats.size], [null, 0]);

  c.at("ofis", 0, 0);
  c.world.sitter = "m1:0";                       // somebody who never gets up keeps nobody waiting for ever
  done = c.player.sit("m1:0");
  await c.go(12, () => c.player.seat);
  assert.equal(await done, true);
});

test("the chair I walk to is moved: I go on to its new place; it is taken away: nobody sits in the air", async () => {
  const c = city({ "m1:0": ["ofis", 0, -2.5] });
  c.at("ofis", 0, 3);
  let done = c.player.sit("m1:0");
  await c.go(1);
  c.furnish({ "m1:0": ["ofis", 1.5, 1] });
  await c.go(8, () => c.player.seat);
  await c.go(1);
  assert.equal(await done, true);
  assert.deepEqual(c.known(), ["ofis", 1.5, 1, "m1:0"]);
  await c.player.stand();
  c.furnish({ "m1:0": ["ofis", -1.5, -3] });
  done = c.player.sit("m1:0");
  await c.go(1);
  c.furnish({});
  let answer = null;
  done.then((ok) => { answer = ok; });
  await c.go(8, () => answer !== null);
  assert.equal(answer, false);
  assert.deepEqual([c.player.seat, c.world.sync.seats.size], [null, 0], "and nobody keeps a place for me");
});

test("without a mouse the arrows turn the view; while a mouse does that, and in the view from above, they walk sideways", async () => {
  const c = city({ "m1:0": ["ofis", 0, 1] });
  const { player, held } = c;
  const press = async (...codes) => {
    const [room, x, z] = c.known();
    const { yaw } = player;
    codes.forEach(code => held.add(code));
    await c.go(0.5);
    held.clear();
    await c.go(0.5);
    const now = c.known();
    return [now[0] === room && now[1] - x, now[2] - z, player.yaw - yaw].map(n => Math.sign(Math.round(n * 5)));
  };
  c.at("ofis", 0, 0);
  await c.go(0.1);
  assert.deepEqual([await press("ArrowLeft"), await press("ArrowRight")], [[0, 0, 1], [0, 0, -1]]);
  assert.deepEqual(await press("ArrowUp"), [0, -1, 0]);
  assert.deepEqual(await press("KeyD"), [1, 0, 0]);
  document.pointerLockElement = c.world.dom;
  assert.deepEqual(await press("ArrowLeft"), [-1, 0, 0]);
  document.pointerLockElement = null;
  player.setCamMode("topdown");
  const { x } = player.top;
  assert.deepEqual([await press("ArrowRight"), player.top.x > x], [[0, 0, 0], true]);
  player.setCamMode("tps");
  c.at("ofis", 0, 1.7);
  const done = player.sit("m1:0");
  await c.go(1);
  assert.equal(await done, true);
  assert.deepEqual([await press("ArrowLeft"), player.seat?.id], [[0, 0, 1], "m1:0"], "one looks around and stays seated");
});

test("furniture is put down where I stand: I am next to it, in the same room", async () => {
  const c = city();
  const { ofis } = c.plan.rooms;
  c.at("ofis", ofis.minX - ofis.x + 0.4, 0);
  await c.go(0.1);
  c.furnish({}, [["ofis", ofis.minX - ofis.x, ofis.minX - ofis.x + 1.4, -1, 1]]);
  await c.go(0.1);
  const { x, y, z } = c.player.body;
  assert.ok(free(c), JSON.stringify([x, z]));
  assert.equal(roomAt(c.plan, x, y, z).id, "ofis");
  const before = c.known();
  c.furnish({}, [["ofis", ofis.minX - ofis.x, ofis.minX - ofis.x + 1.4, -1, 1], ["ofis", 1, 2, 2, 3]]);
  await c.go(0.1);
  assert.deepEqual(c.known(), before, "and stay there");
});

/** Pictures of the camera over my shoulder while `each` steers me: how far it is from my head, and whether a wall is between or my figure is left out. */
async function film(c, seconds, each = () => {}) {
  const pictures = [];
  let shown = true;
  c.player.setHuman({ sit: async () => {}, place() {}, move() {}, setVisible(on) { shown = on; } });
  for (let i = 0; i < seconds * 60; i += 1) {
    if (each(i / 60) === false) break;
    c.player.update(1 / 60);
    await null;
    const { x, y, z } = c.player.position;
    const head = { x, y: y + 1.5, z };
    const back = c.world.camera.position.clone().sub(head);
    const far = back.length();
    pictures.push({ far, wall: c.solids.ray(head, back.divideScalar(far), far, 0) < far - 0.02, shown });
  }
  return pictures;
}
const greatestStep = (pictures) => Math.max(...pictures.slice(1).map((p, i) => pictures[i].far - p.far));

test("the camera comes through a door behind me without a jump, and never through the wall", async () => {
  for (const [name, run, z, yaw] of [["walking", false, 0, 0], ["running", true, 0, 0], ["obliquely", false, 1.2, 0.35]]) {
    const c = city();
    const { giris, ofis } = c.plan.rooms;
    const way = c.world.nav.path({ x: giris.x, y: giris.y, z: giris.z }, { x: ofis.x, y: ofis.y, z: ofis.z });
    const door = way.reduce((best, p) => (Math.abs(p.x - ofis.minX) < Math.abs(best.x - ofis.minX) ? p : best)).z;
    c.player.teleport({ x: ofis.minX - 3.4, y: giris.y, z: door + z, yaw: -Math.PI / 2 + yaw });
    await film(c, 1);
    c.held.add("KeyW");
    if (run) c.held.add("ShiftLeft");
    const pictures = await film(c, 6, () => c.player.position.x < ofis.minX + 3.4);
    assert.equal(c.player.roomId, "ofis", name);
    assert.ok(greatestStep(pictures) < 0.4, `${name}: ${greatestStep(pictures).toFixed(2)} m nearer in one picture`);
    assert.ok(!pictures.some(p => p.wall), `${name}: a wall between`);
  }
});

test("beside a wall the camera looks over my other shoulder instead of sticking to my head", async () => {
  const c = city();
  for (const gap of [0.3, 0.45, 0.7]) for (const yaw of [-0.17, 0, 0.17, 0.35]) {
    c.at("ofis", 3 - 0.12 - gap, 0);
    c.player.yaw = yaw;
    const { far, wall, shown } = (await film(c, 2)).at(-1);
    assert.ok(far > 1.4 && shown && !wall, `wall ${gap} m to my right, turned by ${yaw}: ${far.toFixed(2)} m`);
  }
});

test("on the stairs I stay in the picture", async () => {
  const floor = (id, ...rooms) => ({ id, name: id, rooms: rooms.map(r => ({ id: r, name: r, masas: [], dolaps: [], decor: [] })) });
  const c = city({}, planWorld([{ id: "ev", name: "ev", node_type: "bina", land_index: 0, floors: [floor("k0", "giris", "ofis"), floor("k1", "ust")] }]));
  c.at("ofis", 0, 2);
  await film(c, 1);
  const { ust } = c.plan.rooms;
  const there = c.player.walkTo({ x: ust.x, y: ust.y, z: ust.z }, { run: false });
  const pictures = await film(c, 40, () => {
    const off = c.player.body.yaw - c.player.yaw;
    c.player.yaw += Math.max(-3 / 60, Math.min(3 / 60, Math.atan2(Math.sin(off), Math.cos(off))));     // as one looks along with a mouse
    return c.player.body.following;
  });
  assert.equal(await there, true);
  assert.equal(c.player.roomId, "ust");
  const hidden = pictures.filter(p => !p.shown).length / 60;
  assert.ok(hidden < 0.3, `out of the picture for ${hidden.toFixed(1)} s`);
  assert.ok(greatestStep(pictures) < 1 && !pictures.some(p => p.wall), `${greatestStep(pictures).toFixed(2)} m nearer in one picture`);
});

test("whoever sits down before a wall sees the room after a moment, unless somebody turns the view", async () => {
  const view = async (yaw, meanwhile = () => {}) => {
    const c = city({ "m1:0": ["ofis", 2.3, 0] });           // the wall is half a metre to the right of it
    c.at("ofis", 2.3, 0.7);
    c.player.yaw = yaw;
    const done = c.player.sit("m1:0");
    await c.go(4, () => c.player.seat);
    assert.equal(await done, true);
    const turns = [];
    for (let i = 0; i < 60; i += 1) {
      if (i === 10) meanwhile(c.player);
      const mine = c.player.yaw;
      await c.go(1 / 30);
      turns.push(Math.abs(c.player.yaw - mine));
    }
    return { yaw: c.player.yaw, most: Math.max(...turns) };
  };
  const { yaw, most } = await view(-Math.PI / 2);
  assert.ok(Math.abs(yaw) < 0.01 && most < 0.25, `${yaw} ${most}`);
  assert.equal((await view(-Math.PI / 2, (player) => { player.yaw = -1.2; })).yaw, -1.2, "I have turned the view myself");
  assert.equal((await view(0.8)).yaw, 0.8, "there is no wall before my eyes");
});
