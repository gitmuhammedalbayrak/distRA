// Pure logic of map, places, furnishing, desk papers, assistant and fishing.
import assert from "node:assert/strict";
import test from "node:test";

import { createBareOffer, isBare } from "../../distra/web/js/world3d/bare.js";
import { filterCatalog, sizeText } from "../../distra/web/js/world3d/catalog3d.js";
import { liftFor, placesNextTo, plainPieces, seatNear, spoken, teamOf, whyNoAnswer } from "../../distra/web/js/world3d/companion3d.js";
import { plainMeta } from "../../distra/web/js/world3d/archive3d.js";
import { describeEntry, entryOf, freeName, inOrder } from "../../distra/web/js/world3d/documents3d.js";
import { forget, moveBack, placeBack, pullWalls, renamed, takeBack, unfurnish, unplace } from "../../distra/web/js/world3d/edit-undo.js";
import { noPlace, plainReason, planSize, samePlan } from "../../distra/web/js/world3d/edit-resize.js";
import { atWater, bagSummary, castSpot, newFight, SPECIES, stepFight } from "../../distra/web/js/world3d/fishing3d.js";
import { docName, fold, storedName } from "../../distra/web/js/world3d/glyphs.js";
import { itemBox, planWorld } from "../../distra/web/js/world3d/layout.js";
import { fitView, floorShown, levelOf, mapArea, neighbourRoom, roomUnder, wallPieces } from "../../distra/web/js/world3d/minimap.js";
import {
  clearances, freePlace, half, hang, holds, intoRoom, makeWay, metres, nameOf, narrowest, nextTo, onGrid, onTable, overlap, problem, roomSpace, shares, slideAlong, slideOut, stretched, tableInSight, thingsIn,
  toRoom, turned,
  wallInSight, wallNear,
} from "../../distra/web/js/world3d/placement.js";
import { listPlaces, outdoorPlaces, routeView, travelError } from "../../distra/web/js/world3d/places.js";

const near = (a, b, eps = 0.011) => assert.ok(Math.abs(a - b) <= eps, `${a} is not near ${b}`);
/** Numbers in place of Math.random, in turn. */
const dice = (...values) => { let i = 0; return () => values[i++ % values.length]; };

// A house with two rooms next to each other on the ground floor and one above.
function city() {
  const room = (id, name, extra = {}) => ({ id, name, masas: [], dolaps: [], evraks: [], decor: [], agents: [], main_masa_id: null, ...extra });
  const desk = { id: "d1", name: "main", kind: "masa", model_id: "masa-yonetici", material: "ceviz", surface: "floor", supports_tabletop: true, support_id: null, x: 0, y: 0, z: -1.4, rot_y: 0, width: 1.8, depth: 1, height: 0.75 };
  const lamp = { id: "l1", name: "lamba", kind: "decor", model_id: "lamba-masa", material: "altin", surface: "tabletop", support_id: "d1", x: 0.6, y: 0.75, z: -1.6, rot_y: 0, width: 0.25, depth: 0.25, height: 0.45 };
  const picture = { id: "p1", name: "tablo", kind: "decor", model_id: "tablo-manzara", material: "ceviz", surface: "wall", support_id: null, x: 0, y: 1.8, z: -4.3, rot_y: 0, width: 1.3, depth: 0.1, height: 0.85 };
  return planWorld([{
    id: "b1", name: "Ev", node_type: "bina", site: { x: 20, z: -30 }, floorplan: { min_x: -6, max_x: 6, min_z: -4.4, max_z: 4.4, width: 12, depth: 8.8 },
    floors: [
      { id: "f0", name: "zemin", rooms: [room("r1", "oda", { masas: [desk], decor: [lamp, picture] }), room("r2", "salon")] },
      { id: "f1", name: "ust", rooms: [room("r3", "yatak-odasi")] },
    ],
  }]);
}
const thing = (extra) => ({ id: "x", name: "koltuk", kind: "decor", model_id: "koltuk-tekli", surface: "floor", support_id: null, x: 0, y: 0, z: 0, rot_y: 0, width: 0.9, depth: 0.85, height: 0.9, ...extra });
const setup = () => {
  const plan = city();
  const room = plan.rooms.r1;
  return { plan, room, space: roomSpace(plan.buildings[0], room), all: thingsIn(room) };
};

test("furniture stays between the walls and turns with its size", () => {
  const { space } = setup();
  const corner = intoRoom(thing({ x: -9, z: 9 }), space);
  near(corner.x, -space.width / 2 + 0.22 + 0.45);
  near(corner.z, space.depth / 2 - 0.22 - 0.425);
  const long = thing({ width: 2, depth: 0.5, rot_y: 90 });
  near(half(long).x, 0.25);
  near(half(long).z, 1);
  assert.equal(turned(-90), 270);
  assert.equal(onGrid(1.249), 1.2);
});

test("a place is refused with the reason that people understand", () => {
  const { space, all } = setup();
  assert.equal(problem(thing({ x: 0, z: 2 }), space, all), null);
  assert.match(problem(thing({ x: 0, z: -1.4 }), space, all), /yönetici masası duruyor/);
  assert.match(problem(thing({ x: 9, z: 0 }), space, all), /sığmıyor/);
  assert.match(problem(thing({ surface: "tabletop", support_id: null }), space, all), /masanın üstüne/);
  assert.match(problem(thing({ id: "y", surface: "wall", width: 1, height: 0.6, x: 0.2, y: 1.8, z: -4.3 }), space, all), /asılı/);
  const arch = space.walls.find(w => w.rot === 270).gaps.find(g => g.type === "arch");
  assert.match(problem(thing({ x: 2.3, z: (arch.from + arch.to) / 2 }), space, all), /Kapının önü/);
});

test("a door between two rooms keeps all of its place, so that it never has to move", () => {
  const plan = planWorld([{
    id: "b", name: "Ev", node_type: "bina", site: { x: 20, z: -30 }, floorplan: { min_x: -9, max_x: 9, min_z: -4.4, max_z: 4.4, width: 18, depth: 8.8 },
    floors: [{ id: "f", name: "zemin", rooms: ["giris", "oda", "mutfak"].map((name, i) => ({ id: name, name, masas: [], dolaps: [], evraks: [], decor: [], agents: [], ...(i ? { door: 1.3 + i } : {}) })) }],
  }]);
  const room = plan.rooms.mutfak;
  const space = roomSpace(plan.buildings[0], room);
  const wall = space.walls.find(w => w.inner);
  const [door] = wall.gaps.filter(g => g.type === "door");
  near((door.from + door.to) / 2, 4.4 - 3.3);                  // the city has said where it is
  const box = (extra) => thing({ width: 0.5, depth: 0.5, ...extra });
  const face = -room.width / 2 + 0.25;
  assert.match(problem(box({ x: face + 0.3, z: door.from - 0.2 }), space, []), /Kapının önü/, "also beside its middle");
  assert.equal(problem(box({ x: face + 0.3, z: door.from - 0.27 }), space, []), null);
  assert.match(problem(box({ x: -room.width / 2 + 0.7 + 0.25, z: 1.1 }), space, []), /Kapının önü/);
  assert.equal(problem(box({ x: -room.width / 2 + 0.83 + 0.25, z: 1.1 }), space, []), null);
  const frame = thing({ surface: "wall", width: 0.6, depth: 0.05, height: 0.5 });
  assert.match(problem(hang(frame, wall, door.from - 0.35, 1.6, space), space, []), /Burada kapı var/, "its frame needs a place too");
  assert.equal(problem(hang(frame, wall, door.from - 0.42, 1.6, space), space, []), null);
});

test("documents lie on desks, not on tables that belong to the decoration", () => {
  const { space, all } = setup();
  const table = thing({ id: "t", model_id: "sehpa", supports_tabletop: true, x: 1.5, z: 1.5, width: 1, depth: 0.6, height: 0.45 });
  const paper = thing({ id: "e", kind: "evrak", name: "not.md", model_id: "evrak", surface: "tabletop", width: 0.21, depth: 0.3, height: 0.02 });
  const there = [...all, table];
  assert.match(problem({ ...onTable({ ...paper, x: 1.5, z: 1.5 }, table) }, space, there), /çalışma masasının üstüne/);
  assert.equal(freePlace(paper, space, there, { x: 1.5, z: 1.5 }).support_id, "d1");
  assert.ok(holds(table, thing({ surface: "tabletop" })), "a vase may stand there");
});

test("things that overlap a little slide next to each other, others stay where they are", () => {
  const { space, all } = setup();
  const desk = all.find(t => t.id === "d1");
  const beside = slideOut(thing({ x: 1.2, z: -1.4 }), [desk], space);
  assert.ok(!overlap(itemBox(beside), itemBox(desk)));
  near(beside.x, 1.35);
  const inside = thing({ x: 0.1, z: -1.4 });
  assert.equal(slideOut(inside, [desk], space), inside);
});

test("pictures hang flat on the wall one looks at and never above the ceiling", () => {
  const { space } = setup();
  const seen = wallInSight(space, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0.1, z: -1 });
  assert.equal(seen.wall.rot, 0);
  near(seen.y, 1.6 + 0.44);
  const it = hang(thing({ surface: "wall", width: 1.3, depth: 0.1, height: 0.85 }), seen.wall, 99, 99, space);
  near(it.x, space.width / 2 - 0.7, 0.2);
  assert.ok(it.y + it.height / 2 < space.height);
  near(it.z, -4.4 + 0.055);
  assert.equal(wallInSight(space, { x: 0, y: 1.6, z: 0 }, { x: 1, y: 0, z: 0 }).wall.rot, 270);
  assert.equal(wallNear(space, { x: -2.8, z: 0 }).wall.rot, 90);
});

test("a picture moves beside a window and covers one only where there is no other wall", () => {
  const { space } = setup();
  const back = space.walls.find(w => w.rot === 0);
  const gap = back.gaps.find(g => g.type === "window");
  const small = thing({ surface: "wall", width: 0.6, depth: 0.05, height: 0.5 });
  const over = hang(small, back, (gap.from + gap.to) / 2, 1.6, space);
  assert.match(problem(over, space, []), /pencere/);
  const beside = slideAlong(over, back, space, []);
  assert.equal(problem(beside, space, []), null);
  assert.ok(beside.x + 0.3 <= gap.from + 0.02 || beside.x - 0.3 >= gap.to - 0.02);
  const glass = { ...space, walls: space.walls.map(w => ({ ...w, gaps: [{ type: "window", from: -w.half, to: w.half }] })) };
  assert.equal(problem(over, glass, []), null);
});

test("a lamp stands on the table one points at, also on a turned one", () => {
  const { all } = setup();
  const desk = { ...all.find(t => t.id === "d1"), rot_y: 90, x: 1, z: 1 };
  const eye = { x: 1, y: 1.6, z: 4 };
  const top = { x: 1, y: 0.75, z: 1.7 };
  const hit = tableInSight([desk], eye, { x: top.x - eye.x, y: top.y - eye.y, z: top.z - eye.z });
  assert.equal(hit.table.id, "d1");
  const lamp = onTable(thing({ surface: "tabletop", width: 0.25, depth: 0.25, x: 1, z: 9 }), desk);
  assert.equal(lamp.support_id, "d1");
  assert.equal(lamp.y, 0.75);
  near(lamp.z, 1 + 0.9 - 0.125);
  const p = toRoom(desk, { x: 0.5, z: 0 });
  near(p.x, 1);
  near(Math.abs(p.z - 1), 0.5);
  assert.equal(tableInSight([desk], eye, { x: 0, y: 0.2, z: -1 }), null);
});

test("a new thing starts at a free place next to where one looks", () => {
  const { space, all } = setup();
  const sofa = freePlace(thing({ id: "new" }), space, all, { x: 0, z: -1.4 });
  assert.equal(problem(sofa, space, all), null);
  assert.ok(Math.hypot(sofa.x, sofa.z + 1.4) < 2);
  const lamp = freePlace(thing({ id: "new", surface: "tabletop", width: 0.25, depth: 0.25, height: 0.45 }), space, all, { x: 0, z: 0 });
  assert.equal(lamp.support_id, "d1");
  assert.equal(problem(lamp, space, all), null);
  const frame = thing({ id: "new", surface: "wall", width: 1.3, depth: 0.1, height: 0.85 });
  const inner = wallInSight(space, { x: 0, y: 1.6, z: 3 }, { x: 1, y: 0, z: 0 });
  const picture = freePlace(frame, space, all, null, inner);
  assert.equal(freePlace(frame, space, all, null, { ...inner, y: 1.9 }).y, 1.9, "in a row with one that hangs higher");
  assert.equal(problem(picture, space, all), null, "beside the doorway that one looks at");
  assert.ok(picture.z < 1.2);
  assert.equal(freePlace(frame, space, all, null, wallInSight(space, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: -1 })), null, "a wall full of windows");
  const without = all.filter(t => t.id !== "d1");
  assert.equal(freePlace(thing({ surface: "tabletop" }), space, without, { x: 0, z: 0 }), null);
});

test("one more desk stands in a row with the first one, with a way between them, until the room is full", () => {
  const { space, all } = setup();
  const [first] = all.filter(t => t.id === "d1");
  const there = [{ ...first, width: 1.2, depth: 0.7 }];
  for (let i = 0; i < 40; i += 1) {
    const desk = nextTo({ ...there[0], id: "new", kind: "masa" }, space, there);
    if (!desk) break;
    assert.equal(problem(desk, space, there), null);
    there.push({ ...desk, id: `n${i}` });
  }
  assert.ok(there.length >= 5, `${there.length} desks`);
  near(there[1].z, there[0].z);
  assert.ok(Math.abs(there[1].x - there[0].x) >= 1.7, "one can pass between them");
  const turned = nextTo({ ...there[0], id: "new", rot_y: 90, x: 0, z: 0 }, space, []);
  assert.ok(turned && Math.abs(turned.x) < 0.01, "a row of turned desks runs the other way");
});

test("free space is measured to the next thing or to the wall", () => {
  const { space, all } = setup();
  const [west, east, north, south] = clearances(thing({ x: 0, z: 1 }), space, all);
  near(north.length, 1 - 0.425 + 1.4 - 0.5);
  near(south.length, 4.4 - 1 - 0.425);
  near(west.length, 3 - 0.45, 0.11);
  near(east.length, 3 - 0.45, 0.11);
  assert.equal(metres(2.54), "2,5 m");
});

test("names of things are those that people use", () => {
  assert.equal(nameOf({ kind: "masa", name: "main" }), "Çalışma masası");
  assert.equal(nameOf({ kind: "masa", name: "main", model_id: "masa-toplanti" }), "Toplantı masası");
  assert.equal(nameOf({ kind: "masa", name: "yazi-masasi" }), "Yazı masası");
  assert.equal(nameOf({ kind: "decor", model_id: "gorev-panosu", name: "x" }), "Görev panosu");
});

test("a building grows in half metres and keeps room for its rooms", () => {
  const plan = { min_x: -6, max_x: 6, min_z: -4.4, max_z: 4.4 };
  assert.deepEqual(stretched(plan, "se", 7.3, 5.1, 1 / 2), { ...plan, max_x: 7.5, max_z: 5 });
  assert.equal(stretched(plan, "nw", 5, 5, 1 / 3).min_x, 6 - 10);      // three rooms of 3.2 m
  assert.equal(stretched(plan, "nw", 5, 5, 0.2).min_x, 6 - 16);        // one of them has only a fifth of the width
  assert.equal(stretched(plan, "ne", 99, 0).max_x, 34);
  assert.equal(planSize(plan), "12,0 m × 8,8 m");
  assert.ok(samePlan(plan, { ...plan }));
  assert.ok(!samePlan(plan, { ...plan, max_x: 6.5 }));
});

test("changes can be taken back, also after a thing came back with a new id", () => {
  const it = thing({ id: "old", x: 1, z: 2, rot_y: 90, material: "mese" });
  const back = moveBack(it, "r1");
  assert.deepEqual(back.steps, [{
    url: "/api/gui/layout/item/move", body: { item_kind: "decor", item_id: "old", target_room_id: "r1", x: 1, y: 0, z: 2, rot_y: 90, support_id: null },
  }]);
  const lamp = moveBack(thing({ id: "lamp", support_id: "old" }), "r1");
  renamed([back, lamp], "old", "new");
  assert.equal(back.steps[0].body.item_id, "new");
  assert.equal(lamp.steps[0].body.support_id, "new");
});

test("a table comes back with what stood on it, as the decoration that it was", () => {
  const table = thing({ id: "t", name: "masa-toplanti", model_id: "masa-toplanti", supports_tabletop: true });
  const back = placeBack([table, thing({ id: "l", model_id: "lamba-masa", surface: "tabletop", support_id: "t" })], "r1");
  assert.deepEqual(back.steps.map(s => [s.was, s.body.model_id, s.body.support_id, s.body.create_node]), [["t", "masa-toplanti", null, false], ["l", "lamba-masa", "t", false]]);
  assert.equal(back.text, "Toplantı masası geri geldi.");
  renamed([back], "t", "t2");
  assert.equal(back.steps[1].body.support_id, "t2", "the lamp stands on the new one");
});

test("a desk goes back with its name, and one that the city had placed is placed by the city again", () => {
  const desk = { ...thing({ id: "d", kind: "masa", name: "main", model_id: "masa-yonetici" }), explicit_placement: false };
  assert.deepEqual(moveBack(desk, "r1").steps.map(({ body }) => [body.name, body.laid_out]), [["main", true]]);
  assert.deepEqual(moveBack({ ...desk, explicit_placement: true }, "r1").steps.map(({ body }) => [body.name, body.laid_out]), [["main", false]]);
});

test("a new thing is only taken away again as long as nobody uses it", () => {
  assert.deepEqual(unplace(thing({ id: "s" })).steps, [{ url: "/api/gui/layout/item/remove", body: { item_id: "s", only_empty: true } }]);
  assert.deepEqual(unplace(thing({ id: "c", kind: "dolap" })).steps, [{ url: "/api/gui/delete", body: { node_id: "c", only_empty: true } }]);
});

test("a room that got furniture at once becomes empty again, and its desk goes back to its place", () => {
  const desk = { id: "d", kind: "masa", model_id: "masa-calisma-kucuk", material: "mese", x: -1.3, y: 0, z: -1.9, rot_y: 0, support_id: null, room_id: "r1", now: { x: 0, z: 0, rot_y: 0 } };
  const at = (id, x) => ({ id, room_id: "r1", x, z: 1, rot_y: 90 });
  const back = unfurnish({ items: [{ ...at("sofa", 1), label: "Kanepe" }, at("lamp", 2)], moved: [desk] }, { room_id: "r1" });
  assert.deepEqual(back.steps.map(s => [s.url.split("/").pop(), s.body]), [["unfurnish", { room_id: "r1", items: [at("sofa", 1), at("lamp", 2)], moved: [desk] }]]);
  assert.equal(back.text({ left: 0 }), "Döşeme geri alındı.");
  assert.match(back.text({ left: 2 }), /2 eşya yerinde kaldı/);
  const history = [back];
  renamed(history, "lamp", "lamp-2");                 // it was taken away and has come back in the meantime
  assert.deepEqual(back.steps[0].body.items.map(i => i.id), ["sofa", "lamp-2"]);
  forget(history, ["lamp-2"]);                        // the city knows what is still there
  assert.equal(history.length, 1);
  forget(history, ["r1"]);
  assert.equal(history.length, 0);
});

test("a pull of the walls keeps its id when it is sent again, so that the city does it once", async () => {
  const plan = { min_x: -6, max_x: 6, min_z: -4, max_z: 4 };
  const back = { text: "", steps: [pullWalls("ev", { ...plan, max_z: 5 }, plan)] };
  const asked = [];
  const ask = async ({ body }) => {
    asked.push(body);
    if (asked.length === 1) throw new Error("Sunucuya ulaşılamadı.");      // the city has done it; only the answer got lost
    return {};
  };
  await assert.rejects(takeBack(back, ask, []), /ulaşılamadı/);
  await takeBack(back, ask, []);
  const [{ by, request_id: id }] = asked;
  assert.deepEqual([asked.length, by, asked[1]], [2, { min_x: 0, max_x: 0, min_z: 0, max_z: -1 }, asked[0]]);
  assert.match(id, /^\w{8,}$/);
  assert.notEqual(pullWalls("ev", plan, plan).body.request_id, id);
});

test("only rooms with hardly more than desks and papers count as bare", () => {
  const desk = thing({ id: "d", kind: "masa" });
  assert.ok(isBare([desk, thing({ id: "e", kind: "evrak", surface: "tabletop" }), thing({ id: "l", surface: "tabletop" }), thing({ id: "s" })]));
  assert.ok(!isBare([desk, thing({ id: "s" }), thing({ id: "p", surface: "wall" })]));
});

test("a bare room asks for furniture when there is nothing else to read or to do, and not again in a house that shall stay as it is", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const element = () => ({ children: [], hidden: true, append(...nodes) { this.children.push(...nodes); }, replaceChildren(...nodes) { this.children = nodes; }, matches: () => false, setAttribute() {}, remove() {}, blur() {} });
  Object.assign(globalThis, { document: { createElement: element }, localStorage: { getItem: () => null, setItem() {} } });
  const room = { id: "r", name: "ofis", buildingId: "b", data: {}, items: [] };
  const listeners = {};
  const world = {
    arriving: true, remote: false, localActor: "ali", plan: { rooms: { r: room }, buildings: [{ id: "b", rooms: [room] }] }, player: { roomId: "r" },
    bus: { on: (type, run) => { listeners[type] = run; return () => {}; } }, api: async () => ({ buildings: ["b"] }),
    hud: { slots: { "top-center": element() }, hasMessage: false },
  };
  let busy = false;
  createBareOffer(world, { furnish() {}, busy: () => busy });
  const [card] = world.hud.slots["top-center"].children;
  const after = async (ms) => { for (let i = 0; i < ms; i += 500) { t.mock.timers.tick(500); await new Promise(setImmediate); } return !card.hidden; };
  listeners.room({ roomId: "r" });
  assert.equal(await after(12000), false, "the loading screen is still there");
  world.arriving = false;
  assert.equal(await after(500), false);
  world.hud.hasMessage = true;                          // the first message comes a moment after the first picture
  assert.equal(await after(12000), false, "the first message is still there");
  Object.assign(world.hud, { hasMessage: false });
  busy = true;
  assert.equal(await after(4000), false);
  busy = false;
  assert.equal(await after(3000), true);
  assert.equal(await after(20000), false, "it goes by itself");
  listeners.room({ roomId: "r" });
  assert.equal(await after(3000), true);
  card.children[1].children[0].onclick({ currentTarget: element() });
  assert.equal(card.hidden, true);
  listeners.room({ roomId: "r" });
  assert.equal(await after(6000), false);
});

test("what is gone for good cannot be taken back", () => {
  const sofa = moveBack(thing({ id: "sofa" }), "r1");
  const size = { text: "", steps: [{ url: "", body: { building_id: "b" } }, ...["desk", "sofa"].flatMap(id => moveBack(thing({ id }), "r1").steps)] };
  const history = [sofa, moveBack(thing({ id: "desk" }), "r1"), moveBack(thing({ id: "lamp", support_id: "desk" }), "r1"), placeBack([thing({ id: "vase", support_id: "desk" })], "r1"),
    { text: "", steps: [{ url: "", body: { node_id: "desk" } }] }, size];
  forget(history, ["desk", "lamp"]);
  assert.deepEqual(history, [sofa, size]);
  assert.deepEqual(size.steps.map(s => s.body.item_id), [undefined, "sofa"]);
});

test("what lies on a table keeps its place there however the table is turned", () => {
  const { space } = setup();
  const table = thing({ id: "t", kind: "masa", supports_tabletop: true, width: 1.2, depth: 0.7 });
  const paper = (id, x, z) => ({ id, kind: "evrak", name: id, surface: "tabletop", support_id: "t", x, z, rot_y: 0, width: 0.35, depth: 0.28 });
  for (const turn of [0, 30, 90, 135]) {
    const desk = { ...table, x: 0.4, z: 0.6, rot_y: turn };
    const lies = (id, x, z) => ({ ...paper(id, x, z), ...toRoom(desk, { x, z }), rot_y: turn });
    const there = [desk, lies("a", -0.42, 0.14), lies("b", 0, 0.14)];
    assert.equal(problem(lies("c", 0.42, 0.14), space, there), null, `${turn} degrees`);
    assert.equal(problem(lies("c", 0.46, 0.14), space, there), "Masaya sığmıyor.");
    assert.match(problem(lies("c", 0.3, 0.14), space, there), /duruyor/);
  }
});

test("furniture moves aside for the walls of a new floor plan", () => {
  const plan = city();
  const [b] = plan.buildings;
  const old = b.data.floorplan;
  // Beside the wall between the two rooms on the ground floor; a wider building pushes this wall to the right.
  const sofa = thing({ id: "s", x: -2.3, z: 1 });
  plan.rooms.r2.data.decor.push(sofa);
  assert.deepEqual(makeWay(b, old), []);
  const [move] = makeWay(b, { ...old, max_x: 8 });
  assert.equal(move.it.id, "s");
  near(b.x + 1 + 0.22 + 0.45, plan.rooms.r2.x + move.to.x);
  assert.equal(noPlace([move]), null);
  // Two of them in a row, the outer one first.
  plan.rooms.r2.data.decor.push(thing({ id: "t", x: -1.4, z: 1 }));
  const both = makeWay(b, { ...old, max_x: 10 });
  assert.deepEqual(both.map(m => m.it.id), ["t", "s"]);
  assert.ok(!overlap(itemBox(both[0].to), itemBox(both[1].to)));
  // An auto-placed desk is left to the server.
  assert.ok(makeWay(b, { ...old, min_z: -2 }).every(m => m.it.id !== "d1" || m.it.explicit_placement));
  assert.match(noPlace([{ room: { name: "salon" }, it: sofa, to: null }]), /^Salon: Koltuk için yer kalmıyor/);
  assert.equal(plainReason("giris / Tekli Koltuk (Berjer): Konum çakışıyor"), "Giriş: Tekli Koltuk (Berjer) için yer kalmıyor.");
  assert.equal(plainReason("Bina çok dar."), "Bina çok dar.");
});

test("rooms of different width keep their share of the building", () => {
  const plan = city();
  const [b] = plan.buildings;
  const [left, right] = b.rooms.filter(r => r.floorIndex === 0);
  const all = left.width + right.width;
  left.width = all * 0.75;
  right.width = all * 0.25;
  assert.deepEqual(shares(b, 0).map(s => [s.room.id, s.from, s.share]), [[left.id, 0, 0.75], [right.id, 0.75, 0.25]]);
  assert.equal(narrowest(b), 0.25);
  // The inner wall is at three quarters of the width: a thing beside the middle of the building stands free.
  Object.assign(left, { minX: b.minX, maxX: b.minX + left.width, x: b.minX + left.width / 2 });
  Object.assign(right, { minX: left.maxX, maxX: b.maxX, x: left.maxX + right.width / 2 });
  left.data.decor = [thing({ id: "s", x: b.x - left.x, z: 1 })];
  assert.deepEqual(makeWay(b, b.data.floorplan).filter(m => m.it.id === "s"), []);
});

test("the catalogue finds things without Turkish letters and by category", () => {
  const items = [
    { label: "Çalışma Masası", category: "masa", width: 1.2, depth: 0.7, height: 0.75, surface: "floor" },
    { label: "Tablo", description: "Manzara resmi", category: "aydinlatma", width: 1.3, depth: 0.1, height: 0.85, surface: "wall" },
  ];
  const categories = [{ id: "masa", label: "Masalar" }, { id: "aydinlatma", label: "Aydınlatma & Dekor" }];
  assert.deepEqual(filterCatalog(items, { query: "calisma" }).map(i => i.label), ["Çalışma Masası"]);
  assert.deepEqual(filterCatalog(items, { query: "RESMİ manzara" }).map(i => i.label), ["Tablo"]);
  assert.deepEqual(filterCatalog(items, { query: "aydinlatma" }, categories).map(i => i.label), ["Tablo"]);
  assert.equal(filterCatalog(items, { category: "masa", query: "tablo" }, categories).length, 0);
  assert.equal(filterCatalog(items).length, 2);
  assert.equal(sizeText(items[0]), "1,2 × 0,7 m");
  assert.equal(sizeText(items[1]), "1,3 × 0,85 m");
});

test("the assistant stands beside me and takes a free seat close to mine", () => {
  const places = placesNextTo({ x: 0, y: 0, z: 0 }, 0);
  places.forEach(p => near(Math.hypot(p.x, p.z), 1.5));
  assert.ok(places[0].x !== 0 && Math.sign(places[0].x) !== Math.sign(places[1].x), "first one side, then the other");
  assert.ok(places[0].z < 0, "a little ahead (yaw 0 looks to -z)");
  const mine = { id: "a:0", roomId: "r", x: 0, z: 0 };
  const seats = [
    mine, { id: "a:1", roomId: "r", x: 0.7, z: 0, kind: "sofa" }, { id: "b:0", roomId: "r", x: 1.5, z: 0, kind: "armchair" },
    { id: "c:0", roomId: "r", x: 0.2, z: 0.2, kind: "chair", desk: true }, { id: "e:0", roomId: "r", x: 0.1, z: 0, kind: "bed" }, { id: "f:0", roomId: "q", x: 0.1, z: 0, kind: "sofa" },
  ];
  assert.equal(seatNear(seats, mine, () => false).id, "a:1");
  assert.equal(seatNear(seats, mine, id => id === "a:1").id, "b:0");
  assert.equal(seatNear(seats, { ...mine, x: 40 }, () => false), null);
  const chair = (id, deskId, x) => ({ id, roomId: "r", x, z: 0, kind: "chair", desk: true, deskId });
  const cafe = [chair("a:0", "a", 0), chair("a:1", "a", 1.4), chair("b:0", "b", 1)];
  assert.equal(seatNear(cafe, cafe[0], () => false).id, "a:1", "a chair at my table, not the nearer one at the next");
});

test("on a phone the head of whom I talk to stays in the free part of the picture", () => {
  assert.equal(liftFor(0.5), liftFor(0.4));                  // some steps away, with much room above the head
  assert.ok(liftFor(0.4) > 0.15);
  assert.ok(liftFor(0.2) > 0 && 0.2 - liftFor(0.2) > 0.1);   // close to me: not further than the buttons allow
  assert.equal(liftFor(0.05), 0);
});

test("the team is everybody of the AI staff with room and newest report", () => {
  const people = [{ kind: "agent", actor: "kaptan", roomId: "liman" }, { kind: "human", actor: "egemen", roomId: "liman" }];
  const team = teamOf(people, [{ name: "katip", title: "Katip" }], [{ owner: "kaptan", name: "a.txt" }, { owner: "kaptan", name: "b.txt" }]);
  assert.deepEqual(team.map(m => m.name), ["kaptan", "katip"]);
  assert.equal(team[0].roomId, "liman");
  assert.equal(team[0].report.name, "a.txt");
  assert.equal(team[1].report, null);
});

test("an answer is shown without the marks that language models write", () => {
  const plain = (text) => plainPieces(text).join("");
  assert.deepEqual(plainPieces("Üç rapor var: **Kaptan** rıhtımı, **Aşçı** menüyü yazmış."), ["Üç rapor var: ", "Kaptan", " rıhtımı, ", "Aşçı", " menüyü yazmış."]);
  assert.deepEqual(plainPieces("### **Özet**\nHer şey yolunda."), ["", "Özet", "\nHer şey yolunda."]);
  assert.equal(plain("Bugün:\n- *acele* etme\n* `gunluk_rapor_1.txt` dosyasına bak\n  + [sayfa](https://ornek.test/a)\n\n---\n\n1. bitti"),
    "Bugün:\n• acele etme\n• gunluk_rapor_1.txt dosyasına bak\n  • sayfa\n\n1. bitti");
  assert.equal(plain("<think>\nNe desem?\n</think>\n\nMerhaba!"), "Merhaba!");
  assert.equal(plain("2 * 3 = 6 ve 4 * 5 = 20, -3 derece, a_b_c"), "2 * 3 = 6 ve 4 * 5 = 20, -3 derece, a_b_c");
  assert.equal(spoken(plain("## Bugün\n\nÜç rapor var:\n- **Kaptan** yükleri saydı.\n- Aşçı menüyü yazdı")), "Bugün. Üç rapor var: Kaptan yükleri saydı. Aşçı menüyü yazdı");
  assert.equal(spoken("Bir iki üç dört.", 12), "Bir iki üç…");
});

test("a missing answer is explained without the words of the server", () => {
  assert.match(whyNoAnswer("Ollama hatası: <urlopen error [Errno 111] Connection refused>"), /Ollama bu bilgisayarda açık mı/);
  assert.match(whyNoAnswer("Ollama hatası: HTTP Error 404: Not Found"), /model kurulu değil/);
  assert.match(whyNoAnswer("Ollama hatası: timed out"), /çok uzun süre yanıt vermedi/);
  assert.match(whyNoAnswer("OpenAI HTTP 401: {\"error\": {}}"), /API anahtarını kabul etmedi/);
  assert.match(whyNoAnswer("Gemini bağlantı hatası: timed out"), /^Gemini yanıt vermiyor/);
  assert.equal(whyNoAnswer("Gemini için API anahtarı gerekli."), "Gemini için API anahtarı gerekli.");
  assert.equal(whyNoAnswer("'elci' şu anda çok meşgul, birazdan yeniden sorun."), "'elci' şu anda çok meşgul, birazdan yeniden sorun.");
});

test("the float lands in open water, never under the bridge", () => {
  const plan = { river: { z: 10, width: 6.5 }, bridge: { x: 0, z: 10, width: 6.2, length: 9.4 } };
  for (let i = 0; i < 200; i += 1) {
    const bank = { x: (Math.random() - 0.5) * 60, z: 10 + (Math.random() < 0.5 ? -1 : 1) * (4 + Math.random() * 2.4) };
    const p = i % 3 ? bank : { x: (Math.random() - 0.5) * 5.8, z: 10 + (Math.random() - 0.5) * 6 };
    const s = castSpot(plan, p, Math.random() * 7);
    assert.ok(Math.abs(s.z - 10) <= 2.2, "in the water");
    assert.ok(Math.abs(s.x) >= 3.1 + 0.8, "clear of the bridge");
    assert.ok(Math.hypot(s.x - p.x, s.z - p.z) < 12);
  }
  assert.ok(atWater(plan, { x: 3, z: 14 }));
  assert.ok(!atWater(plan, { x: 3, z: 20 }));
});

test("holding the zone on the fish wins, doing nothing loses", () => {
  const play = (pull) => {
    const f = newFight(SPECIES[0]);
    for (let t = 0; t < 60; t += 1 / 60) {
      const over = stepFight(f, 1 / 60, pull(f), dice(0.3, 0.6, 0.5, 0.2));
      assert.ok(f.zone >= 0 && f.zone <= 1);
      if (over) return over;
    }
    return "nothing";
  };
  assert.equal(play(f => f.at > f.zone + 0.12 + f.speed * 0.25), "caught");
  assert.equal(play(() => false), "lost");
  const fresh = newFight(SPECIES[0]);
  for (let t = 0; t < 4; t += 0.1) assert.equal(stepFight(fresh, 0.1, false), null, "nothing is lost before one has understood what to do");
  assert.equal(fresh.done, newFight(SPECIES[0]).done);
  assert.equal(bagSummary([]), "Çantanız boş");
  assert.equal(bagSummary([{ kg: 1.2 }, { kg: 2.4 }]), "2 balık, 3,6 kg");
});

test("text helpers know Turkish letters", () => {
  assert.equal(fold("Çalışma İĞNE"), "calisma igne");
  assert.equal(docName("karar-taslagi.txt"), "Karar taslağı");
});

test("the map shows the wanted floor of every building or its top floor", () => {
  const plan = city();
  const [b] = plan.buildings;
  assert.equal(levelOf(0.16), 0);
  assert.equal(levelOf(0.16 + 3.8), 1);
  assert.equal(floorShown(b, 5), 1);
  assert.equal(roomUnder(plan, 0, 17, -30).id, "r1");
  assert.equal(roomUnder(plan, 0, 23, -30).id, "r2");
  assert.equal(roomUnder(plan, 1, 23, -30).id, "r3");
  assert.equal(roomUnder(plan, 0, 99, -30), null);
  const area = mapArea(plan);
  assert.ok(area.minX < b.minX && area.maxX > b.maxX && area.minZ < b.minZ && area.maxZ > b.maxZ);
  const view = fitView({ minX: 0, maxX: 20, minZ: 0, maxZ: 10 }, 200, 200);
  assert.deepEqual(view, { x: 10, z: 5, scale: 10 });
});

test("arrow keys go to the next room, walls leave their doors open", () => {
  const rooms = [{ id: "a", x: 0, z: 0 }, { id: "b", x: 6, z: 0 }, { id: "c", x: 6, z: 9 }];
  assert.equal(neighbourRoom(rooms, rooms[0], 1, 0).id, "b");
  assert.equal(neighbourRoom(rooms, rooms[1], 0, 1).id, "c");
  assert.equal(neighbourRoom(rooms, rooms[0], -1, 0), null);
  const wall = { from: 0, to: 10, openings: [{ type: "door", at: 3, width: 1 }, { type: "window", at: 7, width: 2 }] };
  assert.deepEqual(wallPieces(wall), [[0, 2.5], [3.5, 10]]);
  assert.deepEqual(wallPieces(wall, false), [[0, 2.5], [3.5, 6], [8, 10]]);
});

test("places are listed by building, with the people in them", () => {
  const plan = city();
  const all = listPlaces(plan, [{ roomId: "r3" }, { roomId: "r3" }, { roomId: null }]);
  assert.deepEqual(all[0].rooms.map(r => [r.id, r.people, r.floor]), [["r1", 0, "Kat 1"], ["r2", 0, "Kat 1"], ["r3", 2, "Kat 2"]]);
  const [stop, river] = outdoorPlaces(plan);
  assert.ok(stop.z < plan.busStop.z - 1 && stop.z > plan.busStop.z - 1.45, "on the open side of the shelter, close enough for the E key");
  assert.equal(stop.yaw, Math.PI);
  assert.ok(atWater(plan, river), "one can fish where the place 'river' leads");
});

test("lines tell where they go and whether the other city answers", () => {
  const route = { id: 1, name: "Hat 1", to_arazi: "ova-kent", to_ulke: "ova", vehicle: "gemi", vehicle_info: { duration_ms: 3000 } };
  assert.deepEqual(routeView(route), { id: 1, line: "Hat 1", ship: true, ms: 3000, city: "Ova kent", country: "Ova", places: [], online: null });
  assert.equal(routeView({ ...route, probe: { online: true, places: [{ name: "liman" }] } }).places[0], "Liman");
  // Another city may answer anything. That must not cost the other lines their place on the board.
  for (const odd of [null, {}, 5, "liman", [null], [{}], [{ name: 5 }], [[]]]) {
    const { city, country, places, online } = routeView({ ...route, probe: { online: true, places: odd, identity: { lands: odd, countries: odd } } });
    assert.deepEqual([city, country, places, online], ["Ova kent", "Ova", [], true], JSON.stringify(odd));
  }
  assert.match(travelError({ data: { travel_status: "offline" } }), /ulaşılamıyor/);
  assert.match(travelError({ data: { travel_status: "denied", error: "dolu" } }), /dolu/);
  assert.equal(travelError({ message: "x" }), "x");
});

test("a document keeps the ending of its file when people call it something else", () => {
  assert.equal(storedName("davet.paper", " Yaz daveti "), "Yaz daveti.paper");
  assert.equal(storedName("davet.paper", "davet-2.paper"), "davet-2.paper");
  assert.equal(storedName("plan v1.2", "Plan v1.3"), "Plan v1.3", "that is no ending");
  assert.equal(storedName("2026-faturalar", "2026 faturaları"), "2026 faturaları");
});

test("documents are listed behind folders and named for people", () => {
  const node = (id, name, node_type, kind) => entryOf({ id, name, node_type, parent_id: "p", metadata: kind ? { doc_kind: kind } : null });
  const list = inOrder([node("1", "b10", "evrak"), node("2", "b9", "evrak"), node("3", "z", "klasor")]);
  assert.deepEqual(list.map(e => e.id), ["3", "2", "1"]);
  assert.deepEqual(describeEntry(node("1", "x", "evrak", "petition")), { icon: "file", text: "Dilekçe" });
  assert.deepEqual(describeEntry(node("1", "x", "evrak")), { icon: "file", text: "Metin" });
  assert.equal(describeEntry(node("1", "x", "klasor")).icon, "folder");
  assert.equal(plainMeta("👤 Ayşe 2 · 📅 2026-12-24"), "Ayşe 2 · 24 Ara");
  assert.equal(freeName("masa-notu.txt", ["karar.txt"]), "masa-notu.txt");
  assert.equal(freeName("masa-notu.txt", ["masa-notu.txt", "masa-notu-2.txt"]), "masa-notu-3.txt", "a note without a name never replaces an older one");
});
