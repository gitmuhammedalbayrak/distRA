import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
const { EXAMPLES, clearance, freshName, modelChoices, stateOfMind, threshold } = await import("../../distra/web/js/world3d/crew3d.js");

test("somebody new gets a name that nobody in the city has, however it is written", () => {
  const first = freshName([]);
  assert.ok(first);
  const next = freshName([first.toLocaleUpperCase("tr")]);
  assert.notEqual(next, first);
  const all = [];
  for (let name = freshName(all); name; name = freshName(all)) all.push(name);
  assert.equal(new Set(all).size, all.length);
  assert.equal(freshName(all), "", "then the user has to think of one");
  assert.equal(freshName([], n => n === first), next, "somebody who looks like nobody here");
  assert.equal(freshName([], () => true), first);
});

test("the examples fill in the whole form", () => {
  assert.equal(EXAMPLES.length, 3);
  for (const [label, title, task] of EXAMPLES) {
    assert.ok(label.length < 20 && title.length < 80 && task.length > 60 && task.length < 400, label);
  }
});

test("the model of the city comes first, one that is gone stays in sight", () => {
  const city = { model: "qwen2.5:3b", models: ["llama3.2", "qwen2.5:3b"] };
  assert.deepEqual(modelChoices(city).map(([value]) => value), ["", "llama3.2", "qwen2.5:3b"]);
  assert.match(modelChoices(city)[0][1], /qwen2\.5:3b/);
  assert.deepEqual(modelChoices({ model: "qwen2.5:3b", models: ["llama3.2"] }).map(([value]) => value), ["llama3.2"], "what is not installed is not offered");
  assert.deepEqual(modelChoices(city, "mistral").at(-1), ["mistral", "mistral (kurulu değil)"]);
  assert.equal(modelChoices(city, "llama3.2").length, 3);
});

test("what the staff thinks with, or what is missing", () => {
  const state = (mind) => { const { ready, text } = stateOfMind(mind); return [ready, text]; };
  assert.deepEqual(state({ provider: "ollama", model: "a", models: ["a"] }), [true, "Ollama, a"]);
  assert.deepEqual(state({ provider: "ollama", model: "a", models: [], error: "refused" })[0], false);
  assert.notEqual(state({ provider: "ollama", model: "a", models: [], error: "refused" })[1], state({ provider: "ollama", model: "a", models: [] })[1]);
  assert.deepEqual(state({ provider: "openai", model: "gpt-4o-mini", models: [], configured: true }), [true, "OpenAI, gpt-4o-mini"]);
  assert.deepEqual(state({ provider: "gemini", model: "x", models: ["a"], configured: false }), [false, "Gemini için anahtar girilmemiş."]);
});

test("the doorway is where the way comes into the room", () => {
  const inside = (p) => p.z < 4;
  const door = threshold({ x: 0, y: 0, z: 9 }, [{ x: 0, y: 0, z: 6 }, { x: 2, y: 0.2, z: 2 }], inside);
  assert.ok(door.z < 4 && door.z > 3.8 && door.x > 0.9 && door.x < 1.1, JSON.stringify(door));
  assert.equal(threshold({ x: 0, y: 0, z: 9 }, [{ x: 0, y: 0, z: 6 }], inside), null);
});

test("how near somebody passes by", () => {
  const way = [{ x: 0, z: 4 }, { x: 4, z: 4 }];
  const near = [[1, 2], [2, 5], [-3, 0], [7, 8], [0, 4]].map(([x, z]) => clearance({ x, z }, { x: 0, z: 0 }, way));
  assert.deepEqual(near, [1, 1, 3, 5, 0]);
  assert.equal(clearance({ x: 3, z: 4 }, { x: 0, z: 0 }, [{ x: 0, z: 0 }]), 5, "whoever stands is a way as well");
});

// ------------------------------------------------------------------------ the module itself, with a page of a few lines
class Node {
  constructor(tag) { Object.assign(this, { tag, children: [], value: "", hidden: false, disabled: false, style: {}, dataset: {}, parentNode: null }); }
  setAttribute(key, value) { this[key] = key === "hidden" || key === "disabled" ? true : value; }
  append(...nodes) { for (const n of nodes) { const node = typeof n === "object" ? n : Object.assign(new Node("#text"), { text: n }); node.parentNode = this; this.children.push(node); } }
  prepend(node) { node.parentNode = this; this.children.unshift(node); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  get textContent() { return this.text ?? this.children.map(c => c.textContent).join(""); }
  set textContent(text) { this.replaceChildren(text); }
  all(tag) { return this.children.flatMap(c => [...(c.tag === tag ? [c] : []), ...c.all(tag)]); }
  querySelector() { return this.all("button")[0]; }
  contains(node) { return node === this || this.children.some(c => c.contains(node)); }
  closest() { return this.parentNode; }
  focus() { document.activeElement = this; }
  insertAdjacentHTML() {} addEventListener() {} remove() {} select() {} setSelectionRange() {}
}
globalThis.document = { createElement: (tag) => (tag === "template" ? { content: { firstChild: new Node("svg") } } : new Node(tag)) };
globalThis.matchMedia = () => ({ matches: true });
const { createCrew } = await import("../../distra/web/js/world3d/crew3d.js");
const { createBus } = await import("../../distra/web/js/world3d/world.js");
const settle = async () => { for (let i = 0; i < 20; i += 1) await null; };

/** A city with two desks: Derya sits at m1, nobody at m2; `answers`: what the server says, by address. */
function city({ remote = false, answers = {}, people = [{ actor: "Derya", kind: "agent", key: "r|Derya", masaId: "m1", roomId: "r" }] } = {}) {
  const asked = [];
  const toasts = [];
  const panels = [];
  const staff = [{ name: "Derya", title: "Sekreter", model: "", task_prompt: "Özet yaz", working: false, last: null }];
  const reply = {
    "/api/gui/staff": (body) => (body ? { ...body } : { staff }), "/api/gui/staff/run": () => { Object.assign(staff[0], { working: true, last: null }); return { started: true }; }, "/api/gui/staff/delete": () => ({ deleted: true }),
    "/api/gui/ai-providers": () => ({ active_provider: "ollama", ollama: { url: "http://127.0.0.1:11434", model: "a" }, openai: { model: "g", configured: false }, gemini: { model: "g", configured: false } }), ...answers,
  };
  globalThis.fetch = async () => ({ json: async () => ({ provider: "ollama", model: "a", models: ["a"] }) });
  const world = {
    remote, me: "deniz", localActor: "deniz", state: { current: { id: "mine" } }, bus: createBus(), people: { list: () => people }, items: { seats: new Map() },
    desk: { close() {} }, player: { roomId: "r", look: "m01" }, humans: { defaultLook: (name) => (name === "Derya" ? "m01" : "f01") }, toast: (text) => { toasts.push(text); },
    api: async (url, body) => { asked.push([url, body]); const answer = reply[url](body); if (answer instanceof Error) throw answer; return answer; },
    hud: { panel: ({ title }) => { const p = { el: new Node("section"), body: new Node("div"), heading: new Node("strong"), title, open() { p.isOpen = true; }, close() { p.isOpen = false; } }; panels.push(p); return p; } },
  };
  for (const [id, n] of [["m1", 1], ["m2", 1], ["mine", 1], ["table", 4]]) for (let i = 0; i < n; i += 1) world.items.seats.set(`${id}:${i}`, { id: `${id}:${i}`, deskId: id, desk: true });
  const crew = createCrew(world);
  const body = new Node("div");
  const at = async (id) => { crew.atDesk(body, { id, roomId: "r", label: id }); await settle(); const [line] = body.children; return !line || line.hidden ? "" : line.textContent; };
  return { crew, world, asked, toasts, staff, people, body, at, panel: panels[0], runs: () => asked.filter(([url]) => url.endsWith("/run")).length };
}

test("the window of a desk says who works there, and offers to hire only where somebody could work", async () => {
  const c = city();
  c.world.bus.emit("people");
  await settle();
  assert.equal(await c.at("m1"), "DeryaSekreterGöreve başlat");
  assert.equal(await c.at("m2"), "Bu masada kimse çalışmıyorPersonel al");
  assert.equal(await c.at("mine"), "", "my own desk");
  assert.equal(await c.at("table"), "", "a table for several people");
  assert.equal(c.crew.titleOf("Derya"), "Sekreter");
  c.staff[0].title = "Derya";                            // so the city calls who has no title
  c.people[0].working = true;
  c.world.bus.emit("people");
  await settle();
  assert.equal(c.crew.titleOf("Derya"), "");
  assert.equal(await c.at("m1"), "DeryaÇalışıyor");
});

test("a second click does not start a task twice, and whoever works cannot be started", async () => {
  const c = city();
  c.world.bus.emit("people");
  await settle();
  await c.at("m1");
  const [button] = c.body.all("button");
  button.focus();
  button.onclick();
  assert.equal(await c.at("m1"), "DeryaSekreterÇalışıyor", "also before the news of it comes with the stream");
  assert.ok(document.activeElement === c.body, "the keyboard stays in the window");
  c.crew.start("Derya");
  await settle();
  assert.equal(c.runs(), 1);
  c.people[0].working = true;
  c.world.bus.emit("people");
  await settle();
  await c.crew.start("Derya");
  assert.equal(c.runs(), 1);
  const [, text, run] = c.crew.offers("Derya", () => {})[0];
  assert.deepEqual([text, run], ["Çalışıyor", null]);
  assert.equal(await c.at("m1"), "DeryaSekreterÇalışıyor");
});

test("why a task may not begin stands beside the button, for the menu it is told in the room", async () => {
  const c = city({ answers: { "/api/gui/staff/run": () => new Error("Bu odada yazma yetkiniz yok.") } });
  c.world.bus.emit("people");
  await settle();
  c.world.desk.isOpen = true;
  await c.at("m1");
  c.body.all("button")[0].onclick();
  await settle();
  assert.equal(await c.at("m1"), "DeryaSekreterGöreve başlatBu odada yazma yetkiniz yok.");
  assert.deepEqual(c.toasts, []);
  c.world.desk.isOpen = false;
  await c.crew.start("Derya");
  assert.deepEqual(c.toasts, ["Bu odada yazma yetkiniz yok."]);
  assert.equal(c.crew.trouble("Derya"), "Bu odada yazma yetkiniz yok.");
  c.people.pop();                                        // there is news of the staff: what was refused before no longer counts
  c.world.bus.emit("people");
  await settle();
  assert.equal(c.crew.trouble("Derya"), "");
});

test("the end of a task is told to me in another room, its failure stands in the menu", async () => {
  const c = city();
  const work = async (working, last) => {
    c.people[0].working = c.staff[0].working = working;
    c.staff[0].last = last;
    c.world.bus.emit("people");
    await settle();
  };
  await work(false, null);
  assert.equal(c.crew.trouble("Derya"), "");
  c.world.player.roomId = "elsewhere";
  await c.crew.start("Derya");
  await work(true, null);
  assert.deepEqual(c.toasts, []);
  await work(false, { ok: false, reason: "Ollama hatası: refused", at: 1 });
  assert.equal(c.toasts.length, 1);
  assert.match(c.toasts[0], /^Derya görevini yapamadı\. /);
  assert.match(c.crew.trouble("Derya"), /^Son görev yapılamadı\. /);
  assert.match(await c.at("m1"), /Göreve başlat.*Son görev yapılamadı/);
  await c.crew.start("Derya");
  c.world.player.roomId = "r";
  await work(true, null);
  await work(false, { ok: true, document: { id: "d", name: "Günlük özet" }, at: 2 });
  assert.equal(c.toasts.length, 1, "in the same room they say it themselves");
  assert.equal(c.crew.trouble("Derya"), "");
});

test("a task that ends at once is noticed as well", async () => {
  const over = { working: false, last: { ok: false, reason: "Ollama hatası: refused", at: 1 } };
  const c = city({ answers: { "/api/gui/staff/run": () => { Object.assign(c.staff[0], over); return { started: true }; } } });
  c.world.player.roomId = "elsewhere";
  await c.crew.start("Derya");
  assert.equal(c.toasts.length, 1);
  assert.match(await c.at("m1"), /Göreve başlat/);
  // Begun and ended between two pictures, while the answer of the city still said that she works.
  c.staff[0].working = true;
  c.world.bus.emit("people");
  await settle();
  assert.match(await c.at("m1"), /Çalışıyor/);
  Object.assign(c.staff[0], over);
  c.world.bus.emit("people");
  await settle();
  assert.match(await c.at("m1"), /Göreve başlat/);
});

test("dismissing asks once more, and only then does it", async () => {
  const c = city();
  c.world.bus.emit("people");
  await settle();
  let sure = null;
  const [, text, run, , stays] = c.crew.offers("Derya", (question, answer, yes) => { sure = { question, answer, yes }; }).at(-1);
  assert.deepEqual([text, stays], ["İşten çıkar", true]);
  run();
  assert.match(sure.question, /Derya/);
  assert.ok(!c.asked.some(([url]) => url.endsWith("/delete")));
  sure.yes();
  await settle();
  assert.deepEqual(c.asked.at(-1), ["/api/gui/staff/delete", { name: "Derya" }]);
});

test("the form knows the desk, keeps what was typed when the server refuses, and shows why", async () => {
  const refusal = "“Derya” adında biri zaten var. Başka bir ad seçin.";
  let refuse = true;
  const c = city({ answers: { "/api/gui/staff": (body) => (!body ? { staff: [] } : refuse ? new Error(refusal) : { ...body }) } });
  await c.at("m2");
  c.body.all("button")[0].onclick();
  await settle();
  const [form] = c.panel.body.all("form");
  const [name] = form.all("input");
  const [task] = form.all("textarea");
  assert.ok(name.value && !["Derya", "deniz"].includes(name.value), "a name that is free");
  form.all("button").find(b => b.textContent === EXAMPLES[1][0]).onclick();
  assert.deepEqual([form.all("input")[1].value, task.value], [EXAMPLES[1][1], EXAMPLES[1][2]]);
  await form.onsubmit({ preventDefault() {} });
  assert.ok(c.panel.isOpen && form.textContent.includes(refusal) && task.value === EXAMPLES[1][2]);
  refuse = false;
  c.world.player.roomId = "elsewhere";          // I have left the room meanwhile, so nobody has to make way
  await form.onsubmit({ preventDefault() {} });
  assert.equal(c.panel.isOpen, false);
  assert.deepEqual(c.asked.filter(([url, body]) => url === "/api/gui/staff" && body).at(-1)[1],
    { name: name.value, title: EXAMPLES[1][1], task_prompt: EXAMPLES[1][2], model: "", masa_id: "m2" });
});

/** I sit on `seat` at the desk m2 and hire somebody for it, who comes along `path`. Returns the city, my walks and the new one. */
async function hireFrom(seat, path = (from, to) => [to]) {
  const c = city();
  const { player, items } = c.world;
  const walks = [];
  const them = { kind: "agent", key: "r|new", masaId: "m2", roomId: "r", x: -3, y: 0, z: 9, human: {}, seat: null };
  Object.assign(items.seats.get("m2:0"), { x: 0, y: 0, z: 0, yaw: 0, approach: { x: 0, z: 0.6 } });
  Object.assign(player, { position: { x: seat.x, y: 0, z: seat.z }, seat, yaw: 0, camMode: "fps", body: { speed: 0 },
    stand: async () => { player.seat = null; return true; }, walkTo: async (p) => { walks.push(p); Object.assign(player.position, { x: p.x, z: p.z }); return true; } });
  c.world.nav = { free: (x, y, z) => z > -2 || x > 0, path };
  c.world.plan = { houses: [{ id: "h", minX: -4, maxX: 4, minZ: -4, maxZ: 4, height: 3, floors: [{ y: 0 }], rooms: [{ id: "r", floorIndex: 0, minX: -4, maxX: 4 }] }] };
  await c.at("m2");
  c.body.all("button")[0].onclick();
  await settle();
  const [form] = c.panel.body.all("form");
  form.all("textarea")[0].value = "Özet yaz.";
  c.people.push(Object.assign(them, { actor: form.all("input")[0].value }));
  await form.onsubmit({ preventDefault() {} });
  await settle();
  return { c, walks, them };
}

test("whoever hires at the desk where they sit gives up the chair and sees the new one come in, unless they look elsewhere", async () => {
  const { c, walks, them } = await hireFrom({ id: "m2:0", deskId: "m2", x: 0, z: 0 });
  const { player } = c.world;
  assert.equal(player.seat, null);
  assert.equal(walks.length, 1);
  assert.ok(Math.hypot(walks[0].x, walks[0].z) > 1.5 && walks[0].x > 0, "across the desk, where there is room to stand");

  const look = (seconds) => { for (let i = 0; i < seconds * 20; i += 1) c.crew.update(0.05, performance.now()); return player.yaw; };
  const toward = (p) => Math.cos(player.yaw - Math.atan2(player.position.x - p.x, player.position.z - p.z));
  look(4);
  const way = (4 - 9) / (player.position.z - 9);        // the wall with the door stands at z = 4
  assert.ok(toward({ x: -3 + (player.position.x + 3) * way, z: 4 }) > 0.99, "first at the doorway");
  Object.assign(them, { x: 3, z: 2 });
  look(4);
  assert.ok(toward(them) > 0.99, "then at the person");
  player.yaw += 1;                                       // the user turns the camera
  const mine = player.yaw;
  assert.equal(look(1), mine);
});

test("nobody stands in the way of the new one", async () => {
  const { walks } = await hireFrom({ id: "m2:0", deskId: "m2", x: 0, z: 0 }, (from, to) => [{ x: 1.1, z: -6 }, { x: 1.1, z: 0.6 }, to]);
  assert.ok(walks[0].x < -1.5, "on the other side of the way");
});

test("on a chair for guests one stays seated while the new one comes in", async () => {
  const chair = { id: "m2:1", deskId: "m2", x: 0, z: -1.2 };
  const { c, walks } = await hireFrom(chair);
  assert.equal(c.world.player.seat, chair);
  assert.equal(walks.length, 0);
});

test("the key of a provider is never shown, stays when nothing is typed, and is deleted only when asked twice", async () => {
  const stored = { active_provider: "openai", ollama: { url: "http://127.0.0.1:11434", model: "a" }, openai: { model: "g", configured: true, api_key: "sk-1...9abc" }, gemini: { model: "m", configured: false } };
  const c = city({ answers: { "/api/gui/ai-providers": () => stored } });
  globalThis.fetch = async () => ({ json: async () => ({ provider: "openai", model: "g", models: [] }) });
  const section = c.crew.settings();
  await settle();
  const saved = () => c.asked.filter(([url, body]) => url.endsWith("/ai-providers") && body).map(([, body]) => body);
  const send = async () => { await section.all("form")[0].onsubmit({ preventDefault() {} }); await settle(); };
  const key = () => section.all("input").find(i => i.type === "password");
  assert.equal(key().value, "");
  assert.ok(!section.all("input").some(i => i.value.includes("sk-")) && !section.textContent.includes("sk-"));
  await send();
  key().value = " sk-new ";
  await send();
  assert.deepEqual(saved(), [{ active_provider: "openai", openai: { model: "g" } }, { active_provider: "openai", openai: { model: "g", api_key: "sk-new" } }]);
  const forget = section.all("button").find(b => b.textContent === "Kayıtlı anahtarı sil");
  forget.onclick();
  assert.equal(saved().length, 2);
  forget.onclick();
  await settle();
  assert.deepEqual(saved().at(-1), { openai: { api_key: "" } });
  section.all("button").find(b => b.textContent === "Gemini").onclick();
  assert.ok(section.textContent.includes("Şu an OpenAI kullanılıyor") && !section.textContent.includes("Kayıtlı anahtarı sil"));
});

test("a visitor can do nothing of this", async () => {
  const c = city({ remote: true });
  c.world.bus.emit("people");
  await settle();
  assert.deepEqual([await c.at("m2"), await c.at("m1")], ["", ""]);
  assert.deepEqual(c.crew.offers("Derya", () => {}), []);
  assert.equal(c.crew.trouble("Derya") + c.crew.titleOf("Derya"), "");
  assert.equal(c.crew.settings(), null);
  assert.deepEqual(c.asked, [], "and nothing is asked for");
});

test("the form lies above the window of the desk, also on a phone, where that one fills the screen", () => {
  const css = ["", "-build", "-talk", "-found"].map(n => readFileSync(new URL(`../../distra/web/world3d${n}.css`, import.meta.url), "utf8")).join("\n");
  const levels = [...css.matchAll(/([^{}]*\.w3-panel[^{}]*)\{[^{}]*z-index: (\d+)/g)].map(([, selector, level]) => [selector.trim(), Number(level)]);
  const dialog = levels.filter(([selector]) => selector === ".w3-panel-center");
  const others = levels.filter(([selector]) => selector !== ".w3-panel-center");
  assert.equal(dialog.length, 1);
  assert.ok(others.length >= 4);
  for (const [selector, level] of others) assert.ok(level < dialog[0][1], selector);
});
