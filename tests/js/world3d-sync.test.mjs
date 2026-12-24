import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createPoseSender, createSync } from "../../distra/web/js/world3d/worldsync.js";
import { createBus } from "../../distra/web/js/world3d/world.js";

const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
const pose = (extra = {}) => ({ room_id: "giris", x: 0, y: 0, z: 0, yaw: 0, mode: "stand", seat: null, look: "a", ...extra });

/** Sender with a clock that the test moves and answers that the test chooses. */
function bench(answer = async () => ({ accepted: true })) {
  const b = { t: 1000, posts: [], refused: [], replaced: 0 };
  b.sender = createPoseSender({
    now: () => b.t,
    post: (body) => { b.posts.push(body); return answer(body, b); },
    onRefused: (room) => b.refused.push(room),
    onReplaced: () => { b.replaced += 1; },
  });
  b.run = async (ms, make) => {
    for (const end = b.t + ms; b.t < end; b.t += 16) { b.sender.update(make(b.t)); await flush(); }
  };
  return b;
}

test("walking sends about ten positions a second, standing one every two seconds, the last one always", async () => {
  const b = bench();
  await b.run(1000, t => pose({ x: (t - 1000) * 0.0014, mode: "walk" }));
  assert.ok(b.posts.length >= 9 && b.posts.length <= 12, `${b.posts.length}`);
  await b.run(200, () => pose({ x: 1.4 }));
  assert.equal(b.posts.at(-1).x, 1.4);
  assert.equal(b.posts.at(-1).mode, "stand");
  const n = b.posts.length;
  await b.run(8000, () => pose({ x: 1.4 }));
  assert.ok(b.posts.length - n >= 3 && b.posts.length - n <= 5, `${b.posts.length - n} signs of life`);
  assert.ok(b.posts.every((p, i) => i === 0 || (p.seq > b.posts[i - 1].seq && p.ct >= b.posts[i - 1].ct)));
});

test("the first position in a room enters it, the following ones do not", async () => {
  const b = bench();
  await b.run(400, t => pose({ x: t / 1000 }));
  await b.run(400, t => pose({ x: t / 1000, room_id: null }));
  const enters = b.posts.filter(p => p.enter).map(p => p.room_id);
  assert.deepEqual(enters, ["giris", null]);
});

test("a closed room is reported once and then left alone until I am somewhere else", async () => {
  const b = bench(async (body) => { if (body.room_id === "kasa") throw Object.assign(new Error("Yetkiniz yok"), { status: 403 }); return { accepted: true }; });
  await b.run(300, () => pose());
  await b.run(3000, () => pose({ room_id: "kasa" }));
  assert.deepEqual(b.refused, ["kasa"]);
  assert.equal(b.posts.filter(p => p.room_id === "kasa").length, 1);
  await b.run(300, () => pose({ x: 1 }));
  assert.equal(b.posts.at(-1).room_id, "giris");
});

test("a city that forgot me (restart) is entered again", async () => {
  let known = true;
  const b = bench(async (body) => {
    if (body.enter) known = true;
    if (!known) throw Object.assign(new Error("not in room"), { status: 403 });
    return { accepted: true };
  });
  await b.run(300, () => pose());
  known = false;
  await b.run(500, () => pose({ x: 2 }));
  assert.equal(b.posts.at(-1).enter, true);
  assert.deepEqual(b.refused, []);
});

test("a hidden tab answers the pings of the city, but seldom, and a visible one not at all", async () => {
  const b = bench();
  b.sender.answer();                                       // the 3D view is still being built
  assert.equal(b.posts.length, 0);
  /** The city pings every 3 s; `each` says how often the page itself comes to tell where it is. */
  const listen = async (seconds, each) => {
    const before = b.posts.length;
    for (let s = 1; s <= seconds; s += 1) {
      b.t += 1000;
      if (each && s % each === 0) b.sender.update(pose());
      if (s % 3 === 0) b.sender.answer();
      await flush();
    }
    return b.posts.slice(before);
  };
  const visible = await listen(60, 1);
  assert.equal(visible.length, 20);                        // one every 3 s of this slow page, as without any ping
  const hidden = await listen(300, 60);                    // a browser runs the timers of a hidden tab once a minute
  assert.ok(hidden.length >= 23 && hidden.length <= 30, `${hidden.length}`);
  const times = [visible.at(-1), ...hidden].map(p => p.ct);
  assert.ok(times.every((t, i) => !i || t - times[i - 1] <= 15000), "never quiet for so long that the city takes me for gone");
  assert.ok(hidden.every(p => !p.enter && p.x === 0));
});

test("a hidden tab tells at the next ping what it had no time to tell, and comes back by itself", async () => {
  let known = true;
  const b = bench(async (body) => {
    if (body.enter) known = true;
    if (!known) throw Object.assign(new Error("not in room"), { status: 403 });
    return { accepted: true };
  });
  const ping = async () => { b.t += 3000; b.sender.answer(); await flush(); };
  b.sender.update(pose());
  await flush();
  b.t += 30;
  b.sender.update(pose({ x: 1 }));                         // too soon after the last one, and then the tab was hidden
  await ping();
  assert.deepEqual(b.posts.map(p => p.x), [0, 1]);
  known = false;                                           // the computer was asleep, so the city took me for gone
  for (let i = 0; i < 6; i += 1) await ping();
  assert.deepEqual(b.posts.slice(2).map(p => [p.x, !!p.enter]), [[1, false], [1, true]]);
  b.sender.forget();                                       // the stream is new
  await ping();
  assert.deepEqual([b.posts.length, b.posts.at(-1).enter], [5, true]);
});

test("a slow line never piles up requests, and the newest position still arrives", async () => {
  const waiting = [];
  const b = bench(() => new Promise(r => waiting.push(r)));
  await b.run(2000, t => pose({ x: t / 1000, mode: "walk" }));
  assert.equal(waiting.length, 3);
  waiting.splice(0).forEach(r => r({ accepted: true }));
  await b.run(200, () => pose({ x: 9 }));
  assert.equal(b.posts.at(-1).x, 9);
});

test("a position refused for its rate is said again, a broken line is given a rest", async () => {
  let answer = { accepted: false, reason: "rate" };
  const b = bench(async () => { if (answer instanceof Error) throw answer; return answer; });
  await b.run(20, () => pose());
  answer = { accepted: true };
  await b.run(300, () => pose());
  assert.equal(b.posts.length, 2);
  answer = Object.assign(new Error("down"), { status: 502 });
  await b.run(1400, t => pose({ x: t / 100 }));
  assert.equal(b.posts.length, 3);
  answer = { accepted: true };
  await b.run(400, () => pose({ x: 5 }));
  assert.equal(b.posts.at(-1).x, 5);
});

test("of two windows with one person the newer one counts; the older one rests until it is asked to take over", async () => {
  let newest = 0;  // the server refuses what is older than the newest number it knows
  const server = async (body) => {
    if (body.seq <= newest) return { accepted: false, reason: "old" };
    newest = body.seq;
    return { accepted: true };
  };
  const a = bench(server);
  await a.run(500, t => pose({ x: t / 1000 }));
  const b = bench(server);
  b.t = a.t;
  b.sender.takeOver();  // a page that was opened just now
  await b.run(300, () => pose({ x: 7 }));
  a.t = b.t;
  await a.run(1000, t => pose({ x: t / 1000 }));
  assert.equal(a.replaced, 1);
  const quiet = a.posts.length;
  await a.run(3000, t => pose({ x: t / 1000 }));
  assert.equal(a.posts.length, quiet);
  a.sender.takeOver();
  await a.run(200, () => pose({ x: 3 }));
  assert.equal(a.posts.at(-1).enter, true);
  b.t = a.t;
  await b.run(1000, t => pose({ x: t / 1000 }));
  assert.deepEqual([a.replaced, b.replaced], [1, 1]);
});

test("a window at rest whose view is built anew stays at rest until it is asked to take over", async () => {
  const b = bench();
  b.sender.rest();
  await b.run(3000, t => pose({ x: t / 1000 }));
  assert.deepEqual([b.posts.length, b.replaced, b.sender.asleep], [0, 1, true]);
  b.sender.takeOver();
  await b.run(200, () => pose());
  assert.deepEqual([b.posts[0].enter, b.sender.asleep], [true, false]);
});

test("a few positions that overtake each other on the way do not count as another window", async () => {
  let n = 0;
  const b = bench(async () => { n += 1; return n % 4 ? { accepted: false, reason: "old" } : { accepted: true }; });
  await b.run(4000, t => pose({ x: t / 1000, mode: "walk" }));
  assert.equal(b.replaced, 0);
});

test("the number that counts tells an overtaken step from a second window", async () => {
  let newest = () => b.posts.at(-1).seq;                   // a later step of this page was faster
  const b = bench(async () => ({ accepted: false, reason: "old", newest: newest() }));
  await b.run(4000, t => pose({ x: t / 1000, mode: "walk" }));
  assert.equal(b.replaced, 0);
  newest = () => b.posts.at(-1).seq + 5000;                // one that this page has never sent
  await b.run(1000, t => pose({ x: t / 1000, mode: "walk" }));
  assert.equal(b.replaced, 1);
});

class FakeStream {
  static all = [];
  constructor(url) { this.url = url; this.on = {}; this.readyState = 1; FakeStream.all.push(this); }
  addEventListener(type, cb) { this.on[type] = cb; }
  emit(type, data) { this.on[type]({ data: JSON.stringify(data) }); }
  close() { this.readyState = 2; }
}
function city(t = 5000) {
  FakeStream.all = [];
  const c = { t, calls: [], events: [], answers: {} };
  const bus = createBus();
  c.world = {
    bus, me: "ayla", localActor: "ayla", remote: true, player: { roomId: "giris" }, toast: (text) => c.events.push(["toast", text]),
    api: async (url, body) => { c.calls.push([url, body]); const a = c.answers[url]; if (a instanceof Error) throw a; return a || { accepted: true }; },
  };
  ["hello", "pose", "pose_gone", "presence", "seat", "chat", "voice", "signal", "sync", "refused", "layout", "bye"].forEach(type => bus.on(type, d => c.events.push([type, d])));
  c.sync = createSync(c.world, { Stream: FakeStream, now: () => c.t });
  c.sync.connect();
  c.stream = FakeStream.all[0];
  return c;
}
const hello = (extra = {}) => ({ now: 900000, you: "ayla@yalova", presence: { giris: [{ actor: "bob", actor_kind: "human" }] },
  poses: [{ actor: "bob", room_id: "giris", x: 1, y: 0, z: 2, ct: 7, t: 899000 }], seats: { "masa:0": "bob" }, voice: {}, typing: {}, chat: [], ...extra });

test("the greeting tells who is where, who I am here and what time it is", () => {
  const c = city();
  assert.match(c.stream.url, /actor=ayla&remote=1$/);
  c.stream.emit("hello", hello());
  assert.equal(c.world.me, "ayla@yalova");
  assert.equal(c.sync.connected, true);
  assert.equal(c.sync.poses.get("bob").z, 2);
  assert.equal(c.sync.seats.get("masa:0"), "bob");
  c.t += 250;
  assert.equal(c.sync.now(), 900250);
  c.sync.dispose();
});

test("the farewell has the number of my last step: it does not count if a newer window plays", async (t) => {
  const said = [];
  t.mock.method(globalThis, "fetch", async (_, { body }) => { said.push(JSON.parse(body)); });
  const c = city();
  c.stream.emit("hello", hello());
  c.sync.pose(pose());
  await flush();
  c.sync.dispose();
  assert.deepEqual([said.length, said[0].gone, said[0].seq], [1, true, c.calls[0][1].seq]);
});

test("my own echo is ignored, others are counted, chats are kept once", () => {
  const c = city();
  c.stream.emit("hello", hello());
  c.stream.emit("pose", { actor: "ayla@yalova", x: 0 });
  c.stream.emit("pose", { actor: "bob", x: 3, t: 900010 });
  c.stream.emit("chat", { id: 1, actor: "bob", text: "Merhaba" });
  c.stream.emit("chat", { id: 1, actor: "bob", text: "Merhaba" });
  assert.equal(c.sync.stats.received, 1);
  assert.equal(c.events.filter(e => e[0] === "pose").length, 1);
  assert.equal(c.events.filter(e => e[0] === "chat").length, 1);
  assert.equal(c.sync.history.length, 1);
  c.sync.dispose();
});

test("the microphone states follow the people of a room", () => {
  const c = city();
  const mic = (actor, on) => ({ actor, mic_on: on, recording_disabled: true });
  c.stream.emit("hello", hello({ voice: { giris: { bob: mic("bob", true) } } }));
  assert.equal(c.sync.voice.bob.mic_on, true);
  c.stream.emit("voice_state", { room_id: "giris", actor: "can", mic_on: true, voice_states: { bob: mic("bob", true), can: mic("can", true) } });
  assert.equal(c.sync.voice.can.mic_on, true);
  c.stream.emit("voice_state", { room_id: "giris", actor: "bob", mic_on: false, voice_states: { can: mic("can", true) } });
  assert.deepEqual(Object.keys(c.sync.voice), ["can"]);
  c.sync.dispose();
});

/** Tells the city that I stand in a room and waits until it knows. */
async function enter(c, roomId) {
  c.world.player.roomId = roomId;
  c.t += 100;
  c.sync.pose({ room_id: roomId, x: 0, y: 0, z: 0, yaw: 0, mode: "stand", seat: null, look: "f01" });
  await new Promise(resolve => setTimeout(resolve, 0));
}

test("what I do in a room waits until the city knows that I am there", async () => {
  const c = city();
  c.stream.emit("hello", hello());
  await enter(c, "giris");
  const doing = (url) => c.calls.some(([u]) => u === url);
  c.world.player.roomId = "salon";       // through the door, but not yet reported
  const word = c.sync.say("Merhaba");
  const seat = c.sync.takeSeat("masa:1", "salon");
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(doing("/api/gui/chat/send") || doing("/api/gui/seat"), false);
  await enter(c, "salon");
  await word;
  assert.equal(await seat, true);
  assert.equal(c.calls.find(([u]) => u === "/api/gui/chat/send")[1].room_id, "salon");
  c.sync.dispose();
});

test("a person has one seat; a taken one is refused politely", async () => {
  const c = city();
  c.stream.emit("hello", hello());
  await enter(c, "giris");
  c.stream.emit("seat", { seat: "sofa:1", actor: "bob" });
  assert.deepEqual([...c.sync.seats], [["sofa:1", "bob"]]);
  c.answers["/api/gui/seat"] = Object.assign(new Error("seat_taken"), { status: 409, data: { by: "bob" } });
  assert.equal(await c.sync.takeSeat("sofa:1", "giris"), false);
  assert.match(c.events.find(e => e[0] === "toast")[1], /Bob/);
  delete c.answers["/api/gui/seat"];
  assert.equal(await c.sync.takeSeat("sofa:0", "giris"), true);
  assert.equal(c.sync.seats.get("sofa:0"), "ayla@yalova");
  c.sync.dispose();
});

test("two people ask for one chair at the same moment: the last word of the city counts, not my answer that comes after it", async (t) => {
  const c = city();
  t.after(() => c.sync.dispose());
  c.stream.emit("hello", hello());
  await enter(c, "giris");
  const words = [["seat", { seat: "sofa:1", actor: "bob" }], ["hello", hello({ seats: { "sofa:1": "bob" } })]];
  for (const word of words) {
    c.stream.emit("seat", { seat: "sofa:1", actor: null });
    c.events.length = 0;
    let answer;
    c.answers["/api/gui/seat"] = new Promise(resolve => { answer = resolve; });
    const seat = c.sync.takeSeat("sofa:1", "giris");
    await flush();
    c.stream.emit("seat", { seat: "sofa:1", actor: "ayla@yalova" });
    c.stream.emit(...word);
    answer({ ok: true });
    assert.equal(await seat, false);
    assert.equal(c.sync.seats.get("sofa:1"), "bob");
    assert.deepEqual(c.events.filter(e => e[0] === "toast").map(e => e[1]), ["Bu yere Bob oturdu."]);
  }
});

test("whoever has just got up leaves the chair to me, also if the city's word about it comes late", async (t) => {
  const c = city();
  t.after(() => c.sync.dispose());
  c.stream.emit("hello", hello());
  await enter(c, "giris");
  assert.equal(await c.sync.takeSeat("masa:0", "giris"), true, "bob sat there by the last word");
  assert.equal(c.sync.seats.get("masa:0"), "ayla@yalova");
});

test("a ping is answered in the event itself, unless I am leaving the city", async () => {
  const c = city();
  c.stream.emit("hello", hello());
  await enter(c, "giris");
  const steps = () => c.calls.filter(([url]) => url === "/api/gui/pose").length;
  assert.equal(steps(), 1);
  c.t += 11000;
  c.stream.emit("ping", { now: 911000 });
  assert.equal(steps(), 2);                                // no timer in between
  await flush();
  c.sync.silent = true;
  c.t += 11000;
  c.stream.emit("ping", { now: 922000 });
  assert.equal(steps(), 2);
  c.sync.silent = false;
  c.stream.emit("ping", { now: 922000 });
  assert.equal(steps(), 3);
  c.sync.dispose();
  c.t += 11000;
  c.stream.emit("ping", { now: 933000 });
  assert.equal(steps(), 3);
});

test("bye ends the connection instead of redialling for ever", () => {
  const c = city();
  c.stream.emit("hello", hello());
  c.stream.emit("bye", { reason: "expired" });
  assert.equal(c.sync.connected, false);
  assert.equal(c.stream.readyState, 2);
  c.sync.connect();
  assert.equal(FakeStream.all.length, 1);
  c.sync.dispose();
});

test("why the city has ended the connection is told also if it is its first word, or its answer after a lost line", () => {
  const ends = (reason, before) => {
    const c = city();
    before(c.stream);
    c.events.length = 0;
    c.stream.emit("bye", { reason });
    assert.deepEqual(c.events.filter(([type]) => type === "sync"), [["sync", { connected: false, reason }]]);
    assert.equal(c.stream.readyState, 2);
    c.sync.dispose();
  };
  ends("host_too_old", () => {});
  ends("kicked", (stream) => { stream.emit("hello", hello()); stream.readyState = 0; stream.onerror(); });
});

test("a line that is lost for a moment is no news, a longer loss is until it is back, and the end of a visit takes its place", async (t) => {
  globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
  const { tellOfLine } = await import("../../distra/web/js/world3d/main.js");
  const waiting = new Set();
  const [begin, end] = [globalThis.setTimeout, globalThis.clearTimeout];
  t.after(() => Object.assign(globalThis, { setTimeout: begin, clearTimeout: end }));
  globalThis.setTimeout = (run) => { waiting.add(run); return run; };
  globalThis.clearTimeout = (run) => { waiting.delete(run); };
  const later = () => { [...waiting].forEach(run => run()); waiting.clear(); };
  const shown = [];
  const toast = (text, kind, ms) => {
    const gone = () => { if (shown.includes(text)) shown.splice(shown.indexOf(text), 1); };
    shown.push(text);
    if (ms === Infinity) return { remove: gone };
    setTimeout(gone);
    return { remove: gone };
  };
  const bus = createBus();
  const news = (connected, reason) => bus.emit("sync", { connected, reason });
  let uncover;
  const sync = { connected: true };
  tellOfLine({ bus, toast, sync }, new Promise((resolve) => { uncover = resolve; }));
  news(true);
  news(false, "lost");
  news(true);
  later();
  assert.deepEqual(shown, []);
  news(false, "silent");
  for (let i = 0; i < 3; i += 1) {
    later();
    assert.deepEqual(shown, ["Bağlantı koptu, yeniden deneniyor."], "it stays");
  }
  news(true);
  assert.deepEqual(shown, ["Bağlantı yeniden kuruldu."]);
  later();
  assert.deepEqual(shown, []);
  news(false, "lost");
  news(false, "expired");
  later();
  await null;
  assert.deepEqual(shown, [], "the loading screen still covers it");
  uncover();
  await null;
  await null;
  assert.deepEqual(shown, ["Ziyaret süreniz doldu."], "and nobody says that it is dialled again");
  later();
  assert.deepEqual(shown, []);

  sync.connected = false;
  tellOfLine({ bus: createBus(), toast, sync }, Promise.resolve());        // opened while the city is away: there is no news at all
  await null;
  later();
  later();
  assert.deepEqual(shown, ["Bağlantı yok, yeniden deneniyor."]);
});
