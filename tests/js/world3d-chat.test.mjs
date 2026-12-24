// The chat and the sheet for documents as one uses them: written into, clicked at, with a line to the server that breaks.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

import { openPage, press, stopClock, write } from "./page.mjs";

globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
const load = name => import(`../../distra/web/js/world3d/${name}.js`);
const clock = stopClock();

class Stream {
  constructor() { this.ears = {}; this.readyState = 1; Stream.now = this; }
  addEventListener(type, run) { this.ears[type] = run; }
  close() { this.readyState = 2; }
  tell(type, more) { this.ears[type]?.({ data: JSON.stringify({ type, ...more }) }); }
}

/** A city with these people in the room of Deniz, whose page this is. The people themselves and the server are made up. */
async function city(t, names, { agents = [], coming = [] } = {}) {
  const page = openPage();
  const [{ createWorld }, { createSync }, { createChat }] = [await load("world"), await load("worldsync"), await load("chat3d")];
  const asked = [];
  const dom = document.createElement("canvas");
  dom.setAttribute("tabindex", "0");
  page.append(dom);
  const world = createWorld({
    core: { quality: { settings: {} }, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), renderer: { domElement: dom }, size: { x: 1280, y: 720 } },
    materials: {}, container: page, state: { viewer_actor: "deniz", local_actor: "deniz", layout_rev: 1 },
  });
  const salon = { id: "salon", name: "salon", buildingId: "ev", floorIndex: 0, x: 0, y: 0, z: 0 };
  world.plan = { rooms: { salon }, buildings: [{ id: "ev", name: "ev", rooms: [salon] }] };
  world.api = async (url, body) => { asked.push([url.replace("/api/gui/", ""), body]); return {}; };
  const human = new Proxy({}, { get: (_, key) => (key === "head" ? to => to.set(0, 1.7, 0) : () => {}) });
  const person = (actor) => {
    const label = { typing: false, say: () => ({ drop() {} }), setState: (now) => { Object.assign(label, now); } };
    return { actor, kind: agents.includes(actor) ? "agent" : "human", roomId: "salon", x: 1, y: 0, z: 1, live: true, distance: 1, key: `salon|${actor}`, human, label };
  };
  const people = names.map(person);
  world.people = { list: () => people, find: a => people.find(p => p.actor === a) || null, coming: () => coming.map(actor => ({ actor, kind: "human", roomId: "salon", x: 0, z: 0 })) };
  world.player = { roomId: "salon", position: new THREE.Vector3(), yaw: 0, body: { yaw: 0, stop() {} }, act() {}, entry: { ...person("deniz"), key: "me" } };
  world.items = { seats: new Map(), byId: new Map() };
  world.voice = { chimes: 0, chime() { this.chimes += 1; } };
  world.social = { isSilenced: () => false, menu() {} };
  world.sync = createSync(world, { Stream });
  world.chat = createChat(world);
  const hello = async (more = {}) => {
    Stream.now.tell("hello", { you: "deniz", now: Date.now(), layout_rev: 1, presence: {}, poses: [], seats: {}, voice: {}, typing: {}, chat: [], ...more });
    world.sync.pose({ room_id: "salon", x: 0, y: 0, z: 0, yaw: 0, mode: "stand", seat: null, look: "m01" });
    await clock.settle();
  };
  world.sync.connect();
  await hello();
  t.after(() => { world.chat.dispose(); world.sync.dispose(); });
  return {
    world, page, asked, hello, label: actor => world.people.find(actor).label,
    said: (id, actor, text, more = {}) => ({ id, room_id: "salon", actor, kind: "human", text, mode: "say", to: null, ts: Date.now(), ...more }),
    field: page.querySelector(".w3-chat-input"),
    /** The line stands while the server gives a sign every now and then. */
    pass: ms => clock.pass(ms, (now) => { world.chat.update(0.1, now); Stream.now.tell("ping", { t: Date.now() }); }),
    sent: () => asked.filter(([url]) => url === "chat/send" || url === "agent-chat").map(([, body]) => body),
  };
}

test("a whisper goes to whom one has chosen in the list, also if two have nearly the same name", async (t) => {
  const c = await city(t, ["ayse", "Ayşe"]);
  write(c.field, "/f ay");
  const choices = c.page.querySelectorAll(".w3-chat-option");
  assert.equal(choices.length, 2);
  choices.find(o => o.textContent.includes("Ayşe")).onpointerdown({ preventDefault() {} });
  write(c.field, "Sana özel");
  press("Enter");
  await clock.settle();
  assert.deepEqual(c.sent().map(b => [b.mode, b.to, b.text]), [["whisper", "Ayşe", "Sana özel"]]);
});

test("whoever has just come in on the 2D pages has no body yet, but hears me and can be whispered to", async (t) => {
  const c = await city(t, ["ayla"], { coming: ["cem"] });
  await c.pass(500);
  assert.equal(c.page.querySelector(".w3-chat-hearing").textContent, "Ayla ve Cem duyar");
  write(c.field, "/f cem Hoş geldin");
  press("Enter");
  await clock.settle();
  assert.deepEqual(c.sent().map(b => [b.mode, b.to, b.text]), [["whisper", "cem", "Hoş geldin"]]);
});

test("somebody of the staff answers to “@isim”, wherever it stands in the sentence", async (t) => {
  const c = await city(t, ["bora", "kaptan"], { agents: ["kaptan"] });
  for (const line of ["@kaptan gemi nerede?", "Gemi nerede @kaptan", "Gemi, @Kaptan nerede?", "Bence kaptan bilir", "@bora sen biliyor musun?"]) {
    c.asked.length = 0;
    write(c.field, line);
    press("Enter");
    await clock.settle();
    assert.equal(c.asked.some(([url]) => url === "agent-chat"), line.toLowerCase().includes("@kaptan"), line);
    await c.pass(1500);                  // nobody may say everything at once
  }
});

test("what was said in the room before I came in is in the log after a short loss of the line, but is not told as missed", async (t) => {
  const c = await city(t, ["bora"]);
  await c.pass(3000);
  Object.assign(Stream.now, { readyState: 0 }).onerror();
  await clock.pass(3000, now => c.world.chat.update(0.1, now));
  const early = c.said("1", "bora", "Deniz, orada mısın?", { ts: Date.now() - 20000 });
  await c.hello({ chat: [early] });
  await c.pass(300);
  assert.deepEqual([c.world.voice.chimes, c.page.querySelector(".w3-toasts").textContent], [0, ""]);
  assert.ok(c.page.querySelector(".w3-chat-log .w3-old").textContent.includes(early.text));

  Object.assign(Stream.now, { readyState: 0 }).onerror();
  await clock.pass(3000, now => c.world.chat.update(0.1, now));
  await c.hello({ chat: [early, c.said("2", "bora", "Deniz, duyuyor musun?", { ts: Date.now() - 1000 })] });
  await c.pass(300);
  assert.equal(c.world.voice.chimes, 1);
  assert.match(c.page.querySelector(".w3-toasts").textContent, /Bağlantı yokken Bora size seslendi\./);
});

test("what was whispered while the line was down is told once, and can be answered at once", async (t) => {
  const c = await city(t, ["ayla", "bora"]);
  Stream.now.tell("chat", c.said("1", "bora", "selam", { mode: "whisper", to: "deniz" }));
  await c.pass(1000);
  assert.equal(c.world.voice.chimes, 1);
  Object.assign(Stream.now, { readyState: 0 }).onerror();
  await clock.pass(3000, now => c.world.chat.update(0.1, now));
  const missed = [c.said("2", "ayla", "Hemen gel!", { mode: "whisper", to: "deniz" }), c.said("3", "ayla", "Neredesin?", { mode: "whisper", to: "deniz" })];
  await c.hello({ chat: [c.said("1", "bora", "selam", { mode: "whisper", to: "deniz", ts: Date.now() - 4000 }), ...missed] });
  await c.pass(500);
  assert.equal(c.world.voice.chimes, 2, "one sound for both");
  const toasts = c.page.querySelector(".w3-toasts").textContent;
  assert.match(toasts, /Ayla size fısıldadı/);
  assert.doesNotMatch(toasts, /Bora/, "I knew that one");
  press("KeyY");
  assert.match(c.page.querySelector(".w3-chat-mode").textContent, /Ayla/);
});

test("a tap on “Yanıtla” does not open the log first, which would take the button away from under the finger", async (t) => {
  const c = await city(t, ["ayla"]);
  Stream.now.tell("chat", c.said("1", "ayla", "Kimseye söyleme", { mode: "whisper", to: "deniz" }));
  await c.pass(500);
  /** The page may keep the focus where it is when a finger comes down. */
  const tap = (node) => { if (node.dispatchEvent(new CustomEvent("pointerdown"))) node.focus(); };
  const answer = c.page.querySelector(".w3-chat-reply");
  for (const node of [answer, c.page.querySelector("button.w3-chat-name")]) {
    tap(node);
    assert.notEqual(document.activeElement, node, node.textContent);
  }
  answer.click();
  write(c.field, "Söz");
  press("Enter");
  await clock.settle();
  assert.deepEqual(c.sent().map(b => [b.mode, b.to, b.text]), [["whisper", "ayla", "Söz"]]);
});

test("a mouse that comes to rest on “Yanıtla” does not open the log either, only one beside it does", async (t) => {
  const c = await city(t, ["ayla"]);
  Stream.now.tell("chat", c.said("1", "ayla", "Kimseye söyleme", { mode: "whisper", to: "deniz" }));
  await c.pass(500);
  const root = c.page.querySelector(".w3-chat");
  const rests = async (node) => {
    document.pointed = node;
    root.dispatchEvent(Object.assign(new CustomEvent("pointerenter"), { pointerType: "mouse" }));
    await c.pass(700);
    return root.classList.contains("w3-on");
  };
  const seen = [await rests(root.querySelector(".w3-chat-reply")), await rests(root.querySelector(".w3-chat-said"))];
  document.pointed = null;
  assert.deepEqual(seen, [false, true]);
});

test("a message without an end stays until it is taken away", async (t) => {
  const c = await city(t, []);
  const words = () => c.page.querySelector(".w3-toasts").textContent;
  const lasting = c.world.toast("Bağlantı yok", "error", Infinity);
  c.world.toast("Kaydedildi");
  await c.pass(500);
  assert.equal(words(), "Bağlantı yokKaydedildi");
  await c.pass(30_000);
  assert.equal(words(), "Bağlantı yok");
  for (const text of ["Bir. ", "İki. ", "Üç. ", "Dört. "]) c.world.toast(text);
  assert.equal(words(), "Bağlantı yokÜç. Dört. ", "it does not make room for others either");
  await c.pass(30_000);
  assert.equal(words(), "Bağlantı yok");
  lasting.remove();
  assert.equal(words(), "");
});

test("somebody is shown as typing until the server says that they have stopped, or the line is lost", async (t) => {
  const c = await city(t, ["ayla"]);
  Stream.now.tell("typing", { room_id: "salon", actor: "ayla", on: true });
  await c.pass(30_000);
  assert.equal(c.label("ayla").typing, true, "a long answer takes its time");
  Stream.now.tell("typing", { room_id: "salon", actor: "ayla", on: false });
  await c.pass(200);
  assert.equal(c.label("ayla").typing, false);
  Stream.now.tell("typing", { room_id: "salon", actor: "ayla", on: true });
  await c.pass(200);
  Object.assign(Stream.now, { readyState: 0 }).onerror();
  await clock.pass(300, now => c.world.chat.update(0.1, now));
  assert.equal(c.label("ayla").typing, false, "nobody would tell me the end");
});

test("texts that are not stored wait beside the sheet, each under the name of its document", async (t) => {
  const c = await city(t, []);
  c.world.windows = { onLoad: () => () => {}, borrow() {}, showFlat() {} };
  const texts = { rapor: "", not: "eski", liste: "üç" };
  const { createSheet } = await load("documents3d");
  const sheet = createSheet(c.world, { closed: () => false, list: async () => [], read: async e => ({ text: texts[e.id], paper: null }) }, {});
  c.page.append(sheet.el);
  const body = sheet.el.querySelector("textarea");
  const open = id => sheet.open({ id, name: `${id}.txt`, parentId: "masa", kind: null });
  const waits = () => { const line = sheet.el.querySelector(".w3-aside"); return line.hidden ? "" : /“(.*)”/.exec(line.textContent)[1]; };
  const back = () => { sheet.el.querySelector(".w3-aside button").click(); return body.value; };
  await open("rapor");
  write(body, "Üç saatlik rapor");
  await open("not");
  assert.equal(waits(), "Rapor");
  write(body, "eski ve bir kelime");
  await open("liste");
  assert.equal(waits(), "Not");
  await open("rapor");
  assert.equal(waits(), "Rapor", "the document on the sheet gets its own text back");
  assert.equal(back(), "Üç saatlik rapor");
  assert.equal(waits(), "Not");
  assert.equal(back(), "eski ve bir kelime");
  assert.equal(waits(), "Rapor", "what I have not stored has made room again");
  assert.equal(back(), "Üç saatlik rapor");
});

test("the host of a café that was founded a moment ago can silence a guest and show them out", async (t) => {
  const c = await city(t, []);
  const { world, page } = c;
  const places = [{ id: "eski", muted_actors: [], banned_actors: [] }];
  const answer = world.api;
  world.api = async (url, body) => ({ ...await answer(url, body), places: places.map(p => ({ ...p })) });
  const nothing = { settings: () => "", offers: () => [], trouble: () => "", titleOf: () => "", isSpeaking: () => false, chime() {} };
  Object.assign(world, { crew: nothing, voice: nothing, solids: { ray: () => 9 }, interact: { on: () => () => {} }, humans: { ready: Promise.resolve(), looks: () => [], defaultLook: () => "m01" } });
  Object.assign(world.player, { camMode: "tps", settings: { sensitivity: 1 } });
  const { createSocial } = await load("social3d");
  world.social = createSocial(world);
  t.after(() => world.social.dispose());
  await clock.settle();
  world.plan.rooms.bar = { id: "bar", name: "bar", buildingId: "kafe", floorIndex: 0, x: 0, y: 0, z: 30 };
  world.plan.buildings.push({ id: "kafe", name: "kafe", rooms: [world.plan.rooms.bar] });
  const guest = { ...world.player.entry, actor: "mert", kind: "visitor", roomId: "bar", key: "bar|mert" };
  world.people.find = (actor) => (actor === "mert" ? guest : null);
  const menu = () => { world.social.menu("mert"); return page.querySelectorAll("[role=menuitem]").map(n => n.childNodes[1].textContent); };
  const HOST = ["Sustur", "Mekândan çıkar"];
  assert.deepEqual(menu().filter(m => HOST.includes(m)), []);
  await clock.settle();
  places.splice(0, 1, { id: "kafe", muted_actors: [], banned_actors: [] });
  world.bus.emit("plan", { before: world.plan });
  await clock.settle();
  assert.deepEqual(menu().filter(m => HOST.includes(m)), HOST);
  places.length = 0;                     // now only the staff may come in: no public place any more
  world.bus.emit("plan", { before: world.plan });
  await clock.settle();
  assert.deepEqual(menu().filter(m => HOST.includes(m)), []);
  places.push({ id: "kafe", muted_actors: ["mert"], banned_actors: [] });      // the news has not come yet
  world.social.menu("mert");
  await clock.settle();
  assert.deepEqual(page.querySelectorAll("[role=menuitem]").map(n => n.childNodes[1].textContent).slice(-2), ["Konuşmasına izin ver", "Mekândan çıkar"]);
});
