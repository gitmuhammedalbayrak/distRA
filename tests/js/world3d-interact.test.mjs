import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createInteract, lockedDoors, nearestThing } from "../../distra/web/js/world3d/interact.js";
import { PLINTH, planWorld } from "../../distra/web/js/world3d/layout.js";
import { openPage, press } from "./page.mjs";

const thing = (id, x, z, radius = 0.4) => ({ id, x, z, radius });

test("without aiming, the thing in front and in reach is meant", () => {
  const me = { x: 0, z: 0, yaw: 0 };  // looks toward -z
  assert.equal(nearestThing(me, [thing("front", 0.2, -1.2), thing("behind", 0, 1.2), thing("far", 0, -3)]).id, "front");
  assert.equal(nearestThing(me, [thing("behind", 0, 1.3)]), null);
  assert.equal(nearestThing(me, [thing("touching", 0, 0.5)]).id, "touching");
  assert.equal(nearestThing({ ...me, yaw: Math.PI }, [thing("front", 0, -1.2), thing("behind", 0, 1.2)]).id, "behind");
  assert.equal(nearestThing(me, []), null);
});

test("one is told at a locked door that it is locked", () => {
  const house = (x) => ({ node_type: "bina", site: { x, z: 0 }, floorplan: { min_x: -9, max_x: 9, min_z: -4, max_z: 4 }, street_door: { x: 3 } });
  const open = { ...house(0), id: "a", name: "a", floors: [{ id: "a0", rooms: [{ id: "a1", name: "oda", bounds: { width: 18, center_x: 0, center_z: 0 } }] }] };
  const plan = planWorld([open], { river_z: -30, front_z: 4, closed: [{ ...house(40), index: 1, floors: [{ closed: [[-9, 9]] }] }] });
  assert.deepEqual(lockedDoors(plan, { x: 42, z: 5 }), [{ x: 43, y: PLINTH, z: 4.15, empty: false }]);
  assert.deepEqual(lockedDoors(plan, { x: 3, z: 5 }), [], "this one is open");
  assert.deepEqual(lockedDoors(plan, { x: 20, z: 5 }), [], "too far away");
});

test("the hint names the key, and is a button where there are only fingers", async () => {
  globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
  const { createWorld } = await import("../../distra/web/js/world3d/world.js");
  for (const touch of [false, true]) {
    const page = openPage({ touch });
    const world = createWorld({
      core: { quality: { settings: {} }, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), renderer: { domElement: document.createElement("canvas") }, size: { x: 390, y: 844 } },
      materials: {}, container: page, state: { viewer_actor: "deniz", local_actor: "deniz", layout_rev: 1 },
    });
    const done = [];
    world.plan = { rooms: {}, houses: [] };
    world.people = { list: () => [] };
    world.sync = { seats: new Map(), you: "deniz" };
    const desk = { roomId: null, width: 1, depth: 1, x: 0, z: 0, group: { userData: { target: { kind: "masa", id: "m1" } } } };
    world.items = { hitTargets: [], byId: new Map([["m1", desk]]), seats: new Map() };
    world.player = { position: new THREE.Vector3(), body: { yaw: 0 }, yaw: 0, camMode: "tps", roomId: "ofis", seat: { deskId: "m1" }, stand: () => done.push("stand") };
    world.plan.rooms.ofis = { x: 0, y: 0, z: 0 };
    desk.roomId = "ofis";
    const interact = createInteract(world);
    interact.on("masa", { label: () => "Masayı aç", run: () => done.push("desk") });
    interact.update(0.1, 1000);
    const hint = document.getElementById("twin3d-hud");
    const buttons = [...hint.children].filter(node => node.localName === "button");
    assert.equal(hint.hidden, false);
    if (touch) {
      assert.deepEqual(buttons.map(b => b.textContent), ["Masayı aç", "Kalk"]);
      buttons.forEach(b => b.click());
    } else {
      assert.deepEqual([...hint.children].map(node => [node.localName, node.textContent]), [["kbd", "E"], ["span", "Masayı aç"], ["kbd", "Boşluk"], ["span", "Kalk"]]);
      press("KeyE");
    }
    await null;
    assert.deepEqual(done, touch ? ["desk", "stand"] : ["desk"]);
    world.hud.panel({ id: "defter", title: "Defter" }).open();
    interact.update(0.1, 2000);
    assert.equal(hint.hidden, true, "a window has its own buttons");
    interact.dispose();
  }
});
