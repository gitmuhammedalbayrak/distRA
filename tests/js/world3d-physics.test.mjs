import assert from "node:assert/strict";
import test from "node:test";
import { FLOOR_H, PLINTH, floorAt, planColliders, planWorld, roomAt } from "../../distra/web/js/world3d/layout.js";
import { createSite, siteColliders } from "../../distra/web/js/world3d/nature/site.js";
import { BODY_R, createNav, createSolids, pathLength } from "../../distra/web/js/world3d/physics.js";

const desk = { id: "m", x: 0, y: 0, z: 0, rot_y: 0, width: 2.4, depth: 1, height: 0.75, surface: "floor" };
const room = (id, name, extra = {}) => ({ id, name, masas: [], dolaps: [], decor: [], ...extra });
function city() {
  const floors = [
    [room("giris", "giris", { masas: [desk] }), room("ofis", "ofis"), room("depo", "depo")],
    [room("ust1", "ust1"), room("ust2", "ust2")],
  ].map((rooms, i) => ({ id: `k${i}`, name: `k${i}`, rooms }));
  const plan = planWorld([
    { id: "a", name: "a", node_type: "saray", land_index: 0, floors },
    { id: "b", name: "b", node_type: "bina", land_index: 1, floors: [{ id: "bk", name: "bk", rooms: [room("cafe", "cafe")] }] },
  ]);
  const solids = createSolids();
  solids.setGroup("plan", planColliders(plan));
  const r = plan.rooms.giris;
  solids.setGroup("items", [{ minX: r.x - 1.2, maxX: r.x + 1.2, minZ: r.z - 0.5, maxZ: r.z + 0.5, yMin: r.y, yMax: r.y + 0.75 }]);
  return { plan, solids, nav: createNav(plan, solids) };
}

/** Walks along a path in small steps like the player; returns the end position. */
function follow({ plan, solids }, from, way) {
  const p = { ...from };
  for (const w of way) {
    for (let i = 0; i < 4000 && Math.hypot(w.x - p.x, w.z - p.z) > 0.06; i += 1) {
      const d = Math.hypot(w.x - p.x, w.z - p.z);
      solids.slide(p, ((w.x - p.x) / d) * Math.min(0.05, d), ((w.z - p.z) / d) * Math.min(0.05, d));
      p.y = floorAt(plan, p.x, p.y, p.z);
    }
  }
  return p;
}

test("a body slides along a wall and never enters it", () => {
  const solids = createSolids();
  solids.setGroup("wall", [{ minX: -5, maxX: 5, minZ: 0, maxZ: 0.3, yMin: 0, yMax: 3 }]);
  const p = { x: 0, y: 0, z: 2 };
  for (let i = 0; i < 100; i += 1) solids.slide(p, 0.03, -0.05);
  assert.ok(Math.abs(p.z - (0.3 + BODY_R)) < 1e-3, `${p.z}`);
  assert.ok(p.x > 2.9, "keeps moving sideways");
  solids.slide(p, 0, -30);  // even one huge step does not tunnel
  assert.ok(p.z >= 0.3 + BODY_R - 1e-3);
  assert.equal(solids.blocked(0, 0.1, 3.2), false, "above the wall");
});

test("somebody inside a box (furniture was moved onto them) gets out by the shortest way", () => {
  const solids = createSolids();
  solids.setGroup("items", [{ minX: 0, maxX: 2, minZ: 0, maxZ: 1, yMin: 0, yMax: 1 }]);
  const p = solids.slide({ x: 0.2, y: 0, z: 0.5 }, 0, 0);
  assert.ok(p.x <= -BODY_R + 1e-3 && Math.abs(p.z - 0.5) < 1e-6, JSON.stringify(p));
});

test("furniture that is put onto somebody pushes them to a free place, never through a wall", () => {
  const box = (minX, maxX, minZ, maxZ, yMax = 0.8) => ({ minX, maxX, minZ, maxZ, yMin: 0, yMax });
  const inside = (p) => p.x > 0 && p.z > 0;                                    // the room; its walls are 24 cm thick
  const walls = [box(-0.24, 0, -0.24, 9, 3), box(-0.24, 9, -0.24, 0, 3)];
  const push = (p, ...items) => {
    const solids = createSolids();
    solids.setGroup("plan", walls);
    solids.setGroup("items", items);
    for (let i = 0; i < 3; i += 1) solids.slide(p, 0, 0);
    return { ...p, free: !solids.blocked(p.x, p.z, p.y, BODY_R - 0.01) };
  };
  const cupboard = push({ x: 2, y: 0, z: 0.35 }, box(1, 3, 0.02, 0.8, 2));     // the wall is nearer than the open side
  assert.ok(cupboard.free && cupboard.z > 1, JSON.stringify(cupboard));
  const corner = push({ x: 0.3, y: 0, z: 0.3 }, box(0.02, 0.8, 0.02, 0.8), box(0.85, 1.6, 0.02, 0.8), box(0.02, 0.8, 0.85, 1.6));
  assert.ok(corner.free && inside(corner), `none of the four sides is free: ${JSON.stringify(corner)}`);
  for (let i = 0; i < 40; i += 1) {
    const p = push({ x: 0.27 + (i % 8) * 0.3, y: 0, z: 0.27 + Math.floor(i / 8) * 0.2 }, box(0.1, 2.6, 0.1, 1.2, 2));
    assert.ok(p.free && inside(p), JSON.stringify(p));
  }
});

test("whoever is squeezed between furniture and a wall can walk along the gap and out of it, but not through the wall", () => {
  const solids = createSolids();
  solids.setGroup("plan", [{ minX: -0.24, maxX: 0, minZ: -5, maxZ: 5, yMin: 0, yMax: 3 }]);
  solids.setGroup("items", [{ minX: 0.3, maxX: 1.3, minZ: -1, maxZ: 1, yMin: 0, yMax: 0.8 }]);
  const p = { x: 0.15, y: 0, z: 0 };
  for (let i = 0; i < 60; i += 1) {
    solids.slide(p, i % 2 ? -0.05 : 0, 0.04);
    assert.ok(p.x > -1e-6 && p.x < 1.3, JSON.stringify(p));
  }
  assert.ok(p.z > 1.26 && !solids.blocked(p.x, p.z, 0, BODY_R - 0.01), JSON.stringify(p));
});

test("the camera ray stops in front of a wall", () => {
  const solids = createSolids();
  solids.setGroup("wall", [{ minX: 3, maxX: 3.2, minZ: -9, maxZ: 9, yMin: 0, yMax: 3 }]);
  assert.ok(Math.abs(solids.ray({ x: 0, y: 1.5, z: 0 }, { x: 1, y: 0, z: 0 }, 8, 0.1) - 2.9) < 1e-6);
  assert.equal(solids.ray({ x: 0, y: 1.5, z: 0 }, { x: -1, y: 0, z: 0 }, 8), 8);
  assert.equal(solids.ray({ x: 0, y: 4, z: 0 }, { x: 1, y: 0, z: 0 }, 8), 8);
});

test("a path leads around the desk", () => {
  const c = city();
  const r = c.plan.rooms.giris;
  const from = { x: r.x, y: r.y, z: r.z + 1.5 };
  const to = { x: r.x, y: r.y, z: r.z - 1.5 };
  const way = c.nav.path(from, to);
  assert.ok(way.length >= 2 && way.length <= 5, `${way.length} corners`);
  assert.ok(pathLength(from, way) < 5.2, `${pathLength(from, way)} m`);
  const end = follow(c, from, way);
  assert.ok(Math.hypot(end.x - to.x, end.z - to.z) < 0.1);
});

test("a path goes from the street up the stairs into a room of the first floor and back", () => {
  const c = city();
  const s = c.plan.spawn;
  const up = c.plan.rooms.ust1;
  const before = process.cpuUsage();                     // time of the processor: a busy computer must not fail the test
  const way = c.nav.path(s, up);
  const took = process.cpuUsage(before).user / 1000;
  assert.ok(way, "there is a way");
  const end = follow(c, s, way);
  assert.ok(Math.abs(end.y - (PLINTH + FLOOR_H)) < 0.01, `ends at height ${end.y}`);
  assert.equal(roomAt(c.plan, end.x, end.y, end.z).id, "ust1");
  const back = c.nav.path(end, s);
  const out = follow(c, end, back);
  assert.ok(Math.hypot(out.x - s.x, out.z - s.z) < 0.1 && out.y === 0);
  assert.ok(took < 400, `${took} ms`);
});

test("a path crosses the bridge to the other land", () => {
  const c = city();
  const cafe = c.plan.rooms.cafe;
  const end = follow(c, c.plan.spawn, c.nav.path(c.plan.spawn, cafe));
  assert.equal(roomAt(c.plan, end.x, end.y, end.z)?.id, "cafe");
});

test("a goal inside furniture leads next to it, an unreachable one gives no path", () => {
  const c = city();
  const r = c.plan.rooms.giris;
  const way = c.nav.path({ x: r.x, y: r.y, z: r.z + 2 }, { x: r.x, y: r.y, z: r.z });
  assert.ok(way && Math.abs(way.at(-1).z - r.z) > 0.5);
  c.solids.setGroup("box", [-1, 1].flatMap(k => [
    { minX: 37 + k * 2 - 0.1, maxX: 37 + k * 2 + 0.1, minZ: 28, maxZ: 32.2, yMin: 0, yMax: 3 },
    { minX: 34.9, maxX: 39.1, minZ: 30 + k * 2 - 0.1, maxZ: 30 + k * 2 + 0.1, yMin: 0, yMax: 3 }]));
  assert.equal(c.nav.path({ x: 30, y: 0, z: 30 }, { x: 37, y: 0, z: 30 }, { limit: 4000 }), null);
});

test("somebody in the middle of a jump finds a way like one who stands below", () => {
  const { plan, nav } = city();
  const { giris, ofis } = plan.rooms;
  const [at, goal] = [{ x: giris.x, y: giris.y, z: giris.z + 1.5 }, { x: ofis.x, y: ofis.y, z: ofis.z }];
  for (const high of [0.3, 0.64]) {
    const jumping = { ...at, y: at.y + high };
    assert.deepEqual(nav.standing(jumping), at);
    assert.deepEqual(nav.path(jumping, goal), nav.path(at, goal));
    const overDesk = { x: giris.x, y: giris.y, z: giris.z + 0.6 };
    assert.deepEqual(nav.standing({ ...overDesk, y: giris.y + high }), nav.standing(overDesk));
  }
});

test("a free place next to somebody is in the same room", () => {
  const c = city();
  const { ofis } = c.plan.rooms;
  const door = c.plan.buildings[0].walls.find(w => w.kind === "inner" && w.floorIndex === 0 && w.rooms.includes("giris")).openings[0];
  // A wardrobe along the wall to the next room has just been put onto me; behind the wall there is a lot of space.
  const front = door.at - door.width / 2;
  c.solids.setGroup("items", [{ minX: ofis.minX, maxX: ofis.minX + 1.6, minZ: ofis.minZ, maxZ: front, yMin: ofis.y, yMax: ofis.y + 2 }]);
  let places = 0;
  for (let z = ofis.minZ + 0.4; z < front - 1.7; z += 0.3, places += 1) {
    const at = c.nav.standing({ x: ofis.minX + 0.35, y: ofis.y, z }, 3);
    assert.equal(roomAt(c.plan, at.x, at.y, at.z).id, "ofis", `at z ${z}`);
  }
  assert.ok(places > 5, `${places} places`);
});

test("the gap of 70 cm that furniture may leave at a door is found wherever the goal is", () => {
  const c = city();
  const r = c.plan.rooms.ust1;
  // A row of cabinets across the room, up to 70 cm from the wall on the right.
  const right = r.x + r.width / 2 - 0.1;
  c.solids.setGroup("items", [{ minX: r.x - r.width, maxX: right - 0.7, minZ: r.z - 0.3, maxZ: r.z + 0.3, yMin: r.y, yMax: r.y + 2 },
    { minX: right, maxX: right + 0.4, minZ: r.z - 0.3, maxZ: r.z + 0.3, yMin: r.y, yMax: r.y + 2 }]);
  for (let i = 0; i < 10; i += 1) {
    const from = { x: r.x - 1, y: r.y, z: r.z + 1.8 };
    const to = { x: r.x - 0.5 + i * 0.03, y: r.y, z: r.z - 1.8 };
    const way = c.nav.path(from, to);
    assert.ok(way, `goal ${i}`);
    const end = follow(c, from, way);
    assert.ok(Math.hypot(end.x - to.x, end.z - to.z) < 0.1, `goal ${i}: ends at ${end.x} ${end.z}`);
  }
});

test("whoever wants no long walk gets no long way, and gets the answer quickly", () => {
  const c = city();
  const { spawn, rooms } = c.plan;
  const length = pathLength(spawn, c.nav.path(spawn, rooms.cafe));
  assert.ok(c.nav.path(spawn, rooms.cafe, { farthest: length + 6 }), "long enough");
  assert.equal(c.nav.path(spawn, rooms.cafe, { farthest: length - 1 }), null, "a little too long");
  assert.equal(c.nav.path(spawn, rooms.cafe, { farthest: 10 }), null, "far too long");
});

test("ways over hills are found like ways over level ground", () => {
  const { plan } = city();
  const solids = createSolids();
  const terrain = (x, z) => 1.4 * Math.sin(x / 5) * Math.cos(z / 4);
  const nav = createNav(plan, solids, terrain);
  const [a, b] = [{ x: 60, z: 60 }, { x: 84, z: 75 }].map(p => ({ ...p, y: terrain(p.x, p.z) }));
  const way = nav.path(a, b);
  assert.ok(way && pathLength(a, way) < Math.hypot(24, 15) * 1.12);
  const cliff = createNav(plan, solids, (x) => (x > 70 ? 6 : 0));
  assert.equal(cliff.path({ x: 60, y: 0, z: 60 }, { x: 84, y: 6, z: 60 }, { limit: 3000 }), null, "nobody walks up a wall of earth");
});

test("after the ground has changed ways lead over the new one", () => {
  const { plan } = city();
  let height = 0;
  const nav = createNav(plan, createSolids(), () => height);
  const way = () => nav.path({ x: 60, y: height, z: 60 }, { x: 64, y: height, z: 75 }).at(-1).y;
  assert.equal(way(), 0);
  height = 1;
  nav.forget();
  assert.equal(way(), 1);
});

test("nobody walks through a cypress, but everybody finds the way past it", () => {
  const { plan } = city();
  const site = createSite(plan);
  const solids = createSolids();
  solids.setGroup("plan", planColliders(plan));
  solids.setGroup("nature", siteColliders(site));
  const nav = createNav(plan, solids);
  const cypresses = site.trees.filter(t => t.kind === "servi" && Math.hypot(t.x - plan.spawn.x, t.z - plan.spawn.z) < 60);
  assert.ok(cypresses.length > 4);
  for (const t of cypresses) {
    for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) assert.ok(solids.blocked(t.x + x * t.r * 0.5, t.z + z * t.r * 0.5, 0), "its leaves");
    const from = nav.standing({ x: t.x - 2, y: 0, z: t.z }, 1.5);
    const to = nav.standing({ x: t.x + 2, y: 0, z: t.z }, 1.5);
    if (!from || !to) continue;          // a house or the river is there
    const way = nav.path(from, to);
    assert.ok(way && pathLength(from, way) < 9, `past the one at ${t.x.toFixed(1)}, ${t.z.toFixed(1)}`);
  }
});
