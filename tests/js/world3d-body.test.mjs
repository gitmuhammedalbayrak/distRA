import assert from "node:assert/strict";
import test from "node:test";
import { FLOOR_H, PLINTH, planColliders, planWorld, roomAt } from "../../distra/web/js/world3d/layout.js";
import { createNav, createSolids } from "../../distra/web/js/world3d/physics.js";
import { RUN, WALK, createBody, yawTo } from "../../distra/web/js/world3d/body.js";

const room = (id) => ({ id, name: id, masas: [], dolaps: [], decor: [] });
function street() {
  const floors = [[room("giris"), room("ofis")], [room("ust")]].map((rooms, i) => ({ id: `k${i}`, name: `k${i}`, rooms }));
  const plan = planWorld([{ id: "a", name: "a", node_type: "saray", land_index: 0, floors }]);
  const solids = createSolids();
  solids.setGroup("plan", planColliders(plan));
  const body = createBody({ plan, solids });
  body.place({ ...plan.spawn });
  return { plan, solids, body, nav: createNav(plan, solids) };
}
const run = (body, seconds, wish = {}, dt = 1 / 60) => { for (let t = 0; t < seconds; t += dt) body.step(dt, wish); };

test("a person speeds up, walks, runs and comes to rest", () => {
  const { body } = street();
  body.step(1 / 60, { z: 1 });
  assert.ok(body.speed < 0.6, "no instant start");
  run(body, 1, { z: 1 });
  assert.ok(Math.abs(body.speed - WALK) < 0.02);
  assert.equal(body.mode, "walk");
  run(body, 1, { z: 1, run: true });
  assert.ok(Math.abs(body.speed - RUN) < 0.05);
  assert.equal(body.mode, "run");
  run(body, 1);
  assert.equal(body.speed, 0);
  assert.equal(body.mode, "stand");
});

test("the way covered does not depend on the frame rate", () => {
  const a = street().body;
  const b = street().body;
  run(a, 3, { x: 1 }, 1 / 120);
  run(b, 3, { x: 1 }, 1 / 12);
  assert.ok(Math.abs(a.x - b.x) < 0.35, `${a.x} ${b.x}`);
});

test("a jump leaves the ground and lands where it started", () => {
  const { body } = street();
  body.step(1 / 60, { jump: true });
  let top = 0;
  for (let i = 0; i < 90; i += 1) { body.step(1 / 60); top = Math.max(top, body.y); }
  assert.ok(top > 0.5 && top < 0.8, `${top}`);
  assert.equal(body.y, 0);
  assert.equal(body.mode, "stand");
});

test("following a path leads from the street to the first floor", async () => {
  const { plan, body, nav } = street();
  const done = body.follow(nav.path(body, plan.rooms.ust), { run: true });
  for (let i = 0; i < 60 * 60 && body.following; i += 1) body.step(1 / 60);
  assert.equal(await done, true);
  assert.equal(roomAt(plan, body.x, body.y, body.z).id, "ust");
  assert.ok(Math.abs(body.y - (PLINTH + FLOOR_H)) < 0.01);
});

test("a computer that draws two pictures a second takes its user upstairs just as fast", async () => {
  const seconds = (dt) => {
    const { plan, body, nav } = street();
    body.follow(nav.path(body, plan.rooms.ust), { run: true });
    let t = 0;
    for (; t < 60 && body.following; t += dt) body.step(dt);
    assert.equal(roomAt(plan, body.x, body.y, body.z)?.id, "ust");
    return t;
  };
  const [fast, slow] = [seconds(1 / 60), seconds(1 / 2)];
  assert.ok(Math.abs(fast - slow) < 0.8, `${fast} ${slow}`);
});

test("on stairs one goes slower, up and down, but not over the bridge or in at a door", () => {
  const { plan, body, nav } = street();
  const [{ stairs, step }] = plan.buildings;
  const { bridge } = plan;
  const flat = [], steep = [], other = [];
  const walk = (from, to) => {
    body.place(from);
    body.follow(nav.path(body, to));
    for (let i = 0; i < 60 * 60 && body.following; i += 1) {
      const was = body.y;
      body.step(1 / 60);
      const climbing = body.x > stairs.minX && Math.abs(body.y - was) > 0.004;
      const { x, z } = body;
      if (climbing) steep.push(body.speed);
      else if (Math.abs(z - bridge.z) < bridge.length / 2 || (Math.abs(x - (step.minX + step.maxX) / 2) < 1 && Math.abs(z - step.minZ) < 1)) other.push(body.speed);
      else if (z > step.maxZ + 3) flat.push(body.speed);
    }
  };
  walk(plan.spawn, plan.rooms.ust);
  walk(plan.rooms.ust, plan.spawn);
  walk(plan.spawn, { x: bridge.x, y: 0, z: bridge.z - bridge.length });
  const middle = (all) => all.sort((p, q) => p - q)[all.length >> 1];
  assert.ok(Math.abs(middle(flat) - WALK) < 0.02 && Math.abs(middle(other) - WALK) < 0.02, `${middle(flat)} ${middle(other)}`);
  assert.ok(steep.length > 200 && middle(steep) > 1 && middle(steep) < 1.35, `${steep.length} pictures at ${middle(steep)}`);
});

test("touching a key interrupts the path, a closed way gives up", async () => {
  const { body, nav, solids } = street();
  const first = body.follow([{ x: 0, y: 0, z: 40 }]);
  body.step(1 / 60, { x: 1 });
  assert.equal(await first, false);
  solids.setGroup("fence", [{ minX: -90, maxX: 90, minZ: 24, maxZ: 24.2, yMin: 0, yMax: 2 }]);
  body.place({ x: 0, y: 0, z: 20 });
  const second = body.follow([{ x: 0, y: 0, z: 30 }]);
  run(body, 6);
  assert.equal(await second, false);
  assert.ok(nav);
});

test("the body faces where it walks and turns the short way", () => {
  const { body } = street();
  body.place({ x: 0, y: 0, z: 18, yaw: 3 });
  run(body, 1.2, { x: 0.2, z: 1 });
  assert.ok(Math.abs(Math.atan2(Math.sin(body.yaw - yawTo(0.2, 1)), Math.cos(body.yaw - yawTo(0.2, 1)))) < 0.02);
});

test("two people never stand inside each other", () => {
  const { body } = street();
  run(body, 2, { others: [{ x: body.x, y: 0, z: body.z }] });
  assert.ok(Math.hypot(body.x, body.z - street().plan.spawn.z) > 0.4);
});

test("two people who arrive on the same spot part, although each sees the other where they were a moment ago", () => {
  const { body: a } = street();
  const { body: b } = street();
  const { x, z } = a;
  const seen = [];
  for (let i = 0; i < 180; i += 1) {
    seen.push([{ x: a.x, y: a.y, z: a.z, actor: "ege" }, { x: b.x, y: b.y, z: b.z, actor: "ege@marmara" }]);
    const [ege, guest] = seen[Math.max(0, i - 20)];
    a.step(1 / 60, { others: [guest], me: "ege" });
    b.step(1 / 60, { others: [ege], me: "ege@marmara" });
  }
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > 0.45, `${a.x} ${b.x}`);
  for (const one of [a, b]) assert.ok(Math.hypot(one.x - x, one.z - z) < 0.6, "nobody slides away");
});

test("when the walls move, a walking person goes on to the same goal", async () => {
  const { plan, body, nav } = street();
  const { giris } = plan.rooms;
  body.place({ x: giris.x, y: giris.y, z: giris.z + 1 });
  const done = body.follow(nav.path(body, { x: giris.x - 1, y: giris.y, z: giris.z - 1 }));
  run(body, 0.4);
  const { x, z } = body;
  const aside = (p) => ({ x: p.x + 40, y: p.y, z: p.z });
  const ways = [];
  assert.equal(body.carry(aside, (from, to) => { ways.push([from, to]); return [to]; }), true);
  assert.deepEqual([body.x, body.z], [x + 40, z]);
  assert.deepEqual(ways.map(([from]) => from.x), [x + 40]);
  run(body, 6);
  assert.equal(await done, true);
  assert.ok(Math.abs(body.x - giris.x - 39) < 0.1 && Math.abs(body.z - giris.z + 1) < 0.1);
  assert.equal(body.carry(() => null), false, "the place is gone");
  assert.ok(Math.abs(body.x - giris.x - 39) < 0.1);
  const shut = body.follow([{ x: body.x + 3, y: body.y, z: body.z }]);
  assert.equal(body.carry(aside, () => null), true);
  assert.equal(await shut, false, "no way leads there any more");
});

/**
 * People walk from one place to another, after a click or with a key held (keys), or stand (no to), and see each other
 * where they were 0.14 s ago, as over a real line. How near did two of them come, and has everybody arrived?
 */
async function meet(...people) {
  const { plan, solids, nav } = street();
  const all = people.map(({ from, to, keys = false, run: fast = false, staff = false }, i) => {
    const body = createBody({ plan, solids });
    body.place(from);
    const one = { body, to, keys, there: !to, past: [], seen: { actor: `p${i}`, kind: staff ? "agent" : "human" } };
    if (to && !keys) body.follow(nav.path(from, to), { run: fast }).then((there) => { one.there = there; });
    return one;
  });
  let near = Infinity;
  for (let i = 0; i < 60 * 25; i += 1) {
    for (const { body, past, seen } of all) {
      past.push({ x: body.x, y: body.y, z: body.z });
      Object.assign(seen, past[Math.max(0, i - 8)]);
    }
    for (const one of all) {
      const { body, to, keys, seen } = one;
      const others = seen.kind === "agent" ? [] : all.filter(o => o !== one).map(o => o.seen);
      const d = keys ? Math.hypot(to.x - body.x, to.z - body.z) : 0;
      if (keys && d < 0.7) one.there = true;
      const wish = keys && !one.there ? { x: (to.x - body.x) / d, z: (to.z - body.z) / d } : {};
      body.step(1 / 60, { ...wish, others, me: seen.actor });
      assert.ok(!solids.blocked(body.x, body.z, body.y, 0.25), "nobody is pushed into a wall");
    }
    for (const { body: a } of all) for (const { body: b } of all) if (a !== b && Math.abs(a.y - b.y) < 1) near = Math.min(near, Math.hypot(a.x - b.x, a.z - b.z));
  }
  await null;
  return { near, all: all.every(o => o.there) };
}
const doorway = (dx, dz = 0) => ({ x: -16 + dx, y: PLINTH, z: 3 + dz });

test("two people who come towards each other in a doorway pass each other", async () => {
  const [left, right] = [doorway(-3, 0.05), doorway(3, -0.05)];
  for (const [name, least, a, b] of [
    ["both have clicked", 0.5, {}, {}], ["both run", 0.5, { run: true }, { run: true }], ["both hold a key", 0.5, { keys: true }, { keys: true }],
    ["one has clicked, one holds a key", 0.5, {}, { keys: true }], ["a clerk comes, who steps aside for nobody", 0.35, {}, { staff: true }],
  ]) {
    const { near, all } = await meet({ from: left, to: right, ...a }, { from: right, to: left, ...b });
    assert.ok(all && near > least, `${name}: ${near.toFixed(2)} m, arrived: ${all}`);
  }
});

test("nobody walks through people who are in the way, and nobody is held up by them", async () => {
  const { ofis, ust } = street().plan.rooms;
  for (const [name, least, ...people] of [
    ["somebody stands in the doorway", 0.35, { from: doorway(-3), to: doorway(3) }, { from: doorway(0, 0.1) }],
    ["the same, with a key held", 0.35, { from: doorway(-3), to: doorway(3), keys: true }, { from: doorway(0, 0.1) }],
    ["somebody stands on the way in the room", 0.5, { from: doorway(-3), to: doorway(3) }, { from: doorway(1.2, 0.1) }],
    ["two come through the door together, one against them", 0.35, { from: doorway(-3), to: doorway(3) }, { from: doorway(-3, 0.8), to: doorway(3, 0.8) }, { from: doorway(3), to: doorway(-3) }],
    ["on the stairs", 0.35, { from: ofis, to: ust }, { from: ust, to: ofis }],
    ["somebody stands where I want to go", 0, { from: doorway(-3), to: doorway(2) }, { from: doorway(2) }],
  ]) {
    const { near, all } = await meet(...people);
    assert.ok(all && near > least, `${name}: ${near.toFixed(2)} m, arrived: ${all}`);
  }
});

test("whoever has stepped aside behind the end of a wall finds back to the way", async () => {
  const { solids, body } = street();
  solids.setGroup("wall", [{ minX: -0.05, maxX: 0.05, minZ: 20, maxZ: 25.15, yMin: 0, yMax: 2.5 }]);
  body.place({ x: 4.4, y: 0, z: 27.25 });
  const done = body.follow([{ x: -4.85, y: 0, z: 23.7 }]);
  run(body, 12, { others: [{ x: 1.26, y: 0, z: 26.05, actor: "b", kind: "human" }], me: "a" });
  assert.equal(await done, true);
});
