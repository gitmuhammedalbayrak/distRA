import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { planColliders, planWorld } from "../../distra/web/js/world3d/layout.js";
import { arrange, deskSide, thingOf } from "../../distra/web/js/world3d/items/arrange.js";
import { coloursOf } from "../../distra/web/js/world3d/items/colours.js";
import { evenCloth } from "../../distra/web/js/world3d/items/cloth.js";
import { boxesOf, chance, inside, inward, outward, rayTo, touch } from "../../distra/web/js/world3d/items/plane.js";
import { doorway, hang, isFree, roomFrame } from "../../distra/web/js/world3d/items/room.js";
import { roomsInSight } from "../../distra/web/js/world3d/items/sight.js";
import { createWays } from "../../distra/web/js/world3d/items/ways.js";
import { createNav, createSolids } from "../../distra/web/js/world3d/physics.js";

const manifest = JSON.parse(readFileSync(new URL("../../distra/web/assets/furniture/manifest.json", import.meta.url)));
const info = id => manifest[id] || null;

const SIZES = {
  "masa-yonetici": [1.8, 1, 0.75], "masa-calisma-kucuk": [1.2, 0.7, 0.75], "masa-toplanti": [2.8, 1.3, 0.75], "sandalye-ofis": [0.6, 0.6, 0.95],
  "sandalye-ahsap": [0.55, 0.55, 0.88], "koltuk-tekli": [0.9, 0.85, 0.9], "koltuk-ikili": [1.7, 0.85, 0.88], "koltuk-kose": [2.2, 1.6, 0.88],
  "yatak-tek": [1, 2, 0.65], "yatak-cift": [1.8, 2.1, 0.7], "dolap-arsiv": [1.3, 0.65, 2], "dolap-gardrop": [1.5, 0.65, 2.1], raf: [1.1, 0.35, 1.8],
  "raf-genis": [2, 0.4, 2], lamba: [0.45, 0.45, 1.65], bitki: [0.5, 0.5, 0.85], kahve: [0.6, 0.5, 1.15], "gorev-panosu": [1.6, 0.06, 1],
  "tablo-manzara": [1.3, 0.1, 0.85], "tablo-arma": [1.3, 0.1, 0.85], "tablo-teknoloji": [1.3, 0.1, 0.85], "evrak-yaprak": [0.35, 0.28, 0.05],
};
let count = 0;
const thing = (kind, model, x, z, rot = 0, extra = {}) => {
  const [width, depth, height] = SIZES[model];
  count += 1;
  return { id: `i${count}`, kind, name: model, model_id: model, material: "ceviz", surface: "floor", support_id: null, x, y: 0, z, rot_y: rot, width, depth, height, explicit_placement: true, ...extra };
};
const masa = (model, x, z, rot, extra) => thing("masa", model, x, z, rot, extra);
const dolap = (model, x, z, rot, extra) => thing("dolap", model, x, z, rot, extra);
const decor = (model, x, z, rot, extra) => thing("decor", model, x, z, rot, extra);
const onWall = (model, x, y, z, rot = 0, extra = {}) => decor(model, x, z, rot, { surface: "wall", y, ...extra });
const paper = (support, x, z, extra = {}) => thing("evrak", "evrak-yaprak", x, z, 0, { surface: "tabletop", support_id: support, y: 0.75, explicit_placement: false, ...extra });

/** Rooms as the server sends them; their middles follow each other from left to right. */
function house(name, floors, width) {
  return {
    id: name, name, node_type: "bina", land_index: 0,
    floors: floors.map((rooms, f) => ({
      id: `${name}-${f}`, name: `kat ${f}`,
      rooms: rooms.map((r, i) => ({
        masas: [], dolaps: [], decor: [], evraks: [], id: `${name}-${f}-${i}`, main_masa_id: r.masas?.[0]?.id || null, ...r,
        bounds: { width, half_w: width / 2, half_d: 4.4, center_x: (i - (rooms.length - 1) / 2) * width, center_z: 0, min_x: -width / 2, max_x: width / 2, min_z: -4.4, max_z: 4.4 },
      })),
    })),
    floorplan: { min_x: (-width * floors[0].length) / 2, max_x: (width * floors[0].length) / 2, min_z: -4.4, max_z: 4.4, width: width * floors[0].length, depth: 8.8, wall_height: 3.6 },
  };
}

/** The rooms of the demo city that have something special. */
function city() {
  count = 0;
  const main = masa("masa-yonetici", 0, -1.4);
  return planWorld([
    house("saray", [[
      { name: "ana-oda", masas: [main], evraks: [paper(main.id, -0.42, -1.26), paper(main.id, 0, -1.26), paper(main.id, 0.42, -1.26)], dolaps: [dolap("dolap-arsiv", 1.4, -3.755)],
        decor: [decor("koltuk-ikili", -1.1, 2.4, 180), decor("koltuk-tekli", 1.5, 2.4, 180), decor("bitki", 1.5, -3.08), decor("lamba", -1.9, -3.9), onWall("tablo-manzara", 0, 1.9, -4.3), decor("sandalye-ahsap", -1.2, -2.6)] },
      { name: "arsiv", masas: [masa("masa-calisma-kucuk", -0.3, 0.2)], dolaps: [dolap("dolap-arsiv", -1.448, -3.76), dolap("dolap-arsiv", 0, -3.76), dolap("dolap-gardrop", 1.395, -3.76)],
        decor: [decor("sandalye-ahsap", -0.3, -0.7), decor("raf-genis", 1.3, -1, 270), decor("raf", -1.9, -1, 90)] },
      { name: "divan-odasi", masas: [masa("masa-toplanti", 0, -1.2)], decor: [...[-0.9, 0, 0.9].flatMap(x => [decor("sandalye-ofis", x, -2.35), decor("sandalye-ofis", x, -0.05, 180)]), onWall("tablo-arma", 0, 1.9, -4.3), decor("bitki", 1.9, -3.9)] },
      { name: "misafir-odasi", masas: [masa("masa-calisma-kucuk", 0.1, -0.9)],
        decor: [decor("koltuk-kose", -0.6, -2.6), decor("koltuk-tekli", 1.4, -0.8, 270), decor("koltuk-ikili", -0.4, 0.9, 180), decor("kahve", 1.9, -3.6, 270), decor("lamba", -1.93, 0.965), onWall("tablo-teknoloji", 0, 1.9, -4.3)] },
    ]], 4.8),
    house("konak", [[{ name: "yatak-odasi", dolaps: [dolap("dolap-gardrop", 1.351, -3.763)], decor: [decor("yatak-cift", -0.8, -2.9), decor("yatak-tek", 1.5, -0.6), decor("lamba", -4.246, -1.351)] }]], 12),
    house("atolye", [[{ name: "yazilim", masas: [masa("masa-yonetici", -1.05, -1.4), masa("masa-yonetici", 1.05, -1.4)], dolaps: [dolap("dolap-arsiv", -1.351, -3.763)], decor: [onWall("gorev-panosu", 1.2, 1.6, -4.32), decor("bitki", 1.8, -3.3)] },
      { name: "divan", masas: [masa("masa-toplanti", 0, -1)] }]], 6),
    house("kafe", [[{ name: "salon", masas: [masa("masa-yonetici", -1.28, -1.4), ...[[-1.35, 2.6], [1.35, 2.6], [-1.5, 0.6], [1.5, 0.6]].map(([x, z]) => masa("masa-calisma-kucuk", x, z))],
      decor: [...[[-1.35, 2.6], [1.35, 2.6], [-1.5, 0.6], [1.5, 0.6]].flatMap(([x, z]) => [decor("sandalye-ahsap", x, z - 0.72), decor("sandalye-ahsap", x, z + 0.72, 180)]), decor("kahve", 0, -3.86)] }]], 12),
  ]);
}
const plan = city();
const roomNamed = name => Object.values(plan.rooms).find(r => r.name === name);
const laid = (room, data = room.data) => arrange(roomFrame(plan, room), data, info);
const near = (a, b, tolerance = 0.01) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not ${b}`);

test("chance depends on the words only and spreads over its range", () => {
  assert.equal(chance("a", 1), chance("a", 1));
  const all = Array.from({ length: 400 }, (_, i) => chance("masa", i));
  assert.ok(Math.min(...all) < 0.02 && Math.max(...all) > 0.98);
  near(all.reduce((a, b) => a + b, 0) / all.length, 0.5, 0.05);
});

test("turned footprints touch where they really touch", () => {
  const a = { x: 0, z: 0, rot: 0, w: 2, d: 1 };
  assert.ok(touch(a, { x: 1.4, z: 0, rot: 0, w: 1, d: 1 }));
  assert.ok(!touch(a, { x: 1.6, z: 0, rot: 0, w: 1, d: 1 }));
  assert.ok(touch(a, { x: 1.6, z: 0, rot: Math.PI / 4, w: 1, d: 1 }));
  assert.ok(!touch(a, { x: 1.55, z: 1.05, rot: Math.PI / 4, w: 1, d: 1 }), "the corner of the box around it reaches in, the thing does not");
  assert.ok(touch({ ...a, w: 6, d: 0.1 }, { x: 5.9, z: 0, rot: 0, w: 6, d: 0.1 }), "long things that meet at their ends");
  const p = outward({ x: 1, z: 2, rot: Math.PI / 2 }, 0, 1);
  near(p.x, 2);
  near(p.z, 2);
  const q = inward({ x: 1, z: 2, rot: Math.PI / 2 }, p);
  near(q.x, 0);
  near(q.z, 1);
  near(rayTo({ x: 0, z: -3 }, { x: 0, z: 1 }, a), 2.5);
  assert.equal(rayTo({ x: 3, z: -3 }, { x: 0, z: 1 }, a), Infinity);
});

test("one can walk past the corners of a turned thing", () => {
  const boxes = boxesOf({ x: 0, z: 0, rot: Math.PI / 4, w: 2, d: 0.6 });
  const hit = (x, z) => boxes.some(b => x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ);
  assert.ok(hit(0.6, -0.6) && hit(-0.6, 0.6));
  assert.ok(!hit(0.6, 0.6) && !hit(-0.6, -0.6));
});

test("a room knows its wall faces, doors and windows", () => {
  const frame = roomFrame(plan, roomNamed("arsiv"));
  near(frame.faces.minX, -2.32);
  near(frame.faces.maxX, 2.32);
  near(frame.faces.minZ, -4.4);
  assert.ok(frame.doors.length >= 2);
  for (const d of frame.doors) assert.ok(d.into.x * d.x <= 0.01 && d.into.z * d.z <= 0.01, "doors look into the room");
});

test("one works behind the desk, in front of it if there is no room, or not at all", () => {
  const bounds = { min_x: -3, max_x: 3, min_z: -4.4, max_z: 4.4 };
  const desk = masa("masa-yonetici", 0, -1.4);
  const data = { bounds, masas: [desk], dolaps: [], decor: [], evraks: [] };
  assert.equal(deskSide(desk, data), -1);
  const shelf = dolap("dolap-arsiv", 0, -2.8);
  assert.equal(deskSide(desk, { ...data, dolaps: [shelf] }), 1);
  assert.equal(deskSide(desk, { ...data, dolaps: [shelf, dolap("dolap-arsiv", 0.3, 0)] }), 0);
  assert.equal(deskSide(desk, { ...data, dolaps: [dolap("dolap-arsiv", 1.9, -2.8)] }), -1, "a cabinet beside the chair does not matter");
  const atWall = masa("masa-yonetici", 0, -3.7);
  assert.equal(deskSide(atWall, { ...data, masas: [atWall] }), 1);
  const turned = masa("masa-yonetici", -2.2, 0, 90);
  assert.equal(deskSide(turned, { ...data, masas: [turned] }), 1, "its back stands at the left wall");
});

test("wall pictures hang flat on the nearest wall and look into the room", () => {
  const frame = roomFrame(plan, roomNamed("arsiv"));
  const at = (x, z, rot) => hang(thingOf(onWall("tablo-arma", x, 1.9, z, rot)), frame);
  const back = at(0.4, -4.2, 0);
  near(back.z, -4.4 + 0.055);
  assert.equal(back.rot, 0);
  assert.equal(back.x, 0.4);
  const left = at(-2.2, 1, 90);
  near(left.x, -2.32 + 0.055);
  near(left.rot, Math.PI / 2);
  const right = at(2.25, 0, 270);
  near(right.x, 2.32 - 0.055);
  near(right.rot, -Math.PI / 2);
  near(Math.abs(at(0, 4.3, 180).rot), Math.PI);
  assert.ok(at(2.3, -4.35, 0).x < 2.32 - 0.65, "it does not stick into the next wall");
});

test("cabinets, shelves and beds stand at the wall behind them", () => {
  const { things } = laid(roomNamed("arsiv"));
  for (const t of things.filter(x => x.kind === "dolap")) near(t.z - t.d / 2, -4.37);
  const raf = things.find(t => t.model === "raf");
  near(raf.x - raf.d / 2, -2.29);
  near(things.find(t => t.model === "raf-genis").x, 1.3);
});

test("every seat can be reached from a door and is free to stand up", () => {
  let seats = 0;
  for (const room of Object.values(plan.rooms)) {
    const { seats: list, solids, ways } = laid(room);
    for (const s of list) {
      seats += 1;
      assert.ok(ways.toDoor(s.approach.x, s.approach.z) < Infinity, `${room.name} ${s.id}`);
      const d = Math.hypot(s.approach.x - s.x, s.approach.z - s.z);
      assert.ok(d > 0.5 && d < 1.3, `${room.name} ${s.id}: ${d} m`);
      assert.ok(!solids.some(b => s.approach.x > b.minX - 0.2 && s.approach.x < b.maxX + 0.2 && s.approach.z > b.minZ - 0.2 && s.approach.z < b.maxZ + 0.2), `${room.name} ${s.id} stands in furniture`);
      assert.ok(list.every(q => q === s || Math.hypot(q.approach.x - s.approach.x, q.approach.z - s.approach.z) > 0.35), `${room.name} ${s.id} stands in a neighbour`);
    }
  }
  assert.ok(seats > 40);
});

test("behind furniture that cuts the room in two one still gets up beside it", () => {
  const room = roomNamed("arsiv");
  const { seats, solids, ways } = laid(room, { ...room.data, masas: [masa("masa-yonetici", 0, -1.4)], dolaps: [dolap("dolap-arsiv", -1.6, -1.4), dolap("dolap-arsiv", 1.6, -1.4)], decor: [] });
  assert.equal(seats.length, 1);
  const { x, z } = seats[0].approach;
  assert.equal(ways.toDoor(x, z), Infinity);
  assert.ok(ways.free(x, z) && !solids.some(b => x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ));
});

test("a way is as wide as a body: nobody squeezes slantwise between two corners", () => {
  const frame = { faces: { minX: -2, maxX: 2, minZ: -2, maxZ: 2 }, doors: [{ x: 1.5, z: 2, into: { x: 0, z: -1 } }] };
  const corners = gap => [{ minX: gap, maxX: 2, minZ: -2, maxZ: -gap }, { minX: -2, maxX: -gap, minZ: gap, maxZ: 2 }];
  assert.equal(createWays(frame, corners(0.17)).toDoor(-0.75, -0.75), Infinity);
  near(createWays(frame, corners(0.4)).toDoor(-0.75, -0.75), 2.1, 0.31);
  near(createWays(frame, []).toDoor(1.5, 1.5), 0);
  assert.equal(createWays(frame, []).toDoor(1.9, 1.5), Infinity, "in the wall");
});

test("a desk gets one work chair with the knees under the table", () => {
  const { seats, tables, things } = laid(roomNamed("ana-oda"));
  const [desk] = tables;
  const mine = seats.filter(s => s.desk && s.deskId === desk.id);
  assert.deepEqual(mine.map(s => s.id), [`${desk.id}:0`]);
  const [s] = mine;
  near(s.x, desk.x);
  near(desk.z - desk.d / 2 - s.z, 0.36);
  near(-Math.sin(s.yaw), 0);
  near(-Math.cos(s.yaw), 1);
  assert.ok(s.height > 0.38 && s.height < 0.55);
  assert.equal(things.filter(t => t.with === desk.id && t.kind === "chair").length, 1);
});

test("chairs belong to the table in front of them; tables with chairs get no computer", () => {
  const { seats, tables, things } = laid(roomNamed("salon"));
  const small = tables.filter(t => t.model === "masa-calisma-kucuk");
  for (const t of small) {
    assert.equal(t.use, "social");
    assert.equal(seats.filter(s => s.desk && s.deskId === t.id).length, 2);
    assert.ok(!things.some(x => x.with === t.id && /monitor|laptop|klavye|sandalye/.test(x.model)));
  }
  assert.equal(tables.find(t => t.model === "masa-yonetici").use, "desk");
});

test("a table between sofas is a coffee table, a lonely meeting table gets its chairs", () => {
  const lounge = laid(roomNamed("misafir-odasi"));
  assert.equal(lounge.tables[0].use, "coffee");
  assert.ok(!lounge.things.some(t => /^(sandalye|ek-monitor|ek-laptop)/.test(t.model)));
  const [table] = laid(roomNamed("divan")).tables;
  const chairs = laid(roomNamed("divan")).things.filter(t => t.with === table.id && t.kind === "chair");
  assert.ok(chairs.length >= 6);
  assert.equal(laid(roomNamed("divan-odasi")).things.filter(t => t.kind === "chair").length, 0);
});

test("things on a desk lie on its top and not in each other", () => {
  for (const room of Object.values(plan.rooms)) {
    const { things } = laid(room);
    for (const table of things.filter(t => t.kind === "masa")) {
      const on = things.filter(t => t.on === table.id);
      for (const t of on) {
        near(t.y, table.h, 0.06);
        for (const [i, k] of [[-1, -1], [1, 1], [1, -1], [-1, 1]]) {
          const p = inward(table, outward(t, (i * t.w) / 2, (k * t.d) / 2));
          if (t.with) assert.ok(Math.abs(p.x) <= table.w / 2 + 0.01 && Math.abs(p.z) <= table.d / 2 + 0.01, `${t.model} hangs over`);
        }
        for (const o of on) if (o !== t && t.kind === "prop" && !/monitor/.test(t.model + o.model)) assert.ok(!touch(t, o), `${t.model} in ${o.model}`);
      }
    }
  }
});

test("documents that overlap lie on top of each other, turned toward the reader", () => {
  const room = roomNamed("ana-oda");
  const desk = room.data.masas[0];
  const data = { ...room.data, evraks: [paper(desk.id, 0, -1.26), paper(desk.id, 0.05, -1.24), paper(desk.id, 0.8, -1.1, { rot_y: 30, explicit_placement: true })] };
  const papers = laid(room, data).things.filter(t => t.kind === "evrak");
  assert.ok(papers[1].y > papers[0].y);
  near(Math.abs(Math.cos(papers[0].rot)), 1);
  assert.ok(Math.cos(papers[0].rot) < 0, "the reader sits behind the desk");
  near(papers[2].rot, Math.PI / 6);
});

test("the order in which the server lists things does not matter", () => {
  const facts = ({ things, seats }) => ({
    things: things.map(t => [t.id, t.model, t.x.toFixed(4), t.y.toFixed(4), t.z.toFixed(4), t.rot.toFixed(4)]).sort(),
    seats: seats.map(s => [s.id, s.x.toFixed(4), s.z.toFixed(4), s.yaw.toFixed(4), s.approach.x.toFixed(4), s.deskId]).sort(),
  });
  for (const room of Object.values(plan.rooms)) {
    const turned = Object.fromEntries(Object.entries(room.data).map(([k, v]) => [k, Array.isArray(v) ? [...v].reverse() : v]));
    assert.deepEqual(facts(laid(room, turned)), facts(laid(room)));
  }
});

test("somebody who may not see the next room finds the same seats at the same places", () => {
  const places = ({ seats }) => seats.map(({ id, x, z, look }) => ({ id, x, z, look }));
  for (const b of plan.buildings) {
    for (const { id, data: { bounds } } of b.rooms) {
      const edges = [-1, 1].map(side => bounds.center_x + side * bounds.half_w);
      const floors = b.data.floors.map(f => (f.rooms.some(r => r.id === id) ? { ...f, rooms: f.rooms.filter(r => r.id !== id), closed: [edges] } : f));
      const theirs = planWorld(plan.buildings.map(q => (q === b ? { ...b.data, floors } : q.data)));
      for (const room of theirs.buildings.find(q => q.id === b.id).rooms) {
        assert.deepEqual(places(arrange(roomFrame(theirs, room), room.data, info)), places(laid(plan.rooms[room.id])), `${room.id} without ${id}`);
      }
    }
  }
});

test("nothing that was added stands in the way", () => {
  for (const room of Object.values(plan.rooms)) {
    const layout = laid(room);
    const frame = roomFrame(plan, room);
    const added = layout.things.filter(t => !t.data && t.stands === "floor" && !t.passable);
    for (const t of added) {
      const others = layout.things.filter(o => o !== t && !(t.with && o.id === t.with));
      assert.ok(isFree({ ...t, w: t.w * 0.8, d: t.d * 0.8 }, { frame, things: others }), `${room.name}: ${t.model}`);
    }
  }
});

test("one can walk from the street door to every seat", () => {
  const solids = createSolids();
  solids.setGroup("plan", planColliders(plan));
  const rooms = Object.values(plan.rooms).map(room => ({ room, layout: laid(room) }));
  solids.setGroup("items", rooms.flatMap(({ room, layout }) => layout.solids.map(b => (
    { minX: b.minX + room.x, maxX: b.maxX + room.x, minZ: b.minZ + room.z, maxZ: b.maxZ + room.z, yMin: room.y, yMax: room.y + b.h }))));
  const nav = createNav(plan, solids, () => 0);
  for (const { room, layout } of rooms) {
    const { door, maxZ } = plan.buildings.find(b => b.id === room.buildingId);
    for (const s of layout.seats) {
      const goal = { x: room.x + s.approach.x, y: room.y, z: room.z + s.approach.z };
      const end = nav.path({ x: door.x, y: room.y, z: maxZ - 0.5 }, goal, { reach: 0.7 })?.at(-1);
      assert.ok(end && Math.hypot(end.x - goal.x, end.z - goal.z) < 0.05, `${room.name} ${s.id}`);
    }
  }
});

const isCarpet = t => /^ek-hali/.test(t.model);

test("carpets lie flat on free floor, out of the doorways", () => {
  let carpets = 0;
  for (const room of Object.values(plan.rooms)) {
    const frame = roomFrame(plan, room);
    const { things, solids } = laid(room);
    for (const c of things.filter(isCarpet)) {
      carpets += 1;
      assert.ok(inside(c, frame.faces), `${room.name}: it runs into a wall`);
      assert.ok(!frame.doors.some(d => touch(c, doorway(d, 0.6))), `${room.name}: it lies in a doorway`);
      assert.ok(!things.some(t => t.stands === "floor" && /^(dolap|raf|yatak|bitki|lamba|kahve)/.test(t.model) && touch(c, t)), `${room.name}: something stands half on it`);
      assert.ok(!solids.some(b => b.h === c.h), "nobody stumbles over it");
    }
  }
  assert.ok(carpets >= 5);
  assert.equal(laid(roomNamed("salon")).things.filter(isCarpet).length, 0, "a café has none");
});

test("armchairs that look at each other share a carpet, and the plant stands beside it", () => {
  const room = roomNamed("yazilim");
  const chairs = [decor("koltuk-tekli", -1.05, 0, 90), decor("koltuk-tekli", 1.05, 0, 270)];
  const plant = decor("bitki", 0, -0.95);
  const { things } = laid(room, { ...room.data, masas: [], dolaps: [], decor: [...chairs, plant] });
  const shared = things.filter(t => isCarpet(t) && chairs.every(c => touch(t, thingOf(c))));
  assert.equal(shared.length, 1);
  assert.ok(!touch(shared[0], thingOf(plant)));
});

test("what nobody placed shares one strong colour, and one of the seats' colours if these have two", () => {
  for (const style of ["saray", "bina", "kafe", "kutuphane"]) {
    for (let n = 0; n < 40; n += 1) {
      const strong = (...cloth) => {
        const own = coloursOf({ id: `room ${n}`, frame: { style }, things: cloth.map(finish => ({ model: "koltuk-tekli", finish, data: {} })) });
        return new Set([...cloth, ...Object.values(own)].filter(c => ["bordo", "lacivert", "zumrut"].includes(c))).size;
      };
      assert.ok(strong() <= 1 && strong("bordo") <= 2 && strong("lacivert", "zumrut") === 2, `${style} ${n}`);
    }
  }
  const { things } = laid(roomNamed("yazilim"));
  const { carpet, chair } = coloursOf({ ...roomNamed("yazilim"), frame: roomFrame(plan, roomNamed("yazilim")), things });
  assert.ok(things.some(isCarpet) && things.filter(isCarpet).every(t => t.finish === carpet));
  assert.deepEqual(things.filter(t => t.model === "sandalye-ofis").map(t => t.finish), [chair, chair]);
});

test("curtains hang at windows, the clock on a free piece of wall", () => {
  let curtains = 0;
  for (const room of Object.values(plan.rooms)) {
    const frame = roomFrame(plan, room);
    const { things } = laid(room);
    for (const c of things.filter(t => t.model === "ek-perde")) {
      curtains += 1;
      const window = frame.windows.find(w => Math.hypot(w.x - c.x, w.z - c.z) < 0.15);
      assert.ok(window && c.w > window.width + 0.25 && c.y + c.h > window.top && c.y + c.h < room.height);
      const cut = things.filter(t => t !== c && t.stands !== "tabletop" && !isCarpet(t) && t.y + t.h > c.y && touch(c, t));
      assert.deepEqual(cut.filter(t => !/^(koltuk|kahve|yedek)/.test(t.model)).map(t => t.id), [], `${room.name}: something stands in the curtain`);
    }
    const clocks = things.filter(t => t.model === "ek-saat");
    assert.ok(clocks.length <= 1);
    for (const c of clocks) {
      assert.ok([...frame.windows, ...frame.doors].every(o => Math.hypot(o.x - c.x, o.z - c.z) > (o.width + c.w) / 2), `${room.name}: the clock hangs in an opening`);
      assert.ok(!things.some(t => t.stands === "wall" && t !== c && touch(c, t)), `${room.name}: the clock hangs on a picture`);
    }
  }
  assert.ok(curtains > 5);
});

test("a curtain goes down behind a sofa, but ends at the sill where beds stand", () => {
  const room = roomNamed("yazilim");
  const windows = roomFrame(plan, room).windows.filter(w => w.into.z);
  const curtains = (...more) => laid(room, { ...room.data, masas: [], dolaps: [], decor: more }).things.filter(t => t.model === "ek-perde").map(({ id: _id, ...place }) => place);
  const before = curtains();
  assert.ok(windows.length > 1 && before.length >= windows.length && before.every(c => c.y === 0));
  const at = (model, w) => decor(model, w.x, w.z + w.into.z * 0.6, (w.rot * 180) / Math.PI);
  assert.deepEqual(curtains(...windows.map(w => at("koltuk-tekli", w))), before);
  const short = curtains(...windows.map(w => at("yatak-tek", w)));
  assert.equal(short.length, before.length);
  assert.ok(short.every(c => c.y > 0.65 && c.y < windows[0].sill && Math.abs(c.y + c.h - before[0].h) < 1e-9), "all of the same length");
});

test("the cloth of a curtain has one shade and one normal wherever its strips and its two sides meet", () => {
  const fold = [[0, 0], [1, 1], [2, 0], [3, 1]];                                      // seen from above: x, z
  const [position, normal, color, index] = [[], [], [], []];
  for (const side of [1, -1]) for (const strip of [0, 1]) for (let i = 0; i < 3; i += 1) {
    const [[x1, z1], [x2, z2]] = [fold[i], fold[i + 1]];
    const corners = [[x1, strip, z1], [x2, strip, z2], [x2, strip + 1, z2], [x1, strip + 1, z1]];
    const first = position.length;
    position.push(...corners);
    corners.forEach(() => {
      normal.push([(-(z2 - z1) * side) / Math.SQRT2, 0, ((x2 - x1) * side) / Math.SQRT2]);   // of this face alone
      color.push(Array(3).fill(side > 0 ? 0.36 : 0.01 * (strip + 1)));
    });
    index.push(...(side > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]).map(k => first + k));
  }
  normal[2] = normal[2].map(v => -v);                                                 // looks the wrong way, as some of the model do
  const cloth = { count: position.length, position: Float32Array.from(position.flat()), normal: Float32Array.from(normal.flat()), color: Float32Array.from(color.flat()), index: Uint16Array.from(index) };
  const out = evenCloth(cloth);
  assert.ok(out.color.every(c => Math.abs(c - 0.216) < 1e-6), "all have the lighter shade");
  const HALF = Math.SQRT1_2;
  const expected = [[-HALF, HALF], [0, 1], [0, 1], [-HALF, HALF]];                    // at the ends square to the cloth, at a fold right between its two sides
  position.forEach(([x], i) => {
    const side = i < position.length / 2 ? 1 : -1;
    const [nx, nz] = expected[x];
    assert.ok(Math.hypot(out.normal[i * 3] - nx * side, out.normal[i * 3 + 1], out.normal[i * 3 + 2] - nz * side) < 1e-6, `corner ${i}`);
  });
  assert.equal(evenCloth(cloth), out);
  assert.deepEqual([...cloth.normal], [...Float32Array.from(normal.flat())], "the model keeps its own");
});

test("what nobody placed gives way to what somebody places", () => {
  const room = roomNamed("yazilim");
  const [carpet] = laid(room).things.filter(isCarpet);
  assert.ok(carpet);
  const plant = decor("bitki", carpet.x, carpet.z);
  const { things } = laid(room, { ...room.data, decor: [...room.data.decor, plant] });
  assert.ok(!things.some(t => isCarpet(t) && touch(t, thingOf(plant))));
  const bin = laid(room).things.find(t => t.model === "ek-cop");
  const lamp = decor("lamba", bin.x, bin.z);
  assert.ok(!laid(room, { ...room.data, decor: [...room.data.decor, lamp] }).things.some(t => t.model === "ek-cop" && touch(t, thingOf(lamp))));
});

test("one sees the rooms behind the doorways on the line of sight only", () => {
  const saray = plan.buildings.find(b => b.id === "saray");
  const [first, second, third, last] = saray.rooms;
  const from = (x, z) => roomsInSight(saray, 0, { x: first.x + x, z: first.z + z });
  assert.equal(from(0, 0)[first.id], 0);
  const middle = from(0, -3);
  assert.ok(middle[second.id] > 2 && middle[second.id] < 8, "the contents are at least as far away as the doorway");
  assert.ok(!(last.id in from(1.8, -3)), "from beside the wall one only looks across the next room");
  const door = saray.walls.find(w => w.kind === "inner" && w.floorIndex === 0 && w.rooms.includes(first.id)).openings[0];
  const row = roomsInSight(saray, 0, { x: first.x, z: door.at });
  assert.ok(row[second.id] < 2.5 && third.id in row, "through doorways in a row one sees far");
  const shut = { ...saray, walls: saray.walls.map(w => ({ ...w, openings: w.openings.map(o => ({ ...o, locked: true })) })) };
  assert.deepEqual(Object.keys(roomsInSight(shut, 0, { x: first.x, z: door.at })), [first.id], "not through locked doors");
});

test("without the facts of the models only the things of the city are placed", () => {
  const room = roomNamed("ana-oda");
  const bare = arrange(roomFrame(plan, room), room.data, () => null);
  assert.equal(bare.seats.length, 0);
  assert.ok(bare.things.every(t => t.data));
  assert.equal(bare.things.length, 11);
});

test("a model that nobody knows is a box of the size that the server tells", () => {
  const room = roomNamed("ana-oda");
  const odd = { ...decor("bitki", -1.9, 0), model_id: "constructor", width: 0.6, depth: 0.6 };
  const { solids } = laid(room, { ...room.data, decor: [...room.data.decor, odd] });
  assert.ok(solids.some(b => b.minX < -2.1 && b.maxX > -1.7 && b.minZ < -0.2 && b.maxZ > 0.2));
});

/**
 * items.js in a world with boxes for furniture; `deliver()` lets the models arrive, `frames()` lets pictures of the page go
 * by, `prepared` are the groups whose shaders were made before they came into the scene.
 */
async function furnished(town = plan) {
  globalThis.THREE ||= createRequire(import.meta.url)("../../distra/three.min.js");
  globalThis.document ||= { createElement: () => ({ getContext: () => ({ fillRect() {}, clearRect() {}, drawImage() {} }) }) };
  globalThis.fetch = async () => ({ ok: false, status: 404 });
  const { createItems } = await import("../../distra/web/js/world3d/items.js");
  let deliver = null;
  const arrived = new Promise((resolve) => { deliver = resolve; });
  const [geometry, material] = [new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()];
  const build = () => {
    const lod = new THREE.LOD();
    for (const far of [0, 10]) lod.addLevel(new THREE.Group().add(new THREE.Mesh(geometry, material)), far);
    const group = new THREE.Group().add(lod);
    group.userData.loaded = arrived;
    return group;
  };
  const scene = new THREE.Scene();
  const prepared = [];
  const world = {
    plan: town, scene, furniture: { ready: Promise.resolve(), info, build },
    core: { useEnvironment() {}, compile: async (group) => { if (!group.parent) prepared.push(group); } },
    quality: { settings: { name: "low", pbr: false, shadows: 0, anisotropy: 1 } },
    materials: { plain: () => new THREE.MeshStandardMaterial(), copyOf: m => m.clone(), preload: async () => {} },
  };
  const items = createItems(world);
  const room = roomNamed("ana-oda");
  const eye = new THREE.Vector3(room.x, room.y + 1.6, room.z + 3);
  let now = 0;
  async function frames(n = 20) {
    for (let i = 0; i < n; i += 1) {
      items.update(0.06, now += 60, eye);
      await new Promise((resolve) => { setTimeout(resolve, 1); });
    }
  }
  const picture = () => scene.getObjectByName("items").children.find(g => g.position.x === room.x && g.position.z === room.z && g.children.some(c => c.isGroup));
  return { world, items, scene, room, eye, deliver, frames, picture, prepared };
}

test("whoever waits for the first picture gets it with the furniture of the rooms that are seen", async () => {
  const { items, scene, room, deliver, frames, picture, prepared } = await furnished();
  let ready = false;
  items.ready.then(() => { ready = true; });
  await frames();
  assert.ok(!ready && !picture() && !items.shows(room.id));
  deliver();
  await frames();
  assert.ok(ready && picture().visible && items.shows(room.id) && prepared.includes(picture()));
  items.dispose();
  assert.equal(scene.children.length, 0);
});

test("a room gets a new picture only if something looks different, and keeps the old one until then", async () => {
  const { items, room, deliver, frames, picture } = await furnished();
  deliver();
  await frames();
  const before = picture();
  items.rebuildRoom(room.id, structuredClone(room.data));
  await frames();
  assert.equal(picture(), before);
  const [desk] = room.data.masas;
  items.moveVisual(desk.id, { x: 0.4 });
  const { group } = items.byId.get(desk.id);
  near(group.position.x, room.x + 0.4);
  assert.equal(picture(), before);
  assert.ok(items.shows(room.id));
  await Promise.all([group.userData.loaded, frames()]);
  assert.ok(picture() && picture() !== before && !before.parent);
  items.dispose();
});

test("whoever sits at a desk finds the keys and the mouse under the hands", async () => {
  const { tableAt } = await import("../../distra/web/js/world3d/humans/seat.js");
  const { items, frames } = await furnished();
  await frames(2);
  const kinds = new Set();
  for (const seat of items.seats.values()) {
    if (!seat.desk) continue;
    const { things } = laid(plan.rooms[seat.roomId]);
    const computer = things.find(t => t.on === seat.deskId && /^ek-(klavye|laptop)$/.test(t.model));
    const { keys, mouse } = tableAt(seat, items);
    kinds.add(!computer ? "bare" : keys ? computer.model : "somebody else's");
    if (!keys) continue;                       // the hands rest on the table
    const { x, z } = plan.rooms[seat.roomId];
    assert.ok(Math.hypot(seat.keys.x - x - computer.x, seat.keys.z - z - computer.z) < 1e-6, `${seat.id}: hands type beside the keys`);
    assert.ok(Math.abs(keys.u) < 0.2 && keys.v > 0.05 && keys.v < 0.35 && mouse.u < -0.2, `${seat.id}: ${JSON.stringify({ keys, mouse })}`);
  }
  assert.deepEqual([...kinds].sort(), ["bare", "ek-klavye", "ek-laptop", "somebody else's"], "every kind of table has been looked at");
  items.dispose();
});

test("a desk that goes to another room is there with its chair, whichever of the rooms the server tells first", async () => {
  const { items, room, frames } = await furnished();
  await frames(2);
  const other = roomNamed("arsiv");
  const [desk] = room.data.masas;
  const lamp = room.data.decor.find(d => d.model_id === "lamba");
  const chairs = () => [...items.seats.keys()].sort();
  const start = chairs();
  const away = [[other.id, { ...other.data, masas: [...other.data.masas, { ...desk, z: 2.4 }] }], [room.id, { ...room.data, masas: [], evraks: [] }]];
  const back = [[room.id, room.data], [other.id, other.data]];
  for (const inOrder of [list => list, list => [...list].reverse()]) {
    for (const [answers, home] of [[away, other], [back, room]]) {
      for (const [id, data] of inOrder(answers)) {
        items.rebuildRoom(id, data);
        items.moveVisual(lamp.id, {});       // somebody touches something else before the next room is told
      }
      assert.equal(items.byId.get(desk.id).roomId, home.id);
      assert.equal(items.seats.get(`${desk.id}:0`)?.roomId, home.id);
    }
    assert.deepEqual(chairs(), start);
  }
  items.dispose();
});

test("what has moved and what lies on it is told at its new place before the city has confirmed it", async () => {
  const { items, room, frames } = await furnished();
  await frames(2);
  const other = roomNamed("arsiv");
  const [desk, target] = [room.data.masas[0], other.data.masas[0]];
  const papers = room.data.evraks;
  const at = ({ x, z, rot_y: turn, support_id: on }) => ({ x, z, turn, on });
  items.moveVisual(desk.id, { x: 0.5, z: 1, rotY: 90 });
  let now = items.dataOf(room.id);
  assert.deepEqual(at(now.masas[0]), { x: 0.5, z: 1, turn: 90, on: null });
  for (const [i, paper] of papers.entries()) {
    const is = now.evraks[i];
    near(is.x - 0.5, paper.z - desk.z);
    near(is.z - 1, -(paper.x - desk.x));
    assert.deepEqual([is.rot_y, is.support_id], [90, desk.id]);
  }
  items.moveVisual(papers[1].id, { x: target.x, y: 0.75, z: target.z, roomId: other.id, supportId: target.id });
  now = items.dataOf(room.id);
  assert.deepEqual(now.evraks.map(e => e.id), [papers[0].id, papers[2].id]);
  assert.deepEqual(at(items.dataOf(other.id).evraks.at(-1)), { x: target.x, z: target.z, turn: 90, on: target.id });
  assert.deepEqual(room.data.evraks.map(e => e.x), papers.map(e => e.x), "what the city has told stays as it is");
  items.dispose();
});

test("one can stand beside a house that has just been begun and has no floor yet", async () => {
  const begun = { ...house("yeni", [[{ name: "ilk" }]], 6), floors: [], land_index: 9 };
  const town = planWorld([...plan.buildings.map(b => b.data), begun]);
  const { items, frames } = await furnished(town);
  await frames(2);
  const { x, maxZ } = town.buildings.find(b => b.id === "yeni");
  items.update(0.06, 1e6, new THREE.Vector3(x, 1.7, maxZ + 0.1));
  assert.deepEqual(items.hitTargets, [], "no room is near");
  items.dispose();
});

test("a room gets its details when one comes close and is given up when one is far away", async () => {
  const { items, room, eye, deliver, frames, picture } = await furnished();
  const sizes = () => picture().children.filter(g => g.isGroup).map(g => g.children.length);
  deliver();
  eye.set(room.x, 1.7, room.maxZ + 18);
  await frames();
  assert.ok(!picture().visible, "it waits behind the wall");
  assert.equal(sizes()[0], 0);
  assert.ok(sizes()[1] > 0);
  eye.z = room.maxZ + 6;
  await frames();
  assert.ok(picture().visible && sizes()[0] > 0);
  eye.z = room.maxZ + 60;
  await frames();
  assert.equal(picture(), undefined);
  items.dispose();
});

test("what somebody carries around is left out of the picture, with all that belongs to it", async () => {
  const { items, room, deliver, frames, picture } = await furnished();
  deliver();
  await frames();
  const [desk] = room.data.masas;
  const corners = () => {
    const [mesh] = picture().children.find(g => g.visible && g.isGroup).children;
    return mesh.userData.spans.filter(s => mesh.geometry.index.array.slice(s.start, s.start + s.count).some(Boolean)).map(s => s.id);
  };
  const all = corners();
  assert.ok(all.includes(desk.id) && all.includes(`${desk.id}/s0`));
  items.byId.get(desk.id).group.visible = false;
  await frames(1);
  const left = corners();
  assert.ok(left.length < all.length && !left.some(id => id === desk.id || id.startsWith(`${desk.id}/`)));
  for (const p of room.data.evraks) assert.ok(!left.includes(p.id), "papers go with their desk");
  items.byId.get(desk.id).group.visible = true;
  await frames(1);
  assert.deepEqual(corners(), all);
  items.dispose();
});

test("where the view from above cuts the walls nothing hangs in the air, but what one uses there stays", async () => {
  const { world, items, scene, deliver, frames } = await furnished();
  const things = ["ana-oda", "yazilim"].flatMap(name => laid(roomNamed(name)).things).filter(t => t.hung || t.stands === "wall");
  const hanging = async () => {
    await frames();
    const drawn = new Set();
    scene.traverseVisible(({ geometry, userData: { spans = [] } }) => {
      for (const { id, start, count: corners } of spans) if (geometry.index.array.subarray(start, start + corners).some(Boolean)) drawn.add(id);
    });
    return [...new Set(things.filter(t => drawn.has(t.id)).map(t => t.model))].sort().join(" ");
  };
  deliver();
  assert.equal(await hanging(), "ek-perde ek-saat tablo-manzara");
  items.setView({ floor: 0, cutaway: true });
  assert.equal(await hanging(), "gorev-panosu", "of both houses, which one sees now");
  items.setView({ floor: 0, cutaway: false });
  assert.equal(await hanging(), "ek-perde ek-saat gorev-panosu tablo-manzara", "the walls stand");
  items.setView({ floor: 0, cutaway: true });
  world.edit = { active: true };
  assert.equal(await hanging(), "gorev-panosu tablo-manzara", "pictures are moved from above, too");
  world.edit.active = false;
  assert.equal(await hanging(), "gorev-panosu");
  items.setView();
  assert.equal(await hanging(), "ek-perde ek-saat tablo-manzara");
  items.dispose();
});

/** Where the things are drawn that belong to a picture, in the world: {id: [middle of the thing, ...]}. */
function drawnIn(group) {
  const at = {};
  group.updateMatrixWorld(true);
  group.traverseVisible(({ name, geometry, matrixWorld, userData: { spans = [] } }) => {
    for (const { id, start, count } of name === "golge" ? [] : spans) {
      const corners = [...new Set(geometry.index.array.subarray(start, start + count))];
      if (corners.length < 2) continue;                      // left out
      const middle = new THREE.Vector3();
      for (const i of corners) middle.add(new THREE.Vector3().fromBufferAttribute(geometry.attributes.position, i));
      (at[id] ||= []).push(middle.divideScalar(corners.length).applyMatrix4(matrixWorld));
    }
  });
  return at;
}
const close = (a, b, why) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-5, `${why}: ${a.toArray()} is not ${b.toArray()}`);

test("who carries a desk around has everything that belongs to it in the hand, where it was before", async () => {
  const { items, room, deliver, frames, picture } = await furnished();
  deliver();
  await frames();
  const [desk] = room.data.masas;
  const { things } = laid(room);
  const mine = things.filter(t => [t.id, t.on, t.with].includes(desk.id)).map(t => t.id).sort();
  for (const kind of [/^i/, /\/s0$/, /\/ek-/]) assert.ok(mine.some(id => id !== desk.id && kind.test(id)), `papers, a chair and small things belong to the desk: ${mine}`);
  const before = drawnIn(picture());
  const copy = items.copyOf(desk.id);
  await copy.loaded;
  items.byId.get(desk.id).group.visible = false;
  await frames(1);
  const now = drawnIn(copy.group);
  assert.deepEqual(Object.keys(now).sort(), mine);
  mine.forEach(id => close(now[id][0], before[id][0], id));
  assert.ok(!mine.some(id => id in drawnIn(picture())), "nothing is seen twice");
  copy.leaveOut([mine[0]]);
  assert.deepEqual(Object.keys(drawnIn(copy.group)).sort(), mine.slice(1));
  items.dispose();
});

test("whoever sits at a desk that is carried around goes along with chair, keys and mouse", async () => {
  const { tableAt } = await import("../../distra/web/js/world3d/humans/seat.js");
  const { items, eye, deliver, frames } = await furnished();
  deliver();
  await frames();
  const { id, deskId, roomId } = [...items.seats.values()].find(s => s.itemId === s.deskId && s.mouse && tableAt(s, items)?.keys);
  const room = plan.rooms[roomId];
  eye.set(room.x, room.y + 1.6, room.z + 3);
  await frames();
  const chair = `${deskId}/s0`;
  const atHome = items.seats.get(id);
  const table = tableAt(atHome, items);
  const copy = items.copyOf(deskId);
  await copy.loaded;
  const away = () => {
    const seat = items.seats.get(id);
    const [middle] = drawnIn(copy.group)[chair];
    return Math.hypot(seat.x - middle.x, seat.z - middle.z);
  };
  const usual = away();
  const moved = () => {
    const seat = items.seats.get(id);
    near(away(), usual);
    near(seat.yaw - atHome.yaw, Math.PI / 2);
    near(Math.hypot(seat.approach.x - seat.x, seat.approach.z - seat.z), Math.hypot(atHome.approach.x - atHome.x, atHome.approach.z - atHome.z));
    const there = tableAt(seat, items);
    for (const [is, was] of [[there.edge, table.edge], [there.keys.u, table.keys.u], [there.keys.v, table.keys.v], [there.mouse.u, table.mouse.u]]) near(is, was);
  };
  copy.group.position.x += 0.6;
  copy.group.rotation.y += Math.PI / 2;
  copy.carry();
  moved();
  const seat = items.seats.get(id);
  copy.carry();
  assert.equal(items.seats.get(id), seat, "nothing has moved");
  items.rebuildRoom(room.id, structuredClone(room.data));
  assert.notDeepEqual(items.seats.get(id), seat, "the city has told the room anew");
  copy.carry();
  moved();
  copy.dispose();
  assert.deepEqual(items.seats.get(id), atHome);
  items.dispose();
});

test("the picture of a room stays in memory as long as somebody carries a part of it, and not longer", async () => {
  const { items, room, deliver, frames, picture } = await furnished();
  deliver();
  await frames();
  const [desk] = room.data.masas;
  const gone = [];
  const old = picture();
  old.traverse(({ geometry }) => geometry?.addEventListener("dispose", () => gone.push(geometry)));
  const copy = items.copyOf(desk.id);
  await copy.loaded;
  const mine = Object.keys(drawnIn(copy.group)).length;
  items.moveVisual(desk.id, { x: 0.4 });
  await frames();
  assert.ok(picture() !== old && !old.parent);
  assert.deepEqual([gone.length, Object.keys(drawnIn(copy.group)).length], [0, mine]);
  const parts = [];
  copy.group.traverse(({ geometry }) => geometry && parts.push(geometry));
  const vertices = parts.map(g => g.attributes.position);
  assert.ok(vertices.length && vertices.every(Boolean));
  let freed = 0;
  parts.forEach(g => g.addEventListener("dispose", () => { freed += Object.keys(g.attributes).length; }));
  copy.dispose();
  assert.equal(freed, 0, "the vertices belong to the room");
  assert.ok(gone.length > 0);

  gone.length = 0;
  picture().traverse(({ geometry }) => geometry?.addEventListener("dispose", () => gone.push(geometry)));
  const next = items.copyOf(desk.id);
  const at = items.seats.get(`${desk.id}:0`);
  next.dispose();
  next.dispose();
  next.group.position.x += 1;
  next.carry();
  assert.deepEqual([gone.length, items.seats.get(`${desk.id}:0`)], [0, at], "what has been given back stays with the room");
  items.dispose();
  assert.ok(gone.length > 0);
});

test("what has just come to a desk is in the hand as soon as the room shows it", async () => {
  const { items, room, deliver, frames } = await furnished();
  const [desk] = room.data.masas;
  const copy = items.copyOf(desk.id);
  await frames();
  assert.deepEqual(drawnIn(copy.group), {}, "the models are still on their way");
  copy.carry();
  deliver();
  await Promise.all([copy.loaded, frames()]);
  assert.ok(drawnIn(copy.group)[desk.id]);
  const fresh = paper(desk.id, 0.2, -1.6, { explicit_placement: true });
  items.rebuildRoom(room.id, { ...room.data, evraks: [...room.data.evraks, fresh] });
  const next = items.copyOf(desk.id);
  assert.deepEqual(drawnIn(next.group), {});
  await Promise.all([next.loaded, frames()]);
  assert.ok(drawnIn(next.group)[fresh.id]);
  const late = items.copyOf(desk.id);
  late.dispose();                                      // put down before it was there
  copy.dispose();
  next.dispose();
  items.dispose();
});
