// The outside of the buildings: whole, within its budget, cut where the view from above wants it, and tight against the sun.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
// A canvas that takes every call and draws nothing.
const canvas = new Proxy({ createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), measureText: () => ({ width: 100 }) },
  { get: (known, name) => known[name] ?? (() => canvas) });
globalThis.document = { createElement: () => ({ getContext: () => canvas }) };
const { createExterior } = await import("../../distra/web/js/world3d/buildings/exterior.js");
const { sidesOf } = await import("../../distra/web/js/world3d/buildings/facade.js");
const { describe, hashOf } = await import("../../distra/web/js/world3d/buildings/style.js");
const { planWorld } = await import("../../distra/web/js/world3d/layout.js");

const room = (id) => ({ id, name: id, masas: [], dolaps: [], evraks: [], decor: [], agents: [], main_masa_id: null });
const house = ([id, kind, ...floors], i) => ({
  id, name: kind, node_type: kind, site: { x: i * 60, z: 0 }, floorplan: null,
  floors: floors.map((n, f) => ({ id: `${id}${f}`, name: `kat${f}`, rooms: Array.from({ length: n }, (_, r) => room(`${id}${f}${r}`)) })),
});
/** Id of a house with rendered walls, a timber frame or boards. */
const idOf = (look) => Array.from({ length: 99 }, (_, i) => `ev${i}`).find(id => hashOf(id) % 5 === look);
const plan = planWorld([["s1", "saray", 3], ["s2", "saray", 3, 2], ["k1", "kutuphane", 2, 1], ["c1", "kafe", 2], [idOf(0), "bina", 2, 2], [idOf(1), "bina", 2], [idOf(2), "bina", 2, 1]].map(house));

const any = new THREE.MeshBasicMaterial();
const finishes = { outdoor: () => any, paint: () => any, print: () => any, glass: any, caps: any, core: any };
const city = plan.buildings.map((b) => {
  const d = describe(b);
  const on = (name) => createExterior(d, { finishes, quality: { settings: { name, shadows: name === "low" ? 0 : 2048, anisotropy: 1 } } });
  return { b, d, low: on("low"), medium: on("medium") };
});

const isCore = (mesh) => mesh.name === "shadow core";
const drawn = (e) => e.group.children.filter(mesh => mesh.visible && !isCore(mesh));
const range = ({ geometry: { index, drawRange } }) => [drawRange.start, Math.min(index.count, drawRange.start + drawRange.count)];
const triangles = (meshes) => meshes.map(range).reduce((sum, [from, to]) => sum + (to - from) / 3, 0);
/** Corners of the triangles of a mesh, one after another. */
const corners = (mesh, [from, to] = range(mesh)) => {
  const { index, attributes: { position } } = mesh.geometry;
  return Array.from({ length: to - from }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, index.getX(from + i)));
};
const spot = new THREE.Vector3();
/** Does one of the faces stop the ray within `far` metres? front: only one that looks at its origin. */
function stopped(ray, faces, { front = false, far = Infinity } = {}) {
  for (let i = 0; i < faces.length; i += 3) {
    if (ray.intersectTriangle(faces[i], faces[i + 1], faces[i + 2], front, spot) && spot.distanceTo(ray.origin) < far) return true;
  }
  return false;
}

test("every kind of building is there from the ground to the roof, with few triangles and draw calls", () => {
  for (const { b, d: { outer, tower, top }, ...tiers } of city) {
    for (const [name, calls, near, most] of [["low", 4, 5, 20000], ["medium", 10, 10, 35000]]) {
      const e = tiers[name];
      const what = `${b.name} ${b.id} on ${name}`;
      const box = new THREE.Box3().setFromPoints(drawn(e).flatMap(mesh => corners(mesh)));
      assert.ok([...box.min, ...box.max].every(Number.isFinite), `broken numbers: ${what}`);
      assert.ok(box.min.y > -0.3 && box.min.y <= 0 && box.max.y > top + 1, `from ${box.min.y} to ${box.max.y}: ${what}`);
      const beyond = [outer.x0 - box.min.x, box.max.x - (tower || outer).x1, outer.z0 - box.min.z, box.max.z - outer.z1];
      assert.ok(beyond.every(v => v > 0.4 && v < 1.5), `reaches ${beyond.map(v => v.toFixed(2))} beyond the walls: ${what}`);
      for (const [far, limit] of [[false, near], [true, calls]]) {
        e.setFar(far);
        assert.ok(drawn(e).length <= limit, `${drawn(e).length} draw calls ${far ? "far" : "near"}: ${what}`);
        assert.ok(triangles(drawn(e)) <= most, `${triangles(drawn(e))} triangles ${far ? "far" : "near"}: ${what}`);
      }
    }
  }
});

test("seen from above a building ends at the cut, where dark faces close its walls", () => {
  for (const { d, low } of city) {
    d.storeys.flatMap(s => [s.y + 1.1, s.ceiling]).forEach((height, i) => {
      low.showStoreys(i + 1);
      for (const mesh of drawn(low)) {
        const highest = Math.max(...corners(mesh).map(p => p.y));
        assert.ok(mesh.name === "caps" ? Math.abs(highest - height) < 0.011 : highest < height + 1e-3, `${mesh.name} up to ${highest}, cut at ${height}`);
      }
      assert.ok(drawn(low).some(mesh => mesh.name === "caps"));
    });
    low.showStoreys(Infinity);
    assert.ok(drawn(low).every(mesh => mesh.name !== "caps"));
  }
});

test("curtains and shut doors stand in for the rooms only while these are not drawn", () => {
  for (const { low } of city) {
    const pictures = () => triangles(drawn(low).filter(mesh => mesh.name === "print"));
    const far = pictures();
    low.setFar(false);
    assert.ok(pictures() < far - 8);
    low.setFar(true);
    assert.equal(pictures(), far);
  }
});

test("flowers before a window one can look through are there from the street and from the room", () => {
  for (const name of ["low", "medium"]) {
    let boxes = 0;
    for (const { d, [name]: e } of city) {
      e.setFar(false);
      const [pictures, planter] = ["print", "paint"].map(part => corners(drawn(e).find(mesh => mesh.name === part)));
      e.setFar(true);
      for (const o of sidesOf(d)[0].openings.filter(q => q.type === "window" && !q.fake && !q.blind)) {
        const before = (p) => Math.abs(p.x - o.at) < o.width / 2 + 0.05 && p.y > o.b && p.y < o.b + 0.6 && Math.abs(p.z - d.outer.z1 - 0.15) < 0.2;
        let [street, room] = [0, 0];         // square metres of leaves and blossoms that look there
        for (let i = 0; i < pictures.length; i += 3) {
          const [p, q, r] = pictures.slice(i, i + 3);
          if (![p, q, r].every(before)) continue;
          const face = q.clone().sub(p).cross(r.clone().sub(p));
          if (face.z > 0) street += face.length() / 2; else room += face.length() / 2;
        }
        if (!street) continue;
        boxes += 1;
        assert.ok(street > 0.2 && Math.abs(room - street) < 1e-3, `${street.toFixed(2)} m² towards the street, ${room.toFixed(2)} towards the room: ${d.b.name} on ${name}`);
        const ray = new THREE.Ray(new THREE.Vector3(o.at + 0.2, o.b + 0.12, d.outer.z1 - 0.02), new THREE.Vector3(0, 0, 1));
        assert.ok(stopped(ray, planter, { front: true, far: 0.1 }), `the box of ${d.b.name} is open at its back on ${name}`);
      }
    }
    assert.ok(boxes > 3, `${boxes} boxes on ${name}`);
  }
});

test("nobody looks into a building while its rooms are not drawn", () => {
  let seed = 7;
  const dice = (a, b) => { seed = (seed * 16807) % 2147483647; return a + ((b - a) * seed) / 2147483647; };
  for (const { b, d: { outer, top }, low } of city) {
    const faces = drawn(low).flatMap(mesh => corners(mesh));
    for (let i = 0; i < 150; i += 1) {
      const [turn, away] = [dice(0, 2 * Math.PI), dice(17, 25)];
      const eye = new THREE.Vector3(b.x + away * Math.cos(turn), dice(0.5, 12), b.z + away * Math.sin(turn));
      const aim = new THREE.Vector3(dice(outer.x0 + 0.4, outer.x1 - 0.4), dice(0.3, top - 0.4), dice(outer.z0 + 0.4, outer.z1 - 0.4));
      const ray = new THREE.Ray(eye, aim.clone().sub(eye).normalize());
      assert.ok(stopped(ray, faces, { front: true, far: eye.distanceTo(aim) }), `${b.name} ${b.id} from ${eye.toArray().map(v => v.toFixed(2))} to ${aim.toArray().map(v => v.toFixed(2))}`);
    }
  }
});

test("what is closed to me is shut from outside and dark from above", () => {
  const floorplan = { min_x: -9, max_x: 9, min_z: -4.4, max_z: 4.4, width: 18, depth: 8.8 };
  const hall = { ...room("giris"), bounds: { width: 9, center_x: -4.5, center_z: 0 } };
  const venue = (kind, x) => ({
    id: kind, name: kind, venue: kind, node_type: "bina", site: { x, z: 0 }, floorplan, street_door: { x: -4.5 },
    floors: [{ id: `${kind}0`, rooms: [{ ...hall, id: `${kind}-giris` }], closed: [[0, 9]] }, { id: `${kind}1`, rooms: [], closed: [[-9, 9]] }],
  });
  const { houses } = planWorld(
    [venue("cafe", 0), venue("library", -60)],
    { river_z: -40, front_z: 5, closed: [{ index: 2, node_type: "bina", venue: null, look: 3, site: { x: 60, z: 0 }, floorplan, street_door: { x: 0 }, floors: [{ closed: [[-9, 9]] }] }] },
  );
  for (const name of ["low", "medium"]) {
    const outside = (b) => createExterior(describe(b), { finishes, quality: { settings: { name, shadows: 0, anisotropy: 1 } } });
    for (const b of houses) {
      const e = outside(b);
      e.setFar(false);                                   // as if somebody stood before it
      const faces = drawn(e).filter(mesh => mesh.name !== "glass").flatMap(mesh => corners(mesh));
      const front = b.walls.filter(w => w.kind === "outer" && w.axis === "x" && w.outward > 0);
      const places = front.flatMap(w => [...w.blinds, ...w.openings.filter(o => o.locked)].map(o => new THREE.Vector3(o.at + 0.2, w.y + o.sill + o.height * 0.4, w.at)));
      assert.ok(places.length >= (b.closed ? 1 : 4));
      for (const p of places) {
        const ray = new THREE.Ray(new THREE.Vector3(p.x, p.y, p.z + 3), new THREE.Vector3(0, 0, -1));
        assert.ok(stopped(ray, faces, { front: true, far: 3.3 }), `one looks into ${b.name} on ${name} at ${p.toArray()}`);
      }
    }
    const e = outside(houses[0]);
    e.showStoreys(1);
    const [y] = corners(drawn(e).find(mesh => mesh.name === "caps")).map(p => p.y);
    const dark = drawn(e).filter(mesh => mesh.name === "caps").flatMap(mesh => corners(mesh));
    const below = (x) => stopped(new THREE.Ray(new THREE.Vector3(x, 9, 0), new THREE.Vector3(0, -1, 0)), dark, { far: 9 - y + 0.01 });
    assert.deepEqual([-6, 6].map(below), [false, true]);
  }
});

test("a house that has just been begun, without a floor, has a shut door", () => {
  for (const kind of ["bina", "saray", "kafe", "kutuphane"]) {
    const [b] = planWorld([house(["yeni", kind], 0)]).houses;
    for (const name of ["low", "medium"]) {
      const e = createExterior(describe(b), { finishes, quality: { settings: { name, shadows: 0, anisotropy: 1 } } });
      const faces = drawn(e).flatMap(mesh => corners(mesh));
      assert.ok(faces.every(p => Number.isFinite(p.x + p.y + p.z)), `broken numbers: ${kind} on ${name}`);
      const ray = new THREE.Ray(new THREE.Vector3(b.door.x + 0.3, 1.5, b.door.z + 3), new THREE.Vector3(0, 0, -1));
      assert.ok(stopped(ray, faces, { front: true, far: 3.3 }), `one looks into ${kind} on ${name}`);
    }
  }
});

test("the sun comes in only through windows and doors", () => {
  const sun = new THREE.Vector3(0.553, 0.743, 0.377).normalize();  // as in render.js
  for (const { b, d, medium } of city) {
    const core = medium.group.children.find(isCore);
    const faces = corners(core, [0, core.geometry.index.count]);
    const holes = sidesOf(d).flatMap(({ f, openings }) => openings.filter(o => !o.blind).map(o => ({ o, out: new THREE.Vector3(...f.n), along: new THREE.Vector3(...f.u), from: new THREE.Vector3(...f.o) })));
    /** Does the way from p to the sun lead through an opening of this storey? Tested in the middle of the wall. */
    const open = (p, storey) => holes.some(({ o, out, along, from }) => {
      if (o.floor !== storey) return false;
      const q = p.clone().sub(from);
      const t = (-0.12 - q.dot(out)) / sun.dot(out);
      q.addScaledVector(sun, t);
      return t > 0 && Math.abs(q.dot(along) - o.a) < o.width / 2 + 0.15 && q.y > o.b - 0.15 && q.y < o.b + o.height + 0.75;
    });
    for (const r of b.rooms) {
      const across = Array.from({ length: 9 }, (_, i) => r.minX + 0.04 + ((r.maxX - r.minX - 0.08) * i) / 8);
      for (const x of across) for (const z of [r.minZ + 0.04, r.z, r.maxZ - 1, r.maxZ - 0.04]) for (const up of [0.02, 1.2, 2.3, 3.5]) {
        const p = new THREE.Vector3(x, r.y + up, z);
        assert.ok(open(p, r.floorIndex) || stopped(new THREE.Ray(p, sun), faces), `${b.name} ${b.id}: sun at ${p.toArray().map(v => v.toFixed(2))} in ${r.name}`);
      }
    }
  }
});
