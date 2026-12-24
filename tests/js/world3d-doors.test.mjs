import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
const { createSwing, doorsOf, drawDoors } = await import("../../distra/web/js/world3d/buildings/doors.js");
const { createMesher } = await import("../../distra/web/js/world3d/buildings/mesher.js");
const { describe } = await import("../../distra/web/js/world3d/buildings/style.js");
const { planWorld } = await import("../../distra/web/js/world3d/layout.js");

/** A door one metre wide in a wall along x, with its hinge at x = -0.5; it opens towards +z. */
const door = { f: { o: [0, 0, 0], u: [1, 0, 0], n: [0, 0, 1] }, width: 1, height: 2.1, leaves: [{ hinge: -0.5, dir: 1, size: 1 }], x: 0, y: 0, z: 0 };
const nobody = { x: 99, y: 1.6, z: 99 };
const near = (value, wanted) => assert.ok(Math.abs(value - wanted) < 0.02, `${value} instead of ${wanted}`);

test("the camera keeps in front of a door leaf, shut or open", () => {
  const swing = createSwing([door], []);
  const through = [{ x: 0, y: 1.5, z: 2 }, { x: 0, y: 0, z: -1 }];
  const across = [{ x: 0.5, y: 1.5, z: 0.5 }, { x: -1, y: 0, z: 0 }];
  near(swing.ray(...through, 5), 1.9);
  near(swing.ray(...across, 5), 5);
  for (let i = 0; i < 20; i += 1) swing.update(0.1, nobody, [{ x: 0, y: 0, z: 0.5 }]);
  near(swing.ray(...through, 5), 5);
  near(swing.ray(...across, 5), 0.95);
  near(swing.ray({ x: 0.5, y: 2.6, z: 0.5 }, { x: -1, y: 0, z: 0 }, 5), 5);     // above the leaf
  near(swing.ray(...across, 0.4), 0.4);
});

test("one looks through a door of glass, but nobody walks through it", () => {
  const swing = createSwing([{ ...door, glazed: true }], []);
  const through = [{ x: 0, y: 1.5, z: 2 }, { x: 0, y: 0, z: -1 }];
  near(swing.ray(...through, 5), 1.9);
  near(swing.ray(...through, 5, false), 5);
  near(createSwing([door], []).ray(...through, 5, false), 1.9);
  const glazed = plan.buildings.flatMap(b => doorsOf(describe(b), 0)).filter(q => q.glazed).map(q => q.kind);
  assert.deepEqual(glazed, ["street"], "that of the café");
});

test("people open a door, the camera only keeps it from closing on itself", () => {
  const swing = createSwing([door], []);
  const run = (eye, others) => { let n = 0; while (swing.update(0.1, eye, others)) n += 1; return n; };
  const eye = (z) => ({ x: 0, y: 1.6, z });
  assert.equal(run(eye(0.8), []), 0);
  assert.ok(run(eye(3), [{ x: 0, y: 0, z: 1.5 }]) > 0);         // somebody comes
  assert.equal(run(eye(1), [{ x: 0, y: 0, z: -3 }]), 0);        // is through, but the camera is still in the doorway
  assert.ok(run(eye(1.6), [{ x: 0, y: 0, z: -3 }]) > 0);
  assert.equal(run(eye(1), []), 0);
});

const room = (id, name) => ({ id, name, masas: [], dolaps: [], evraks: [], decor: [], agents: [], main_masa_id: null });
const plan = planWorld(["saray", "kafe", "bina"].map((kind, i) => ({
  id: kind, name: kind, node_type: kind, site: { x: i * 60, z: 0 }, floorplan: null,
  floors: [{ id: `${kind}0`, name: "zemin", rooms: [room(`${kind}1`, "giris"), room(`${kind}2`, "ofis")] }, { id: `${kind}3`, name: "ust", rooms: [room(`${kind}4`, "oda")] }],
})));
/** The doors of the ground floor of a building, and what is drawn of them. */
function modelled(building, detail) {
  const d = describe(building);
  const doors = doorsOf(d, 0);
  const m = createMesher();
  const skin = { bucket: "paint", color: [0.5, 0.5, 0.5], rough: 0.5 };
  drawDoors({ m, d, detail, skins: { door: skin, streetDoor: skin } }, doors, () => () => [0, 0]);
  return { doors, geometries: m.names().map(name => m.finish(name).geometry) };
}

test("the surface of a leaf has no gaps, and no face inside it reaches the surface: both show as rows of dark dots", () => {
  for (const building of plan.buildings) {
    const { doors, geometries } = modelled(building, 1);
    for (const { f, height, leaves } of doors) {
      const inFrame = (p) => [f.u, [0, 1, 0], f.n].map(axis => axis.reduce((sum, v, i) => sum + v * (p[i] - f.o[i]), 0));
      for (const { hinge, dir, size } of leaves) {
        const [a0, a1] = [Math.min(hinge, hinge + dir * size) + 0.003, Math.max(hinge, hinge + dir * size) - 0.002];
        const edges = new Map();
        let inner = 0;
        for (const { attributes: { position }, index } of geometries) {
          for (let i = 0; i < index.count; i += 3) {
            const tri = [0, 1, 2].map(k => new THREE.Vector3().fromBufferAttribute(position, index.array[i + k]).toArray()).map(inFrame);
            if (!tri.every(([a, b, c]) => a > a0 - 0.001 && a < a1 + 0.001 && b > 0 && b < height && c < 0 && c > -0.057)) continue;
            // The face that closes the leaf in the view from above lies at 1.1 m.
            if (tri.every(([, b]) => Math.abs(b - 1.0995) < 0.0002)) {
              inner += 1;
              for (const [a, , c] of tri) assert.ok(a > a0 + 0.001 && a < a1 - 0.001 && c < -0.007 && c > -0.049, `${building.name}: inner face at ${a}, ${c}`);
            }
            // The sunk panels of the front, without the handles on the frame around them.
            tri.forEach((p, k) => {
              const q = tri[(k + 1) % 3];
              if (![p, q].every(([a, , c]) => a > a0 + 0.125 && a < a1 - 0.125 && c < -0.0065 && c > -0.0205)) return;
              const id = [p, q].map(v => v.map(x => Math.round(x * 1e5)).join()).sort().join("|");
              edges.set(id, (edges.get(id) || 0) + 1);
            });
          }
        }
        assert.ok(inner >= 4 && edges.size > 20, `${building.name}: ${inner} inner faces, ${edges.size} edges`);
        assert.deepEqual([...edges].filter(([, n]) => n !== 2), [], building.name);
      }
    }
  }
});

test("leaves turn as they are: nothing stretches between the two halves of an open door", () => {
  for (const building of plan.buildings) {
    for (const detail of [0, 1]) {
      const { doors, geometries } = modelled(building, detail);
      const edges = () => geometries.map((g) => {
        const at = (i) => new THREE.Vector3().fromBufferAttribute(g.attributes.position, g.index.array[i]);
        return Float32Array.from(g.index.array, (_, i) => at(i).distanceTo(at(i % 3 === 2 ? i - 2 : i + 1)));
      });
      const places = () => geometries.map(g => g.attributes.position.array.slice());
      const shut = { edges: edges(), places: places() };
      const swing = createSwing(doors, geometries);
      const guests = doors.map(o => ({ x: o.x, y: o.y, z: o.z }));
      while (swing.update(0.1, nobody, guests));
      const open = { edges: edges(), places: places() };
      const change = Math.max(...open.edges.map((list, g) => list.reduce((most, v, i) => Math.max(most, Math.abs(v - shut.edges[g][i])), 0)));
      assert.ok(change < 1e-4, `${building.name}: an edge is ${change} m longer or shorter`);
      const still = open.places.reduce((sum, list, g) => { for (let i = 0; i < list.length; i += 3) sum += list[i] === shut.places[g][i] && list[i + 2] === shut.places[g][i + 2]; return sum; }, 0);
      assert.equal(still, 0, `${building.name}: ${still} points stayed behind`);
    }
  }
});

test("of a street door between an open and a closed room one leaf stays shut and the other one opens", () => {
  const floorplan = { min_x: -6, max_x: 6, min_z: -4.4, max_z: 4.4, width: 12, depth: 8.8 };
  const oku = { ...room("oku", "okuma-salonu"), bounds: { width: 6.4, center_x: 2.8, center_z: 0 } };
  const guest = planWorld([{ id: "k", name: "kitap", venue: "library", site: { x: 0, z: 0 }, floorplan, street_door: { x: 0 }, floors: [{ id: "f", rooms: [oku], closed: [[-6, -0.4]] }] }]);
  const { doors, geometries } = modelled(guest.buildings[0], 1);
  const street = doors.find(q => q.kind === "street");
  assert.deepEqual(street.leaves.map(({ size, shut }) => [+size.toFixed(2), shut]), [[0.95, false], [0.95, true]], "from inside the closed room is at the right");
  const places = () => geometries.flatMap(g => Array.from({ length: g.attributes.position.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(g.attributes.position, i)));
  const before = places();
  const swing = createSwing(doors, geometries);
  while (swing.update(0.1, nobody, [{ x: 0, y: street.y, z: 4.4 }]));
  let turned = 0;
  places().forEach((p, i) => {
    if (p.distanceTo(before[i]) < 1e-6) return;
    turned += 1;
    assert.ok(before[i].x > -1e-6 && before[i].z > 4.3, "only the leaf before the open room turns");
  });
  assert.ok(turned > 500, `${turned} points`);
  assert.equal(swing.ray({ x: -0.5, y: 1.5, z: 6 }, { x: 0, y: 0, z: -1 }, 5), 5, "the other one belongs to the wall");
});
