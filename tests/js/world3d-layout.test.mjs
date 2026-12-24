import assert from "node:assert/strict";
import test from "node:test";
import {
  FLOOR_H, INNER_T, PLINTH, STEP, bridgeHeight, floorAt, freeSpots, itemBox, planColliders, planWorld, roomAt,
} from "../../distra/web/js/world3d/layout.js";
import { createNav, createSolids } from "../../distra/web/js/world3d/physics.js";
import { arrivalSpot } from "../../distra/web/js/world3d/player.js";

const room = (id, name, extra = {}) => ({ id, name, masas: [], dolaps: [], decor: [], ...extra });
const building = (id, floors, extra = {}) => ({
  id, name: id, node_type: "bina", land_index: 0, floors: floors.map((rooms, i) => ({ id: `${id}-k${i}`, name: `k${i}`, rooms })), ...extra,
});

/** Walks in small steps like the player does and returns the final position. */
function walk(plan, from, to, steps = 400) {
  const boxes = planColliders(plan);
  const r = 0.3;
  let { x, y, z } = from;
  for (let i = 0; i < steps; i += 1) {
    const dx = to.x - x;
    const dz = to.z - z;
    const d = Math.hypot(dx, dz);
    if (d < 0.05) break;
    const nx = x + (dx / d) * Math.min(0.05, d);
    const nz = z + (dz / d) * Math.min(0.05, d);
    if (boxes.some(b => nx > b.minX - r && nx < b.maxX + r && nz > b.minZ - r && nz < b.maxZ + r && y + 1.7 > b.yMin && y + STEP < b.yMax)) break;
    [x, z] = [nx, nz];
    y = floorAt(plan, x, y, z);
  }
  return { x, y, z };
}

test("buildings on one street do not overlap, whatever their size", () => {
  const five = Array.from({ length: 5 }, (_, i) => room(`r${i}`, `oda${i}`));
  const plan = planWorld([building("a", [five, five]), building("b", [five]), building("c", [[room("x", "x")]]), building("d", [five])]);
  const spans = plan.buildings.map(b => [b.minX, (b.stairs || b).maxX]).sort((p, q) => p[0] - q[0]);
  for (let i = 1; i < spans.length; i += 1) assert.ok(spans[i][0] - spans[i - 1][1] > 3, JSON.stringify(spans));
  assert.ok(plan.buildings.every(b => b.minX > 2.9 || (b.stairs || b).maxX < -2.9), "the main road stays free");
});

test("the site sent by the server wins", () => {
  const plan = planWorld([building("a", [[room("r", "oda")]], { site: { x: 40, z: -7 } })], { river_z: -30, front_z: 6 });
  assert.equal(plan.rooms.r.x, 40);
  assert.equal(plan.river.z, -30);
});

test("one can walk from the street through the door into every room of the ground floor", () => {
  for (const count of [1, 2, 3, 4]) {
    const rooms = Array.from({ length: count }, (_, i) => room(`r${i}`, `oda${i}`));
    const plan = planWorld([building("a", [rooms])]);
    const b = plan.buildings[0];
    let at = walk(plan, { x: b.door.x + 0.4, y: 0, z: b.maxZ + 3 }, { x: b.door.x + 0.4, z: b.maxZ - 1.3 });
    assert.ok(Math.abs(at.z - (b.maxZ - 1.3)) < 0.1, `entrance with ${count} rooms`);
    assert.ok(Math.abs(at.y - PLINTH) < 1e-6);
    for (const target of [...b.rooms, ...[...b.rooms].reverse()]) {
      at = walk(plan, at, { x: target.x, z: b.maxZ - 1.3 });
      assert.equal(roomAt(plan, at.x, at.y, at.z).id, target.id, `${target.id} of ${count}`);
    }
  }
});

test("the entrance hall gets the street door", () => {
  const plan = planWorld([building("kafe", [[room("g", "giris"), room("p", "personel"), room("s", "salon")]])]);
  assert.equal(plan.buildings[0].door.x, plan.rooms.g.x);
});

const FRONT = { min_x: -9, max_x: 9, min_z: -4.4, max_z: 4.4, width: 18, depth: 8.8 };
const wide = (id, name, minX, width, extra = {}) => room(id, name, { bounds: { width, center_x: minX + width / 2, center_z: 0 }, ...extra });

test("doors are where the city says", () => {
  const door = (extra) => planWorld([building("ev", [[wide("a", "ofis", -9, 12), wide("g", "giris", 3, 6, extra)]], { ...extra, floorplan: FRONT, site: { x: 40, z: 0 } })]).buildings[0];
  assert.equal(door({ street_door: { room: "a", at: 0.5, x: -3 } }).door.x, 37);
  assert.equal(door({}).door.x, 46, "an old city does not say it: by the name of the room");
  const between = (extra) => door(extra).walls.find(w => w.kind === "inner").openings.map(o => [o.type, +o.at.toFixed(2)]);
  assert.deepEqual(between({ door: 2.9, street_door: { x: -3 } }), [["door", 1.5]]);
  assert.deepEqual(between({ street_door: { x: -3 } }), [["door", 3.1]], "as near to the street as furniture allows");
  assert.deepEqual(between({ door: 2.9, street_door: { x: 3 } }), [["arch", 2.8]], "behind the street door both rooms are one hall");
});

/** What the city tells of the same houses: to those who may go in everywhere, and to a guest for whom some of it is closed. */
function twoViews() {
  const site = (x) => ({ site: { x, z: 0 }, floorplan: FRONT });
  const tall = { id: "d", model_id: "dolap", x: 0, y: 0, z: -4, rot_y: 0, width: 1.6, depth: 0.5, height: 2, surface: "floor" };
  const cafe = (floors) => building("kafe", floors, { ...site(-16), name: "kafe", venue: "cafe", look: 7, street_door: { x: -4.5 } });
  const hall = [wide("giris", "giris", -9, 9), wide("salon", "salon", 0, 5, { door: 1.3 })];
  const office = wide("ofis", "ofis", 5, 4, { door: 1.7, dolaps: [tall] });
  const upstairs = [wide("depo", "depo", -9, 9), wide("kasa", "kasa", 0, 9, { door: 1.3 })];
  const villa = { ...site(40), land_index: 0, look: 11, venue: null, street_door: { x: 4.5 } };
  const library = building("kitap", [[wide("oku", "oku", -9, 9), wide("arsiv", "arsiv", 0, 9, { door: 1.3 })]], { ...site(-60), venue: "library", look: 5, street_door: { x: 0 } });
  const host = planWorld([
    cafe([[...hall, office], upstairs]),
    building("villa", [[wide("v1", "hol", -9, 9), wide("v2", "oda", 0, 9, { door: 1.3 })], [wide("v3", "oda3", -9, 18)]], villa),
    library,
  ], { river_z: -30, front_z: 5 });
  const guest = planWorld([
    cafe([hall, []]),
    { ...library, floors: [{ ...library.floors[0], rooms: [library.floors[0].rooms[0]] }] },
  ].map((b, i) => ({ ...b, floors: b.floors.map((f, k) => ({ ...f, closed: [[[[5, 9, 1.7]], [[-9, 0], [0, 9]]], [[[0, 9, 1.3]]]][i][k] })) })), {
    river_z: -30, front_z: 5, closed: [{ index: 1, node_type: "bina", ...villa, floors: [{ closed: [[-9, 0], [0, 9]] }, { closed: [[-9, 9]] }] }],
  });
  return { host, guest };
}

test("what is closed to me takes its place: a guest sees every house, door and window where the host sees them", () => {
  const { host, guest } = twoViews();
  assert.deepEqual(guest.houses.map(h => h.closed), [false, true, false]);
  assert.deepEqual(guest.buildings.map(h => h.id), ["kafe", "kitap"]);
  assert.deepEqual(Object.keys(guest.rooms), ["giris", "salon", "oku"]);
  assert.deepEqual([guest.bounds, guest.road], [host.bounds, host.road]);
  const outside = (h) => [h.style, h.data.look, h.minX, h.maxX, h.minZ, h.maxZ, h.height, h.door, h.step, h.stairs, h.walls.filter(w => w.kind !== "inner")
    .map(w => [w.floorIndex, w.kind, w.axis, w.at, w.from, w.to, [...w.openings, ...w.blinds].map(o => [o.type, o.at, o.width]).sort((p, q) => p[1] - q[1])])];
  host.houses.forEach((h, i) => assert.deepEqual(outside(guest.houses[i]), outside(h), h.id));
  const inside = (h) => h.walls.filter(w => w.kind === "inner" && w.floorIndex === 0).map(w => [w.at, ...w.openings.map(o => [o.type, o.at, o.width])]);
  assert.deepEqual(inside(guest.houses[0]), inside(host.houses[0]), "also the door to the closed office");
  assert.doesNotMatch(JSON.stringify(guest.houses[1]), /villa|hol|v1/, "nothing tells whose house it is");
});

test("doors into what is closed are locked, and its windows show nothing", () => {
  const [cafe, villa, library] = twoViews().guest.houses;
  const doors = (h) => h.walls.flatMap(w => w.openings.filter(o => o.type !== "window").map(o => `${o.street ? "street" : w.kind} ${w.floorIndex}${o.locked ? " locked" : ""}`));
  assert.deepEqual(doors(cafe), ["street 0", "outer 0 locked", "inner 0", "inner 0 locked", "outer 1 locked"], "the stairs begin in the closed office");
  assert.deepEqual(doors(villa), ["street 0 locked", "outer 0 locked", "outer 1 locked"]);
  assert.deepEqual(doors(library), ["street 0", "inner 0 locked"], "one leaf lets me in; others see a wide passage behind it, I see a locked door there");
  const windows = (h, kind) => h.walls.flatMap(w => (w[kind] || []).filter(o => o.type === "window" && w.axis === "x").map(o => [o.at, w.floorIndex]));
  assert.ok(windows(cafe, "openings").every(([x, floor]) => floor === 0 && x < -11), "of the rooms that are open");
  assert.ok(windows(cafe, "blinds").length > 6, "shutters before the closed ones");
  assert.equal(windows(villa, "blinds").length, 0);
});

test("nobody walks through a wall that others see, nor into a house that is closed", () => {
  const { guest } = twoViews();
  const [cafe, villa, library] = guest.houses;
  const y = PLINTH;
  assert.ok(walk(guest, { x: villa.door.x, y: 0, z: villa.maxZ + 3 }, { x: villa.door.x, z: 0 }).z > villa.maxZ, "shut");
  assert.equal(roomAt(guest, villa.x, y, 0), null);
  const inCafe = walk(guest, { x: cafe.door.x, y: 0, z: cafe.maxZ + 3 }, { x: cafe.door.x, z: 3.1 });
  assert.equal(roomAt(guest, inCafe.x, inCafe.y, inCafe.z).id, "giris");
  assert.ok(walk(guest, { x: guest.rooms.salon.x, y, z: 2.7 }, { x: cafe.maxX - 1, z: 2.7 }).x < guest.rooms.salon.maxX, "locked for the guest");
  const leaf = { x: library.door.x - 0.5, y: 0, z: library.maxZ + 3 };
  assert.equal(roomAt(guest, ...Object.values(walk(guest, leaf, { x: leaf.x, z: 0 }))).id, "oku");
  assert.ok(walk(guest, { x: leaf.x, y, z: 0 }, { x: library.maxX - 1, z: 0 }).x < library.x);
});

test("whoever comes in from the street gets into no closed room, wherever its wall meets the street door", () => {
  let shut = 0;
  for (const side of [0, 1]) {
    for (let wall = -1.5; wall < 1.55; wall += 0.1) {
      const rooms = [wide("a", "a", -9, 9 + wall), wide("b", "b", wall, 9 - wall, { door: 1.3 })];
      const house = building("ev", [rooms], { site: { x: 0, z: 0 }, floorplan: FRONT, street_door: { x: 0 } });
      const { center_x: x, width } = rooms[1 - side].bounds;
      const host = planWorld([house]);
      const guest = planWorld([{ ...house, floors: [{ id: "k", name: "k", rooms: [rooms[side]], closed: [[x - width / 2, x + width / 2, 1.3]] }] }]);
      const door = guest.buildings[0].walls.flatMap(w => w.openings).find(o => o.street);
      const free = Math.min(0.95, 0.95 + (side ? -1 : 1) * wall - INNER_T / 2);    // of the door before the open room, one leaf at most
      const told = `room ${side} is open, the wall stands at ${wall.toFixed(1)}`;
      if (Math.abs(free - 0.7) > 0.01) assert.equal(door.locked, free < 0.7, told);
      shut += door.locked;
      let came = 0;
      for (let from = -1.2; from < 1.25; from += 0.1) {
        const at = walk(guest, { x: from, y: 0, z: 7 }, { x: from, z: 0 });
        const there = roomAt(host, at.x, at.y, at.z);
        assert.ok(!there || there.id === rooms[side].id, `${told}: at ${from.toFixed(1)} one gets into the closed one`);
        came += !!there;
        if (there) assert.deepEqual(walk(host, { x: from, y: 0, z: 7 }, { x: from, z: 0 }), at, `${told}: the host sees it, too`);
      }
      assert.equal(came > 0, !door.locked, told);
      if (door.locked) continue;
      const solids = createSolids();
      solids.setGroup("walls", planColliders(guest));
      const goal = { x: rooms[side].bounds.center_x, y: PLINTH, z: 0 };
      assert.ok(createNav(guest, solids).path({ x: 0, y: 0, z: 9 }, goal), `${told}: one finds the way`);
      const spot = arrivalSpot(guest, guest.rooms[rooms[side].id]);
      assert.equal(roomAt(host, spot.x, spot.y, spot.z).id, rooms[side].id, told);
      assert.ok(Math.hypot(spot.x - (door.way[0] + door.way[1]) / 2, spot.z - FRONT.max_z) < 4.5, `${told}: one appears behind what opens`);
    }
  }
  assert.ok(shut > 10 && shut < 40, `${shut} doors are locked`);
});

test("stairs lead to the upper floor and back", () => {
  const plan = planWorld([building("a", [[room("r0", "oda")], [room("u0", "ust")], [room("t0", "cati")]])]);
  const b = plan.buildings[0];
  const s = b.stairs;
  const left = s.minX + s.flight / 2;
  const right = s.maxX - s.flight / 2;
  let at = { x: b.maxX - 1, y: PLINTH, z: s.doorZ };
  for (let level = 0; level < 2; level += 1) {
    for (const p of [[left, s.doorZ], [left, s.minZ + 0.6], [right, s.minZ + 0.6], [right, s.doorZ], [b.maxX - 1, s.doorZ]]) {
      at = walk(plan, at, { x: p[0], z: p[1] });
      assert.ok(Math.hypot(at.x - p[0], at.z - p[1]) < 0.1, `level ${level} stuck at ${JSON.stringify(at)} on the way to ${p}`);
    }
    assert.ok(Math.abs(at.y - (PLINTH + (level + 1) * FLOOR_H)) < 1e-6, `level ${level}: ${at.y}`);
  }
  assert.equal(roomAt(plan, at.x, at.y, at.z).id, "t0");
  // No way to fall into the open flight on the top floor.
  const stop = walk(plan, { x: left, y: at.y, z: s.doorZ }, { x: left, z: s.minZ + 0.6 });
  assert.ok(stop.z > s.entryZ, "railing");
  for (const p of [[right, s.doorZ], [right, s.minZ + 0.6], [left, s.minZ + 0.6], [left, s.doorZ]]) at = walk(plan, at, { x: p[0], z: p[1] });
  assert.ok(Math.abs(at.y - (PLINTH + FLOOR_H)) < 1e-6);
});

test("doorways avoid furniture and windows avoid pictures and cupboards", () => {
  const cupboard = { id: "d", x: 2.0, z: 3.1, width: 0.6, depth: 1.3, height: 2, rot_y: 0, surface: "floor" };
  const picture = { id: "t", x: 0, z: -4.3, y: 1.9, width: 1.3, depth: 0.1, height: 0.85, rot_y: 0, surface: "wall" };
  const free = planWorld([building("a", [[room("r0", "a"), room("r1", "b"), room("r2", "c"), room("r3", "d")]])]).buildings[0];
  const plan = planWorld([building("a", [[room("r0", "a", { decor: [cupboard, picture] }), room("r1", "b"), room("r2", "c"), room("r3", "d")]])]);
  const b = plan.buildings[0];
  const door = (bb) => bb.walls.find(w => w.kind === "inner" && w.rooms[0] === "r0").openings[0].at;
  assert.ok(door(b) < door(free) - 0.3);
  const windowsBehind = b.walls.find(w => w.axis === "x" && w.outward < 0).openings;
  assert.ok(windowsBehind.length > 0);
  assert.ok(!windowsBehind.some(o => Math.abs(o.at - plan.rooms.r0.x) < 1.2));
});

test("a building looks like what it is", () => {
  const style = (name, names, extra) => planWorld([building(name, [names.map((n, i) => room(`${name}${i}`, n))], extra)]).buildings[0].style;
  assert.equal(style("sehir-kutuphanesi", ["okuma-salonu", "ozel-arsiv"]), "kutuphane");
  assert.equal(style("sehir", ["okuma-salonu", "ozel-arsiv"]), "kutuphane");
  assert.equal(style("sahil", ["giris", "salon", "personel-ofisi"]), "kafe");
  assert.equal(style("ev", ["salon", "mutfak"]), "bina");
  assert.equal(style("konak", ["salon"], { node_type: "saray" }), "saray");
  assert.equal(style("durak", ["giris"], { venue: "cafe" }), "kafe");
  assert.equal(style("kafe", ["giris"], { venue: "library" }), "kutuphane");
  assert.equal(style("ofis", ["giris", "salon", "okuma-salonu"], { venue: null }), "bina", "its rooms may have any name");
  assert.equal(style("kahve evi", ["giris"], { venue: null }), "kafe");
  assert.equal(style("ev", ["giris"], { venue: null, style: "kafe" }), "kafe", "the city says it");
});

test("windows keep an even rhythm beside the door, and nothing stands in the doorway", () => {
  for (const names of [["a"], ["a", "b"], ["a", "b", "c"], ["a", "b", "c", "d"]]) {
    const plan = planWorld([building("ev", [names.map(n => room(n, n))])]);
    const b = plan.buildings[0];
    const front = b.walls.find(w => w.axis === "x" && w.outward > 0).openings.sort((p, q) => p.at - q.at);
    for (let i = 1; i < front.length; i += 1) {
      const gap = front[i].at - front[i].width / 2 - front[i - 1].at - front[i - 1].width / 2;
      assert.ok(gap > 0.5 && gap < 3, `${names.length} rooms, gap ${gap}`);
    }
    front.forEach((o, i) => assert.ok(Math.abs(o.at + front[front.length - 1 - i].at - 2 * b.x) < 1e-6, "symmetric front"));
    const inDoor = planColliders(plan).filter(c => c.minX < b.door.x + 0.5 && c.maxX > b.door.x - 0.5 && c.minZ < b.door.z + 0.6 && c.maxZ > b.door.z - 1.5);
    assert.deepEqual(inDoor, [], `${names.length} rooms`);
  }
});

test("a house that has only been begun is shut: one walks around it and is told why", () => {
  const plan = planWorld([building("katsiz", [], 0), building("bos-kat", [[]], 1), building("ustu-bos", [[room("a", "a")], []], 2)]);
  for (const b of plan.buildings) {
    const [street] = b.walls.flatMap(w => w.openings).filter(o => o.street);
    const inside = b.id === "ustu-bos";
    assert.deepEqual([street.locked, !!street.empty], [!inside, !inside], b.id);
    const enters = (x) => walk(plan, { x, y: 0, z: b.maxZ + 2 }, { x, z: b.z }).z < b.maxZ;
    assert.deepEqual([enters(b.door.x), enters(b.minX + 1)], [inside, false], `${b.id}: through the street door and through the wall`);
    assert.equal(roomAt(plan, b.x, PLINTH, b.z)?.id ?? null, inside ? "a" : null);
    assert.ok(Number.isFinite(floorAt(plan, b.x, PLINTH, b.z)));
  }
  const upstairs = plan.buildings[2].walls.filter(w => w.floorIndex === 1).flatMap(w => w.openings).find(o => o.type === "door");
  assert.deepEqual([upstairs.locked, upstairs.empty], [true, true], "the stairs lead to a shut door");
  const guest = planWorld([], { river_z: -30, front_z: 4, closed: [{ node_type: "bina", index: 0, site: { x: 0, z: 0 }, floorplan: plan.buildings[0].data.floorplan, street_door: { x: 0 }, floors: [] }] });
  const [door] = guest.houses[0].walls.flatMap(w => w.openings).filter(o => o.street);
  assert.deepEqual([door.locked, door.empty], [true, false], "whether there is anything inside is not for guests");
});

test("one steps up at the street door", () => {
  const plan = planWorld([building("ev", [[room("a", "a")]])]);
  const { step, door } = plan.buildings[0];
  assert.equal(floorAt(plan, door.x, 0, step.maxZ + 0.1), 0);
  assert.equal(floorAt(plan, door.x, 0, step.maxZ - 0.1), PLINTH / 2);
  assert.equal(floorAt(plan, door.x, PLINTH / 2, step.minZ - 0.1), PLINTH);
});

test("bridge, free spots and item boxes", () => {
  const plan = planWorld([]);
  assert.ok(Math.abs(floorAt(plan, 0, 0, plan.river.z) - bridgeHeight(plan.bridge, plan.river.z)) < 1e-9);
  assert.equal(floorAt(plan, 20, 0, 0, () => 0.7), 0.7);
  const box = itemBox({ x: 1, z: 0, width: 2, depth: 1, rot_y: 90 });
  assert.ok(Math.abs(box.maxX - 1.5) < 1e-9 && Math.abs(box.maxZ - 1) < 1e-9);
  const desk = { x: 0, z: -1.4, width: 1.8, depth: 1, rot_y: 0, surface: "floor" };
  const r = { width: 4.8, depth: 8.8, data: room("r", "r", { masas: [desk] }) };
  const spots = freeSpots(r);
  assert.ok(spots.length > 40);
  assert.ok(!spots.some(p => Math.abs(p.x) < 1 && Math.abs(p.z + 1.4) < 0.8));
});
