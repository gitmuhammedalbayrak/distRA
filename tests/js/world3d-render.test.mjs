// What a view puts on the graphics card, and what is left when it closes. A page may have a few cards only, and the view is
// opened anew at every journey and after every look at the 2D pages.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { openPage } from "./page.mjs";
import { plugIn } from "./card.mjs";
import { createQuality } from "../../distra/web/js/world3d/quality.js";

const container = openPage();
const cards = plugIn();
let hold = null;                   // a promise: pictures come only when it is kept
globalThis.location = { search: "" };
globalThis.createImageBitmap = async () => ({ width: 8, height: 8, close() {} });
globalThis.fetch = async (url) => {
  if (/webp|jpg/.test(url)) await hold;
  return new Response(await readFile(new URL(`../../distra${url}`, import.meta.url)));
};
const { createRenderCore } = await import("../../distra/web/js/world3d/render.js");
const { createTopView } = await import("../../distra/web/js/world3d/topview.js");
const { createBus } = await import("../../distra/web/js/world3d/world.js");
const { loadTexture } = await import("../../distra/web/js/world3d/assets.js");
const { createSite } = await import("../../distra/web/js/world3d/nature/site.js");
const { createShared } = await import("../../distra/web/js/world3d/nature/shade.js");
const { createPlants } = await import("../../distra/web/js/world3d/nature/plants.js");
const { planWorld } = await import("../../distra/web/js/world3d/layout.js");

const focus = new THREE.Vector3();
const medium = () => createQuality({ driver: "Iris Xe", search: "?quality=medium", storage: null });
const turn = () => new Promise(resolve => setTimeout(resolve, 5));

/** A view with a wall in front of the camera, drawn once. */
async function open({ quality = medium(), onLost = () => {}, onBack = () => {} } = {}) {
  const core = createRenderCore(container, { quality, onLost, onBack });
  const picture = await loadTexture("materials/bark_pine_c.webp", { srgb: true });
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial({ map: picture }));
  wall.position.z = -3;
  core.scene.add(wall);
  await core.ready;
  core.render(0.1, focus);
  return { core, wall, picture, card: cards.at(-1), close() { wall.geometry.dispose(); wall.material.dispose(); core.dispose(); } };
}

test("a closed view leaves nothing on the graphics card and gives it back", async () => {
  new THREE.WebGLRenderer();
  const bare = cards.at(-1).count();             // three.js has a few empty pictures of its own
  for (let visit = 1; visit <= 3; visit += 1) {
    const { card, picture, close } = await open();
    const { Texture, Buffer, Program } = card.count();
    assert.ok(Texture > bare.Texture + 4 && Buffer > 4 && Program > 1, `visit ${visit}: the sky, its light and the wall are drawn`);
    assert.equal(picture._listeners.dispose.length, 1);
    close();
    assert.ok(card.lost, `visit ${visit}: a card that is kept counts until the browser takes one away, perhaps that of the open view`);
    assert.deepEqual(card.left, bare, `visit ${visit}`);
    assert.equal(picture._listeners.dispose.length, 0, "a file that knows a closed view keeps all of it in memory");
    assert.equal(container.children.length, 0);
  }
});

test("a card that drops everything is the business of the open view, and nobody hears of a closed one", async () => {
  const heard = [];
  const { card, close } = await open({ onLost: () => heard.push("lost"), onBack: () => heard.push("back") });
  card.lose();
  await turn();
  card.comeBack();
  await turn();
  assert.deepEqual(heard, ["lost", "back"]);
  close();
  await turn();
  card.comeBack();
  await turn();
  assert.deepEqual(heard, ["lost", "back"]);
  const crashed = await open();
  crashed.card.lose();
  await turn();
  assert.doesNotThrow(crashed.close);
});

test("what arrives when the view is closed stays off the card", async () => {
  const core = createRenderCore(container, { quality: medium() });
  const card = cards.at(-1);
  core.dispose();                                // before any file is there
  core.scene.add(new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial()));
  await core.ready;
  await core.compile();
  assert.equal(core.env.day, null);
  assert.deepEqual(new Set(Object.values(card.count())), new Set([0]));
});

/**
 * A view that tells when its shadows are drawn: draw(pictures, ms) returns "S" for every picture with new ones and "-" for the
 * others. fall() draws so slowly that the view falls to the lowest level; its last picture has new shadows.
 */
async function watched() {
  const quality = createQuality({ driver: "Iris Xe", search: "", storage: null });
  const view = await open({ quality });
  let shadows = "-";
  let now = 1000;
  Object.assign(view.wall, { castShadow: true, frustumCulled: false, onBeforeShadow() { shadows = "S"; } });
  const draw = (pictures, ms = 60) => Array.from({ length: pictures }, () => {
    shadows = "-";
    view.core.render(ms / 1000, focus, now += ms);
    return shadows;
  }).join("");
  const fall = () => {
    for (let i = 0; quality.tier === "medium" && i < 1000; i += 1) draw(1, 90);
    assert.equal(quality.tier, "low");
    while (draw(1) === "-");
  };
  return { ...view, draw, fall };
}

test("a view on a computer that is too slow keeps its light and its shaders and draws the shadows less often", async () => {
  const { core, draw, fall, close } = await watched();
  const light = () => [core.sun.intensity, core.hemi.intensity, core.renderer.shadowMap.enabled, core.scene.environment];
  const shaders = () => core.renderer.info.programs.map(p => p.id);
  assert.equal(draw(6, 16), "SSSSSS");
  const before = [light(), shaders()];
  fall();
  assert.equal(draw(9, 16), "--S--S--S");
  assert.deepEqual([light(), shaders()], before, "to make shaders anew would stop the picture for seconds");
  close();
});

test("people move in every picture of a slow view, also in those without new shadows", async () => {
  const { core, wall, draw, fall, close } = await watched();
  const shape = new THREE.PlaneGeometry();
  shape.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Uint16Array(16), 4));
  shape.setAttribute("skinWeight", new THREE.Float32BufferAttribute(Array.from({ length: 16 }, (_, i) => (i % 4 ? 0 : 1)), 4));
  const person = new THREE.SkinnedMesh(shape, wall.material);
  Object.assign(person, { castShadow: true, frustumCulled: false });
  person.bind(new THREE.Skeleton([new THREE.Bone()]));
  core.scene.add(person);
  fall();
  let moved = "-";
  person.skeleton.update = () => { moved = "M"; };        // from here three.js takes the bones as they are now
  const pictures = Array.from({ length: 6 }, () => { moved = "-"; return draw(1) + moved; });
  assert.deepEqual(pictures, ["-M", "-M", "SM", "-M", "-M", "SM"]);
  shape.dispose();
  close();
});

test("no picture of a slow view has the shadows of another place", async () => {
  const { draw, fall, close } = await watched();
  fall();
  const run = () => { focus.x += 5.2 * 0.06; return draw(1); };       // as fast as people are
  assert.equal(Array.from({ length: 6 }, run).join(""), "--S--S");
  for (const later of ["", "-", "--"]) {         // pictures between the last shadow map and the jump
    assert.equal(draw(later.length), later);
    focus.z -= 40;
    assert.equal(draw(6), "S--S--", "the walls of a far room are not in the old shadow map: the sun would shine through them");
    assert.equal(draw(1), "S");
  }
  focus.set(0, 0, 0);
  close();
});

test("a roof that comes back in a slow view keeps the sun out from the first picture on", async () => {
  const { core, draw, fall, close } = await watched();
  fall();
  globalThis.__distraTwinView = {};
  const bus = createBus();
  const player = { camMode: "tps", settings: { camera: "tps" }, roomId: null };
  const buttons = {};
  const button = ({ id, onClick }) => (buttons[id] = Object.assign(document.createElement("button"), { setPressed() {}, press: onClick }));
  const hud = { slots: { "top-center": document.createElement("div") }, crosshair: {}, button };
  const view = createTopView({ core, bus, hud, player, plan: planWorld([]), town: { sets: [] } });
  const changes = {
    "into the view from above": () => bus.emit("cam", { mode: player.camMode = "topdown" }),
    "roofs on": () => buttons["hud-roof-btn"].press(),
    "whole walls": () => buttons["hud-cutaway-btn"].press(),
    "and back": () => bus.emit("cam", { mode: player.camMode = "tps" }),
    "a new town": () => bus.emit("plan", {}),
  };
  for (const [name, change] of Object.entries(changes)) {
    while (draw(1) === "-");
    change();
    assert.equal(draw(4), "S--S", name);
  }
  view.dispose();
  delete globalThis.__distraTwinView;
  close();
});

test("plants get their picture also when their shader was made before it came", async () => {
  let arrive;
  hold = new Promise((resolve) => { arrive = resolve; });
  const core = createRenderCore(container, { quality: medium() });
  const plan = planWorld([]);
  const world = { core, plan, quality: core.quality, scene: core.scene, camera: core.camera };
  const plants = createPlants(world, { ...createSite(plan, 3), grassAt: () => 1 }, createShared(world));
  core.scene.add(plants.group);
  await core.compile();
  const drawn = plants.group.children.map(mesh => core.renderer.properties.get(mesh.material).uniforms.uCards);
  assert.deepEqual(drawn.map(({ value }) => value), [null, null]);
  arrive();
  await plants.ready;
  for (const { value } of drawn) assert.ok(value?.isTexture);
  plants.dispose();
  core.dispose();
});
