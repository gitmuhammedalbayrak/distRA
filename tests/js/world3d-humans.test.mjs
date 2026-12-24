// People: how they stand, walk, sit, work and talk. Bodies move here without a picture; the tests look at where the
// bones are.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

const WEB = new URL("../../distra/web/", import.meta.url);
const HUMANS = "../../distra/web/js/world3d/humans/";
const fetchElsewhere = globalThis.fetch;
globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 4, height: 4, close() {} });
globalThis.Image = class { height = 1; set onload(done) { queueMicrotask(done); } };
globalThis.fetch = async (url) => (String(url).startsWith("/web/")
  ? new Response(await readFile(new URL(String(url).slice(5), WEB))) : fetchElsewhere(url));

const { createHumans } = await import("../../distra/web/js/world3d/humans.js");
const { loadGLB, loadJSON } = await import("../../distra/web/js/world3d/assets.js");
const { createBody } = await import("../../distra/web/js/world3d/body.js");
const { laneOf, stepsAt } = await import("../../distra/web/js/world3d/journey/drive.js");
const { FLOOR_H, PLINTH, bridgeHeight, floorAt, planWorld } = await import("../../distra/web/js/world3d/layout.js");
const { createSolids } = await import("../../distra/web/js/world3d/physics.js");
const { makeGround } = await import(`${HUMANS}ground.js`);
const { rotate, rotateBack } = await import(`${HUMANS}math.js`);
const { tipOf } = await import(`${HUMANS}hands.js`);
const { studyLap } = await import(`${HUMANS}lap.js`);
const { readRig } = await import(`${HUMANS}look.js`);
const { ACTS, makeSet } = await import(`${HUMANS}moves.js`);
const {
  actPerson, embody, lookPerson, makePerson, placePerson, sitPerson, talkPerson, tallPerson, tickPerson,
} = await import(`${HUMANS}person.js`);
const { makeFigure, posePerson } = await import(`${HUMANS}posing.js`);
const { makeSoftener } = await import(`${HUMANS}soften.js`);
const { liven, makeMind } = await import(`${HUMANS}mind.js`);
const { USUAL, tableAt } = await import(`${HUMANS}seat.js`);

const FRAME = 1 / 60;
const manifest = await loadJSON("humans/manifest.json");
const sets = {};
for (const id of ["m", "f"]) {
  const gltf = await loadGLB(`humans/${manifest.sets[id].file}`);
  sets[id] = makeSet(readRig(gltf.scene), gltf.animations, manifest.clips[id], manifest.sets[id], manifest.bones);
}

const LAP = Float32Array.of(0.1, 0.6, 0.09, 0.72, 0.085, 0);        // of a man in a suit, see studyLap

/** Gives a person the body of one sex. */
function dress(me, id, facts = { height: 1.8 }) {
  makeFigure(me, sets[id]);
  me.soft = makeSoftener(sets[id].rig);
  me.mind ||= makeMind(me);
  embody(me, sets[id], facts, LAP);
  return me;
}

/** Somebody of one sex who stands at the origin and looks along -z. */
function somebody(id, actor = "ayla") {
  const me = dress(makePerson(actor), id);
  placePerson(me, { x: 0, y: 0, z: 0, yaw: 0 });
  return me;
}

function live(me, seconds, each = () => {}, dt = FRAME) {
  for (let t = dt; t <= seconds + 1e-6; t += dt) {
    each(t);
    tickPerson(me, dt);
    if (!me.main.clip) continue;
    liven(me, dt);
    posePerson(me, dt, true);
  }
}

/** Point of the model -> world. */
function toWorld(me, x, y, z) {
  const a = me.yaw + Math.PI, c = Math.cos(a), s = Math.sin(a);
  return { x: me.x + (x * c + z * s) * me.scale, y: me.y + y * me.scale, z: me.z + (z * c - x * s) * me.scale };
}
function bone(me, name) {
  const b = me.set.rig.bone[name] * 3;
  return toWorld(me, me.pose.wp[b], me.pose.wp[b + 1], me.pose.wp[b + 2]);
}
/** Heel and ball of a foot, 0 = left. */
function sole(me, side) {
  const foot = me.set.rig.bone[side ? "footR" : "footL"], s = me.set.soles[side];
  const { wp, wq } = me.pose;
  const v = [0, 0, 0, 0, 0, 0];
  rotate(v, 0, wq, foot * 4, s[0], s[1], s[2]);
  rotate(v, 3, wq, foot * 4, s[3], s[4], s[5]);
  return [0, 3].map(k => toWorld(me, wp[foot * 3] + v[k], wp[foot * 3 + 1] + v[k + 1], wp[foot * 3 + 2] + v[k + 2]));
}
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const chair = (extra = {}) => ({ id: "s:0", x: 2, y: 0, z: -1, yaw: 1, height: 0.45, kind: "chair", approach: { x: 2 - 0.7 * Math.sin(1), z: -1 - 0.7 * Math.cos(1) }, ...extra });
const DESK = { edge: 0.36, surface: 0.75, ...USUAL };
const TABLE = { surface: 0.75, keys: null, mouse: null, screen: null };

/** Way in metres that the sole slides over the floor per step while it carries. */
function slides(me, seconds, each) {
  const steps = [];
  const now = [null, null];
  live(me, seconds, (t) => {
    each(t);
    for (const side of [0, 1]) {
      const points = sole(me, side);
      const low = points[0].y < points[1].y ? 0 : 1;
      if (points[low].y > 0.012) { if (now[side]) steps.push(now[side].way); now[side] = null; continue; }
      const last = now[side];
      now[side] = { points, low, way: (last?.way ?? 0) + (last?.low === low ? flat(last.points[low], points[low]) : 0) };
    }
  });
  return steps;
}

test("feet stand still on the floor while people walk and run", () => {
  for (const id of ["m", "f"]) {
    for (const speed of [1.4, 2.4, 5.2]) {
      const me = somebody(id);
      let z = 0;
      const walk = () => { z -= speed * FRAME; placePerson(me, { x: 0, y: 0, z, yaw: 0 }); };
      live(me, 1.5, walk);
      const steps = slides(me, 6, walk);
      assert.ok(steps.length > 10, `${steps.length} steps`);
      assert.ok(Math.max(...steps) < 0.02, `${id} at ${speed} m/s: ${(Math.max(...steps) * 100).toFixed(1)} cm`);
    }
  }
});

test("whoever stops does not throw the hands about, and no foot glides over the floor", () => {
  for (const id of ["m", "f"]) {
    for (let moment = 0; moment < 12; moment += 1) {
      const me = somebody(id);
      let z = 0, speed = 2.1;
      const walk = () => { z -= speed * FRAME; placePerson(me, { x: 0, y: 0, z, yaw: 0 }); };
      live(me, 2 + moment * 0.1, walk);
      let last = null, fastest = 0, glide = 0;
      live(me, 1.5, () => {
        const chest = bone(me, "chest");
        const now = { hands: ["handL", "handR"].map(n => bone(me, n)).map(p => ({ x: p.x - chest.x, y: p.y - chest.y, z: p.z - chest.z })), soles: [sole(me, 0), sole(me, 1)] };
        if (last) {
          now.hands.forEach((p, i) => { fastest = Math.max(fastest, Math.hypot(p.x - last.hands[i].x, p.y - last.hands[i].y, p.z - last.hands[i].z) / FRAME); });
          now.soles.forEach((points, i) => {
            const low = points[0].y < points[1].y ? 0 : 1;
            if (points[low].y < 0.012) glide += flat(points[low], last.soles[i][low]);
          });
        }
        last = now;
        speed *= Math.exp(-9 * FRAME);
        walk();
      });
      assert.ok(fastest < 3.5, `${id}, moment ${moment}: a hand moves at ${fastest} m/s`);
      assert.ok(glide < 0.2, `${id}, moment ${moment}: feet close to the floor go ${glide} m`);
    }
  }
});

/** By how many metres the hips of somebody who walks are lowest, compared to what the clips want. */
function lowest(me, dt, seconds, move) {
  let low = 0;
  live(me, seconds, (t) => { move(t); if (t > 1) low = Math.max(low, me.sink[0]); }, dt);
  return low;
}

test("people walk and run as upright on a slow machine as on a quick one", () => {
  for (const id of ["m", "f"]) {
    for (const [speed, limit] of [[1.4, 0.03], [2.1, 0.03], [5.2, 0.07]]) {
      for (const dt of [FRAME, 0.05, 0.1]) {
        const me = somebody(id);
        me.speed = speed;
        const low = lowest(me, dt, 6, (t) => placePerson(me, { x: 0, y: 0, z: -speed * t, yaw: 0 }));
        assert.ok(low < limit, `${id} at ${speed} m/s, ${Math.round(1 / dt)} pictures per second: hips ${low} m lower`);
      }
    }
  }
});

test("nobody goes down on one knee in a corner", () => {
  for (const id of ["m", "f"]) {
    for (let moment = 0; moment < 12; moment += 1) {
      const me = somebody(id);
      let x = 0, z = moment * 0.14, vx = 0, vz = -2.1;
      const low = lowest(me, FRAME, 4, () => {
        const k = 1 - Math.exp(-9 * FRAME), round = z < -4;
        vx += ((round ? 2.1 : 0) - vx) * k;
        vz += ((round ? 0 : -2.1) - vz) * k;
        x += vx * FRAME;
        z += vz * FRAME;
        placePerson(me, { x, y: 0, z, yaw: Math.atan2(-vx, -vz) });
      });
      assert.ok(low < 0.06, `${id}, moment ${moment}: hips ${low} m lower`);
    }
  }
});

test("the shadow of a sole knows where the sole is and how high", () => {
  const me = somebody("f");
  let z = 0, highest = 0;
  live(me, 4, (t) => {
    if (t > 0.5) for (const side of [0, 1]) {
      const [heel, ball] = sole(me, side);
      const f = me.feet.both[side];
      assert.ok(Math.hypot(f.heelX - heel.x, f.heelZ - heel.z) < 0.035 && Math.hypot(f.ballX - ball.x, f.ballZ - ball.z) < 0.035, `side ${side} at ${t.toFixed(2)} s`);
      assert.ok(Math.abs(f.high - Math.max(0, Math.min(heel.y, ball.y))) < 0.02, `${f.high} instead of ${Math.min(heel.y, ball.y)}`);
      highest = Math.max(highest, f.high);
    }
    z -= 1.4 * FRAME;
    placePerson(me, { x: 0, y: 0, z, yaw: 0 });
  });
  assert.ok(highest > 0.03, "a foot that swings leaves the floor");
});

test("uneven positions from the network do not make anybody tremble or slide", () => {
  const me = somebody("m");
  let z = 0, last = null, fastest = 0;
  const walk = (t) => { z -= 2.1 * (1 + 0.4 * Math.sin(t * 9)) * FRAME; placePerson(me, { x: 0, y: 0, z, yaw: 0 }); };
  live(me, 1, walk);
  const steps = slides(me, 5, (t) => {
    walk(t);
    const { y } = bone(me, "chest");
    if (last !== null) fastest = Math.max(fastest, Math.abs(y - last) / FRAME);
    last = y;
  });
  assert.ok(Math.max(...steps) < 0.03, `${(Math.max(...steps) * 100).toFixed(1)} cm`);
  assert.ok(fastest < 0.9, `the chest moves up and down with ${fastest} m/s`);
});

test("what nobody could have walked is made good in a hurry, not with a jump", () => {
  const me = somebody("f");
  live(me, 1);
  let last = me.z, fastest = 0;
  live(me, 1.2, () => {
    placePerson(me, { x: 0, y: 0, z: -0.8, yaw: 0 });
    fastest = Math.max(fastest, Math.abs(me.z - last) / FRAME);
    last = me.z;
  });
  assert.ok(fastest < 5, `${fastest} m/s`);
  assert.ok(Math.abs(me.z + 0.8) < 0.01, `stands at ${me.z}`);
  // rare pictures: the way of a long frame is spread over its steps
  placePerson(me, { x: 0, y: 0, z: -1.8, yaw: 0 });
  for (let left = 5; left > 0; left -= 1) {
    tickPerson(me, 0.1, left);
    assert.ok(Math.abs(me.z + 1.8 - 0.2 * (left - 1)) < 0.02, `${left - 1} steps before the end at ${me.z}`);
  }
  placePerson(me, { x: 0, y: 0, z: -9, yaw: 0 });
  assert.equal(me.z, -9, "whoever is somewhere else is there at once");
  placePerson(me, { x: 2, y: 0, z: -9, yaw: 0 }, true);
  assert.equal(me.x, 2, "whoever goes along with the walls of a house that gets wider does not run");
});

/** A house with a flight of stairs that leads up along -z. */
function house() {
  const room = (id) => ({ id, name: id, masas: [], dolaps: [], decor: [] });
  const plan = planWorld([{ id: "a", name: "a", node_type: "saray", land_index: 0,
    floors: ["giris", "ust"].map(id => ({ id, name: id, rooms: [room(id)] })) }]);
  return { plan, stairs: plan.buildings[0].stairs, ground: makeGround({ plan, terrain: (x) => x * 0.1 }) };
}

test("the floor under a foot is the step, the room, the bridge or the ground outside", () => {
  const { plan, stairs, ground } = house();
  const x = stairs.minX + stairs.flight / 2, rise = FLOOR_H / 2 / 11;
  const seen = new Set();
  for (let z = stairs.entryZ + 0.3; z > stairs.landingZ - 0.3; z -= 0.02) {
    const body = floorAt(plan, x, PLINTH + 0.6 * (stairs.entryZ - z), z);
    const step = (ground.height(x, body, z) - PLINTH) / rise;
    assert.ok(Math.abs(step - Math.round(step)) < 1e-6 && Math.abs(ground.height(x, body, z) - body) < rise / 2 + 1e-6);
    seen.add(Math.round(step));
  }
  assert.equal(seen.size, 12, "the floor and eleven steps");
  const { giris } = plan.rooms, { bridge } = plan;
  assert.equal(ground.height(giris.x, giris.y + 0.1, giris.z), giris.y);
  assert.equal(ground.height(bridge.x, bridge.deck, bridge.z + 2), bridgeHeight(bridge, bridge.z + 2));
  const out = plan.bounds.minX + 1;
  assert.ok(Math.abs(ground.height(out, out * 0.1, giris.z) - out * 0.1) < 1e-9);
});

test("feet stand on the steps of the stairs, going up and down", () => {
  const { plan, stairs, ground } = house();
  const x = stairs.minX + stairs.flight / 2;
  for (const id of ["m", "f"]) for (const [way, dt] of [[-1, FRAME], [1, FRAME], [1, 0.1]]) {
    const me = Object.assign(dress(makePerson("ayla"), id), { ground });
    const yaw = way < 0 ? 0 : Math.PI;
    let z = way < 0 ? stairs.entryZ + 0.7 : stairs.landingZ - 0.7;
    let y = way < 0 ? PLINTH : PLINTH + FLOOR_H / 2;
    placePerson(me, { x, y, z, yaw });
    live(me, 0.5, () => {}, dt);
    let deepest = 0, highest = 0;
    live(me, 3.4 / 0.8, () => {
      // the edge of a step is soft by 3 cm: there a sole touches it from the side
      const over = [0, 1].map(side => sole(me, side).map(p => p.y - Math.min(...[-0.03, 0, 0.03].map(d => ground.height(p.x, me.y, p.z + d)))));
      deepest = Math.max(deepest, ...over.flat().map(h => -h));
      highest = Math.max(highest, Math.min(...over.flat()));
      z += way * 0.8 * dt;
      y = floorAt(plan, x, y, z);
      placePerson(me, { x, y, z, yaw });
    }, dt);
    assert.ok(deepest < 0.08, `${id} ${way}: a sole is ${deepest} m deep in a step`);
    assert.ok(highest < 0.03, `${id} ${way}: both feet hang ${highest} m above the steps`);
  }
});

test("whoever stops on the stairs stands still there", () => {
  const { plan, stairs, ground } = house();
  const x = stairs.minX + stairs.flight / 2;
  for (const id of ["m", "f"]) for (const far of [1.1, 1.24, 1.38]) {
    const me = Object.assign(dress(makePerson("ayla"), id), { ground });
    let z = stairs.entryZ - far + 1.2;
    const put = () => placePerson(me, { x, y: floorAt(plan, x, PLINTH, z), z, yaw: 0 });
    put();
    live(me, 0.5);
    live(me, 1, () => { z -= 1.2 * FRAME; put(); });
    live(me, 3, put);
    const before = [0, 1].flatMap(side => sole(me, side));
    live(me, 1, put);
    [0, 1].flatMap(side => sole(me, side)).forEach((p, i) => {
      assert.ok(Math.hypot(p.x - before[i].x, p.y - before[i].y, p.z - before[i].z) < 0.005, `${id} ${far}: a foot moves`);
    });
    assert.ok([1, 3].every(ball => Math.abs(before[ball].y - ground.height(before[ball].x, me.y, before[ball].z)) < 0.01), `${id} ${far}: feet on the steps`);
  }
});

test("whoever gets on the bus climbs its high steps upright, not on the knees", () => {
  const { plan } = house();
  const lane = laneOf(plan.busStop);
  const world = { plan, terrain: (x, z) => world.steps(x, z)?.way ?? 0, steps: (x, z) => stepsAt(lane, x, z) };
  for (const id of ["m", "f"]) for (const dt of [FRAME, 1 / 24]) for (const waits of [0.05, 0.7, 2]) {
    const me = Object.assign(dress(makePerson("ayla"), id), { ground: makeGround(world) });
    const body = createBody({ plan, solids: createSolids(), terrain: world.terrain });
    body.place({ ...lane.wait, y: 0, yaw: 0 });
    placePerson(me, body);
    live(me, waits, () => {}, dt);
    body.follow([lane.step, lane.inside].map(p => ({ ...p, y: 0 })));
    let hips = 9, knees = 9;
    live(me, 1.4, () => {
      body.step(dt, {});
      placePerson(me, body);
      const [pelvis, ...legs] = ["pelvis", "footL", "footR", "calfL", "calfR"].map(name => bone(me, name));
      hips = Math.min(hips, pelvis.y - Math.min(legs[0].y, legs[1].y));
      knees = Math.min(knees, ...legs.slice(2).map(p => p.y - (stepsAt(lane, p.x, p.z)?.top ?? 0)));
    }, dt);
    const name = `${id} at ${Math.round(1 / dt)} pictures after ${waits} s`;
    assert.ok(hips > 0.5 && knees > 0.18, `${name}: hips ${hips.toFixed(2)} m above the lower foot, a knee ${knees.toFixed(2)} m above the ground`);
    assert.ok(Math.abs(body.y - 0.86) < 0.01 && Math.abs(me.z - lane.inside.z) < 0.1, `${name}: is inside`);
  }
});

test("whoever turns back while walking or running goes on without a jump of the feet", () => {
  for (const [speed, most] of [[1.4, 0.33], [3.4, 0.46]]) {
    let worst = 0;
    for (const id of ["m", "f"]) {
      for (let moment = 0; moment < 12; moment += 1) {
        const me = somebody(id);
        let [z, way, last] = [0, -1, null];
        live(me, 3, (t) => {
          if (last && t > 1) worst = Math.max(worst, ...["footL", "footR"].map((name, i) => flat(bone(me, name), last[i])));
          if (t > 1) last = ["footL", "footR"].map(name => bone(me, name));
          if (way < 0 && t > 1.5 + moment * 0.05) way = 1;
          z += way * speed / 30;
          placePerson(me, { x: 0, y: 0, z, yaw: way < 0 ? 0 : Math.PI });
        }, 1 / 30);
      }
    }
    assert.ok(worst < most, `${speed} m/s: ${(worst * 100).toFixed(0)} cm from one picture to the next`);
  }
});

test("nobody spins: turning on the spot takes time and steps", () => {
  const me = somebody("f");
  live(me, 1);
  let fastest = 0, lifted = 0, yaw = me.yaw;
  live(me, 2, () => {
    placePerson(me, { x: 0, y: 0, z: 0, yaw: 3 });
    fastest = Math.max(fastest, Math.abs(me.yaw - yaw) / FRAME);
    yaw = me.yaw;
    lifted = Math.max(lifted, Math.min(...sole(me, 0).map(p => p.y)), Math.min(...sole(me, 1).map(p => p.y)));
  });
  assert.ok(fastest < 3.6, `${fastest} rad/s`);
  assert.ok(lifted > 0.02, "the feet step round");
  assert.ok(Math.abs(me.yaw - 3) < 0.05);
  for (const side of [0, 1]) assert.ok(Math.abs(me.feet.both[side].turn) < 0.35, "the feet have come along");
});

test("sitting down brings the hips onto the seat and leaves the feet on the floor, at any height", async () => {
  for (const id of ["m", "f"]) {
    for (const [height, kind] of [[0.38, "sofa"], [0.45, "chair"], [0.55, "stool"]]) {
      const me = somebody(id);
      const seat = chair({ height, kind });
      live(me, 0.5, () => placePerson(me, { ...seat.approach, y: 0, yaw: 4 }));
      const sitting = sitPerson(me, seat, null, false);
      let time = 0, deepest = 1;
      live(me, 5, () => {
        if (me.stage !== "seated") time += FRAME;
        for (const side of [0, 1]) for (const p of sole(me, side)) deepest = Math.min(deepest, p.y);
      });
      assert.equal(await sitting, true);
      assert.ok(time < 3.8, `${id} needs ${time} s`);
      const hips = bone(me, "pelvis"), where = `${id} on ${height}`;
      assert.ok(flat(hips, seat) < 0.03, `${where}: hips ${flat(hips, seat)} m beside the seat`);
      assert.ok(hips.y - height > 0.05 && hips.y - height < 0.14, `${where}: hips at ${hips.y}`);
      assert.ok(deepest > -0.015, `${where}: a foot is ${deepest} m under the floor`);
      for (const side of [0, 1]) assert.ok(Math.min(...sole(me, side).map(p => p.y)) < 0.06, `${where}: a foot hangs in the air`);
      for (const knee of ["calfL", "calfR"]) assert.ok(bone(me, knee).y > Math.min(height, 0.46) - 0.05, `${where}: knee at ${bone(me, knee).y}`);
      const rising = sitPerson(me, null, null, false);
      live(me, 4);
      assert.equal(await rising, true);
      assert.ok(flat(me, seat.approach) < 0.01 && Math.abs(me.yaw - seat.yaw) < 0.01, "ends in front of the chair");
      assert.ok(bone(me, "pelvis").y > 0.85, "stands");
    }
  }
});

test("whoever sits already is seated at once, and positions from elsewhere do not move him", async () => {
  const me = somebody("m");
  const seat = chair();
  assert.equal(await sitPerson(me, seat, null, true), true);
  live(me, 1, () => placePerson(me, { x: 5, y: 0, z: 5, yaw: 0 }));
  assert.ok(flat(bone(me, "pelvis"), seat) < 0.03);
  assert.equal(await sitPerson(me, { ...seat }, null, false), true, "the same seat again changes nothing");
  assert.equal(me.stage, "seated");
});

test("a body that arrives late, or another one, sits on the seat like the first", () => {
  const me = makePerson("ayla");
  placePerson(me, { x: 0, y: 0, z: 0, yaw: 0 });
  sitPerson(me, chair(), null, true);
  for (const [id, scale] of [["m", 1.015], ["f", 0.94], ["m", 0.96]]) {
    dress(me, id, { scale, height: 1.8 * scale });
    live(me, 1);
    const { hip, height } = sets[id].info.seat;
    const seat = bone(me, "hips").y - (hip - height) * scale;
    assert.ok(Math.abs(seat - 0.435) < 0.008, `${id} ${scale} sits at ${seat} m on a soft seat of 0.45 m`);
  }
});

test("every promise is kept when somebody changes his mind", async () => {
  const me = somebody("f");
  const first = chair(), second = chair({ id: "t:0", x: 0, z: -3, yaw: 0, approach: { x: 0, z: -3.7 } });
  live(me, 0.3, () => placePerson(me, { ...first.approach, y: 0, yaw: 0 }));
  for (const after of [0.4, 1.4, 2.2]) {
    const down = sitPerson(me, first, null, false);
    live(me, after);
    const up = sitPerson(me, null, null, false);
    live(me, 4);
    assert.equal(await down, false);
    assert.equal(await up, true);
    assert.equal(me.stage, "stand");
  }
  const one = sitPerson(me, first, null, false);
  live(me, 4);
  const two = sitPerson(me, second, null, false);
  let furthest = 0, x = me.x, z = me.z;
  live(me, 9, () => { furthest = Math.max(furthest, Math.hypot(me.x - x, me.z - z)); x = me.x; z = me.z; });
  assert.deepEqual([await one, await two, me.stage], [true, true, "seated"]);
  assert.ok(flat(bone(me, "pelvis"), second) < 0.03, "sits on the other chair");
  assert.ok(furthest < 0.05, "and has walked there");
});

test("whoever gets up again half way down rises from where the body is", () => {
  for (const id of ["m", "f"]) for (const table of [null, DESK]) for (const after of [0.2, 0.4, 0.6, 0.8, 1, 1.2]) {
    const me = somebody(id);
    const seat = chair({ x: 0, z: 0, yaw: 0, approach: { x: 0, z: -0.7 }, desk: Boolean(table) });
    live(me, 0.5, () => placePerson(me, { ...seat.approach, y: 0, yaw: 0 }));
    sitPerson(me, seat, table, false);
    for (let i = 0; me.stage !== "down" && i < 300; i += 1) live(me, FRAME);
    live(me, after);
    // how far root and head move from one picture to the next, and how much more or less than before
    const places = [], look = () => places.push([{ x: me.x, y: me.y, z: me.z }, bone(me, "head")]);
    look();
    live(me, FRAME);
    look();
    sitPerson(me, null, null, false);
    for (let i = 0; i < 30 && me.stage !== "leave"; i += 1) { live(me, FRAME); look(); }
    const steps = places.slice(1).map((now, i) => now.map((p, k) => Math.hypot(p.x - places[i][k].x, p.y - places[i][k].y, p.z - places[i][k].z)));
    const jump = Math.max(...steps.slice(1).flatMap((step, i) => step.map((far, k) => Math.abs(far - steps[i][k]))));
    assert.ok(jump < 0.02, `${id}, ${table ? "at a desk" : "on a chair"}, after ${after} s: ${(jump * 100).toFixed(1)} cm at once`);
    live(me, 4);
    assert.equal(me.stage, "stand");
    assert.ok(flat(me, seat.approach) < 0.02, "stands beside the chair");
  }
});

test("the chair to which somebody changes is moved while he gets up from the first one: later he walks away from there", async () => {
  const me = somebody("f");
  const first = chair({ x: 0, z: 0, yaw: 0, approach: { x: 0, z: -0.7 } });
  const second = chair({ id: "t:0", x: 1, z: 0, yaw: 0, approach: { x: 1, z: -0.7 } });
  sitPerson(me, first, null, true);
  live(me, 1);
  sitPerson(me, second, null, false);
  live(me, 0.3);
  assert.equal(me.stage, "up");
  sitPerson(me, { ...second, x: 1.4, approach: { x: 1.4, z: -0.7 } }, null, true);
  live(me, 1);
  assert.deepEqual([me.stage, me.x], ["seated", 1.4]);
  const up = sitPerson(me, null, null, false);
  live(me, 4);
  assert.equal(await up, true);
  assert.equal(me.stage, "stand", "does not sit down where the second chair stood before");
  assert.ok(flat(me, { x: 1.4, z: -0.7 }) < 0.02);
});

test("whoever sits notices that the table is carried away, and that another one comes", () => {
  for (const id of ["m", "f"]) {
    const me = somebody(id);
    const seat = chair({ x: 0, z: 0, yaw: 0, approach: { x: 0, z: -0.7 }, desk: true });
    const highest = () => Math.max(...["handL", "handR"].map(name => bone(me, name).y));
    const lowest = () => Math.min(...["handL", "handR"].map(name => bone(me, name).y));
    sitPerson(me, seat, DESK, true);
    live(me, 3);
    assert.ok(lowest() > DESK.surface, "the hands are on the table");
    let quickest = 0, z = me.z;
    const slow = () => { quickest = Math.max(quickest, Math.abs(me.z - z) / FRAME); z = me.z; };
    sitPerson(me, { ...seat, desk: false }, null, false);
    live(me, 3, slow);
    assert.ok(highest() < DESK.surface, `${id}: a hand is still ${highest()} m high`);
    sitPerson(me, seat, { ...TABLE, edge: 0.47 }, false);
    live(me, 3, slow);
    assert.ok(lowest() > TABLE.surface, "and on the other table");
    assert.ok(me.z < -0.08, "for that one sits further ahead");
    assert.ok(quickest < 1, `the body slides there and does not jump: ${quickest} m/s`);
    assert.equal(me.stage, "seated");
  }
});

/**
 * look() remembers where body, head, hands and feet are in a picture. jump() = the largest way that one of them makes in
 * one picture beyond its ways in the ones before and after.
 */
function watch(me, names = ["head", "handL", "handR", "footL", "footR"]) {
  const places = [];
  return {
    look: () => places.push([{ x: me.x, y: me.y, z: me.z }, ...names.map(name => bone(me, name))]),
    jump() {
      const ways = places.slice(1).map((now, i) => now.map((p, k) => Math.hypot(p.x - places[i][k].x, p.y - places[i][k].y, p.z - places[i][k].z)));
      return Math.max(...ways.slice(1, -1).flatMap((way, i) => way.map((far, k) => far - Math.max(ways[i][k], ways[i + 2][k]))));
    },
  };
}
const cm = (metres) => `${(metres * 100).toFixed(1)} cm`;

test("no part of a body jumps when the table goes, comes or is another one at once", () => {
  const seat = chair({ x: 0, z: 0, yaw: 0, approach: { x: 0.8, z: 0 }, desk: true });
  const changes = {
    "it goes": [DESK, null], "it comes": [null, DESK], "it stands further away": [DESK, { ...DESK, edge: 0.6 }],
    "it stands nearer": [DESK, { ...DESK, edge: 0.3 }], "it has no computer": [DESK, { ...TABLE, edge: 0.36 }],
  };
  for (const [what, [before, after]] of Object.entries(changes)) for (const id of ["m", "f"]) for (const since of [0.4, 1.5, 5]) {
    const me = somebody(id);
    live(me, 0.5, () => placePerson(me, { ...seat.approach, y: 0, yaw: 0 }));
    me.work = "type";
    sitPerson(me, seat, before, false);
    live(me, since);
    const { look, jump } = watch(me);
    let deepest = 0;
    look();
    live(me, FRAME);
    look();
    sitPerson(me, { ...seat, approach: { x: -0.8, z: 0 } }, after, me.stage === "seated");      // there is another free side of the chair now
    for (let i = 0; i < 60; i += 1) {
      live(me, FRAME);
      look();
      if (i < 12 || !after) continue;       // for the first moment the hands are still under a table that has come
      for (const tip of fingertips(me)) if (-tip.z > after.edge) deepest = Math.max(deepest, after.surface - tip.y);
    }
    assert.ok(jump() < 0.035, `${what}, ${id}, after ${since} s (${me.stage}): ${cm(jump())} at once`);
    assert.ok(deepest < 0.03, `${what}, ${id}, after ${since} s: fingers are ${cm(deepest)} in the table`);
  }
});

test("no foot jumps when somebody arrives on a seat or gets up from it", () => {
  for (const id of ["m", "f"]) for (const actor of ["p1", "mert", "ayla"]) for (const table of [null, DESK]) {
    const me = somebody(id, actor);
    const seat = chair({ x: 0, z: 0, yaw: 0, approach: { x: 0.8, z: 0 }, desk: Boolean(table) });
    live(me, 0.5, () => placePerson(me, { ...seat.approach, y: 0, yaw: 0 }));
    const { look, jump } = watch(me, ["footL", "footR"]);
    sitPerson(me, seat, table, false);
    live(me, 5, look);
    assert.equal(me.stage, "seated");
    sitPerson(me, null, null, false);
    live(me, 4, look);
    assert.equal(me.stage, "stand");
    assert.ok(jump() < 0.03, `${id}, ${actor}, ${table ? "at a desk" : "on a chair"}: ${cm(jump())} at once`);
  }
});

test("whoever is carried around on a chair sits on it as if it stood still, and lets go of the table that stays behind", () => {
  const seat = chair({ x: 0, z: 0, yaw: 0, approach: { x: 0.8, z: 0 }, desk: true });
  /** Where head and hands are, seen from the body, picture by picture. carry(t) -> [chair, table]. */
  const ride = (id, carry) => {
    const me = somebody(id);
    me.work = "type";
    sitPerson(me, seat, DESK, true);
    live(me, 2);
    talkPerson(me, 3);
    const seen = [], { look, jump } = watch(me, ["head"]);
    live(me, 3, (t) => {
      look();
      seen.push(["head", "handL", "handR"].map((name) => {
        const p = bone(me, name), c = Math.cos(me.yaw), s = Math.sin(me.yaw), x = p.x - me.x, z = p.z - me.z;
        return [x * c - z * s, p.y, x * s + z * c];
      }));
      const [to, table] = carry(t);
      if (to) sitPerson(me, { ...seat, ...to }, table, true);
    });
    return { seen, jump: jump(), me };
  };
  for (const id of ["m", "f"]) {
    const still = ride(id, () => []);
    const along = ride(id, t => [{ x: 0.5 * Math.sin(1.5 * t), z: 0.3 * t, yaw: 0.6 * t }, { ...DESK }]);      // with its table: slowly, then quicker
    const off = Math.max(...along.seen.flatMap((now, i) => now.map((p, k) => Math.hypot(...p.map((value, n) => value - still.seen[i][k][n])))));
    assert.ok(off < 0.01, `${id}: head or hands are ${cm(off)} beside the place where they would be`);
    const away = ride(id, t => [{ z: 0.4 * t }, t < 0.8 ? { ...DESK, edge: DESK.edge + 0.4 * t } : null]);
    assert.ok(away.jump < 0.02, `${id}: the head moves ${cm(away.jump)} at once`);
    assert.ok(away.me.hands.at === 0, "the hands are back on the lap");
  }
});

/** Where the ten fingertips are. */
function fingertips(me) {
  const { armL, armR } = me.set.rig.bone;
  return [armL, armR].flatMap(arm => [3, 6, 9, 12, 15].map((k) => {
    const [x, y, z] = tipOf(me.pose, arm + k);
    return toWorld(me, x, y, z);
  }));
}
/** Heights of the ten fingertips above a table. */
const tips = (me, surface) => fingertips(me).map(p => p.y - surface);

test("hands lie on the table, type and never go through it", () => {
  for (const id of ["m", "f"]) {
    for (const work of ["type", "read", null]) {
      const me = somebody(id);
      const seat = chair({ yaw: 0, desk: true });
      me.work = work;
      sitPerson(me, seat, DESK, true);
      live(me, 1);
      const heights = [];
      let lowest = 1, last = null, hits = 0;
      live(me, 8, () => {
        for (const name of ["handL", "handR"]) {
          const hand = bone(me, name);
          heights.push(hand.y - DESK.surface);
          assert.ok(Math.abs(hand.x - seat.x) < 0.5 && seat.z - hand.z > DESK.edge - 0.08, `${id} ${work}: ${name} is not at the table`);
        }
        const now = tips(me, DESK.surface);
        lowest = Math.min(lowest, ...now);
        if (last) hits += now.filter((h, i) => last[i] - h > 0.002).length;
        last = now;
      });
      assert.ok(Math.min(...heights) > 0.02 && Math.max(...heights) < 0.13, `${id} ${work}: ${Math.min(...heights)} to ${Math.max(...heights)} above the table`);
      assert.ok(lowest > 0.006, `${id} ${work}: a finger is ${lowest} m above the table`);
      if (work === "type") assert.ok(hits > 15, `${id}: only ${hits} strokes`);
    }
  }
});

test("at a table that is not close people sit forward and lean instead of stretching the arms", () => {
  for (const id of ["m", "f"]) {
    const me = somebody(id);
    const seat = chair({ yaw: 0, desk: true });
    sitPerson(me, seat, { ...TABLE, edge: 0.47 }, true);
    live(me, 1);
    const away = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    let straight = 0;
    live(me, 4, () => {
      for (const side of ["L", "R"]) {
        const [a, f, h] = ["arm", "forearm", "hand"].map(name => bone(me, name + side));
        straight = Math.max(straight, away(a, h) / (away(a, f) + away(f, h)));
      }
    });
    assert.ok(straight < 0.96, `${id}: the arm is ${straight * 100} % straight`);
    assert.ok(flat(bone(me, "pelvis"), seat) < 0.13, "still on the chair");
  }
});

test("hands with nothing to do lie on each other, and later elsewhere", () => {
  for (const id of ["m", "f"]) {
    const me = somebody(id);
    sitPerson(me, chair({ yaw: 0, desk: true }), { ...TABLE, edge: 0.4 }, true);
    live(me, 1);
    let folded = 0, lowest = 1;
    live(me, 120, () => {
      if (bone(me, "handR").y - bone(me, "handL").y > 0.015) folded += 0.1;
      lowest = Math.min(lowest, ...tips(me, 0.75));
    }, 0.1);
    assert.ok(folded > 10 && folded < 110, `${id}: folded for ${folded} of 120 s`);
    assert.ok(lowest > 0.006, `${id}: a finger is ${lowest} m above the table`);
  }
});

/** Wrist and finger tips of a hand in the frame of its thigh: x to the knee, y to the front. */
function overThigh(me, side) {
  const { bone: b } = me.set.rig;
  const { wp, wq } = me.pose;
  const thigh = side ? b.thighR : b.thighL, hand = side ? b.handR : b.handL;
  const at = ([x, y, z]) => {
    const out = [0, 0, 0];
    rotateBack(out, 0, wq, thigh * 4, x - wp[thigh * 3], y - wp[thigh * 3 + 1], z - wp[thigh * 3 + 2]);
    return out;
  };
  return { wrist: at(wp.subarray(hand * 3, hand * 3 + 3)), tips: [4, 7, 10, 13].map(finger => at(tipOf(me.pose, hand + finger))) };
}

test("hands rest on the legs on every seat, and no arm is stretched for that", () => {
  for (const id of ["m", "f"]) {
    const usual = [];
    for (const height of [0.45, 0.38, 0.55]) {
      const me = somebody(id);
      sitPerson(me, chair({ height, kind: height < 0.4 ? "sofa" : "chair" }), null, true);
      live(me, 1);
      for (const side of [0, 1]) {
        const [x, y] = overThigh(me, side).wrist;
        usual[side] ??= y;
        assert.ok(x > 0 && x < 0.35 && Math.abs(y - usual[side]) < 0.01, `${id}: the hand is ${y} m above the leg on a seat of ${height}, ${usual[side]} m on a chair`);
        const [shoulder, elbow, wrist] = (side ? ["armR", "forearmR", "handR"] : ["armL", "forearmL", "handL"]).map(n => bone(me, n));
        const long = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
        assert.ok(long(shoulder, wrist) < 0.975 * (long(shoulder, elbow) + long(elbow, wrist)), `${id}: a straight arm on a seat of ${height}`);
      }
    }
  }
});

/** Clothes made of two flat pieces, `high` above the bones of the thighs: what studyLap wants to know of a look. */
function apron({ bone: { thighL, thighR } }, high, wide = 0.24) {
  const corners = [0, 1].flatMap(joint => [[-0.1, -0.5], [0.6, -0.5], [0.6, 0.5], [-0.1, 0.5]].map(([x, z]) => ({ joint, x, z: z * wide })));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(corners.flatMap(c => [c.x, high, c.z]), 3));
  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(corners.flatMap(c => [c.joint, 0, 0, 0]), 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(corners.flatMap(() => [1, 0, 0, 0]), 4));
  geometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  const { elements } = new THREE.Matrix4();
  return [geometry, Int16Array.of(thighL, thighR), Float32Array.from([...elements, ...elements])];
}

test("resting hands lie on the clothes, not in them", () => {
  for (const id of ["m", "f"]) {
    for (const high of [0.05, 0.085]) {
      const me = somebody(id);
      embody(me, sets[id], { height: 1.8 }, studyLap(sets[id], ...apron(sets[id].rig, high)));
      sitPerson(me, chair({ height: 0.42, kind: "sofa" }), null, true);
      live(me, 1);
      live(me, 12, () => {
        for (const side of [0, 1]) {
          const { wrist, tips: ends } = overThigh(me, side);
          assert.ok(wrist[1] > high + 0.025, `${id}: a wrist ${wrist[1] - high} m above clothes of ${high}`);
          for (const [, y] of ends) assert.ok(y > high - 0.004, `${id}: a finger ${high - y} m deep in clothes of ${high}`);
        }
      }, 0.1);
    }
  }
});

/** Points on the bones of a leg from joint to joint. */
function along(me, side, from, to) {
  const [a, b] = [from, to].map(n => bone(me, n + (side ? "R" : "L")));
  return Array.from({ length: 11 }, (_, i) => ({ x: a.x + (b.x - a.x) * i / 10, y: a.y + (b.y - a.y) * i / 10, z: a.z + (b.z - a.z) * i / 10 }));
}
const nearest = (some, others) => Math.min(...some.flatMap(a => others.map(b => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z))));

/** The legs that go over the other one: any, but where the ankles are crossed already only the one in front. */
const legsOf = (id) => sets[id].front === null ? [0, 1] : [sets[id].front];

/** Somebody who sits with this leg over the other one (0 left, 1 right, null none), with folded hands or not. */
function rests(id, over, fold, height = 0.45, each = () => {}) {
  const me = somebody(id);
  sitPerson(me, chair({ height }), null, true);
  const keep = (o, f) => () => { Object.assign(me.stance, { over: o, fold: f }); me.restIn = 9; };
  live(me, 1, keep(null, false));
  const lay = keep(over, fold);
  live(me, 2.5, () => { lay(); each(me); });
  return me;
}

test("one leg lies on the other, and both feet are down before anybody gets up", () => {
  for (const id of ["m", "f"]) {
    for (const over of legsOf(id)) {
      for (const height of [0.38, 0.45, 0.55]) {
        let close = 1;
        const me = rests(id, over, false, height, (who) => {
          if (who.cross.share) close = Math.min(close, nearest(along(who, 0, "calf", "foot"), along(who, 1, "calf", "foot")));
        });
        const what = `${id} on ${height}, ${over ? "right" : "left"} leg`;
        const [upper, lower] = [over, 1 - over].map(side => bone(me, side ? "calfR" : "calfL"));
        assert.ok(Math.abs(upper.y - lower.y - 0.14) < 0.02, `${what}: its knee is ${upper.y - lower.y} m above the other one`);
        assert.ok(close > 0.04, `${what}: the shins come as near as ${close} m`);
        assert.ok(Math.min(...sole(me, over).map(p => p.y)) > 0.1, `${what}: the foot hangs in the air`);
        const [heel, ball] = sole(me, 1 - over);
        assert.ok(Math.max(Math.abs(heel.y), Math.abs(ball.y)) < 0.015, `${what}: the other sole is ${heel.y} and ${ball.y} m above the floor`);
        const hips = bone(me, "hips").y;
        sitPerson(me, null);
        let high = 0;
        live(me, 2.5, () => {
          if (bone(me, "hips").y < hips + 0.05 || high) return;
          high = Math.max(...[0, 1].map(side => Math.min(...sole(me, side).map(p => p.y))));
        });
        assert.ok(high < 0.03, `${what}: a foot is ${high} m above the floor when the hips leave the seat`);
      }
    }
  }
});

test("folded hands lie on the legs, one on the other", () => {
  for (const id of ["m", "f"]) {
    for (const over of [null, ...legsOf(id)]) {
      const me = rests(id, over, true);
      const [left, right] = ["handL", "handR"].map(n => bone(me, n));
      const what = `${id}, legs ${over}`;
      assert.ok(right.y - left.y > 0.015 && right.y - left.y < 0.06, `${what}: the right wrist is ${right.y - left.y} m above the left one`);
      assert.ok(flat(left, right) < 0.22, `${what}: ${flat(left, right)} m from wrist to wrist`);
      const thighs = [0, 1].flatMap(side => along(me, side, "thigh", "calf"));
      const near = [0, 1].map((side) => {
        const hand = me.set.rig.bone[side ? "handR" : "handL"];
        return nearest([4, 7, 10, 13].map(finger => toWorld(me, ...tipOf(me.pose, hand + finger))).concat(side ? right : left), thighs);
      });
      assert.ok(Math.min(...near) > LAP[4] - 0.03, `${what}: a hand is ${near} m from the bones, clothes ${LAP[4]} m`);
      assert.ok(near[0] < LAP[4] + 0.03, `${what}: the hand below is ${near[0]} m from the bones, clothes ${LAP[4]} m`);
    }
  }
});

test("people sit in different ways, with crossed legs only where there is room for that", () => {
  const ways = (extra, desk, lap = LAP) => {
    const seen = { crossed: 0, even: 0, folded: 0, apart: 0 };
    for (const actor of ["ayla", "bora", "cem", "deniz"]) {
      const me = somebody("m", actor);
      embody(me, sets.m, { height: 1.8 }, lap);
      sitPerson(me, chair(extra), desk, true);
      live(me, 200, () => {
        seen.crossed += me.cross.share === 1;
        seen.even += me.cross.share === 0;
        seen.folded += me.hands.lap === 1;
        seen.apart += me.hands.lap === 0;
      }, 0.1);
    }
    return seen;
  };
  const free = ways({}, null);
  assert.ok(Math.min(free.crossed, free.even, free.folded, free.apart) > 400, JSON.stringify(free));
  assert.equal(ways({ approach: { x: 2 - 0.3 * Math.sin(1), z: -1 - 0.3 * Math.cos(1) } }, null).crossed, 0, "something stands in front of the seat");
  assert.equal(ways({ desk: true }, DESK).crossed, 0, "the legs are under a table");
  assert.equal(ways({}, null, Float32Array.of(0.1, 0.6, 0.09, 0.72, 0.085, 1)).crossed, 0, "a skirt");
});

test("whoever sits with a phone in one hand rests the other one", () => {
  for (const id of ["m", "f"]) {
    const me = somebody(id);
    sitPerson(me, chair(), null, true);
    live(me, 1);
    me.work = "phone";
    live(me, 1);
    let highest = 0;
    live(me, 6, () => { highest = Math.max(highest, bone(me, "handL").y - bone(me, "thighL").y); });
    assert.ok(highest < 0.27, `${id}: the left hand is up to ${highest} m above the seat`);
    assert.ok(bone(me, "handR").y - bone(me, "handL").y > 0.05, `${id}: the phone is held up`);
  }
});

test("a skirt is known by the cloth between the legs", () => {
  for (const id of ["m", "f"]) {
    const { rig } = sets[id];
    const [trousers, skirt] = [0.12, 0.6].map(wide => studyLap(sets[id], ...apron(rig, 0.08, wide)));
    assert.ok(Math.abs(trousers[4] - 0.08) < 0.005 && !trousers[5], `${id}: ${trousers}`);
    assert.equal(skirt[5], 1, `${id}: ${skirt}`);
  }
});

test("a sheet is held by both hands where nobody has a table", () => {
  for (const id of ["m", "f"]) {
    for (const seat of [null, chair()]) {
      const me = somebody(id);
      if (seat) sitPerson(me, seat, null, true);
      me.work = "read";
      live(me, 2);
      const { at } = me.sheet;
      const face = [0, 0, 0];
      rotate(face, 0, at, 3, 0, 0, 1);
      assert.ok(face[1] > 0.5 && face[2] < -0.2, "its face is turned to the reader");
      for (const arm of [me.set.rig.bone.armL, me.set.rig.bone.armR]) {
        const off = (k) => tipOf(me.pose, arm + k).reduce((sum, v, i) => sum + (v - at[i]) * face[i], 0);
        assert.ok(Math.abs(off(3) - 0.016) < 0.006, `${id}: thumb ${off(3)} m above the paper`);
        assert.ok(off(9) < 0.012, `${id}: a finger pokes through the paper`);
      }
      me.work = "type";              // nobody can without a table, also not when the eyes were about to move on
      me.mind.viewIn = 0;
      live(me, 1.5);
      assert.ok(me.sheet.share < 0.01, "it is put away");
    }
  }
});

test("the table in front of a seat is found where the furniture stands", () => {
  const table = (id, x, z, turn, modelId) => ({ id, modelId, group: { position: { x, y: 3.2, z }, rotation: { y: turn } }, width: 1.6, depth: 0.8, height: 0.76 });
  const items = {
    byId: new Map([table("desk", 5, 2, 0, "masa-calisma"), table("round", 0, 0, Math.PI / 2, "masa-calisma-kucuk"), table("big", 9, 9, 0, "masa-toplanti")].map(t => [t.id, t])),
    seats: new Map(),
  };
  const seat = (id, deskId, x, z, yaw, desk = true) => {
    const s = { id, deskId, desk, x, y: 3.2, z, yaw };
    items.seats.set(id, s);
    return s;
  };
  const near = (found, edge, keys) => {
    assert.ok(Math.abs(found.edge - edge) < 1e-6, `${found.edge} m to the edge`);
    assert.deepEqual([found.surface, found.keys], [0.76, keys]);
  };
  near(tableAt(seat("a", "desk", 5, 2.76, 0), items), 0.36, USUAL.keys);
  near(tableAt(seat("b", "round", 0.8, 0, Math.PI / 2), items), 0.4, USUAL.keys);
  seat("c", "round", -0.8, 0, -Math.PI / 2);
  near(tableAt(items.seats.get("b"), items), 0.4, null);
  near(tableAt(seat("d", "big", 9, 9.8, 0), items), 0.4, null);
  assert.equal(tableAt(seat("e", "desk", 5, 0.9, Math.PI, false), items), null, "visitors do not work");
  assert.equal(tableAt(seat("f", "gone", 5, 0.9, Math.PI), items), null);
});

test("hands and eyes go to the laptop and the mouse, wherever the furniture has put them", () => {
  const items = { byId: new Map([["desk", { group: { position: { x: 5, y: 0, z: 2 }, rotation: { y: 0 } }, width: 1.6, depth: 0.8, height: 0.75, modelId: "masa-calisma" }]]), seats: new Map() };
  const close = (a, b, far, what) => assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < far, `${what}: ${JSON.stringify(a)} instead of ${JSON.stringify(b)}`);
  for (const [z, yaw] of [[2.76, 0], [1.24, Math.PI]]) {        // on both sides of the desk
    const side = yaw ? -1 : 1;
    const keys = { x: 5 - 0.06 * side, z: 2 + 0.15 * side }, mouse = { x: 5 + 0.25 * side, z: 2 + 0.27 * side };
    const seat = chair({ x: 5, z, yaw, desk: true, deskId: "desk", keys, mouse });
    const desk = tableAt(seat, items);
    assert.ok(Math.abs(desk.keys.u - 0.06) < 1e-6 && Math.abs(desk.keys.v - 0.25) < 1e-6, JSON.stringify(desk.keys));
    assert.ok(desk.screen.h < USUAL.screen.h && desk.screen.v > desk.keys.v, "the screen of a laptop is low and near");
    for (const id of ["m", "f"]) {
      const me = somebody(id);
      sitPerson(me, seat, desk, true);
      const point = (arm) => { const [x, y, z] = tipOf(me.pose, me.set.rig.bone[arm] + 6); return toWorld(me, x, y, z); };
      me.work = "type";
      const middle = { x: 0, z: 0 };
      live(me, 8, () => {
        me.hands.task = "keys";
        if (!me.pose) return;
        const [l, r] = [point("armL"), point("armR")];
        middle.x += (l.x + r.x) / 2 / (8 / FRAME);
        middle.z += (l.z + r.z) / 2 / (8 / FRAME);
      });
      close(middle, keys, 0.045, `${id}: index fingers`);
      me.work = null;
      live(me, 2);
      close(point("armR"), mouse, 0.1, `${id}: hand on the mouse`);
    }
  }
  const tell = (more) => tableAt(chair({ x: 5, z: 2.76, yaw: 0, desk: true, deskId: "desk", ...more }), items);
  assert.equal(tell({ keys: null }).keys, null, "a desk without a computer");
  assert.equal(tell({ keys: { x: 5.42, z: 2.15 } }).keys, null, "nobody types on a laptop at the end of the desk");
  assert.equal(tell({ keys: { x: 5, z: 1.85 } }).keys, null, "nor on one that belongs to the other side");
  assert.deepEqual([tell({ mouse: null }).mouse, tell({ mouse: null }).keys], [null, USUAL.keys]);
});

test("a seated person waves with one hand, stays seated and puts the hand back", () => {
  const me = somebody("m");
  sitPerson(me, chair(), null, true);
  live(me, 1);
  const before = bone(me, "handR").y;
  let highest = 0;
  actPerson(me, "wave");
  live(me, 2.5, () => { highest = Math.max(highest, bone(me, "handR").y); });
  live(me, 3);
  assert.ok(highest > before + 0.4, `hand rises from ${before} to ${highest}`);
  assert.ok(Math.abs(bone(me, "handR").y - before) < 0.12);
  assert.equal(me.stage, "seated");
});

test("whoever waves bends the elbow and swings the hand beside the head, on his feet and on a chair", () => {
  for (const id of ["m", "f"]) {
    for (const seated of [false, true]) {
      const me = somebody(id);
      if (seated) sitPerson(me, chair({ yaw: 0 }), null, true);
      live(me, 1);
      let up = 0, turns = 0, last = 0, way = 0;
      actPerson(me, "wave");
      live(me, 3, () => {
        const [shoulder, elbow, wrist] = ["armR", "forearmR", "handR"].map(n => bone(me, n));
        const long = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
        if (wrist.y < shoulder.y) return;
        up += FRAME;
        assert.ok(long(shoulder, wrist) < 0.85 * (long(shoulder, elbow) + long(elbow, wrist)), `${id}: a stretched arm at ${up} s`);
        if (Math.sign(wrist.x - last) === -way) turns += 1;
        way = Math.sign(wrist.x - last) || way;
        last = wrist.x;
      });
      assert.ok(up > 1 && turns >= 5, `${id}: the hand is up for ${up} s and turns back ${turns} times`);
    }
  }
});

test("hands never snap, whatever comes in the middle of something else", () => {
  for (const id of ["m", "f"]) {
    for (const where of ["on his feet", "on a sofa", "at a desk"]) {
      const me = somebody(id);
      const desk = where === "at a desk";
      if (where !== "on his feet") sitPerson(me, chair({ yaw: 0, desk }), desk ? DESK : null, true);
      live(me, 1);
      let last = null, fastest = 0;
      const look = () => {
        const now = ["handL", "handR"].map(n => bone(me, n));
        if (last) now.forEach((p, i) => { fastest = Math.max(fastest, Math.hypot(p.x - last[i].x, p.y - last[i].y, p.z - last[i].z) / FRAME); });
        last = now;
      };
      for (const act of ["wave", "wave", "clap", "clap", null, "cheer", "drink", null, "point", "greet", "greet"]) {
        if (act) actPerson(me, act);
        else talkPerson(me, 2);
        live(me, act ? 1.1 : 2.5, look);
      }
      assert.ok(fastest < 7, `${id} ${where}: a hand moves with ${fastest} m/s`);
    }
  }
});

test("hands move when somebody talks on a sofa, and none of them hangs down beside it", () => {
  for (const id of ["m", "f"]) {
    const me = somebody(id);
    sitPerson(me, chair({ height: 0.42, kind: "sofa" }), null, true);
    live(me, 1);
    const hands = () => ["handL", "handR"].map(n => bone(me, n));
    const lap = () => [["thighL", "calfL"], ["thighR", "calfR"]].map(([hip, knee]) => (bone(me, hip).y + bone(me, knee).y) / 2);
    const rest = hands();
    let lowest = 1, still = 0, longest = 0;
    talkPerson(me, 40);
    live(me, 40, () => {
      const far = hands().map((p, i) => Math.hypot(p.x - rest[i].x, p.y - rest[i].y, p.z - rest[i].z));
      still = Math.max(...far) > 0.08 ? 0 : still + FRAME;
      longest = Math.max(longest, still);
      const thighs = lap();
      hands().forEach((p, i) => { lowest = Math.min(lowest, p.y - thighs[i]); });
    });
    assert.ok(longest < 8, `${id}: no hand moves for ${longest} s`);
    assert.ok(lowest > 0.03, `${id}: a hand is only ${lowest} m above the bone of the thigh`);
  }
});

test("nobody talks with the hands under the table", () => {
  for (const id of ["m", "f"]) {
    const me = somebody(id);
    sitPerson(me, chair({ yaw: 0, desk: true }), DESK, true);
    live(me, 1);
    let lowest = 1, highest = 0;
    talkPerson(me, 40);
    live(me, 40, () => {
      const heights = ["handL", "handR"].map(n => bone(me, n).y - DESK.surface);
      lowest = Math.min(lowest, ...heights);
      highest = Math.max(highest, ...heights);
    });
    assert.ok(lowest > 0.02 && highest > 0.2, `${id}: hands ${lowest} to ${highest} m above the table`);
  }
});

test("every action of the contract exists for everybody and comes to an end", () => {
  assert.deepEqual(Object.keys(ACTS).sort(), ["cheer", "clap", "dance", "drink", "greet", "laugh", "nod", "point", "shake", "shrug", "think", "wave"]);
  for (const id of ["m", "f"]) {
    for (const name of Object.keys(ACTS)) {
      const me = somebody(id);
      const busy = () => Boolean(me.act) || me.sign.time < 2;
      actPerson(me, name);
      assert.ok(busy(), `${id} cannot ${name}`);
      live(me, 16, () => {}, 0.1);
      assert.ok(!busy(), `${id} does not stop to ${name}`);
    }
  }
});

test("talking moves mouth and hands, and eyes blink", () => {
  const me = somebody("f");
  live(me, 1);
  const still = bone(me, "handR").y;
  let highest = 0, voices = 0, quiet = 0, blinks = 0;
  talkPerson(me, 9);
  live(me, 9, () => {
    highest = Math.max(highest, bone(me, "handR").y, bone(me, "handL").y);
    if (me.voice > 0.5) voices += FRAME;
    if (me.voice < 0.2) quiet += FRAME;
    if (me.lid > 0.9) blinks += 1;
  });
  assert.ok(highest > still + 0.15, "no gesture");
  assert.ok(voices > 4 && quiet > 0.4, `speaks ${voices} s, pauses ${quiet} s`);
  assert.ok(blinks > 0);
  live(me, 2);
  assert.ok(me.voice < 0.01, "the mouth is closed again");
});

test("a voice moves the hands too: it is announced in pieces, with pauses for breath", () => {
  const me = somebody("m");
  live(me, 1);
  const still = bone(me, "handR").y;
  let highest = 0, time = 0;
  live(me, 8, () => {
    time += FRAME;
    if (time % 0.1 < FRAME && time % 2.5 < 2) talkPerson(me, 0.5);
    highest = Math.max(highest, bone(me, "handR").y, bone(me, "handL").y);
  });
  assert.ok(highest > still + 0.15, "no gesture");
  live(me, 2.5);
  assert.ok(bone(me, "handR").y < still + 0.05 && bone(me, "handL").y < still + 0.05, "the hands hang again");
});

test("the head turns to whom it looks at, but not over the shoulder", () => {
  const me = somebody("m");
  live(me, 1);
  const gaze = () => {
    const h = me.set.rig.bone.head * 4, v = [0, 0, 0];
    rotate(v, 0, me.pose.wq, h, 0, 1, 0);
    return Math.atan2(v[0], v[2]);       // to the left, against the body
  };
  me.looking = true;
  me.target = [-2, 1.6, -2];             // half left of somebody who looks along -z
  live(me, 2);
  assert.ok(gaze() > 0.5 && gaze() < 1.05, `turned by ${gaze()}`);
  me.target = [0.1, 1.6, 3];             // behind him
  live(me, 2);
  assert.ok(Math.abs(gaze()) < 0.5, `turned by ${gaze()}`);
});

test("the eyes meet the point somebody looks at, and the head stays level", () => {
  for (const id of ["m", "f"]) {
    const me = somebody(id);
    sitPerson(me, chair({ x: 0, z: 0, yaw: 0 }), null, true);
    live(me, 1);
    const { head, eyeL, eyeR } = me.set.rig.bone;
    me.looking = true;
    me.target = [-1.2, 1.5, -1.2];
    live(me, 2);
    let off = 0, tilt = 0, n = 0;
    live(me, 6, () => {
      const { wp, wq } = me.pose;
      const eye = toWorld(me, ...[0, 1, 2].map(k => (wp[eyeL * 3 + k] + wp[eyeR * 3 + k]) / 2));
      const v = [0, 0, 0, 0, 0, 0];
      rotate(v, 0, wq, eyeL * 4, 1, 0, 0);
      rotate(v, 3, wq, head * 4, 0, 0, 1);
      const want = [me.target[0] - eye.x, me.target[1] - eye.y, me.target[2] - eye.z];
      off += Math.acos((-v[0] * want[0] + v[1] * want[1] - v[2] * want[2]) / Math.hypot(...want));
      tilt = Math.max(tilt, Math.abs(Math.asin(v[4])));
      n += 1;
    });
    assert.ok(off / n < 0.09, `the eyes miss by ${off / n}`);
    assert.ok(tilt < 0.15, `the head is tilted by ${tilt}`);
    // a nod still shows
    let low = 9, high = -9;
    actPerson(me, "nod");
    live(me, 1.5, () => {
      const v = [0, 0, 0];
      rotate(v, 0, me.pose.wq, head * 4, 0, 1, 0);
      low = Math.min(low, v[1]);
      high = Math.max(high, v[1]);
    });
    assert.ok(high - low > 0.12, `nods by ${high - low}`);
  }
});

test("nobody at a table stares at it: the neck makes up for the back, and whoever speaks or waves looks up from the work", () => {
  for (const id of ["m", "f"]) {
    const { rig: { bone: { head } }, face } = sets[id];
    // how far up a face points, in radians: the middle of all moments
    const facing = (work, during) => {
      const me = somebody(id);
      sitPerson(me, chair(), { ...TABLE, edge: 0.42 }, true);
      me.work = work;
      live(me, 2);
      const all = [], v = [0, 0, 0];
      live(me, 8, () => {
        during?.(me);
        rotate(v, 0, me.pose.wq, head * 4, face[0], face[1], 0);
        all.push(Math.asin(v[1]));
      });
      return all.sort((a, b) => a - b)[all.length >> 1];
    };
    for (const [what, up] of Object.entries({
      nothing: facing(null), work: facing("type"), speech: facing("read", me => talkPerson(me, 0.5)),
      waving: facing("read", (me) => { if (!me.act) actPerson(me, "wave"); }),
    })) assert.ok(up > -0.22 && up < 0.15, `${id}, ${what}: ${up}`);
  }
});

test("whoever looks at somebody's head keeps looking at him when he sits down or walks on", () => {
  const me = somebody("m"), other = somebody("f", "deniz");
  placePerson(other, { x: 0.5, y: 0, z: -2, yaw: 3 });
  const both = (seconds) => live(me, seconds, () => { tickPerson(other, FRAME); });
  both(0.5);
  lookPerson(me, { x: other.x, y: tallPerson(other), z: other.z }, [me, other]);
  sitPerson(other, chair({ x: 0.9, z: -2.4, yaw: 3 }), null, false);
  both(5);
  assert.equal(other.stage, "seated");
  assert.ok(flat({ x: me.target[0], z: me.target[2] }, other) < 0.12);
  assert.ok(me.target[1] > 1 && me.target[1] < 1.4, `the eyes are ${me.target[1]} m high`);
  lookPerson(me, { x: 0, y: 0.8, z: -1 }, [me, other]);      // a thing
  both(0.1);
  assert.deepEqual(me.target, [0, 0.8, -1]);
});

test("a frame of no length does no harm", () => {
  const me = somebody("m");
  tickPerson(me, 0);
  sitPerson(me, chair(), null, false);
  live(me, 6, () => tickPerson(me, 0));
  assert.equal(me.stage, "seated");
  assert.ok(me.pose.wp.every(Number.isFinite) && me.pose.wq.every(Number.isFinite), "every bone has a place");
});

test("no change of clip makes a body jump", () => {
  const me = somebody("m");
  const seat = chair({ x: 0, z: -2.2, yaw: 0, approach: { x: 0, z: -2.9 } });
  let last = null, fastest = 0;
  const look = () => {
    const now = ["head", "handL", "handR", "chest"].map(n => bone(me, n));
    if (last) now.forEach((p, i) => { fastest = Math.max(fastest, Math.hypot(p.x - last[i].x, p.y - last[i].y, p.z - last[i].z) / FRAME); });
    last = now;
  };
  live(me, 0.5);
  let z = 0;
  const walk = () => { look(); z -= 1.8 * FRAME; placePerson(me, { x: 0, y: 0, z, yaw: 0 }); };
  live(me, 1.4, walk);
  actPerson(me, "wave");
  live(me, 0.5, look);
  sitPerson(me, seat, null, false);
  live(me, 5, look);
  actPerson(me, "clap");
  live(me, 1, look);
  sitPerson(me, null, null, false);
  live(me, 4, look);
  assert.ok(fastest < 7, `something moves with ${fastest} m/s`);
});

// ---- the whole module -------------------------------------------------------------------------------------------

async function city({ settings = {} } = {}) {
  const quality = { settings: { shadows: 2048, pbr: true, normalMaps: true, anisotropy: 4, humanFps: 60, fullHumans: 10, ...settings } };
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 200);
  camera.position.set(0, 1.6, 4);
  const world = { scene: new THREE.Scene(), camera, quality, core: { quality, renderer: {}, useEnvironment() {} }, items: { byId: new Map() } };
  const humans = createHumans(world);
  let now = 0;
  const run = (seconds, each = () => {}, dt = FRAME) => {
    for (let t = 0; t < seconds; t += dt) { now += dt; each(); humans.update(dt, now, camera.position); }
  };
  return { world, humans, camera, run };
}
const body = (human) => human.root.children.find(c => c.isGroup);
/** Waits until the clothes of a person are loaded. */
async function dressed(human, look) {
  for (let i = 0; i < 400 && !(body(human) && (!look || human.look === look)); i += 1) await new Promise(done => setTimeout(done, 5));
  assert.ok(body(human), "never appears");
}

test("everybody has a look, always the same one, and the looks are spread", async () => {
  const { humans } = await city();
  assert.equal(humans.defaultLook("ayla"), null, "nobody knows before the list has arrived");
  await humans.ready;
  const looks = humans.looks();
  assert.equal(looks.length, manifest.looks.length);
  assert.ok(looks.every(l => l.id && l.label && l.thumb.startsWith("/web/assets/humans/")));
  const chosen = new Set(Array.from({ length: 80 }, (_, i) => humans.defaultLook(`kisi${i}`)));
  assert.ok(chosen.size > looks.length * 0.8, `${chosen.size} different looks`);
  assert.equal(humans.defaultLook("ayla"), humans.defaultLook("ayla"));
});

test("nobody called Ayşe looks like a man, and names that can be both may look like either", async () => {
  const { humans } = await city();
  await humans.ready;
  const kinds = (...names) => [...new Set(names.map(n => manifest.looks.find(l => l.id === humans.defaultLook(n)).set))].sort().join("");
  assert.equal(kinds("Ayşe", "AYŞE", "ayse yılmaz", "İnci", "Işıl", "zeynep-hanim", "Gül", "Elif", "Merve"), "f");
  assert.equal(kinds("Mehmet", "İbrahim", "ibrahim", "omer", "Ömer Can", "ÜMİT", "Ali", "Mustafa", "hasan2"), "m");
  assert.equal(kinds("Derya", "Umut", "Bilge", "Evren", "İlkay", "Özgür", "Olcay", "Deniz"), "fm");
});

test("nobody waits for the body of somebody who has left", async () => {
  const { humans } = await city();
  const human = humans.spawn({ actor: "ayla", kind: "visitor", look: "m01" });
  human.dispose();
  await human.ready;
  assert.equal(body(human), undefined);
});

test("a person is invisible until clothes and pose are there, then stands where the others put him", async () => {
  const { humans, run, world } = await city();
  const human = humans.spawn({ actor: "ayla", kind: "visitor", look: "m01" });
  human.place({ x: 1, y: 0, z: 2, yaw: 0.5 });
  run(0.1);
  assert.equal(body(human), undefined);
  await human.ready;
  assert.ok(body(human), "the body is there when the promise is kept");
  assert.equal(body(human).visible, false, "no body in the pose of the model file");
  run(0.05);
  assert.equal(body(human).visible, true);
  assert.deepEqual([human.root.position.x, human.root.position.z], [1, 2]);
  assert.equal(human.hit.userData.person.actor, "ayla");
  const top = human.head(new THREE.Vector3());
  assert.ok(top.y > 1.6 && top.y < 2.1, `label at ${top.y}`);
  human.dispose();
  assert.equal(human.root.parent, null);
  assert.ok(!world.scene.children.includes(human.root));
});

test("somebody whom nobody sees sits down all the same", async () => {
  const { humans, run } = await city();
  await humans.ready;
  const human = humans.spawn({ actor: "ayla", kind: "human", look: "f01" });
  human.place({ x: 0, y: 0, z: 0, yaw: 0 });
  await dressed(human);
  human.setVisible(false);
  const seat = chair({ x: 0, z: -1, yaw: 0, approach: { x: 0, z: -1.7 } });
  const sitting = human.sit(seat);
  run(6);
  assert.equal(await sitting, true);
  assert.equal(human.seated, true);
  assert.deepEqual([human.root.position.x, human.root.position.z], [0, -1]);
  const seated = human.head(new THREE.Vector3()).y;
  await human.sit(null, { instant: true });
  run(0.1);
  assert.ok(human.head(new THREE.Vector3()).y > seated + 0.2, "the label comes up again");
});

test("whoever leaves while I look away is not seen any more where he was", async () => {
  const { humans, run, camera, world } = await city();
  await humans.ready;
  const human = humans.spawn({ actor: "ayla", kind: "visitor", look: "f01" });
  let z = -6;
  const walk = (speed) => () => { z += speed * FRAME; human.place({ x: 0, y: 0, z, yaw: 0 }); human.move({ speed: Math.abs(speed), mode: speed ? "walk" : "stand" }); };
  await dressed(human);
  run(0.5, walk(0));
  assert.equal(human.root.position.z, -6);
  const shadows = world.scene.children.find(c => c.isInstancedMesh);
  assert.ok(shadows.count > 0);
  camera.rotation.y = Math.PI;               // I turn round, and she goes from the door to the desk
  run(8, walk(-1.4));
  assert.ok(Math.abs(human.root.position.z - z) < 0.01, `stands at ${human.root.position.z} instead of ${z}`);
  assert.ok(Math.abs(human.head(new THREE.Vector3()).z - z) < 0.01, "her name goes with her");
  assert.equal(shadows.count, 0, "nor does a shadow stay");
  camera.rotation.y = 0;
  run(FRAME, walk(-1.4));
  assert.ok(Math.abs(human.root.position.z - z) < 0.03);
});

test("feet do not stay behind when somebody was out of the picture for a moment", async () => {
  const { humans, run, camera, world } = await city();
  await humans.ready;
  const human = humans.spawn({ actor: "ayla", kind: "visitor", look: "m01" });
  let x = -2;
  const walk = () => { x += 1.6 * FRAME; human.place({ x, y: 0, z: -1, yaw: -Math.PI / 2 }); human.move({ speed: 1.6, mode: "walk" }); };
  const shadows = world.scene.children.find(c => c.isInstancedMesh);     // of the body and of both shoes
  const at = new THREE.Matrix4();
  let stride = 0;
  const measure = () => {
    for (let i = 0; i < shadows.count; i += 1) {
      shadows.getMatrixAt(i, at);
      stride = Math.max(stride, Math.abs(at.elements[12] - human.root.position.x));
    }
  };
  await dressed(human);
  run(1, walk);
  run(1, () => { walk(); measure(); });
  const usual = stride;
  assert.ok(usual > 0.2 && usual < 0.6, `steps of ${usual} m`);
  camera.rotation.y = Math.PI;
  run(0.35, walk);
  camera.rotation.y = 0;
  run(FRAME, walk);
  run(0.3, () => { walk(); measure(); });
  assert.ok(stride < usual + 0.05, `a foot is ${stride} m away, usually ${usual} m`);
});

test("far people move less often, and nobody behind the viewer costs a pose", async () => {
  const { humans, run, camera } = await city({ settings: { fullHumans: 3 } });
  await humans.ready;
  const place = (z) => {
    const human = humans.spawn({ actor: `at${z}`, kind: "human", look: "m01" });
    human.place({ x: 0, y: 0, z, yaw: 0 });
    return human;
  };
  const near = place(0), far = place(-30), behind = place(14);
  await Promise.all([near, far, behind].map(h => dressed(h)));
  run(0.5);
  const poses = (h) => { const { boneTexture } = body(h).children[0].skeleton; return () => boneTexture.version; };
  const count = [near, far, behind].map(poses);
  // the texture is only marked when three.js draws; here the marks are counted by hand
  const draw = () => [near, far, behind].forEach(h => body(h).children[0].skeleton.update());
  draw();
  const before = count.map(c => c());
  run(1, draw);
  const [a, b, c] = count.map((f, i) => f() - before[i]);
  assert.ok(a >= 58, `near: ${a}`);
  assert.ok(b >= 8 && b <= 20, `far: ${b}`);
  assert.equal(c, 0, "behind the viewer");
  assert.ok(body(far).children.some(m => m.name === "far" && m.visible), "far people have the simple body");
  assert.ok(body(near).children.some(m => m.name.startsWith("near") && m.visible));
  camera.position.set(0, 1.6, -26);
  run(0.1);
  assert.ok(!body(far).children.some(m => m.name === "far" && m.visible), "now it is near");
});

test("whoever comes near has a face from the first picture on", async () => {
  const { humans, run, camera } = await city();
  await humans.ready;
  const human = humans.spawn({ actor: "ayla", kind: "human", look: "m01" });
  human.place({ x: 0, y: 0, z: -30, yaw: 0 });
  await dressed(human);
  const { skeleton } = body(human).children[0];
  const isNear = () => body(human).children.some(m => m.name.startsWith("near") && m.visible);
  for (let i = 0; i < 8; i += 1) {
    camera.position.set(0, 1.6, -17);
    run(0.3 + i * FRAME);
    skeleton.update();                 // marks the texture if the bones have moved since the last time
    assert.ok(!isNear(), "far away one sees the simple body");
    const { version } = skeleton.boneTexture;
    camera.position.set(0, 1.6, -19);
    run(FRAME);
    skeleton.update();
    assert.ok(isNear());
    assert.ok(skeleton.boneTexture.version > version, "the detailed body is shown with the bones of the simple one");
  }
});

test("another look replaces the clothes without a gap", async () => {
  const { humans, run } = await city();
  await humans.ready;
  const human = humans.spawn({ actor: "ayla", kind: "human", look: "m01" });
  human.place({ x: 0, y: 0, z: 0, yaw: 0 });
  await dressed(human);
  run(0.1);
  const old = body(human);
  human.setLook("f02");
  for (let i = 0; i < 400 && body(human) === old; i += 1) {
    assert.equal(old.visible, true, "keeps the old clothes until the new ones are there");
    await new Promise(done => setTimeout(done, 5));
    run(FRAME);
  }
  run(FRAME);
  assert.notEqual(body(human), old);
  assert.equal(body(human).visible, true);
  assert.equal(human.look, "f02");
});
