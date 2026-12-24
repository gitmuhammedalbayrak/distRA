import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import { planWorld } from "../../distra/web/js/world3d/layout.js";
import { createPigeons } from "../../distra/web/js/world3d/nature/pigeons.js";
import { BED_Y, WATER_Y, createSite, distance, siteColliders } from "../../distra/web/js/world3d/nature/site.js";

globalThis.THREE ??= createRequire(import.meta.url)("../../distra/three.min.js");
globalThis.self ??= globalThis;
const WEB = new URL("../../distra/web/", import.meta.url);
const fetchElsewhere = globalThis.fetch;
globalThis.fetch = async (url) => (String(url).startsWith("/web/") ? new Response(await readFile(new URL(String(url).slice(5), WEB))) : fetchElsewhere(url));
const { loadGLB } = await import("../../distra/web/js/world3d/assets.js");
const { widthOf } = await import("../../distra/web/js/world3d/nature/trees.js");
const { paintMask } = await import("../../distra/web/js/world3d/nature/ground.js");
const { createStreet } = await import("../../distra/web/js/world3d/nature/street.js");

const room = (id) => ({ id, name: id, masas: [], dolaps: [], decor: [] });
const building = (id, land, rooms = 3) => ({
  id, name: id, node_type: "bina", land_index: land, land_name: `Arazi ${land}`,
  floors: [{ id: `${id}-k0`, name: "k0", rooms: Array.from({ length: rooms }, (_, i) => room(`${id}-r${i}`)) }],
});
const town = () => planWorld([building("a", 0), building("b", 0), building("c", 1, 5), building("d", 2)]);
const inside = (r, x, z) => x > r.minX && x < r.maxX && z > r.minZ && z < r.maxZ;

test("everybody gets the same trees, lamps and benches", () => {
  const [one, two] = [createSite(town()), createSite(town())];
  for (const key of ["trees", "forest", "bushes", "lamps", "benches", "rocks", "reeds"]) assert.deepEqual(one[key], two[key], key);
  assert.ok(one.trees.length > 30 && one.lamps.length > 4 && one.benches.length > 4);
});

test("nothing stands in the way: main street, front doors, benches, bus shelter", () => {
  const plan = town();
  const site = createSite(plan);
  const boxes = siteColliders(site);
  const free = (x, z, r, what) => assert.ok(!boxes.some(b => x > b.minX - r && x < b.maxX + r && z > b.minZ - r && z < b.maxZ + r), `${what} at ${x.toFixed(1)}, ${z.toFixed(1)}`);
  for (const x of [-1.2, 0, 1.2]) for (let z = plan.spawn.z; z > plan.road.minZ; z -= 0.3) free(x, z, 0.3, "street");
  for (const b of plan.buildings) for (let z = b.step.maxZ + 0.3; z < b.step.maxZ + 3.5; z += 0.4) free(b.door.x, z, 0.35, b.id);
  for (const b of site.benches) free(b.x + 0.72 * Math.sin(b.turn), b.z + 0.72 * Math.cos(b.turn), 0.25, "bench");
  for (const x of [-1, -0.35, 0.3]) free(site.stop.x + x, site.stop.z - 0.3, 0.25, "shelter");
});

test("trees keep clear of houses, paving and the river", () => {
  const plan = town();
  const site = createSite(plan);
  for (const t of site.trees) {
    assert.ok(!site.footprints.some(f => inside(f, t.x, t.z)), "house");
    assert.ok(!site.paved.cobble.some(r => inside(r, t.x, t.z)), "street");
    assert.ok(Math.abs(t.z - site.riverZ(t.x)) > plan.river.width / 2, "river");
  }
});

test("whoever stands at the edge of the town has trees before him, not pictures of trees, and the bus comes through", () => {
  for (const plan of [town(), planWorld([])]) {
    const site = createSite(plan);
    const out = (t) => distance(plan.bounds, t.x, t.z);
    const nearest = Math.min(...site.forest.map(out));
    assert.ok(nearest >= 25, `a mere picture ${nearest.toFixed(1)} m from the edge`);
    const first = site.trees.filter(t => out(t) > 0);
    assert.ok(first.length > 30, `${first.length} trees around the town`);
    for (const t of first) {
      const where = `${t.kind} at ${t.x.toFixed(1)}, ${t.z.toFixed(1)}`;
      assert.ok(out(t) - t.trunk > 2, `${where} stands where people walk`);
      assert.ok(Math.abs(t.z - site.lane) - t.trunk > 3, `${where} stands beside the wheels of the bus`);
    }
  }
});

test("no shadow and no worn patch runs on as a stripe over the land beyond the painted ground", () => {
  const plan = town();
  const site = createSite(plan);
  const { tex: { image: { data, width, height } }, rect: [x0, z0, perX, perZ] } = paintMask(site, plan, new THREE.Vector3(0.55, 0.74, 0.38), 768);
  let shade = 0;                 // darkest place close to the edge
  for (let j = 0; j < height; j += 1) {
    for (let i = 0; i < width; i += 1) {
      const [x, z] = [x0 + (i + 0.5) / width / perX, z0 + (j + 0.5) / height / perZ];
      const [soil, , dark] = data.subarray((j * width + i) * 4);
      const edge = Math.min(i, j, width - 1 - i, height - 1 - j);
      if (edge < 40) shade = Math.max(shade, dark);
      if (edge) continue;
      assert.equal(dark, 0, `shadow at ${x.toFixed(1)}, ${z.toFixed(1)}`);
      if (Math.abs(z - site.lane) > 3) assert.equal(soil, 0, `soil at ${x.toFixed(1)}, ${z.toFixed(1)}`);
    }
  }
  assert.ok(shade > 150, "trees throw shadows out there");
});

test("no leaf of a tree comes through the wall of a house", async () => {
  const { scene } = await loadGLB("nature/trees.glb");
  scene.updateMatrixWorld(true);
  const leaves = {};         // by species: every corner of a leaf of the detailed and of the light model
  for (const kind of ["cinar", "cam", "servi", "zeytin", "erguvan"]) {
    leaves[kind] = ["leaf", "light"].flatMap(part => {
      const { geometry: { attributes: { position, color } }, matrixWorld } = scene.getObjectByName(`${kind}_${part}`);
      return Array.from({ length: position.count }, (_, i) => i).filter(i => color.getW(i) > 0.5)
        .map(i => new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(matrixWorld));
    });
  }
  let beside = 0;
  for (const rooms of [1, 2, 3, 4, 5, 6]) {
    const tall = building("c", 1, 7 - rooms);
    tall.floors.push({ id: "c-k1", name: "k1", rooms: [room("c-r9")] });
    const plan = planWorld([building("a", 0, rooms), building("b", 0), tall, building("d", 2, rooms)]);
    for (const t of createSite(plan).trees) {
      const wide = t.s * widthOf(t);
      const [cos, sin] = [Math.cos(t.turn), Math.sin(t.turn)];
      for (const h of plan.houses.filter(p => t.x > p.minX - 8 && t.x < p.maxX + 8 && t.z > p.minZ - 8 && t.z < p.maxZ + 8)) {
        beside += 1;
        const within = leaves[t.kind].filter(p => p.y * t.s < h.height && inside(h, t.x + (p.x * cos + p.z * sin) * wide, t.z + (p.z * cos - p.x * sin) * wide));
        assert.equal(within.length, 0, `${t.kind} at ${t.x.toFixed(1)}, ${t.z.toFixed(1)} beside ${h.id}`);
      }
    }
  }
  assert.ok(beside > 40, `${beside} trees beside houses`);
});

test("the ground is level in the town and lies below the water in the river", () => {
  const plan = town();
  const site = createSite(plan);
  for (const b of plan.buildings) assert.equal(site.heightAt((b.minX + b.maxX) / 2, b.maxZ + 1), 0);
  assert.equal(site.heightAt(plan.spawn.x, plan.spawn.z), 0);
  const middle = site.heightAt(12, site.riverZ(12));
  assert.ok(middle < WATER_Y && middle >= BED_Y);
});

test("whoever stands on the land stands on its drawn triangles, also where they are large", () => {
  for (const step of [3, 7]) {
    const { land: { xs, zs, ys, rows }, heightAt } = createSite(town(), step);
    const n = xs.length;
    for (let j = 0; j + 1 < rows; j += 2) {
      for (let i = 0; i + 1 < n; i += 2) {
        const a = j * n + i;
        for (const corners of [[a, a + n, a + 1], [a + 1, a + n, a + n + 1]]) {   // as ground.js divides a cell
          const [x, y, z] = [k => xs[k % n], k => ys[k], k => zs[k]].map(of => corners.reduce((sum, k) => sum + of(k) / 3, 0));
          assert.ok(Math.abs(heightAt(x, z) - y) < 1e-5, `${step} m: ${x.toFixed(1)}, ${z.toFixed(1)}`);
        }
      }
    }
  }
});

test("a world without buildings has a square and a river as well", () => {
  const plan = planWorld([]);
  const site = createSite(plan);
  assert.ok(site.trees.length > 10);
  for (const b of siteColliders(site)) assert.ok(Object.values(b).every(Number.isFinite));
});

test("pigeons stay on the square, out of solid things, and fly off when somebody runs into them", () => {
  const plan = town();
  const site = createSite(plan);
  const solids = siteColliders(site);
  const runner = { x: 0, y: 0, z: plan.spawn.z };
  const world = { player: { position: runner }, people: { near: () => [] }, core: { useEnvironment() {} }, quality: { settings: { pbr: true, shadows: 2048 } } };
  const shared = { uSun: { value: new THREE.Vector3(0.55, 0.74, 0.38) }, view: { sees: () => true } };
  const pigeons = createPigeons(world, site, shared, solids);
  const mesh = pigeons.group.children[0];
  const at = new THREE.Matrix4();
  const place = new THREE.Vector3();
  let flown = 0;
  for (let k = 0; k < 60 * 40; k += 1) {
    runner.x = 6 * Math.sin(k / 90);
    runner.z = plan.spawn.z - 3 + 4 * Math.cos(k / 70);
    pigeons.update(1 / 60, k * 16.7, place.set(0, 1.7, plan.spawn.z));
    for (let i = 0; i < mesh.count; i += 1) {
      mesh.getMatrixAt(i, at);
      place.setFromMatrixPosition(at);
      assert.ok(Number.isFinite(place.x + place.y + place.z));
      assert.ok(place.x > site.plaza.minX && place.x < site.plaza.maxX && place.z < site.plaza.maxZ, "on the square");
      if (place.y > 0.3) flown += 1;
      else if (place.y < 0.05) assert.ok(!solids.some(b => inside(b, place.x, place.z)), "in something solid");
    }
  }
  assert.ok(flown > 0);
});

test("the struts under the bench of the bus stop end at the rail of its back wall, not in the air", async () => {
  const { scene } = await loadGLB("nature/props.glb");
  scene.updateMatrixWorld(true);
  for (const name of ["durak_near", "durak_far"]) {
    const points = [];
    scene.getObjectByName(name).traverse(({ geometry, matrixWorld }) => {
      const position = geometry?.attributes.position;
      for (let i = 0; i < (position?.count ?? 0); i += 1) points.push(new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(matrixWorld));
    });
    for (const x of [-1.2, 0.5]) {
      const strut = points.filter(p => Math.abs(p.x - x) < 0.03 && p.z > 0.55);
      assert.ok(Math.min(...strut.map(p => p.y)) < 0.2 && Math.max(...strut.map(p => p.z)) > 0.605, `${name} at ${x}`);
    }
  }
});

/** A canvas that remembers which colour was painted where, and what was written on it. */
function notepad() {
  const areas = [];             // [outline, colour]
  const lines = [];             // what is written: {text, x, y, size, colour, below}, below: number of areas painted before
  const saved = [];
  let path = [];
  let [ox, oy] = [0, 0];
  const add = (x, y) => path.push([x + ox, y + oy]);
  const corners = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const g = {
    globalAlpha: 1,
    save: () => saved.push([ox, oy]), restore: () => { [ox, oy] = saved.pop(); }, translate: (x, y) => { ox += x; oy += y; },
    beginPath: () => { path = []; }, moveTo: add, lineTo: add,
    quadraticCurveTo(cx, cy, x, y) {
      const [fx, fy] = [path.at(-1)[0] - ox, path.at(-1)[1] - oy];
      for (let t = 0.1; t < 1.05; t += 0.1) add((1 - t) ** 2 * fx + 2 * t * (1 - t) * cx + t * t * x, (1 - t) ** 2 * fy + 2 * t * (1 - t) * cy + t * t * y);
    },
    arc: (x, y, r, from, to) => { for (let k = 0; k <= 12; k += 1) add(x + r * Math.cos(from + ((to - from) * k) / 12), y + r * Math.sin(from + ((to - from) * k) / 12)); },
    rect: (...r) => corners(...r).forEach(p => add(...p)), roundRect: (x, y, w, h) => corners(x, y, w, h).forEach(p => add(...p)),
    fill: () => { if (g.globalAlpha === 1) areas.push([path, g.fillStyle]); },
    fillRect: (...r) => { g.beginPath(); g.rect(...r); g.fill(); },
    fillText: (text, x, y) => lines.push({ text, x: x + ox, y: y + oy, size: parseFloat(g.font.split(" ")[1]), colour: g.fillStyle, below: areas.length, middle: g.textAlign === "center" }),
    clip() {}, strokeRect() {}, createLinearGradient: () => ({ addColorStop() {} }),
  };
  const holds = (outline, x, y) => outline.reduce((odd, [ax, ay], i) => {
    const [bx, by] = outline[(i + 1) % outline.length];
    return (ay > y) !== (by > y) && x < ax + ((y - ay) * (bx - ax)) / (by - ay) ? !odd : odd;
  }, false);
  return { getContext: () => g, lines, colourAt: (x, y, below) => areas.slice(0, below).findLast(([outline]) => holds(outline, x, y))?.[1] };
}

test("everything written at the bus stop and on the sign post stands out from what is painted behind it", () => {
  const paper = notepad();
  const mat = new THREE.MeshBasicMaterial();
  globalThis.document = { createElement: () => paper };
  createStreet({ core: { useEnvironment() {} }, materials: { plain: () => mat, copyOf: () => mat } }, createSite(town()));
  delete globalThis.document;
  const light = (hex) => [1, 3, 5].map(i => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0.05);
  assert.ok(paper.lines.length > 30);
  for (const { text, x, y, size, colour, below, middle } of paper.lines) {
    const long = text.length * size * 0.5;
    for (let k = 0; k <= 20; k += 1) {
      const behind = paper.colourAt(x + long * (k / 20 - (middle ? 0.5 : 0)), y - size * 0.35, below);
      if (typeof behind !== "string") continue;     // the evening sky
      const [a, b] = [light(colour), light(behind)];
      assert.ok(Math.max(a, b) / Math.min(a, b) > 4.5, `"${text}" in ${colour} on ${behind}`);
    }
  }
});
