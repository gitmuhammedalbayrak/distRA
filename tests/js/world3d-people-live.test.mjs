// What the list of people does with bodies: following live positions, sitting down, giving up a chair.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
const { createPeople, placeOf, routine } = await import("../../distra/web/js/world3d/people3d.js");
const { mover } = await import("../../distra/web/js/world3d/city.js");
const { createBus } = await import("../../distra/web/js/world3d/world.js");
const { planColliders, planWorld } = await import("../../distra/web/js/world3d/layout.js");
const { createNav, createSolids } = await import("../../distra/web/js/world3d/physics.js");

const seat = (id, roomId, x, extra = {}) => ({ id, roomId, itemId: id.split(":")[0], kind: "chair", desk: false, deskId: null,
  x, y: 0, z: 0, yaw: 0, height: 0.46, approach: { x, z: 0.6 }, ...extra });

const room = (id, x) => ({ id, x, y: 0, z: 0, minX: x - 4, maxX: x + 4, minZ: -4, maxZ: 4, width: 8, depth: 8, height: 3, floorIndex: 0, buildingId: "ev", data: {} });
const rooms = { giris: room("giris", 0), ofis: room("ofis", 10) };
const HOUSE = {
  rooms, bounds: { minX: -50, maxX: 50, minZ: -50, maxZ: 50 }, bridge: { x: 0, z: -40, width: 1, length: 1 },
  buildings: [{ id: "ev", minX: -4, maxX: 14, minZ: -4, maxZ: 4, height: 3, rooms: Object.values(rooms), floors: [{ y: 0 }], stairs: null,
    door: { x: 0, z: 4 }, step: { minX: 0, maxX: 0, minZ: 4, maxZ: 4 } }],
};
HOUSE.houses = HOUSE.buildings;
/** A time at which all of them sit at their desks, or all are on their feet, and stay so for some seconds. */
function moment(sit, ...actors) {
  let now = 1.7e12;
  while (!actors.every(a => [0, 3000, 6000].every(ms => routine(a, now + ms, 9).sit === sit))) now += 1000;
  return now;
}

function city({ presence = [], poses = [], seats = [], taken = [], shows = () => true, plan = HOUSE, solids = createSolids(),
  nav = { path: (from, to) => [to], standing: p => p } } = {}) {
  const bus = createBus();
  const spawned = [];
  const human = (opts) => {
    const h = { opts, hit: { userData: {} }, sits: [], at: null, look: opts.look, moves: [], ready: Promise.resolve() };
    Object.assign(h, {
      place: (p) => { h.at = { x: p.x, y: p.y, z: p.z, yaw: p.yaw }; }, move: (m) => { h.moves.push(m.mode); },
      sit: (s, o) => { h.sits.push([s?.id ?? null, !!o?.instant]); return Promise.resolve(); },
      setLook: (l) => { h.look = l; }, dispose: () => { h.gone = true; }, setVisible: (on) => { h.visible = on; },
      work: (what) => { h.works = what; }, ...Object.fromEntries(["act", "talk", "lookAt", "setIndoor"].map(k => [k, () => {}])), head: (v) => v.set(0, 1.6, 0),
    });
    spawned.push(h);
    return h;
  };
  const world = {
    bus, plan, terrain: () => 0, solids,
    sync: { you: "ayla", presence: new Map(presence), poses: new Map(poses.map(p => [p.actor, p])), seats: new Map(taken), now: () => 1.7e12 },
    nav,
    items: { seats: new Map(seats.map(s => [s.id, s])), shows, isFree: () => true },
    humans: { spawn: human, ready: Promise.resolve(), looks: () => ["a", "b"].map(id => ({ id })), defaultLook: () => "a" },
    player: { position: new THREE.Vector3(0, 0, 3), roomId: "giris", seat: null, entry: null },
    labels: { attach: () => ({ setState: (s) => { spawned.at(-1).sign = { ...spawned.at(-1).sign, ...s }; }, dispose() {} }) },
  };
  const people = createPeople(world);
  bus.emit("hello", { now: 0 });
  return { world, bus, people, spawned, frame: (n = 1) => { for (let i = 0; i < n; i += 1) people.update(1 / 60, performance.now()); } };
}
const wait = (ms) => new Promise(done => setTimeout(done, ms));
const pose = (actor, room_id, x, extra = {}) => ({ actor, kind: "visitor", room_id, x, y: 0, z: 1, yaw: 0, mode: "stand", seat: null, look: "m03", ct: 0, t: 0, ...extra });

test("somebody with the 3D view stands exactly where their positions say, in the coordinates of the room", async () => {
  const c = city({ poses: [pose("bob", "ofis", 1.5)] });
  c.frame();
  assert.equal(c.people.list().length, 1);
  assert.deepEqual([c.spawned[0].at.x, c.spawned[0].at.z], [11.5, 1]);
  assert.equal(c.spawned[0].opts.look, "m03");
  // Walks from the door to the table.
  const from = Math.round(performance.now());
  for (let i = 1; i <= 10; i += 1) {
    const p = pose("bob", "ofis", 1.5 - i * 0.2, { mode: i < 10 ? "walk" : "stand", ct: from + i * 100 });
    c.world.sync.poses.set("bob", p);
    c.bus.emit("pose", p);
    c.frame(2);
    await wait(30);
  }
  await wait(900);
  c.frame();
  assert.ok(Math.abs(c.spawned[0].at.x - 9.5) < 0.01, `stands at ${c.spawned[0].at.x}`);
  assert.equal(c.spawned.length, 1, "still the same body");
});

/** The city has no position of somebody any more; they are on the list of a room, or on none. */
function lose(c, actor, roomId, extra = {}) {
  c.world.sync.poses.delete(actor);
  c.bus.emit("pose_gone", { actor });
  for (const [seatId, holder] of c.world.sync.seats) if (holder === actor) c.world.sync.seats.delete(seatId);
  c.bus.emit("seat", {});
  tell(c, roomId, ...(roomId ? [{ actor, actor_kind: "visitor", masa_id: null, ...extra }] : []));
}
function tell(c, roomId, ...them) {
  c.world.sync.presence.clear();
  if (roomId) c.world.sync.presence.set(roomId, them);
  c.bus.emit("presence", {});
}

test("whose position gets lost stays where they were until the city says that they are gone", async () => {
  const chairs = [seat("sofa:0", "ofis", 9), seat("sofa:1", "ofis", 12)];
  const c = city({ poses: [pose("bob", "ofis", 2, { mode: "sit", seat: "sofa:1" }), pose("cem", "giris", 1.5)], seats: chairs, taken: [["sofa:1", "bob"]] });
  const [bob, cem] = ["bob", "cem"].map(actor => { c.frame(); return c.people.find(actor); });
  const places = () => [bob, cem].map(p => [p.seat?.id ?? null, p.x, p.z]);
  const before = places();
  const sits = c.spawned.map(h => h.sits.length);
  lose(c, "bob", "ofis");
  lose(c, "cem", "giris");
  tell(c, "ofis", { actor: "bob", actor_kind: "visitor" });
  c.world.sync.presence.set("giris", [{ actor: "cem", actor_kind: "visitor" }]);
  for (let i = 0; i < 20; i += 1) { c.frame(); await wait(10); }
  assert.deepEqual(places(), before);
  assert.deepEqual(before, [["sofa:1", 12, 0], [null, 1.5, 1]]);
  assert.deepEqual(c.spawned.map(h => h.sits.length), sits, "nobody gets up or sits down");
  assert.deepEqual([bob, cem].map(p => [p.live, p.lost]), [[false, true], [false, true]]);
  // My own line was cut meanwhile: the city greets me again.
  c.bus.emit("hello", { now: 0 });
  c.frame();
  assert.deepEqual(places(), before);
  c.world.sync.presence.delete("ofis");
  c.bus.emit("presence", {});
  c.frame();
  assert.deepEqual(c.people.list().map(p => p.actor), ["cem"]);
  // Through another page or a program he has gone to another room; nobody knows where he is there.
  tell(c, "ofis", { actor: "cem", actor_kind: "visitor" });
  c.frame();
  assert.deepEqual(c.people.list(), []);
  assert.ok(c.spawned.every(h => h.gone));
});

test("the chair of somebody without a position stays theirs until another person sits on it", () => {
  const c = city({ poses: [pose("bob", "giris", 2, { mode: "sit", seat: "sofa:0" })], seats: [seat("sofa:0", "giris", 2)], taken: [["sofa:0", "bob"]] });
  c.world.sync.now = () => moment(true, "Derya");
  c.frame();
  c.world.sync.poses.delete("bob");
  c.world.sync.seats.clear();
  c.bus.emit("pose_gone", { actor: "bob" });
  tell(c, "giris", { actor: "bob", actor_kind: "visitor" }, { actor: "Derya", actor_kind: "agent", masa_id: null });
  c.frame(3);
  assert.equal(c.people.find("bob").seat.id, "sofa:0");
  assert.ok(c.people.find("Derya").goalId.startsWith("spot"), "Derya does not sit down on his knees");
  c.world.sync.seats.set("sofa:0", "cem");
  c.world.sync.poses.set("cem", pose("cem", "giris", 2, { mode: "sit", seat: "sofa:0" }));
  c.bus.emit("pose", c.world.sync.poses.get("cem"));
  c.bus.emit("seat", { seat: "sofa:0", actor: "cem" });
  c.frame();
  assert.equal(c.people.find("bob"), null);
  assert.equal(c.people.find("cem").seat.id, "sofa:0");
});

test("whoever comes back is at the new place at once and does not glide over", () => {
  const c = city({ poses: [pose("bob", "ofis", -3, { ct: 1000 })] });
  c.frame();
  lose(c, "bob", "ofis");
  c.frame();
  const p = pose("bob", "ofis", -1, { ct: 14000 });
  c.world.sync.poses.set("bob", p);
  c.bus.emit("pose", p);
  c.frame();
  const bob = c.people.find("bob");
  assert.deepEqual([bob.x, bob.live, bob.lost], [9, true, false]);
  assert.equal(c.spawned.length, 1, "in the same body");
});

test("somebody who is on the way to the city is not in it before the city knows where", () => {
  const c = city({ presence: [["giris", [{ actor: "bob", actor_kind: "visitor", masa_id: null }]]], seats: [seat("sofa:0", "giris", 2)] });
  const coming = () => c.people.coming().map(p => [p.actor, p.kind, p.roomId]);
  c.frame(3);
  assert.deepEqual(c.people.list(), [], "also when I come in after him");
  assert.deepEqual(coming(), [["bob", "visitor", "giris"]], "but one can read that he is coming");
  tell(c, "ofis", { actor: "bob", actor_kind: "visitor" }, { actor: "ayla", actor_kind: "human" }, { actor: "Derya", actor_kind: "agent" });
  c.frame(3);
  assert.deepEqual([c.people.list().map(p => p.actor), c.spawned.length], [["Derya"], 1]);
  assert.deepEqual(coming(), [["bob", "visitor", "ofis"]]);
  const p = pose("bob", "giris", -2, { ct: 5 });
  c.world.sync.poses.set("bob", p);
  c.bus.emit("pose", p);
  c.frame();
  assert.deepEqual([c.people.find("bob").x, c.spawned[1].sits, coming()], [-2, [], []]);
});

test("whoever has long been in a room without a position has a place there at once and gives it up for the real one", () => {
  const cem = { actor: "cem", actor_kind: "human", masa_id: null, placeless: true };
  const c = city({ presence: [["ofis", [cem]]], seats: [seat("sofa:0", "ofis", 12)] });
  c.world.sync.now = () => moment(true, "cem", "ece");
  c.frame();
  assert.deepEqual([c.people.find("cem").seat.id, c.spawned[0].sits.at(-1)], ["sofa:0", ["sofa:0", true]]);
  const p = pose("cem", "ofis", -2, { ct: 5 });
  c.world.sync.poses.set("cem", p);
  c.bus.emit("pose", p);
  c.frame(2);
  assert.deepEqual([c.people.find("cem").live, c.people.find("cem").sitting], [true, null]);
  // Now they are lost, not somewhere: a new mark changes nothing for those who have seen them.
  lose(c, "cem", "ofis", { placeless: true });
  c.frame(3);
  assert.deepEqual([c.people.find("cem").lost, c.people.find("cem").sitting], [true, null]);
});

test("a person who has gone to another room can be clicked there", () => {
  const c = city({ poses: [pose("bob", "ofis", -3.8)] });
  c.frame();
  const { target } = c.spawned[0].hit.userData;
  assert.deepEqual([target.kind, target.id, target.roomId], ["person", "bob", "ofis"]);
  const p = pose("bob", "giris", 3.8, { ct: 100 });
  c.world.sync.poses.set("bob", p);
  c.bus.emit("pose", p);
  c.frame();
  assert.equal(target.roomId, "giris");
});

test("the chair in the position is the chair one sits on, also right after coming in", () => {
  const c = city({ poses: [pose("bob", "giris", 0, { seat: "sofa:1", mode: "sit" })], seats: [seat("sofa:0", "giris", 1), seat("sofa:1", "giris", 2)], taken: [["sofa:1", "bob"]] });
  c.frame();
  assert.deepEqual(c.spawned[0].sits.at(-1), ["sofa:1", true], "already sitting when I come in");
  assert.equal(c.people.find("bob").seat.id, "sofa:1");
});

test("nobody sits in the air when their chair is taken away or carried to the next room", () => {
  const c = city({ poses: [pose("bob", "giris", 2, { mode: "sit", seat: "sofa:0" })], seats: [seat("sofa:0", "giris", 2)] });
  const { seats } = c.world.items;
  const bob = () => { c.frame(); const { sitting, x, z } = c.people.find("bob"); return [sitting?.id ?? null, x, z]; };
  const furnish = (...now) => {
    seats.clear();
    now.forEach(s => seats.set(s.id, s));
    ["giris", "ofis"].forEach(id => c.people.roomChanged(id));
  };
  assert.deepEqual(bob(), ["sofa:0", 2, 0]);
  furnish(seat("sofa:0", "giris", -1));
  assert.deepEqual(bob(), ["sofa:0", -1, 0], "goes along with the chair");
  furnish();
  assert.deepEqual(bob(), [null, 2, 1], "stands where he says that he is");
  furnish(seat("sofa:0", "ofis", 9));
  assert.deepEqual(bob(), [null, 2, 1]);
  assert.deepEqual(c.spawned[0].sits.at(-1), [null, true]);
  furnish(seat("sofa:0", "giris", 2));
  assert.deepEqual(bob(), ["sofa:0", 2, 0], "sits again when it is back");
});

test("whoever sits goes along picture by picture while somebody carries the chair around", () => {
  const chairs = i => [seat("sofa:0", "giris", 1 + i / 10, { z: i / 5, yaw: i / 4 }), seat("m1:0", "giris", -2 - i / 10, { z: i / 5, yaw: -i / 4, desk: true, deskId: "m1" })];
  const c = city({
    presence: [["giris", [{ actor: "Derya", actor_kind: "agent", masa_id: "m1" }]]], poses: [pose("bob", "giris", 1, { mode: "sit", seat: "sofa:0" })],
    seats: chairs(0), taken: [["sofa:0", "bob"]],
  });
  const now = moment(true, "Derya");
  c.world.sync.now = () => now;
  for (let i = 0; i < 4; i += 1) {
    const there = chairs(i);
    there.forEach(s => c.world.items.seats.set(s.id, s));
    c.frame();
    const them = ["bob", "Derya"].map(actor => c.people.find(actor));
    assert.deepEqual(them.map(({ x, z, yaw, seat: s }) => [s.id, x, z, yaw]), there.map(s => [s.id, s.x, s.z, s.yaw]));
  }
  assert.ok(c.spawned.every(h => h.sits.length === 4 && h.sits.every(([id, instant]) => id && instant)), "nobody gets up for that");
});

test("whoever sits is told when the table in front of the chair is another one, and stays seated", () => {
  const at = (extra) => seat("m1:0", "ofis", 9, extra);
  const c = city({ poses: [pose("bob", "ofis", -1, { mode: "sit", seat: "m1:0" })], seats: [at({ desk: true, deskId: "m1" })], taken: [["m1:0", "bob"]] });
  c.frame();
  const [bob] = c.spawned;
  assert.deepEqual([bob.sits, bob.works === null], [[["m1:0", true]], false]);
  c.world.items.seats.set("m1:0", at());
  c.people.roomChanged("ofis");
  c.frame();
  assert.deepEqual([bob.sits.slice(1), bob.works], [[["m1:0", false]], null], "nobody types where the table was");
  c.people.roomChanged("ofis");
  assert.equal(bob.sits.length, 2, "the same chair and table again");
});

test("who has been sitting since before my page knew the furniture does not get up for that", async () => {
  const poses = [pose("bob", "giris", 2, { mode: "sit", seat: "sofa:0" }), pose("ada", "giris", 4)];
  const c = city({ poses });
  const [bob, ada] = ["bob", "ada"].map(actor => () => { c.frame(); const { sitting, x, z } = c.people.find(actor); return [sitting?.id ?? null, x, z]; });
  assert.deepEqual([bob(), bob(), ada()], [["sofa:0", 2, 1], ["sofa:0", 2, 1], [null, 4, 1]]);
  c.bus.emit("pose", pose("ada", "giris", 4, { mode: "sit", seat: "sofa:1", ct: 200, t: 200 }));
  for (let i = 0; i < 20; i += 1) { await wait(30); c.frame(); }
  assert.deepEqual([bob(), ada()], [["sofa:0", 2, 1], [null, 4, 1]], "who sits down now waits for the chair");
  c.world.items.seats.set("sofa:0", seat("sofa:0", "giris", 2)).set("sofa:1", seat("sofa:1", "giris", 4));
  c.people.roomChanged("giris");
  assert.deepEqual([bob(), ada()], [["sofa:0", 2, 0], ["sofa:1", 4, 0]]);
  const [bobs, adas] = ["bob", "ada"].map(actor => c.spawned.find(h => h.opts.actor === actor).sits);
  assert.deepEqual(bobs, [["sofa:0", true], ["sofa:0", true]], "he has never got up");
  assert.deepEqual(adas.at(-1), ["sofa:1", false]);
});

test("nobody sits in the air while the furniture of a room is still on its way into the picture", () => {
  const furnished = new Set();
  const c = city({ poses: [pose("bob", "ofis", 1, { mode: "sit", seat: "iskemle" }), pose("cem", "ofis", 2)],
    seats: [seat("iskemle", "ofis", 1)], shows: (roomId) => furnished.has(roomId) });
  const seen = () => { c.frame(); return ["bob", "cem"].map(actor => c.people.find(actor).human.visible); };
  assert.deepEqual(seen(), [false, true]);
  furnished.add("ofis");
  assert.deepEqual(seen(), [true, true]);
});

test("staff give up the chair on which a person sits down", async () => {
  const c = city({ presence: [["giris", [{ actor: "Asistan", actor_kind: "agent", masa_id: "m1" }]]],
    seats: [seat("m1:0", "giris", 0, { desk: true, deskId: "m1" }), seat("sofa:0", "giris", 2)] });
  // A moment at which this person works at the desk.
  const { routine } = await import("../../distra/web/js/world3d/people3d.js");
  let now = 1.7e12;
  while (!routine("Asistan", now, 9).sit || !routine("Asistan", now + 5000, 9).sit) now += 1000;
  c.world.sync.now = () => now;
  c.frame();
  assert.equal(c.people.find("Asistan").seat.id, "m1:0");
  c.world.sync.poses.set("bob", pose("bob", "giris", 0, { seat: "m1:0", mode: "sit" }));
  c.world.sync.seats.set("m1:0", "bob");
  c.bus.emit("pose", c.world.sync.poses.get("bob"));
  c.bus.emit("seat", { seat: "m1:0", actor: "bob" });
  c.frame(3);
  const staff = c.spawned.find(h => h.opts.actor === "Asistan");
  assert.deepEqual(staff.sits.at(-1), [null, false], "stands up, visibly");
  assert.equal(c.people.find("bob").seat.id, "m1:0");
  c.people.dispose();
  assert.ok(c.spawned.every(h => h.gone));
});

test("a chair counts as occupied until whoever sat there stands beside it", async () => {
  const now = moment(true, "Asistan");
  const c = city({ presence: [["giris", [{ actor: "Asistan", actor_kind: "agent", masa_id: "m1" }]]],
    seats: [seat("m1:0", "giris", 0, { desk: true, deskId: "m1" }), seat("sofa:0", "giris", 2)] });
  c.world.sync.now = () => now;
  c.frame();
  assert.deepEqual([c.people.sitsOn("m1:0"), c.people.sitsOn("sofa:0")], [true, false]);
  let onFeet = null;
  c.spawned[0].sit = () => new Promise((resolve) => { onFeet = resolve; });
  c.world.sync.seats.set("m1:0", "ayla");             // the chair is mine now
  c.bus.emit("seat", { seat: "m1:0", actor: "ayla" });
  c.frame(3);
  assert.equal(c.people.find("Asistan").sitting, null);
  assert.equal(c.people.sitsOn("m1:0"), true, "only just getting up");
  onFeet();
  await wait(1);
  assert.equal(c.people.sitsOn("m1:0"), false);
  c.people.dispose();
});

test("the chair at a desk is given to whoever works there as soon as I am on my feet", () => {
  const c = city({ seats: [seat("m1:0", "giris", 0, { desk: true, deskId: "m1" })] });
  c.world.sync.now = () => moment(true, "Derya");
  c.world.player.seat = c.world.items.seats.get("m1:0");
  c.world.sync.presence.set("giris", [{ actor: "Derya", actor_kind: "agent", masa_id: "m1" }]);
  c.bus.emit("presence", {});
  c.frame(3);
  assert.equal(c.people.find("Derya").goalId.startsWith("spot"), true, "she does not sit down on my knees");
  c.bus.emit("player:seat", { seat: null });               // I begin to get up
  c.frame(3);
  assert.equal(c.people.find("Derya").goalId.startsWith("spot"), true);
  c.world.player.seat = null;
  c.frame();
  assert.equal(c.people.find("Derya").goalId, "m1:0");
});

/** A real house of two floors, with a desk in the room behind the entrance and one upstairs. */
function house() {
  const empty = (...ids) => ids.map(id => ({ id, name: id, masas: [], dolaps: [], decor: [] }));
  const plan = planWorld([{ id: "ev", name: "ev", node_type: "bina", land_index: 0,
    floors: [{ id: "k0", name: "k0", rooms: empty("sol", "giris", "ofis") }, { id: "k1", name: "k1", rooms: empty("ust") }] }]);
  const solids = createSolids();
  solids.setGroup("plan", planColliders(plan));
  const chair = (id, roomId) => {
    const { x, y, z } = plan.rooms[roomId];
    return seat(`${id}:0`, roomId, x, { deskId: id, desk: true, y, z: z - 2, approach: { x, z: z - 1.4 } });
  };
  return { plan, solids, nav: createNav(plan, solids), seats: [chair("m1", "ofis"), chair("m2", "ust")] };
}

test("somebody new comes in from the street or the stairs, walks to the desk without a jump and sits down there", async () => {
  const world = house();
  const c = city(world);
  c.frame();
  c.world.player.roomId = "ofis";
  c.world.sync.presence.set("ofis", [{ actor: "Derya", actor_kind: "agent", masa_id: "m1" }]);
  c.world.sync.presence.set("ust", [{ actor: "Umut", actor_kind: "agent", masa_id: "m2" }]);
  c.bus.emit("presence", {});
  c.frame();
  const them = ["Derya", "Umut"].map(actor => c.people.find(actor));
  const [home] = world.plan.buildings;
  assert.ok(them[0].z > home.maxZ, "Derya stands in the street");
  assert.ok(them[1].x > home.maxX && Math.abs(them[1].y - world.plan.rooms.ust.y) < 0.1, "Umut stands on the stairs, on the right floor");
  const last = them.map(p => ({ x: p.x, z: p.z }));
  for (let i = 0; i < 1200 && !them.every(p => p.sitting); i += 1) {
    c.frame();
    await null;                                    // arriving is a promise
    them.forEach((p, k) => {
      if (!p.sitting) assert.ok(Math.hypot(p.x - last[k].x, p.z - last[k].z) < 0.1, "nobody jumps");
      last[k] = { x: p.x, z: p.z };
    });
  }
  assert.deepEqual(them.map(p => p.seat?.id), ["m1:0", "m2:0"]);
});

test("on a computer that draws two pictures a second newcomers walk as fast as with sixty", async () => {
  const seconds = [];
  for (const dt of [1 / 60, 0.5]) {
    const c = city(house());
    c.frame();
    c.world.sync.presence.set("ofis", [{ actor: "Derya", actor_kind: "agent", masa_id: "m1" }]);
    c.bus.emit("presence", {});
    let t = 0;
    for (; !c.people.find("Derya")?.sitting && t < 60; t += dt) {
      c.people.update(dt, performance.now());
      await wait(0);
    }
    seconds.push(t);
  }
  assert.ok(seconds[0] > 3 && Math.abs(seconds[1] - seconds[0]) < 1.6, `${seconds} seconds`);
});

test("staff who are dismissed walk out of the house, staff with a new desk walk over to it", async () => {
  const world = house();
  const at = (room, ...people) => [room, people.map(([actor, masa_id]) => ({ actor, actor_kind: "agent", masa_id }))];
  const c = city({ ...world, presence: [at("ofis", ["Derya", "m1"]), at("ust", ["Umut", "m2"])] });
  const { sync } = c.world;
  sync.now = () => moment(true, "Derya", "Umut");
  const pass = async (n) => { for (let i = 0; i < n; i += 1) { c.frame(); await null; await null; } };
  await pass(3);
  const [derya, umut] = ["Derya", "Umut"].map(actor => c.spawned.find(h => h.opts.actor === actor));
  assert.deepEqual([derya.sits.at(-1)[0], umut.sits.at(-1)[0]], ["m1:0", "m2:0"]);
  sync.presence.set(...at("ofis", ["Umut", "m1"]));
  sync.presence.delete("ust");
  c.bus.emit("presence", {});
  await pass(60);
  assert.deepEqual(c.people.list().map(p => p.key), ["ofis|Umut"]);
  assert.ok(!derya.gone && !umut.gone, "both are on their way");
  assert.deepEqual([derya, umut].map(h => h.sits.at(-1)), [[null, false], [null, false]], "both have got up");
  assert.equal(c.people.near(100).length, 2, "doors open for both");
  for (let i = 0; i < 40 && !(derya.gone && c.people.find("Umut").sitting); i += 1) await pass(60);
  assert.ok(derya.gone && derya.at.z > world.plan.buildings[0].maxZ, "Derya has left the house");
  assert.equal(c.people.near(100).length, 1);
  assert.deepEqual([c.people.find("Umut").seat.id, umut.sits.at(-1)[0], c.spawned.length], ["m1:0", "m1:0", 2], "the same Umut sits at the other desk");
});

test("staff find their desk wherever it has been carried, at rest or on the way to it, also when my page sees all of it at once", async () => {
  const works = (room) => [room, [{ actor: "Derya", actor_kind: "agent", masa_id: "m1" }]];
  for (const [pictures, target] of [[1200, "ust"], [90, "ust"], [90, "ofis"]]) {
    const world = house();
    const c = city(world);
    const { sync, items } = c.world;
    const pass = async (n) => { for (let i = 0; i < n; i += 1) { c.frame(); await null; await null; } };
    c.frame();
    sync.presence.set(...works("ofis"));
    c.bus.emit("presence", {});
    await pass(pictures);
    assert.equal(!!c.people.find("Derya").sitting, pictures > 90);
    const { x, y, z } = world.plan.rooms[target];
    const chair = { ...items.seats.get("m1:0"), roomId: target, x: x + 1, y, z, approach: { x: x + 1, z: z + 0.6 } };
    items.seats.set("m1:0", chair);
    ["ofis", "ust"].forEach(id => c.people.roomChanged(id));
    sync.presence.delete("ofis");
    sync.presence.set(...works(target));
    c.bus.emit("presence", {});
    await pass(1800);
    const derya = c.people.find("Derya");
    assert.ok(derya.sitting === chair, `${pictures} pictures, to ${target}`);
    assert.deepEqual([derya.x, derya.y, derya.z], [chair.x, chair.y, chair.z]);
  }
});

test("staff without a desk who are given another room walk there, all of them", async () => {
  const world = house();
  const c = city({ ...world, seats: [] });
  const them = Array.from({ length: 12 }, (_, i) => ({ actor: `Yardımcı ${i + 1}`, actor_kind: "agent" }));       // some of them get the place with the same number
  c.frame();
  for (const [from, to] of [[null, "ofis"], ["ofis", "ust"]]) {
    c.world.sync.presence.delete(from);
    c.world.sync.presence.set(to, them);
    c.bus.emit("presence", {});
    for (let i = 0; i < 1800; i += 1) { c.frame(); await null; await null; }
    assert.deepEqual(c.people.list().filter(p => Math.abs(p.y - world.plan.rooms[to].y) > 0.5).map(p => p.actor), [], `everybody is in ${to}`);
  }
});

test("staff step aside when something is put where they stand; what is put down elsewhere leaves them alone", async () => {
  for (const onHer of [false, true]) {
    const { plan, solids, ...rest } = house();
    const c = city({ plan, solids, ...rest, presence: [["ofis", [{ actor: "Derya", actor_kind: "agent", masa_id: "m1" }]]] });
    const now = moment(false, "Derya");
    c.world.sync.now = () => now;
    const pass = async (n) => { for (let i = 0; i < n; i += 1) { c.frame(); await null; await null; } };
    await pass(3);
    const derya = c.people.find("Derya");
    const was = [derya.x, derya.z];
    const room = plan.rooms.ofis;
    const [x, z] = onHer ? was : [derya.x > room.x ? room.minX + 0.5 : room.maxX - 0.5, derya.z > room.z ? room.minZ + 0.3 : room.maxZ - 0.3];
    room.data.decor.push({ id: "raf", kind: "decor", model_id: "raf", surface: "floor", x: x - room.x, y: 0, z: z - room.z, rot_y: 0, width: 1, depth: 0.5, height: 2 });
    solids.setGroup("raf", [{ minX: x - 0.5, maxX: x + 0.5, minZ: z - 0.25, maxZ: z + 0.25, minY: room.y, maxY: room.y + 2 }]);
    c.people.roomChanged("ofis");
    await pass(900);
    if (onHer) assert.ok(Math.abs(derya.x - x) > 0.6 || Math.abs(derya.z - z) > 0.35, "she is no longer in the shelf");
    else assert.deepEqual([derya.x, derya.z], was);
  }
});

test("whoever works sits at the desk and types, with a sign at the name, until the work is done", async () => {
  const at = (working) => ["giris", [{ actor: "Derya", actor_kind: "agent", masa_id: "m1", ...(working ? { working } : {}) }]];
  const c = city({ presence: [at(false)], seats: [seat("m1:0", "giris", 0, { desk: true, deskId: "m1" })] });
  c.world.sync.now = () => moment(false, "Derya");
  c.frame();
  const derya = c.people.find("Derya");
  assert.equal(derya.seat, null);
  c.world.sync.presence.set(...at(true));
  c.bus.emit("presence", {});
  for (let i = 0; i < 600 && !derya.sitting; i += 1) { c.frame(); await null; }
  assert.equal(derya.seat.id, "m1:0");
  assert.deepEqual([c.spawned[0].works, c.spawned[0].sign.working], ["type", true]);
  c.world.sync.presence.set(...at(false));
  c.bus.emit("presence", {});
  c.frame();
  assert.equal(c.spawned[0].sign.working, false);
  assert.equal(derya.seat.id, "m1:0", "stays until the next walk");
});

test("whoever says that they read holds a book, until they walk away or say nothing more", async () => {
  const c = city({ poses: [pose("bob", "ofis", 1, { mode: "sit", seat: "koltuk" })], seats: [seat("koltuk", "ofis", 1)], taken: [["koltuk", "bob"]] });
  const read = () => c.bus.emit("act", { actor: "bob", act: "read" });
  c.frame();
  assert.equal(c.spawned[0].works, null);
  read();
  c.frame();
  assert.equal(c.spawned[0].works, "read");
  c.people.update(1 / 60, performance.now() + 30000);
  assert.equal(c.spawned[0].works, null, "half a minute without a word");
  read();
  const from = Math.round(performance.now());
  for (let i = 1; i <= 8; i += 1) {
    const p = pose("bob", "ofis", 1 - i * 0.2, { mode: "walk", ct: from + i * 100 });
    c.world.sync.poses.set("bob", p);
    c.bus.emit("pose", p);
    c.frame();
    await wait(30);
  }
  await wait(300);
  c.frame();
  assert.equal(c.spawned[0].works, null, "nobody walks about with an open book");
  c.bus.emit("act", { actor: "nobody", act: "read" });
});

test("two AI staff members in one room do not look the same, also when one comes later", () => {
  const agent = (actor) => ({ actor, actor_kind: "agent", masa_id: null });
  const c = city({ presence: [["giris", [agent("kodcu")]]] });
  c.frame();
  c.world.sync.presence.set("giris", [agent("kodcu"), agent("testci")]);
  c.bus.emit("presence", {});
  c.frame();
  assert.deepEqual(c.spawned.map(h => [h.opts.actor, h.look]), [["kodcu", "a"], ["testci", "b"]]);
  assert.equal(c.people.freeLook("deniz"), "a", "both looks are worn, so everybody may have the one he likes");
});

test("nobody new in the staff becomes my double or that of a guest, and nobody changes clothes when a guest comes", () => {
  const agent = (actor) => ({ actor, actor_kind: "agent", masa_id: null });
  const c = city({ presence: [["ofis", []]], poses: [pose("bob", "giris", 0, { look: "m03" })] });
  Object.assign(c.world.humans, { looks: () => ["m01", "m02", "m03", "m04", "f01"].map(id => ({ id })), defaultLook: () => "m02" });
  c.world.player.look = "m02";
  c.frame();
  const comes = (...names) => {
    c.world.sync.presence.set("ofis", names.map(agent));
    c.bus.emit("presence", {});
    c.frame();
  };
  comes("derya");
  assert.equal(c.people.find("derya").look, "m04", "m02 am I, m03 is Bob");
  assert.equal(c.people.freeLook("asistan"), "m01", "nobody in the city looks like that");
  c.world.sync.poses.set("cem", pose("cem", "giris", 1, { look: "m04" }));
  comes("derya", "umut");
  assert.deepEqual(["derya", "umut"].map(actor => c.people.find(actor).look), ["m04", "m01"]);
  assert.equal(c.people.freeLook("asistan"), "m01", "Umut looks like that, but he is in another room");
});

test("when walls move, everybody stays beside the same ones: standing, on a chair and in a room that gets wider", () => {
  const row = (names) => {
    const width = names.reduce((sum, [, w]) => sum + w, 0);
    let left = -width / 2;
    const rooms = names.map(([id, w]) => { left += w; return { id, name: id, masas: [], dolaps: [], decor: [], bounds: { width: w, center_x: left - w / 2, center_z: 0 } }; });
    return { width, rooms };
  };
  const house = (...floors) => planWorld([{ id: "ev", name: "ev", node_type: "bina", land_index: 0, site: { x: 0, z: 0 },
    floorplan: { min_x: -floors[0].width / 2, max_x: floors[0].width / 2, min_z: -4.4, max_z: 4.4, width: floors[0].width, depth: 8.8 },
    floors: floors.map(({ rooms }, i) => ({ id: `k${i}`, name: `k${i}`, rooms })) }]);
  const chairs = (plan) => [seat("sofa:0", "ofis", plan.rooms.ofis.x + 2), seat("m1:0", "ofis", plan.rooms.ofis.x - 2, { desk: true, deskId: "m1" })];
  const before = house(row([["ofis", 12]]), row([["ust", 12]]));
  const after = house(row([["ofis", 12], ["yeni", 6]]), row([["ust", 18]]));
  const c = city({ plan: { ...before }, seats: chairs(before), presence: [["ofis", [{ actor: "Derya", actor_kind: "agent", masa_id: "m1" }]]],
    poses: [pose("bob", "ofis", 2, { mode: "sit", seat: "sofa:0", w: 12 }), pose("cem", "ofis", 1, { w: 12 }), pose("efe", "ust", 1, { w: 12 })] });
  c.world.sync.now = () => moment(true, "Derya");
  c.frame();
  Object.assign(c.world.plan, after);
  c.world.items.seats = new Map(chairs(after).map(s => [s.id, s]));
  const came = c.spawned.length;
  c.bus.emit("plan", { before, move: mover(before, after) });
  c.frame();
  const at = (actor) => { const { x, y } = c.people.find(actor); return [x, +y.toFixed(2)]; };
  const { ofis, ust } = after.rooms;
  assert.deepEqual(["bob", "Derya"].map(actor => c.people.find(actor).seat), chairs(after), "the same chairs at their new places");
  assert.deepEqual(at("cem"), [ofis.x + 1, ofis.y]);
  assert.deepEqual(at("efe"), [ust.x - 2, +ust.y.toFixed(2)], "as far from the wall on the left as before");
  // Somebody whose page still shows the old walls.
  const late = pose("efe", "ust", 1.5, { w: 12, ct: 40 });
  c.world.sync.poses.set("efe", late);
  c.bus.emit("pose", late);
  assert.equal(c.people.find("efe").track.last.x, ust.x - 1.5);
  assert.equal(c.spawned.length, came, "still the same bodies");
});

test("positions of people whose walls are not where mine are", () => {
  const room = (width) => ({ x: 20, y: 4, z: 0, minX: 20 - width / 2, maxX: 20 + width / 2 });
  const plan = { rooms: { ofis: room(18) } };
  const at = (x, w, last) => placeOf(pose("bob", "ofis", x, { z: 1, w }), plan, last).x;
  assert.equal(at(3, 18), 23);
  assert.equal(at(3, undefined), 23, "an older host does not tell");
  const last = { before: { rooms: { ofis: room(12) } }, move: ({ x, y, z }, id) => (id === "ofis" ? { x: x + 100, y, z } : null) };
  assert.equal(at(3, 12, last), 123, "their page still shows the walls that I had before");
  assert.equal(at(3, 24, last), 26, "they see new walls already: as far from the one on the left");
  assert.equal(at(11, 24, last), 28.6, "but inside of mine");
  assert.deepEqual(placeOf(pose("bob", null, 7), plan), { x: 7, y: 0, z: 1 });
});

test("whoever is in a room that goes is gone until the city knows where they are", () => {
  const c = city({ plan: { ...HOUSE }, poses: [pose("bob", "ofis", 1), pose("cem", "giris", 1)] });
  c.frame();
  const { giris } = HOUSE.rooms;
  const after = { ...HOUSE, rooms: { giris }, buildings: [{ ...HOUSE.buildings[0], rooms: [giris] }] };
  const before = { ...c.world.plan };
  Object.assign(c.world.plan, after);
  c.bus.emit("plan", { before, move: mover(before, after) });
  c.frame();
  assert.deepEqual(c.people.list().map(p => p.actor), ["cem"]);
  const p = pose("bob", "giris", -1, { ct: 100 });
  c.world.sync.poses.set("bob", p);
  c.bus.emit("pose", p);
  c.frame();
  assert.equal(c.people.find("bob").x, -1);
});
