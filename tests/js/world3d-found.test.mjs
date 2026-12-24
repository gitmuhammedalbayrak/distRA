// Building from inside: names, places for new houses and rooms, the forms and the news (world3d/found3d.js, edit-house.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHouse, lastQuestion } from "../../distra/web/js/world3d/edit-house.js";
import { createFirstHouse, createFound, createNews, houseNear, KINDS, nameProblem, namesIn, readable, sitesFor } from "../../distra/web/js/world3d/found3d.js";
import { createGuide } from "../../distra/web/js/world3d/guide.js";
import { planWorld } from "../../distra/web/js/world3d/layout.js";
import { createTopView } from "../../distra/web/js/world3d/topview.js";
import { createWorld } from "../../distra/web/js/world3d/world.js";
import { openPage, press, write } from "./page.mjs";

const room = (id, name, floorIndex) => ({ id, name, floorIndex });
const house = (id, name, x, floors, beylik) => ({
  id, name, minX: x, maxX: x + 10, minZ: -4, maxZ: 4, data: { beylik_id: beylik },
  floors: floors.map((names, index) => ({ id: `${id}-k${index}`, index })),
  rooms: floors.flatMap((names, index) => names.map((n, i) => room(`${id}-${index}-${i}`, n, index))),
});
const plan = { buildings: [house("m", "merkez", 0, [["giris", "ofis"], ["ust-oda"]], "istanbul"), house("k", "kose-kafe", 30, [["salon"]], "izmir")] };
const land = { buildings: ["m"], lands: [{ id: "istanbul", land_id: "marmara", name: "istanbul" }, { id: "izmir", land_id: "ege", name: "izmir" }] };

test("every kind of place has its words and its picture", () => {
  for (const k of KINDS) {
    for (const what of ["title", "about", "heading", "where", "label", "example", "note"]) assert.ok(k[what], `${k.kind}.${what}`);
    assert.ok(fs.existsSync(new URL(`../../distra/web/assets/places/${k.kind}.webp`, import.meta.url)), k.kind);
  }
});

test("a name is checked before it goes to the city", () => {
  assert.deepEqual([nameProblem("  "), nameProblem("-")], ["Bir ad yazın.", "Bir ad yazın."]);
  assert.equal(nameProblem("a/b"), "Adın içinde “/” işareti olamaz.");
  assert.equal(nameProblem("Toplantı odası", ["giris", "ofis"]), "");
  assert.equal(nameProblem("GİRİŞ", ["giriş"]), "“GİRİŞ” adı burada zaten kullanılıyor.");
  assert.equal(nameProblem("kose kafe", ["kose-kafe"]), "“kose kafe” adı burada zaten kullanılıyor.", "both read the same on the sign");
  assert.equal(readable("“ana-oda” odasındaki eşyalar “Yeni oda” için yer bırakmıyor."), "“Ana oda” odasındaki eşyalar “Yeni oda” için yer bırakmıyor.");
});

test("guests are written with commas", () => {
  assert.deepEqual(namesIn(" ayşe, bora ,,ayşe\nCan;"), ["ayşe", "bora", "Can"]);
  assert.deepEqual(namesIn(" "), []);
});

test("only where I may build, with the names that are there already", () => {
  assert.deepEqual(sitesFor("oda", plan, land).map(s => [s.id, s.name, s.taken]), [["m-k0", "Merkez, Kat 1", ["giris", "ofis"]], ["m-k1", "Merkez, Kat 2", ["ust-oda"]]]);
  assert.deepEqual(sitesFor("kat", plan, land).map(s => [s.id, s.name]), [["m", "Merkez"]]);
  assert.deepEqual(sitesFor("kafe", plan, land).map(s => [s.id, s.name, s.taken]), [["istanbul", "İstanbul", ["merkez"]], ["izmir", "İzmir", ["kose-kafe"]]]);
  assert.deepEqual(sitesFor("oda", plan, { buildings: [], lands: [] }), []);
  const begun = planWorld([{ id: "yeni", name: "yeni", node_type: "bina", land_index: 0, floors: [] }]);
  const mine = { buildings: ["yeni"], lands: [] };
  assert.deepEqual(["oda", "kat"].map(kind => sitesFor(kind, begun, mine).map(s => s.id)), [[], ["yeni"]], "without a floor it gets one first");
});

test("the house nearest to me", () => {
  assert.equal(houseNear(plan, { x: 5, z: 0 }).id, "m");
  assert.equal(houseNear(plan, { x: 24, z: 12 }).id, "k");
  assert.equal(houseNear({ buildings: [] }, { x: 0, z: 0 }), null);
});

test("the last question tells what goes with a place", () => {
  const empty = { rooms: 1, documents: 0, furniture: 0, staff: [], people: [] };
  assert.equal(lastQuestion({ name: "depo", inside: empty }), "“Depo” kaldırılsın mı? Bu geri alınamaz.");
  assert.equal(lastQuestion({ name: "merkez", inside: { rooms: 3, documents: 12, tasks: 5, furniture: 40, staff: ["ajan-kat-1"], people: ["bora", "can", "deniz"] } }, "deniz").replaceAll("\u00a0", " "),
    "“Merkez” kaldırılsın mı? İçindekiler de silinir: 3 oda, 12 belge, 5 görev ve 40 eşya. Burada çalışan Ajan Kat 1 işten ayrılır. Şu an içeride: Bora ve Can. Bu geri alınamaz.");
});

// --- the windows, in a page without a browser --------------------------------------------------------------------------
/** Somebody stands in the first of two houses. `asked`: what the city was asked for; answers: url -> what it says. */
function town({ houses = 2, floors = 1, answers = {} } = {}) {
  const page = openPage();
  const dom = document.createElement("canvas");
  const world = createWorld({ core: { quality: { settings: {} }, renderer: { domElement: dom } }, state: { viewer_actor: "deniz" }, container: page });
  const inside = (id, name) => ({ id, name, masas: [], dolaps: [], decor: [], evraks: [], agents: [] });
  const map = [["m", "merkez", ["giris", "ofis"]], ["k", "kose-kafe", ["salon", "depo"]]].slice(0, houses).map(([id, name, rooms]) => ({
    id, name, node_type: "bina", land_index: 0, arazi_id: "marmara", beylik_id: "istanbul",
    floors: Array.from({ length: floors }, (_, f) => ({ id: `${id}-k${f}`, name: `kat-${f + 1}`, rooms: rooms.map((n, i) => inside(`${id}${f || ""}${i}`, n)) })),
  }));
  const toasts = [];
  const went = [];
  Object.assign(world, {
    plan: planWorld(map), topview: { floor: 0, follow() {} }, people: { list: () => [{ actor: "bora", kind: "human" }, { actor: "ada", kind: "agent" }] },
    places: { goIn: id => went.push(id), goOut: ({ x }) => went.push(x) }, toast: text => toasts.push(text), api: async url => answers[url.split("?")[0]],
  });
  world.player = { camMode: "tps", roomId: "m0", position: world.plan.rooms.m0 || { x: 0, z: 0 }, top: {} };
  world.input.bind("Escape", () => world.hud.closeTop());       // as main.js does
  return { world, page, toasts, went };
}
const settle = () => new Promise((done) => { setImmediate(done); });
const submit = (form) => { form.dispatchEvent({ type: "submit", bubbles: true, preventDefault() {} }); return settle(); };
const shown = (node, selector) => node.querySelectorAll(selector).filter(n => n.getClientRects().length).map(n => n.textContent);

test("the view from above goes upstairs with me, and shows my floor when I set out", () => {
  const { world } = town({ floors: 2 });
  window.__distraTwinView = {};
  Object.assign(world, { town: { sets: [] }, core: { ...world.core, renewShadows() {} } });
  Object.assign(world.player, { camMode: "topdown", settings: { camera: "tps" }, top: { follow: true } });
  const view = createTopView(world);
  const go = (roomId) => {
    const previous = world.player.roomId;
    world.player.roomId = roomId;
    world.bus.emit("room", { roomId, previous });
    return view.floor;
  };
  assert.deepEqual([view.floor, go("m10"), view.shows("m10")], [0, 1, true], "up the stairs");
  document.getElementById("hud-floor-down").click();
  assert.deepEqual([view.floor, go("m11")], [0, 0], "somebody who looks at another floor may go on looking");
  view.follow();
  assert.equal(view.floor, 1, "a way begins: guide.js");
  world.player.top.follow = false;
  assert.equal(go("m0"), 1, "the picture has been moved elsewhere");
  view.dispose();
});

test("a form says beside its button what is wrong, and what one has written stays", async () => {
  const { world, page } = town({ answers: { "/api/gui/layout/land": { buildings: ["m"], lands: [{ id: "istanbul", land_id: "marmara", name: "istanbul" }] } } });
  const wishes = [];
  let answer = async () => { throw new Error("“ana-oda” odasındaki eşyalar “Toplantı odası” için yer bırakmıyor."); };
  const { el, show } = createFound(world, { build: (wish) => { wishes.push(wish); return answer(); } });
  page.append(el);
  await show();
  assert.deepEqual(shown(el, "strong"), ["Oda", "Kat", "Bina", "Kafe", "Kütüphane"]);
  el.querySelector("[data-kind=oda]").click();
  const [name, furnished] = el.querySelectorAll("input");
  const problem = () => shown(el, ".w3-problem")[0];
  await submit(el.querySelector("form"));
  assert.equal(problem(), "Bir ad yazın.");
  write(name, "Giriş");
  await submit(el.querySelector("form"));
  assert.equal(problem(), "“Giriş” adı burada zaten kullanılıyor.");
  assert.equal(wishes.length, 0);
  write(name, " Toplantı odası ");
  await submit(el.querySelector("form"));
  assert.equal(problem(), "“Ana oda” odasındaki eşyalar “Toplantı odası” için yer bırakmıyor.");
  assert.deepEqual([name.value, el.querySelector(".w3-primary").textContent, el.querySelector(".w3-primary").disabled], [" Toplantı odası ", "Kur", false]);
  answer = async () => {};
  furnished.checked = false;
  await submit(el.querySelector("form"));
  assert.deepEqual(wishes, [{ kind: "oda", name: "Toplantı odası", parent_id: "m-k0" }, { kind: "oda", name: "Toplantı odası", parent_id: "m-k0", bare: true }]);
});

test("the rule of a new café: guests are named before it is sent, and Escape leads back to the list", async () => {
  const { world, page } = town({ answers: { "/api/gui/layout/land": { buildings: [], lands: [{ id: "istanbul", land_id: "marmara", name: "istanbul" }] } } });
  const wishes = [];
  const { el, show } = createFound(world, { build: async (wish) => { wishes.push(wish); } });
  page.append(el);
  await show();
  assert.deepEqual(shown(el, "strong"), ["Bina", "Kafe", "Kütüphane"], "I may build houses but change none of those that are there");
  el.querySelector("[data-kind=kafe]").click();
  write(el.querySelector("input"), "Sahil kafe");
  el.querySelectorAll(".w3-segment button")[1].click();
  await submit(el.querySelector("form"));
  assert.deepEqual([shown(el, ".w3-problem"), wishes.length], [["En az bir davetli adı yazın."], 0]);
  assert.deepEqual(shown(el, ".w3-chip"), ["bora"], "whoever is here can be invited with a click, staff need no invitation");
  el.querySelector(".w3-chip").click();
  await submit(el.querySelector("form"));
  assert.deepEqual(wishes, [{ kind: "kafe", name: "Sahil kafe", parent_id: "istanbul", access: "invited", invited: ["bora"] }]);
  el.querySelector("input").focus();
  press("Escape");
  await settle();
  assert.equal(shown(el, ".w3-structure").length, 3);
});

test("while I fill in a form others build: their house joins the list, and what I have written and chosen stays", async () => {
  const land = { buildings: ["m"], lands: [] };
  const { world, page } = town({ answers: { "/api/gui/layout/land": land } });
  const { el, show } = createFound(world, { build: async () => {} });
  page.append(el);
  await show();
  el.querySelector("[data-kind=oda]").click();
  const [name, where] = [el.querySelector("input"), el.querySelector("select")];
  const shownPlaces = () => where.querySelectorAll("option").map(o => o.textContent);
  write(name, "Arşiv");
  assert.deepEqual(shownPlaces(), ["Merkez"]);
  land.buildings = ["k", "m"];
  world.bus.emit("plan");
  await settle();
  assert.deepEqual([shownPlaces(), where.value, name.value], [["Merkez", "Köşe kafe"], "m-k0", "Arşiv"]);
});

test("without a connection one reads why and can ask again, in the list, in a form and in the window of a house", async () => {
  const { world, page } = town({ answers: {
    "/api/gui/layout/land": { buildings: ["m"], lands: [] },
    "/api/gui/layout/building": { building_id: "m", name: "merkez", may_change: false, floors: [] },
  } });
  const { el, show, ask } = createFound(world, { build: async () => {} });
  page.append(el);
  const { panel } = createHouse(world, { save: async () => {}, add() {}, resize() {} });
  const { api } = world;
  for (const [box, open, waiting, then] of [
    [el, show, "Katalog açılıyor", "OdaBir kata yeni bir oda ekler."],
    [el, () => ask("oda", "m-k0"), "Katalog açılıyor", "Yeni oda"],
    [panel.body, () => panel.open(), "Bina açılıyor", "MerkezKöşe kafeBu binayı yalnızca sahibi değiştirebilir."],
  ]) {
    world.api = async () => { throw new Error("Sunucuya ulaşılamadı."); };
    open();
    assert.equal(box.textContent, waiting);
    await settle();
    assert.equal(box.textContent, "Sunucuya ulaşılamadı.Yeniden dene");
    world.api = api;
    box.querySelector("button").click();
    await settle();
    assert.ok(box.textContent.startsWith(then), box.textContent);
  }
});

test("whoever closes the window before the city has answered reads the refusal nevertheless", async () => {
  const { world, page, toasts } = town({ answers: { "/api/gui/layout/land": { buildings: ["m"], lands: [] } } });
  let refuse;
  const { el, show } = createFound(world, { build: () => new Promise((_, no) => { refuse = no; }) });
  page.append(el);
  await show();
  el.querySelector("[data-kind=kat]").click();
  write(el.querySelector("input"), "Arşiv");
  await submit(el.querySelector("form"));
  assert.deepEqual([el.querySelector(".w3-primary").textContent, el.querySelector(".w3-primary").disabled], ["Kuruluyor", true]);
  el.hidden = true;
  refuse(new Error("“kose-kafe” üzerinde yapı kurma ya da değiştirme yetkiniz yok."));
  await settle();
  assert.deepEqual(toasts, ["“Köşe kafe” üzerinde yapı kurma ya da değiştirme yetkiniz yok."]);
});

test("a city without houses asks for the first one, and not any more when it stands", async () => {
  const { world, page } = town({ houses: 0 });
  const wishes = [];
  const first = createFirstHouse(world, { build: async (wish) => { wishes.push(wish); } });
  const card = page.querySelector(".w3-first");
  assert.ok(first.focus());
  assert.equal(document.activeElement.value, "Merkez");
  await submit(card);
  assert.deepEqual(wishes, [{ kind: "ilk-bina", name: "Merkez" }]);
  assert.ok(card.hidden && !first.focus());
  world.bus.emit("plan");
  assert.ok(!card.hidden, "somebody has taken it down again");
  Object.assign(world.plan, town().world.plan);
  world.bus.emit("plan");
  assert.ok(card.hidden);
});

test("news lead to a new place, and whoever had to leave one is told why", () => {
  const { world, page, toasts, went } = town();
  const news = createNews(world);
  const card = page.querySelector(".w3-news");
  const cafe = { change: "new", kind: "bina", id: "k", name: "kose-kafe", roomId: "k0" };
  const room = { change: "new", kind: "oda", id: "m1", name: "ofis", building: "merkez", floor: 0, roomId: "m1" };
  news.working([cafe]);
  assert.deepEqual(shown(card, "span"), ["“Köşe kafe” kuruluyor"]);
  for (const place of [cafe, room]) {
    news.finished([place]);
    card.querySelector(".w3-primary").click();
    assert.ok(card.hidden);
  }
  assert.deepEqual(went, [world.plan.buildings[1].door.x, "m1"], "a house is seen from the street");
  for (const change of ["gone", "shut"]) {
    world.bus.emit("evicted", { whole: true });
    news.finished([{ ...cafe, change }]);
    news.finished([{ ...cafe, change }]);
  }
  assert.deepEqual(toasts, ["Bulunduğunuz bina kaldırıldı.", "“Köşe kafe” kaldırıldı.", "Bulunduğunuz bina artık size kapalı.", "“Köşe kafe” artık size kapalı."]);
});

test("news go by themselves, but not under a hand that is about to press the button", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { world, page } = town();
  const news = createNews(world);
  const card = page.querySelector(".w3-news");
  news.finished([{ change: "new", kind: "bina", id: "k", name: "kose-kafe", roomId: "k0" }]);
  document.pointed = card.querySelector(".w3-primary");
  t.mock.timers.tick(60000);
  assert.ok(!card.hidden);
  document.pointed = page;
  t.mock.timers.tick(1000);
  assert.ok(card.hidden);
});

test("a room that is taken down while I am on my way to it does not leave me in the dark", async () => {
  const { world } = town();
  const curtain = [];
  world.hud.curtain = async (on) => { curtain.push(on); };
  Object.assign(world.player, { position: { x: 500, y: 0, z: 0 }, teleport() {} });
  Object.assign(world, { nav: { path: () => null, standing: () => null }, terrain: () => 0 });
  const guide = createGuide(world);
  const arrived = guide.go(guide.roomGoal("k0"));
  delete world.plan.rooms.k0;
  assert.equal(await arrived, false);
  assert.deepEqual(curtain, [true, false]);
});

test("the window of a house: what the city refuses is told in its line, and Escape closes the line first", async () => {
  const inside = { rooms: 1, documents: 0, furniture: 3, tasks: 0, staff: [], people: [] };
  const facts = { building_id: "m", name: "merkez", may_change: true, venue: null, inside, floors: [{ id: "m-k0", rooms: [{ id: "m0", name: "giris", inside }, { id: "m1", name: "ofis", inside }] }] };
  const { world } = town({ answers: { "/api/gui/layout/building": facts } });
  const saved = [];
  let answer = async () => { throw new Error("“ofis” içinde başkaları var."); };
  const { panel } = createHouse(world, { save: (...args) => { saved.push(args); return answer(); }, add() {}, resize() {} });
  const line = () => panel.body.querySelector("[data-id=m1]");
  panel.open();
  await settle();
  line().querySelectorAll("button")[1].click();
  await settle();
  assert.equal(line().querySelector("p").textContent.replaceAll("\u00a0", " "), "“Ofis” kaldırılsın mı? İçindekiler de silinir: 3 eşya. Bu geri alınamaz.");
  line().querySelector(".w3-danger").click();
  await settle();
  assert.deepEqual(shown(line(), ".w3-problem"), ["“Ofis” içinde başkaları var."]);
  const [request, back, gone] = saved.pop();
  assert.deepEqual([request, back, new Set(gone)], [{ url: "/api/gui/layout/take-down", body: { node_id: "m1" } }, null, new Set(["m1"])]);
  press("Escape");
  await settle();
  assert.ok(panel.isOpen && shown(line(), "span")[0] === "Ofis");
  answer = async () => {};
  line().querySelector("button").click();
  await settle();
  write(line().querySelector("input"), "Arşiv");
  await submit(line());
  assert.deepEqual(saved.pop(), [
    { url: "/api/gui/layout/rename", body: { node_id: "m1", name: "Arşiv" } }, { steps: [{ url: "/api/gui/layout/rename", body: { node_id: "m1", name: "ofis" } }] }, undefined,
  ]);
  press("Escape");
  assert.ok(!panel.isOpen);
});
