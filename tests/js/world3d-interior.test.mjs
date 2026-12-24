// The rooms of the buildings: there in time, at the heights of the plan, and drawn only where somebody can see them.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
const { createInterior } = await import("../../distra/web/js/world3d/buildings/interior.js");
const { describe } = await import("../../distra/web/js/world3d/buildings/style.js");
const { createViews } = await import("../../distra/web/js/world3d/buildings/views.js");
const { FLOOR_H, floorAt, planWorld } = await import("../../distra/web/js/world3d/layout.js");

const room = (id) => ({ id, name: id, masas: [], dolaps: [], evraks: [], decor: [], agents: [], main_masa_id: null });
const house = (kind, x, floors) => ({
  id: kind, name: kind, node_type: kind, site: { x, z: 0 }, floorplan: null,
  floors: floors.map((names, i) => ({ id: `${kind}${i}`, name: `kat${i}`, rooms: names.map(room) })),
});
const plan = planWorld([
  house("saray", 0, [["giris", "divan", "arsiv"], ["yatak-odasi"]]),
  house("kafe", 70, [["salon", "ofis"]]),
  house("bina", 140, [["ofis-a"], ["ofis-b"]]),
  house("kutuphane", 210, [["okuma"], ["depo", "ofis-c"]]),
]);
const [palace, cafe] = plan.buildings;

const material = () => new THREE.MeshBasicMaterial();
const finishes = { windowList: () => [], paint: material, indoor: material, glass: material(), caps: material() };
const interiorOf = (b, name) => createInterior(describe(b), { finishes, quality: { settings: { name } } });
const partsOf = ({ storeys, tower }) => [...storeys, tower].filter(Boolean);

/** The interiors with the module that shows them; the outside is only told what to do. */
function city() {
  const houses = plan.buildings.map((b) => {
    const exterior = { setFar(far) { this.far = far; }, showStoreys() {}, setInside(v) { this.inside = v; } };
    return { d: describe(b), exterior, interior: interiorOf(b, "medium") };
  });
  const views = createViews(houses, { quality: { settings: { name: "medium" } } });
  const look = (x, y, z, times = 1) => { for (let i = 0; i < times; i += 1) views.update(new THREE.Vector3(x, y, z)); };
  const shown = () => houses.map(h => partsOf(h.interior).map(part => part.group.visible));
  return { houses, look, shown, set: views.set };
}

test("wherever somebody lands, the walls around are there in the first picture", () => {
  const { stairs } = palace;
  const places = [...[...palace.rooms, cafe.rooms[0]].map(r => [r.x, r.y, r.z]),
    ...[0, FLOOR_H / 2, FLOOR_H].map((up, i) => [stairs.minX + 0.7, palace.floors[0].y + up, i === 1 ? stairs.landingZ - 0.4 : stairs.entryZ + 0.4])];
  for (const [x, y, z] of places) {
    const { houses, look } = city();
    look(x, y + 1.6, z);
    const meshes = houses.flatMap(h => partsOf(h.interior)).filter(part => part.group.visible).flatMap(part => part.meshes.map(q => q.mesh)).filter(mesh => mesh.visible);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ray = new THREE.Raycaster(new THREE.Vector3(x, y + 0.3, z), new THREE.Vector3(dx, 0, dz), 0, 60);
      assert.ok(ray.intersectObjects(meshes).length, `nothing in direction ${dx}, ${dz} of ${x}, ${y}, ${z}`);
    }
  }
});

test("feet stand on the steps of the stairs", () => {
  const { tower } = interiorOf(palace, "medium");
  while (!tower.shaped) tower.work.next();
  const meshes = tower.meshes.map(q => q.mesh);
  const { stairs } = palace;
  for (let i = 1; i <= 10; i += 1) {
    const z = stairs.entryZ + ((stairs.landingZ - stairs.entryZ) * i) / 11;   // the middle of step i
    for (const [x, y] of [[stairs.minX + stairs.flight / 2, i], [stairs.maxX - stairs.flight / 2, 22 - i]]) {
      const height = floorAt(plan, x, palace.floors[0].y + (y * FLOOR_H) / 22, z);
      const [hit] = new THREE.Raycaster(new THREE.Vector3(x, height + 0.5, z), new THREE.Vector3(0, -1, 0)).intersectObjects(meshes);
      assert.ok(Math.abs(hit.point.y - height) < 0.02, `step ${y}: ${hit.point.y} instead of ${height}`);
    }
  }
});

test("no riser of the stairs shares its place with another surface, which would flicker", () => {
  const { stairs, floors } = palace;
  for (const tier of ["low", "medium"]) {
    const { tower } = interiorOf(palace, tier);
    while (!tower.shaped) tower.work.next();
    const meshes = tower.meshes.map(q => q.mesh);
    const look = ({ object: { name, geometry }, face }) => `${name} ${new THREE.Vector3().fromBufferAttribute(geometry.attributes.color, face.a).toArray()}`;
    for (let i = 0; i < 22; i += 1) {
      const [x, z, way] = i < 11 ? [stairs.minX + 0.08, stairs.entryZ + 0.5, -1] : [stairs.maxX - 0.08, stairs.landingZ - 0.5, 1];
      const hits = new THREE.Raycaster(new THREE.Vector3(x, floors[0].y + ((i + 0.5) * FLOOR_H) / 22, z), new THREE.Vector3(0, 0, way)).intersectObjects(meshes);
      const there = hits.filter(hit => hit.distance - hits[0].distance < 0.001);
      assert.equal(new Set(there.map(look)).size, 1, `riser ${i + 1} on ${tier}: ${there.map(look)}`);
    }
  }
});

test("every style has sound faces on every tier", () => {
  for (const b of plan.buildings) {
    for (const tier of ["low", "medium"]) {
      for (const part of partsOf(interiorOf(b, tier))) {
        while (!part.shaped) part.work.next();
        for (const { mesh } of part.meshes) {
          for (const [name, { array }] of Object.entries(mesh.geometry.attributes)) assert.ok(array.every(Number.isFinite), `${b.name} ${tier} ${mesh.name}: ${name}`);
        }
      }
    }
  }
});

test("no wall stands in a doorway", () => {
  let doorways = 0;
  for (const b of plan.buildings) {
    for (const tier of ["low", "medium"]) {
      const meshes = partsOf(interiorOf(b, tier)).flatMap((part) => {
        while (!part.done) part.work.next();
        return part.meshes.map(q => q.mesh).filter(mesh => !mesh.name.startsWith("door"));   // doors stand open
      });
      for (const { axis, at, y, openings } of b.walls) {
        const place = (along, up, across) => (axis === "x" ? new THREE.Vector3(along, up, across) : new THREE.Vector3(across, up, along));
        for (const o of openings.filter(q => q.sill === 0)) {
          doorways += 1;
          for (const side of [-0.42, 0, 0.42]) {
            for (const up of [0.05, 0.4, 0.75]) {
              const ray = new THREE.Raycaster(place(o.at + side * o.width, y + up * o.height, at - 0.5), place(0, 0, 1), 0, 1);
              const [hit] = ray.intersectObjects(meshes);
              assert.ok(!hit, `${b.name} ${tier}, ${o.type} at ${o.at}: ${hit?.object.name} at ${hit?.point.toArray()}`);
            }
          }
        }
      }
    }
  }
  assert.ok(doorways > 20);
});

test("behind the walls of a room that is closed to me nothing is drawn, and its doors do not open", () => {
  const at = (id, from, to) => ({ ...room(id), bounds: { width: to - from, center_x: (from + to) / 2, center_z: 0 }, door: 1.3 });
  const { buildings: [b] } = planWorld([{
    id: "b", name: "ofis", node_type: "bina", venue: null, site: { x: 0, z: 0 }, street_door: { x: -2 },
    floorplan: { min_x: -9, max_x: 9, min_z: -4.4, max_z: 4.4, width: 18, depth: 8.8 },
    floors: [{ id: "f0", rooms: [at("orta", -4, 3)], closed: [[-9, -4], [3, 9, 1.3]] }, { id: "f1", rooms: [], closed: [[-9, 0], [0, 9]] }, { id: "f2", rooms: [at("sol", -9, 0), at("sag", 0, 9)] }],
  }]);
  for (const tier of ["low", "medium"]) {
    const interior = interiorOf(b, tier);
    const { storeys: [ground, middle, upper], tower } = interior;
    assert.deepEqual([ground, middle, upper, tower].map(part => part.done), [false, true, false, false]);
    for (const part of [ground, upper, tower]) while (!part.done) part.work.next();
    for (const part of partsOf(interior)) part.show(Infinity);
    const free = (part, x, y, z, way) => {
      const [hit] = new THREE.Raycaster(new THREE.Vector3(x, y, z), new THREE.Vector3(way, 0, 0), 0, 30).intersectObjects(part.meshes.map(q => q.mesh));
      return hit ? Math.abs(hit.point.x - x) : Infinity;
    };
    const walls = () => {
      for (const z of [-3, 0, 3.1]) {
        assert.ok(Math.abs(free(ground, -0.5, 1.5, z, -1) - 3.42) < 0.06 && Math.abs(free(ground, -0.5, 1.5, z, 1) - 3.42) < 0.06, "walls and shut doors on both sides");
      }
    };
    walls();
    for (let i = 0; i < 20; i += 1) ground.swing.update(0.1, { x: 99, y: 0, z: 99 }, [-3.4, 2.4].map(x => ({ x, y: b.floors[0].y, z: 3.1 })));
    walls();
    assert.equal(middle.group.visible, false);
    const { doorZ, minX } = b.stairs;
    const leaf = (floor) => free(tower, minX + 1, b.floors[floor].y + 1, doorZ + 0.05, -1);
    assert.ok(leaf(0) < 1.1 && leaf(1) < 1.1 && leaf(2) < 1.1, "all three are shut");
    const people = b.floors.map(f => ({ x: minX + 0.6, y: f.y, z: doorZ }));
    for (let i = 0; i < 20; i += 1) tower.swing.update(0.1, { x: 99, y: 0, z: 99 }, people);
    assert.deepEqual([0, 1, 2].map(floor => leaf(floor) < 1.1), [true, true, false], "only the one to open rooms opens");
  }
  // Seen from everywhere, from inside and from above it works like any other house.
  const exterior = { setFar(far) { this.far = far; }, showStoreys() {}, setInside(v) { this.inside = v; } };
  const views = createViews([{ d: describe(b), exterior, interior: interiorOf(b, "low") }], { quality: { settings: { name: "low" } } });
  for (const [inside, eye, view] of [[false, [0, 1.7, 9]], [true, [0, 1.7, 0]], [true, [0, b.floors[1].y + 1.6, 0]], [false, [0, 20, 9], { mode: "top", floor: 1, cutaway: true, roof: false }]]) {
    if (view) views.set(view);
    for (let i = 0; i < 300; i += 1) views.update(new THREE.Vector3(...eye));
    assert.equal(exterior.far, false);
    assert.equal(exterior.inside, inside);
  }
});

test("a storey that cannot be built neither hangs the picture nor holds up the others", async () => {
  const interior = interiorOf(plan.buildings[2], "low");
  const [below, above] = interior.storeys;
  below.work = (function* () { yield; throw new Error("no such room"); })();
  const views = createViews([{ d: describe(plan.buildings[2]), exterior: { setFar() {}, showStoreys() {}, setInside() {} }, interior }], { quality: { settings: { name: "low" } } });
  const eye = new THREE.Vector3(plan.buildings[2].rooms[0].x, 1.7, plan.buildings[2].rooms[0].z);
  assert.throws(() => views.update(eye), /no such room/);
  for (let i = 0; i < 400; i += 1) views.update(eye);
  await views.ready;
  assert.deepEqual([below.done, above.done], [false, true]);
});

test("rooms are drawn only where somebody can see them", () => {
  const { houses, look, shown } = city();
  const hidden = plan.buildings.map(b => [...b.floors, b.stairs].filter(Boolean).map(() => false));
  const { x, y, z } = palace.rooms[0];
  look(palace.x, 1.7, palace.maxZ + 6, 400);
  assert.deepEqual(shown(), [[true, true, false], ...hidden.slice(1)], "from the street: all storeys, but the stairs have no window here");
  assert.deepEqual(houses.map(h => h.exterior.far), [false, true, true, true]);
  look(x, y + 1.6, z);
  assert.deepEqual(shown(), [[true, false, true], ...hidden.slice(1)], "inside: this storey and the stairs");
  look(palace.x, 1.7, palace.maxZ + 90);
  assert.deepEqual(shown(), hidden, "from far away: none");
  assert.deepEqual(houses.map(h => h.exterior.far), [true, true, true, true]);
});

test("from above one storey is open, and nobody looks through the windows and doorways below it", () => {
  const { houses, look, set } = city();
  set({ mode: "top", floor: 1, cutaway: true, roof: false });
  look(palace.x, 20, palace.maxZ + 12, 400);
  const bins = houses.map(h => partsOf(h.interior).map(part => part.bins));
  assert.deepEqual(bins, [[Infinity, 1, 3], [1], [0, 1, 3], [0, 1, 3]], "the houses far away are too small for that");
});
