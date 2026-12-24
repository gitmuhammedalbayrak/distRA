// Edit mode as one uses it: things are moved with keys and buttons, and changes are taken back, in one office with a
// made-up city that can be slow, refuse or be out of reach.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

import { placeBack, takeBack, told } from "../../distra/web/js/world3d/edit-undo.js";
import { planWorld } from "../../distra/web/js/world3d/layout.js";
import { makeWay } from "../../distra/web/js/world3d/placement.js";
import { openPage, press, stopClock } from "./page.mjs";

globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
const clock = stopClock();
const button = id => document.getElementById(`btn-edit-${id}`);
const refusal = (text) => Object.assign(new Error(text), { status: 400 });
const WEB = new URL("../../distra/web/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("assets/furniture/manifest.json", WEB)));
/** Draws nothing. */
const pen = new Proxy({ measureText: () => ({ width: 100 }), createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }) }, { get: (known, key) => known[key] ?? (() => {}), set: () => true });

let runs = 0;
/**
 * The office with edit mode switched on. `moves`: the places that the city was asked for; `city.answer` may throw or wait,
 * `city.place` is what it says to a place beforehand. prepare: puts something real into the world, see below.
 */
async function office(prepare = () => {}) {
  const page = openPage();
  const { createWorld } = await import("../../distra/web/js/world3d/world.js");
  const { createEdit } = await import(`../../distra/web/js/world3d/edit.js?${runs += 1}`);     // each with a list of changes of its own
  const thing = (id, kind, model, x, z, more) => ({ id, name: id, kind, model_id: model, material: "mese", surface: "floor", support_id: null, x, y: 0, z, rot_y: 0, width: 0.5, depth: 0.5, height: 0.8, ...more });
  const room = {
    id: "oda", name: "ofis", dolaps: [], evraks: [thing("rapor", "evrak", "evrak-yaprak", -1, -2, { surface: "tabletop", support_id: "masa", y: 0.75, width: 0.35, depth: 0.28 })],
    masas: [thing("masa", "masa", "masa-calisma-kucuk", -1, -2, { width: 1.2, depth: 0.7, supports_tabletop: true })], decor: [thing("bitki", "decor", "bitki", 0, 1), thing("koltuk", "decor", "koltuk-tekli", 0, 2.5)],
  };
  const all = () => [...room.masas, ...room.evraks, ...room.decor];
  const dom = document.createElement("canvas");
  page.append(dom);
  const world = createWorld({
    core: {
      quality: { settings: { name: "low", shadows: 0, anisotropy: 1 } }, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), renderer: { domElement: dom },
      sunDir: new THREE.Vector3(1, 1, 1), size: { x: 1280, y: 720 }, useEnvironment() {}, compile: async () => {},
    },
    materials: { plain: () => new THREE.MeshBasicMaterial(), copyOf: m => m.clone(), preload: async () => {} }, container: page, state: { viewer_actor: "deniz", local_actor: "deniz" },
  });
  const city = { answer: async () => {}, place: { valid: true } };
  const moves = [];
  const toasts = [];
  world.hud.toast = text => toasts.push(text);
  world.api = async (url, body) => {
    if (url.endsWith("/validate")) return city.place;
    if (!url.endsWith("/item/move")) return { items: [], materials: {}, categories: [], buildings: [] };
    moves.push([body.item_id, body.x, body.z, body.rot_y]);
    await city.answer(body);
    return { item: Object.assign(all().find(t => t.id === body.item_id), { x: body.x, z: body.z, rot_y: body.rot_y }) };
  };
  world.plan = planWorld([{ id: "ev", name: "ev", node_type: "bina", land_index: 0, floors: [{ id: "kat", name: "kat-1", rooms: [room] }] }]);
  const byId = new Map();
  const draw = () => {
    const groups = new Map([...byId].map(([id, item]) => [id, item.group]));
    byId.clear();
    all().forEach(d => byId.set(d.id, { id: d.id, roomId: "oda", data: { ...d }, group: groups.get(d.id) || new THREE.Group() }));
  };
  draw();
  Object.assign(world, {
    items: {
      byId, hitTargets: [], dataOf: () => room, rebuildRoom: draw, moveVisual: (id, { x, z, rotY }) => Object.assign(byId.get(id).data, { x, z, rot_y: rotY }),
      copyOf: () => ({ group: new THREE.Group(), loaded: Promise.resolve(), carry() {}, leaveOut() {}, dispose() {} }),
    },
    furniture: { build: () => new THREE.Group(), wipe() {}, info: () => null, ready: Promise.resolve() },
    player: { roomId: "oda", position: new THREE.Vector3(), yaw: 0, camMode: "tps", seat: null, top: {} }, topview: { floor: 0 }, news: { shown: false },
    people: { list: () => [] }, walls: { ray: () => 40 },
    async reload() { draw(); world.bus.emit("items"); },
  });
  HTMLElement.prototype.getContext = () => pen;
  await prepare(world, room);
  const edit = world.edit = createEdit(world);
  edit.enter();
  const at = (id) => { const { x, z, rot_y: turn } = byId.get(id).data; return [x, z, turn].map(n => Math.round(n * 100) / 100); };
  return { world, edit, city, room, moves, toasts, at, bar: () => document.getElementById("twin3d-edit-bar").textContent };
}
/** The real items.js, every model is a box. The page has to be drawn with world.look() then. */
async function realItems(world, room) {
  const { createItems } = await import("../../distra/web/js/world3d/items.js");
  globalThis.fetch = async () => ({ ok: false, status: 404 });
  const [geometry, material] = [new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()];
  Object.assign(world.furniture, {
    info: id => manifest[id] || null,
    build() {
      const lod = new THREE.LOD();
      for (const far of [0, 10]) lod.addLevel(new THREE.Group().add(new THREE.Mesh(geometry, material)), far);
      return Object.assign(new THREE.Group().add(lod), { userData: { loaded: Promise.resolve() } });
    },
  });
  world.items = createItems(world);
  world.reload = async () => { world.items.rebuildRoom("oda", structuredClone(room)); world.bus.emit("items"); };
  const { x, y, z } = world.plan.rooms.oda;
  world.camera.position.set(x, y + 1.6, z + 2);
  world.look = (now) => {
    world.edit.update(0.1, now);
    world.items.update(0.1, now, world.camera.position);
  };
}
/** The real models of the furniture, in plain colours. */
async function realModels(world) {
  const { createFurniture } = await import("../../distra/web/js/world3d/furniture-models.js");
  globalThis.self = globalThis;
  globalThis.fetch = async url => new Response(await readFile(new URL(url.slice(5), WEB)));
  globalThis.createImageBitmap = async () => ({ width: 4, height: 4, close() {} });
  const material = () => new THREE.MeshStandardMaterial();
  Object.assign(world.materials, { plain: material, surface: material, palette: material, glass: material });
  world.furniture = createFurniture(world);
  await world.furniture.ready;
}
/** How often desk, chair, paper, mouse, pencils and cup are drawn now, in the room and in the hand together, and whether one would sit on that chair. */
function atDesk({ scene, camera, items }) {
  const drawn = [];
  const chair = new THREE.Box3();
  scene.updateMatrixWorld(true);
  scene.traverse((o) => { if (o.isLOD) o.update(camera); });
  scene.traverseVisible(({ geometry, matrixWorld, userData: { spans = [] } }) => {
    for (const { id, start, count } of spans) {
      const corners = geometry.index.array.subarray(start, start + count);
      if (!corners.some(Boolean)) continue;                  // left out
      drawn.push(id.replace(/\d+$/, ""));
      if (id === "masa/s0") corners.forEach(i => chair.expandByPoint(new THREE.Vector3().fromBufferAttribute(geometry.attributes.position, i).applyMatrix4(matrixWorld)));
    }
  });
  const seat = items.seats.get("masa:0");
  const middle = chair.getCenter(new THREE.Vector3());
  const counts = ["masa", "masa/s", "rapor", "masa/ek-fare", "masa/ek-kalemlik", "masa/ek-kupa"].map(kind => drawn.filter(id => id === kind).length);
  return [...counts, Math.hypot(seat.x - middle.x, seat.z - middle.z) < 0.02 ? "on it" : "beside it"].join(" ");
}
const ALL = "1 1 1 1 1 1 on it";
/** Looks at the office from above; returns a mouse for the height of a table top: mouse(type of the event, x, z in the world). */
async function fromAbove({ camera, dom, items, player, plan: { rooms: { oda } }, look }) {
  player.camMode = "topdown";
  items.setView({ floor: 0 });
  dom.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 1000 });
  camera.up.set(0, 0, -1);
  camera.position.set(oda.x, oda.y + 20, oda.z);
  camera.lookAt(oda.x, oda.y, oda.z);
  camera.updateMatrixWorld();
  await clock.pass(1000, look);
  return (type, x, z) => {
    const at = new THREE.Vector3(x, oda.y + 0.8, z).project(camera);
    dom.dispatchEvent(new CustomEvent(type, { pointerId: 1, pointerType: "mouse", button: 0, clientX: (at.x + 1) * 500, clientY: (1 - at.y) * 500 }));
  };
}
/** Takes the front right corner of the office in the view from above: to(x, z) pulls it to this point of the house, letGo() leaves it there. */
function cornerOf({ camera, plan, player }, edit) {
  player.setCamMode = (mode) => { player.camMode = mode; };
  edit.resize("ev");
  const corner = document.querySelector('[data-corner="se"]');
  const finger = (type, more) => corner.dispatchEvent(new CustomEvent(type, { button: 0, pointerId: 1, ...more }));
  finger("pointerdown");
  return {
    to(x, z) {
      const [house] = plan.buildings;
      camera.position.set(house.x + x, 30, house.z + z);
      camera.lookAt(house.x + x, 0, house.z + z);
      camera.updateMatrixWorld();
      finger("pointermove", { clientX: 50, clientY: 10 });          // the middle of the picture: this point is under the camera now
    },
    letGo: () => finger("pointerup"),
  };
}
/** Moves two things, so that there are two changes that can be taken back. */
async function twoChanges(place) {
  for (const id of ["bitki", "koltuk"]) {
    place.edit.select(id);
    press("ArrowRight");
    await clock.pass(1000);
  }
  assert.equal(place.moves.length, 2);
  place.moves.length = 0;
}

test("quick steps are one change, and none gets lost while the city still answers the one before", async () => {
  const { edit, city, moves, at, toasts } = await office();
  city.answer = () => new Promise((done) => { setTimeout(done, 1500); });
  edit.select("bitki");
  const presses = async (codes) => { for (const code of codes) { press(code); await clock.pass(100); } };
  await presses(["ArrowRight", "ArrowRight", "ArrowRight", "KeyR", "KeyR"]);
  await clock.pass(800);
  assert.deepEqual(moves, [["bitki", 0.3, 1, 180]], "sent, but not answered yet");
  await presses(["ArrowRight", "ArrowRight"]);
  assert.deepEqual(at("bitki"), [0.3, 1, 180]);
  await clock.pass(6000);
  assert.deepEqual(moves[1], ["bitki", 0.5, 1, 180]);
  assert.deepEqual(at("bitki"), [0.5, 1, 180]);
  await Promise.all([edit.undo(), clock.pass(3000)]);
  assert.deepEqual(at("bitki"), [0.3, 1, 180]);
  await Promise.all([edit.undo(), clock.pass(3000)]);
  assert.deepEqual(at("bitki"), [0, 1, 0]);
  assert.deepEqual(toasts, ["Taşıma geri alındı.", "Taşıma geri alındı."]);
});

test("the next change goes to the city before the picture of the last one is complete", async () => {
  const place = await office();
  const { world, edit, moves } = place;
  for (const item of world.items.byId.values()) item.group.userData.loaded = new Promise(() => {});
  await twoChanges(place);
  await edit.undo();
  assert.deepEqual(moves, [["koltuk", 0, 2.5, 0]]);
});

test("what the city does not take back stays the next change until one leaves it out", async () => {
  const place = await office();
  const { edit, city, moves, bar, toasts } = place;
  await twoChanges(place);
  city.answer = ({ item_id: id }) => { if (id === "koltuk") throw refusal("Burada “masa-calisma-kucuk” duruyor."); };
  for (let i = 0; i < 2; i += 1) {
    await edit.undo();
    assert.match(bar(), /^Geri alınamadı: Burada “Çalışma masası” duruyor\. Bu adım atlansın mı\?/);
    button("no").click();
    assert.ok(button("undo"));
  }
  assert.deepEqual(moves.map(([id]) => id), ["koltuk", "koltuk"], "nothing older was touched");
  await edit.undo();
  button("yes").click();
  assert.equal(moves.length, 3, "leaving it out changes nothing in the city");
  await edit.undo();
  assert.equal(moves.at(-1)[0], "bitki");
  assert.deepEqual(toasts, ["Taşıma geri alındı."]);
  assert.ok(!button("undo"));
});

test("a place that the city refuses is left again, and the reason has the names that people know", async () => {
  const { edit, city, moves, at, toasts } = await office();
  city.place = { valid: false, reason: "Burada “ana-dolap” duruyor." };
  edit.select("bitki");
  press("ArrowRight");
  await clock.pass(1000);
  assert.deepEqual(toasts, ["Burada “Ana dolap” duruyor."]);
  assert.deepEqual([moves, at("bitki")], [[], [0, 1, 0]]);
});

test("one leaves out all changes of a thing at once that somebody else has taken away", async () => {
  const place = await office();
  const { world, edit, city, room, moves, bar } = place;
  await twoChanges(place);
  await twoChanges(place);
  room.decor = room.decor.filter(t => t.id !== "koltuk");
  await world.reload();
  city.answer = ({ item_id: id }) => { if (id === "koltuk") throw refusal("Bu eşya artık burada değil."); };
  await edit.undo();
  assert.match(bar(), /artık burada değil\. Bu adım atlansın mı\?/);
  button("yes").click();
  await edit.undo();
  await edit.undo();
  assert.deepEqual(moves.map(([id]) => id), ["koltuk", "bitki", "bitki"]);
  assert.ok(!button("undo"));
});

test("when the city is out of reach the change can be taken back later", async () => {
  const place = await office();
  const { edit, city, at, bar, toasts } = place;
  await twoChanges(place);
  city.answer = () => { throw new Error("Sunucuya ulaşılamadı."); };
  await edit.undo();
  assert.deepEqual(toasts, ["Geri alınamadı: Sunucuya ulaşılamadı."]);
  assert.doesNotMatch(bar(), /atlansın/);
  city.answer = async () => {};
  await edit.undo();
  assert.deepEqual([at("koltuk"), at("bitki")], [[0, 2.5, 0], [0.1, 1, 0]]);
});

test("a finger stays on the same button while the bar is drawn anew", async () => {
  const { world, edit, moves } = await office();
  edit.select("bitki");
  const turn = button("turn");
  for (let i = 0; i < 3; i += 1) {
    world.bus.emit("items");
    assert.ok(button("turn") === turn);
    turn.click();
    await clock.pass(200);
  }
  await clock.pass(1000);
  assert.deepEqual(moves, [["bitki", 0, 1, 270]]);
  assert.ok(button("turn") === turn);
  edit.select(null);
  assert.ok(!button("turn"));
  assert.ok(button("done"));
});

test("the bar offers to furnish the bare room in which I am, and nothing of that kind anywhere else", async () => {
  const { world, edit, room } = await office();
  room.decor.length = 0;
  await world.reload();
  const offers = [["oda", 100], [null, 200], ["oda", 300]].map(([roomId, now]) => {
    world.player.roomId = roomId;
    edit.update(0.016, now);
    return !!document.getElementById("btn-furnish-3d");
  });
  assert.deepEqual(offers, [true, false, true]);
});

test("a question that has changed under the finger wants a new answer", async () => {
  const { world, edit, room, bar } = await office();
  edit.select("masa");
  button("remove").click();
  const yes = button("yes");
  assert.match(bar(), /üzerindeki 1 belge silinsin mi\?/);
  await world.reload();
  assert.ok(button("yes") === yes);
  room.evraks.push({ ...room.evraks[0], id: "liste" });
  await world.reload();
  assert.match(bar(), /üzerindeki 2 belge silinsin mi\?/);
  assert.ok(button("yes") !== yes);
  world.people.list = () => [{ actor: "zeynep", kind: "agent", roomId: "oda", masaId: "masa" }, { actor: "ali", kind: "agent", roomId: "oda", masaId: "başka" }];
  await world.reload();
  assert.match(bar(), /silinsin mi\? Burada çalışan Zeynep masasız kalır\. Bu geri alınamaz\./);
});

test("a change of several steps goes on where the line broke, and tells what had no place any more", async () => {
  const it = (id, more) => ({ id, name: "masa-toplanti", kind: "decor", model_id: "masa-toplanti", material: "mese", x: 0, y: 0, z: 0, rot_y: 0, support_id: null, ...more });
  const entry = () => placeBack([it("t"), it("lamba", { support_id: "t" }), it("vazo", { support_id: "t" })], "oda");
  const others = [{ steps: [{ url: "", body: { item_id: "t" } }] }];
  const asked = [];
  let lost = 1;
  const ask = async ({ body }) => {
    asked.push([body.model_id, body.support_id]);
    if (asked.length === 2 && lost) { lost = 0; throw new Error("Sunucuya ulaşılamadı."); }
    if (asked.length === 4) throw refusal("Burada bir şey duruyor.");
    return { item: { id: `yeni-${asked.length}` } };
  };
  const back = entry();
  await assert.rejects(takeBack(back, ask, others), /ulaşılamadı/);
  assert.equal(back.steps.length, 2, "the table is there, the rest waits");
  assert.equal(others[0].steps[0].body.item_id, "yeni-1");
  await takeBack(back, ask, others);
  assert.deepEqual(asked.map(([, on]) => on), [null, "yeni-1", "yeni-1", "yeni-1"]);
  assert.equal(told(back), "Toplantı masası geri geldi. 1 eşya eski yerine dönemedi.");

  const refused = entry();
  await assert.rejects(takeBack(refused, async () => { throw refusal("Bu oda artık yok."); }, others), /artık yok/);
  assert.equal(refused.steps.length, 3);
});

test("without a mouse E chooses the thing in the middle of the view, and the arrows move it", async () => {
  const { world, edit, moves } = await office(realItems);
  const { x, y, z } = world.plan.rooms.oda;
  world.look(performance.now());
  const chosen = (...at) => {
    world.camera.lookAt(...at);
    world.camera.updateMatrixWorld();
    press("KeyE");
    return edit.chosen;
  };
  assert.deepEqual([chosen(x, y + 1.6, z + 5), chosen(x, y + 0.4, z + 1)], [null, "bitki"]);
  press("ArrowRight");
  await clock.pass(1000);
  assert.deepEqual(moves.map(m => m.slice(0, 3)), [["bitki", 0.1, 1]]);
});

test("nothing is put down on people; who sits, and staff, who step aside, are not in the way", async () => {
  const { world, edit, moves, toasts } = await office();
  const { x, y, z } = world.plan.rooms.oda;
  const bora = { actor: "bora", kind: "human", roomId: "oda", x: x + 0.7, y, z: z + 1, live: true, lost: false, seat: null };
  world.people.list = () => [bora];
  const push = async () => {
    edit.select("bitki");
    for (let i = 0; i < 4; i += 1) { press("ArrowRight"); await clock.pass(50); }
    await clock.pass(1000);
    return [moves.at(-1)?.[1], ...toasts.splice(0)];
  };
  assert.deepEqual(await push(), [0.2, "Burada Bora duruyor."]);
  Object.assign(bora, { live: false, lost: true });
  assert.deepEqual(await push(), [0.2, "Burada Bora duruyor."], "whose line is broken stands there still");
  Object.assign(bora, { live: true, lost: false, seat: { id: "koltuk:0" } });
  assert.deepEqual(await push(), [0.6]);
  Object.assign(bora, { kind: "agent", live: false, seat: null, x: x + 1 });
  assert.deepEqual(await push(), [1]);
  Object.assign(bora, { kind: "human", live: true, x: x + 3 });
  press("ArrowRight");                                       // still to be put down when somebody comes by
  const walks = (to) => { bora.x = x + to; edit.update(0.1, performance.now()); return edit.held.reason; };
  assert.deepEqual([walks(2), walks(1.4), walks(0.5)], [null, "Burada Bora duruyor.", null]);
});

test("only the walls that I pull move, now and when I take it back: what others have pulled in the meantime stays", async () => {
  const { world, edit, toasts } = await office();
  const { plan } = world;
  const house = { min_x: -6, max_x: 6, min_z: -4, max_z: 4 };     // the walls as the city knows them
  world.reload = async () => {
    const floorplan = { ...house, width: house.max_x - house.min_x, depth: house.max_z - house.min_z };
    Object.assign(plan, planWorld([{ ...plan.buildings[0].data, floorplan }]));
    world.bus.emit("plan");
  };
  world.api = async (url, { by }) => {
    if (url.endsWith("/resize")) Object.keys(house).forEach((wall) => { house[wall] += by[wall]; });
    return { valid: true };
  };
  await world.reload();
  const corner = cornerOf(world, edit);
  corner.to(7, 5);
  house.min_z = -6;
  await world.reload();
  corner.letGo();
  await clock.pass(1000);
  assert.deepEqual(house, { min_x: -6, max_x: 7, min_z: -6, max_z: 5 });
  house.min_x = -8;
  await Promise.all([edit.undo(), clock.pass(1000)]);
  assert.deepEqual(house, { min_x: -8, max_x: 6, min_z: -6, max_z: 4 });
  assert.deepEqual(toasts, ["Bina eski boyutuna döndü."]);
});

test("where a house must not grow the page says so before one lets go, even if something could move aside for it", async () => {
  const { world, edit, city, moves, toasts, bar } = await office();
  const { data } = world.plan.buildings[0];
  Object.assign(world.plan, planWorld([{ ...data, floorplan: { min_x: -6, max_x: 6, min_z: -4, max_z: 4, width: 12, depth: 8 } }]));
  world.bus.emit("plan");
  const corner = cornerOf(world, edit);
  city.place = { valid: false, reason: "ofis / koltuk: Eşya oda duvar sınırları dışına taşamaz." };    // where it stands now
  corner.to(7, 2.5);
  await clock.pass(200);
  assert.match(bar(), /1 eşya kenara çekilecek/);
  const reason = "Bina sağ tarafta arsasının dışına taşıyor. Diğer tarafa doğru büyütebilirsiniz.";
  city.place = { valid: false, reason };
  corner.to(16, 2.5);
  await clock.pass(200);
  assert.ok(bar().includes(reason) && !bar().includes("kenara"), bar());
  corner.letGo();
  await clock.pass(1000);
  assert.deepEqual([moves, toasts], [[], [reason]], "nothing has been moved for it");
});

test("what makes way for a wall stands clear of it and of the place that the city then gives to a desk", () => {
  const thing = (id, x, z, more) => ({ id, name: id, kind: "decor", model_id: "bitki", surface: "floor", support_id: null, explicit_placement: true, x, y: 0, z, rot_y: 0, width: 0.5, depth: 0.5, height: 0.8, ...more });
  const old = { min_x: -6, max_x: 6, min_z: -4, max_z: 4 };
  /** Where things go if the right wall is pulled there: {id: [x, z], or null if there is no place}. */
  const aside = (max_x, decor, masas = []) => {
    const room = { id: "oda", name: "ofis", masas, dolaps: [], evraks: [], decor };
    const { buildings: [house] } = planWorld([{ id: "ev", name: "ev", node_type: "bina", land_index: 0, floorplan: { ...old, width: 12, depth: 8 }, floors: [{ id: "kat", name: "kat-1", rooms: [room] }] }]);
    return Object.fromEntries(makeWay(house, { ...old, max_x }).map(({ it, to }) => [it.id, to && [to.x, to.z]]));
  };
  // Furniture keeps 22 cm from the walls: the first one lacks a centimetre, the others stand well, also right at the wall behind.
  assert.deepEqual(aside(5, [thing("a", 4.54, 0), thing("b", 4.52, 1), thing("c", 0, -3.53)]), { a: [4.527, 0] });
  assert.deepEqual(aside(3.5, [thing("a", 4, -3.95, { surface: "wall", y: 1.9, width: 1.3, depth: 0.1 }), thing("b", 5.95, 1, { surface: "wall", y: 1.9, width: 1.3, depth: 0.1, rot_y: 270 })]), { a: null }, "a picture goes with its own wall only");
  // Nobody has placed the desk. If the wall comes to it, the city puts it into the middle of what is left.
  const desk = thing("masa", 0, -1.4, { kind: "masa", explicit_placement: false, supports_tabletop: true, width: 1.8, depth: 1 });
  assert.deepEqual(aside(1.5, [thing("a", -2.7, -1.4)], [desk]), {});
  const { a: [x, z], ...more } = aside(0.5, [thing("a", -2.7, -1.4)], [desk]);
  assert.deepEqual(more, {});
  assert.ok(Math.abs(x + 2.75) > 0.9 + 0.25 - 0.02 || Math.abs(z + 1.4) > 0.5 + 0.25 - 0.02, `the plant goes to ${x}, ${z}`);
});

test("while one turns or shifts a desk with the keys, everything that belongs to it is seen, and nothing twice", async () => {
  const { world, edit, city, moves } = await office((there, room) => {
    Object.assign(room.decor[0], { x: -2, z: -2 });          // a plant where the chair will be: the room then puts it on the other side
    return realItems(there, room);
  });
  city.answer = () => new Promise((done) => { setTimeout(done, 700); });
  await clock.pass(2000, world.look);
  const seen = new Set([atDesk(world)]);
  const watch = (now) => { world.look(now); seen.add(atDesk(world)); };
  edit.select("masa");
  press("KeyR");
  await clock.pass(3000, watch);
  for (const code of ["ArrowRight", "KeyR", "ArrowRight"]) {         // the next ones while the city still answers
    press(code);
    await clock.pass(800, watch);
  }
  await clock.pass(3000, watch);
  assert.deepEqual([...seen], [ALL]);
  assert.equal(moves.length, 4);
});

test("a desk that is in the hand, or on its way to the city, stays complete when somebody builds a house meanwhile", async () => {
  const { createItems } = await import("../../distra/web/js/world3d/items.js");
  for (const since of [300, 900]) {                    // after 600 ms a step by key goes to the city
    const { world, edit, city, moves } = await office(realItems);
    city.answer = () => new Promise((done) => { setTimeout(done, 1500); });
    const { camera, scene, plan, items: old } = world;
    const next = planWorld([{ id: "yeni", name: "yeni", node_type: "bina", land_index: 0, floors: [] }, ...plan.buildings.map(b => ({ ...b.data, land_index: 1 }))]);
    const [from, to] = [plan.rooms.oda, next.rooms.oda];
    assert.ok(Math.hypot(to.x - from.x, to.z - from.z) > 5, "the office stands elsewhere then");
    const eye = camera.position.clone().add(new THREE.Vector3(to.x - from.x, 0, to.z - from.z));
    const stage = new THREE.Group();
    const items = createItems({ ...world, plan: next, scene: stage });         // made ready like in town.js
    await clock.pass(2000, (now) => { world.look(now); items.update(0.1, now, eye); });
    const seen = new Set([atDesk(world)]);
    const watch = (now) => { world.look(now); seen.add(atDesk(world)); };
    edit.select("masa");
    press("KeyR");
    await clock.pass(since, watch);
    assert.equal(!!edit.held, since === 300);
    Object.assign(plan, next);
    world.items = items;
    camera.position.copy(eye);
    scene.remove(scene.getObjectByName("items"));
    scene.add(stage);
    world.bus.emit("plan");
    await clock.pass(100, watch);
    const { position } = items.byId.get("masa").group;
    assert.deepEqual([position.x, position.z], [to.x - 1, to.z - 2]);
    old.dispose();
    await clock.pass(4000, watch);
    assert.deepEqual([...seen], [ALL], `${since} ms`);
    assert.deepEqual([edit.held, moves], [null, [["masa", -1, -2, 90]]]);
  }
});

test("a paper over a table that is only decoration: one reads where papers belong", async () => {
  const { world, edit, room, moves, toasts, bar } = await office(realItems);
  const { oda } = world.plan.rooms;
  room.decor.push({ ...room.masas[0], id: "sehpa", kind: "decor", x: 1.2 });
  await world.reload();
  const mouse = await fromAbove(world);
  const { x: from, z } = world.items.byId.get("rapor").group.position;
  mouse("pointerdown", from, z);
  const said = [];
  for (const x of [from + 0.2, oda.x - 0.1, oda.x + 0.4, oda.x + 1.2]) {
    mouse("pointermove", x, z);
    await clock.pass(300, world.look);
    said.push([edit.held.it.id, edit.held.it.support_id, edit.held.reason]);
  }
  const wrong = "Belgeler bir çalışma masasının üstüne konur.";
  const good = ["rapor", "masa", null];
  assert.deepEqual(said, [good, good, good, ["rapor", "sehpa", wrong]]);
  assert.ok(bar().includes(wrong));
  mouse("pointerup", oda.x + 1.2, z);
  await clock.pass(1000, world.look);
  assert.deepEqual([toasts, moves, edit.held], [[wrong], [], null]);
});

test("what somebody takes away while I press on it does not come into my hand", async () => {
  const { world, edit, room, moves } = await office(realItems);
  const mouse = await fromAbove(world);
  const { x, z } = world.items.byId.get("bitki").group.position;
  mouse("pointerdown", x, z);
  mouse("pointermove", x + 1, z);
  assert.equal(edit.held.it.id, "bitki");
  press("Escape");
  mouse("pointerup", x + 1, z);
  mouse("pointerdown", x, z);
  room.decor = room.decor.filter(t => t.id !== "bitki");
  await world.reload();
  mouse("pointermove", x + 1, z);
  assert.equal(edit.held, null);
  mouse("pointerup", x + 1, z);
  await clock.pass(1000, world.look);
  assert.deepEqual([edit.held, edit.chosen, moves], [null, null, []]);
});

test("a new task board leaves no picture in memory, also if it goes while it stands in a wrong place", async () => {
  const { edit, city } = await office(realModels);
  for (const answer of [{ valid: true }, { valid: false, reason: "Burada kapı var." }]) {
    city.place = answer;
    edit.place({ model_id: "gorev-panosu", label: "Görev panosu", default_material: "mese", surface: "wall", width: 1.6, depth: 0.06, height: 1 });
    const { view } = edit.held;
    await view.userData.loaded;
    const faces = [];
    view.traverse(({ material }) => { if (material?.map?.isCanvasTexture) faces.push(material.map); });
    let freed = 0;
    faces.forEach(map => map.addEventListener("dispose", () => { freed += 1; }));
    assert.ok(faces.length === 2 && faces.every(map => map.image.width > 1000), "one for near, one for far");
    await clock.pass(200);
    assert.equal(edit.held.reason, answer.reason ?? null);
    edit.cancel();
    assert.deepEqual([freed, ...faces.map(map => map.image.width)], [2, 0, 0], answer.reason);
  }
});
