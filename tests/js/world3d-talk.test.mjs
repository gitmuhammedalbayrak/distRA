// Talking in the 3D view: what a typed line means, who hears it, how texts are laid out, who sits next to whom, and
// with whom the microphone connects.
import assert from "node:assert/strict";
import test from "node:test";
import { COMMANDS, addressed, calls, createAttention, createTypingSignal, gestureOf, hearers, hearingText, linkify, parseInput, suggest, takeName, talkTime } from "../../distra/web/js/world3d/chat3d.js";
import { anchor, coveredNames, hiddenHeads, lineUp, personName, placeBubbles, readingTime, shortUrls, sightBlocked, spreadNames } from "../../distra/web/js/world3d/labels.js";
import { ACTS, SIGNS, faces, groupPeople, seatBeside } from "../../distra/web/js/world3d/social3d.js";
import { chooseLines, createGate, micProblem, waitAfter } from "../../distra/web/js/world3d/voice3d.js";

const people = [
  { actor: "ayla", kind: "human" }, { actor: "Çağrı Şen", kind: "human" }, { actor: "bob@izmir", kind: "visitor" }, { actor: "Çağrı", kind: "human" }, { actor: "kaptan", kind: "agent" },
];
const wait = (ms) => new Promise(done => setTimeout(done, ms));

// ------------------------------------------------------------------------------------------------ the typed line

test("a plain line is said to the room, in the mode one is in", () => {
  assert.deepEqual(parseInput("  merhaba  "), { type: "chat", mode: "say", to: null, text: "merhaba" });
  assert.deepEqual(parseInput("gel", { mode: "whisper", to: "ayla" }), { type: "chat", mode: "whisper", to: "ayla", text: "gel" });
  assert.deepEqual(parseInput("   "), { type: "empty" });
});

test("whispering finds the person without Turkish letters, with the shortest unique beginning and with blanks in the name", () => {
  const whisper = (raw) => parseInput(raw, { people });
  assert.deepEqual(whisper("/f ayla akşam geliyor musun"), { type: "chat", mode: "whisper", to: "ayla", text: "akşam geliyor musun" });
  assert.deepEqual(whisper("/fısılda çağrı şen: evet"), { type: "chat", mode: "whisper", to: "Çağrı Şen", text: "evet" });
  assert.deepEqual(whisper("/fisilda cagri selam"), { type: "chat", mode: "whisper", to: "Çağrı", text: "selam" });
  assert.deepEqual(whisper("/f bob selam"), { type: "chat", mode: "whisper", to: "bob@izmir", text: "selam" });
  assert.deepEqual(whisper("/f ayla"), { type: "mode", mode: "whisper", to: "ayla" });
  assert.match(whisper("/f kimse selam").text, /kimse adında birini/);
  assert.match(parseInput("/f a gel", { people: [{ actor: "ayla" }, { actor: "ali" }] }).text, /birkaç kişi/);
  assert.equal(whisper("/f").type, "error");
});

test("shouting, answering, gestures, help and unknown commands", () => {
  assert.deepEqual(parseInput("/b yangın var!"), { type: "chat", mode: "shout", to: null, text: "yangın var!" });
  assert.deepEqual(parseInput("/BAĞIR hey"), { type: "chat", mode: "shout", to: null, text: "hey" });
  assert.deepEqual(parseInput("/y tamam", { replyTo: "ayla" }), { type: "chat", mode: "whisper", to: "ayla", text: "tamam" });
  assert.equal(parseInput("/y tamam").type, "error");
  assert.deepEqual(parseInput("/alkis"), { type: "act", act: "clap" });
  assert.deepEqual(parseInput("/dans"), { type: "act", act: "dance" });
  assert.deepEqual(parseInput("/yardım"), { type: "help" });
  assert.match(parseInput("/uç").text, /\/uç/);
});

test("every gesture has a command of its own", () => {
  const names = COMMANDS.flatMap(c => c.names);
  assert.equal(new Set(names).size, names.length);
  for (const { act, command } of ACTS) assert.deepEqual(parseInput(`/${command}`), { type: "act", act });
  assert.equal(ACTS.length, 12);
  for (const { d } of [...ACTS, ...Object.values(SIGNS).map(d => ({ d }))]) assert.match(d, /^M[-\d.\sMmLlHhVvCcSsQqAaZz]+$/);
});

test("completions for commands, for the person one whispers to and for a name in the text", () => {
  assert.deepEqual(suggest("/fı", people).map(s => s.label), ["/fısılda"]);
  assert.ok(suggest("/", people).length >= 16);
  assert.deepEqual(suggest("/dan", people).map(s => [s.act, s.now]), [["dance", true]]);
  assert.deepEqual(suggest("/f ca", people).map(s => s.text), ["/f Çağrı Şen ", "/f Çağrı "]);
  assert.deepEqual(suggest("@ka", people).map(s => s.text), ["Kaptan, "]);
  assert.deepEqual(suggest("bunu @ay", people).map(s => s.text), ["bunu @Ayla "], "with the sign, so that AI staff answer in the middle of a sentence too");
  assert.deepEqual(suggest("merhaba", people), []);
  assert.deepEqual(suggest("/b hey", people), []);
});

test("the start of a line names somebody only if the name stands there as a word", () => {
  assert.equal(takeName("kaptan, liman boş mu?", people).person.actor, "kaptan");
  assert.equal(takeName("kaptan, liman boş mu?", people).rest, "liman boş mu?");
  assert.equal(takeName("kaptanın gemisi", people), null);
  assert.equal(takeName("çağrı şen burada", people).person.actor, "Çağrı Şen");
  assert.deepEqual(["Ali Veli, gel", "ali_veli gel"].map(text => takeName(text, [{ actor: "ali_veli" }]).rest), ["gel", "gel"], "as the page writes it and as the city does");
  const bobs = [{ actor: "bob@izmir" }, { actor: "bob" }, { actor: "ali@izmir" }, { actor: "ali@bursa" }];
  assert.equal(takeName("Bob, gel", bobs).person.actor, "bob", "who lives here is meant before a visitor");
  assert.equal(takeName("Bob, gel", bobs.slice(0, 1)).person.actor, "bob@izmir", "nobody writes the city of a visitor");
  assert.equal(takeName("ali gel", bobs, { partly: true }), null, "a whisper must not reach the wrong one of two");
  assert.equal(takeName("ali@bursa gel", bobs).rest, "gel");
  // Two people whose names differ only in Turkish letters: the one that is written, and nobody if that is not clear.
  const twins = [{ actor: "ayse" }, { actor: "Ayşe" }];
  assert.deepEqual(["Ayşe gizli", "AYŞE gizli", "ayse gizli"].map(text => takeName(text, twins)?.person.actor), ["Ayşe", "Ayşe", "ayse"]);
  assert.equal(takeName("ayse gizli", [{ actor: "ayse@izmir" }, { actor: "Ayşe" }]), null, "the visitor is spelled like that, but the resident may be meant");
  assert.equal(takeName("ayşe gizli", [{ actor: "ayse@izmir" }, { actor: "Ayşe" }]).person.actor, "Ayşe");
  assert.deepEqual(suggest("/f ay", twins).map(s => s.to), ["ayse", "Ayşe"], "a choice from the list is a person and not a name");
});

// --------------------------------------------------------------------------------------------------- who hears

const plan = {
  rooms: { salon: { buildingId: "ev" }, mutfak: { buildingId: "ev" }, depo: { buildingId: "liman" } },
  buildings: [],
};
const at = (actor, roomId, x = 0, z = 0, extra = {}) => ({ actor, roomId, x, z, kind: "human", live: true, ...extra });

test("a sentence reaches the room, a shout the building, a whisper one person", () => {
  const all = [at("ayla", "salon"), at("bob", "mutfak"), at("can", "depo"), at("deniz", null)];
  const me = { roomId: "salon", x: 0, z: 0 };
  const names = (mode, to) => hearers({ mode, to, me, people: all, plan }).map(p => p.actor);
  assert.deepEqual(names("say"), ["ayla"]);
  assert.deepEqual(names("shout"), ["ayla", "bob"]);
  assert.deepEqual(names("whisper", "can"), ["can"]);
});

test("outdoors a sentence carries 25 metres and a shout to everybody who is outdoors", () => {
  const all = [at("ayla", null, 20), at("bob", null, 40), at("can", null, 300), at("deniz", "salon", 1)];
  const names = (mode) => hearers({ mode, me: { roomId: null, x: 0, z: 0 }, people: all, plan }).map(p => p.actor);
  assert.deepEqual(names("say"), ["ayla"]);
  assert.deepEqual(names("shout"), ["ayla", "bob", "can"]);
});

test("the line that tells who hears me stays short", () => {
  assert.equal(hearingText("say", ["ayla"]), "ayla duyar");
  assert.equal(hearingText("say", ["ayla", "bob"]), "ayla ve bob duyar");
  assert.equal(hearingText("say", ["a", "b", "c", "d", "e"]), "a, b, c ve 2 kişi daha duyar");
  assert.equal(hearingText("whisper", ["ayla"]), "Yalnızca ayla duyar");
  assert.equal(hearingText("shout", ["a", "b", "c"]), "Bütün bina duyar: 3 kişi");
  assert.equal(hearingText("shout", ["a"], true), "Dışarıdaki herkes duyar: 1 kişi");
  assert.notEqual(hearingText("whisper", []), hearingText("say", []));
});

test("a line that calls me by name is found, also without Turkish letters and with endings, not inside other words", () => {
  for (const text of ["çağrı, gelir misin?", "bunu CAGRI'ya sor", "@Çağrı bak", "selam çağrı"]) assert.ok(calls(text, "Çağrı"), text);
  for (const text of ["çağrıldın", "anaçağrı", "herkese merhaba"]) assert.ok(!calls(text, "Çağrı"), text);
  for (const text of ["bob@izmir burada mı?", "Bob, hoş geldin"]) assert.ok(calls(text, "bob@izmir"), text);
  assert.ok(calls("Ali Veli burada mı?", "ali_veli"));
  assert.ok(!calls("a+b", "a.b"));
});

// ------------------------------------------------------------------------------------------------- the log

test("only http addresses become links, without the full stop behind them", () => {
  assert.deepEqual(linkify("bak: https://ornek.com/a?b=1."), [{ text: "bak: " }, { text: "https://ornek.com/a?b=1", href: "https://ornek.com/a?b=1" }, { text: "." }]);
  assert.equal(linkify("www.ornek.com")[0].href, "https://www.ornek.com/");
  assert.equal(linkify("(https://tr.wikipedia.org/wiki/Ege_(b%C3%B6lge))")[1].href, "https://tr.wikipedia.org/wiki/Ege_(b%C3%B6lge)");
  assert.ok(linkify("javascript:alert(1) data:text/html,x").every(p => !p.href));
});

test("typing is announced at once, repeated rarely and taken back", async () => {
  const sent = [];
  let clock = 0;
  const signal = createTypingSignal(on => sent.push(on), { every: 100, idle: 30, now: () => clock });
  signal.touch();
  clock = 50;
  signal.touch();
  clock = 120;
  signal.touch();
  assert.deepEqual(sent, [true, true]);
  await wait(60);
  assert.deepEqual(sent, [true, true, false]);
  signal.stop();
  assert.deepEqual(sent, [true, true, false]);
});

test("a mouth moves longer for a longer text, but not for ever", () => {
  assert.ok(talkTime("evet") < talkTime("evet, onu da getiririm"));
  assert.ok(talkTime("x".repeat(500)) <= 9000);
});

test("people look at whoever speaks and look away afterwards", () => {
  class Vector3 { constructor() { this.y = 0; } }
  globalThis.THREE = { Vector3 };
  const looks = [];
  const person = (name) => ({ actor: name, human: { lookAt: (v) => looks.push([name, !!v]), head: (v) => Object.assign(v, { y: 1.7 }) } });
  const ayla = person("ayla");
  const bob = person("bob");
  const attention = createAttention();
  attention.look(bob, ayla, 0, 100, 500);
  attention.look(ayla, ayla, 0, 0, 500);
  attention.update(50);
  assert.deepEqual(looks, []);
  attention.update(150);
  assert.deepEqual(looks, [["bob", true]]);
  assert.ok(bob.busyUntil > 150);
  attention.update(700);
  assert.deepEqual(looks, [["bob", true], ["bob", false]]);
});

// ------------------------------------------------------------------------------------------------- bubbles

test("people are shown with their names, not with the names of their accounts", () => {
  assert.deepEqual(["zeynep", "ali_veli", "irem", "ışıl", "Çağrı Şen", "ayse@izmir", ""].map(personName), ["Zeynep", "Ali Veli", "İrem", "Işıl", "Çağrı Şen", "Ayse@izmir", ""]);
  assert.deepEqual(["mehmet_kose", "ali_cay", "zeynep-sef"].map(personName), ["Mehmet Kose", "Ali Cay", "Zeynep Sef"], "nobody guesses the letters of a name");
});

test("addresses are shortened in bubbles and long texts stay longer", () => {
  assert.equal(shortUrls("bak https://www.trt.net.tr/"), "bak trt.net.tr");
  assert.ok(shortUrls(`https://ornek.com/${"a".repeat(90)}`).length <= 30);
  assert.ok(!shortUrls("https://ornek-belediye.gov.tr/a-b").includes("-"), "a hyphen would break the address into two lines");
  assert.ok(readingTime("Evet") >= 3000 && readingTime("Evet") < readingTime("x".repeat(120)));
  assert.ok(readingTime("x".repeat(500)) <= 13000);
});

test("bubbles of neighbours slide apart, and pile up where there is no room to slide", () => {
  const box = (x, extra = {}) => ({ x, y: 300, w: 200, h: 50, far: 3, ...extra });
  const [a, b] = placeBubbles([box(400), box(520)], { width: 1280, height: 720 });
  assert.equal(a.dy + b.dy, 0);
  assert.ok((520 + b.dx) - (400 + a.dx) >= 205);
  const [near, far] = placeBubbles([box(400, { far: 2 }), box(405, { far: 6 })], { width: 1280, height: 720 });
  assert.equal(near.dy, 0);
  assert.ok(far.dy >= 50);
  const wide = { w: 260, tail: 10 };                 // a long name below a short word: only the word can slide
  const [left, right] = placeBubbles([box(400, wide), box(600, { ...wide, far: 9 })], { width: 1280, height: 330 });
  assert.ok(Math.abs(left.dx) <= 10 && Math.abs(right.dx) <= 10);
  assert.deepEqual([left.fits, right.fits], [true, false], "there is no room above");
  const four = [[262, 184, 3], [417, 154, 10], [543, 200, 20], [680, 170, 40]].map(([x, w, far]) => box(x, { w, far }));
  assert.deepEqual(placeBubbles(four, { width: 960, height: 482 }).map(p => p.dy), [0, 0, 0, 0], "a whole row slides apart");
  const [edge] = placeBubbles([box(20)], { width: 1280, height: 720 });
  assert.ok(20 + edge.dx - 100 >= -30, "stays on the page as far as the tail reaches");
});

test("some words move the body", () => {
  const at = { "Merhaba, nasılsın?": "wave", "GÜNAYDIN!": "wave", "Evet, olur.": "nod", "Tamam": "nod", "HAYIR": "shake", "Tebrikler Ayşe": "clap", "Bilmiyorum ki": "shrug", "hahaha çok iyi": "laugh", "Güzel :)": "laugh" };
  for (const [text, act] of Object.entries(at)) assert.equal(gestureOf(text), act, text);
  for (const text of ["Tamamlanan işler listede", "Yoklama yapıldı", "Hangi oda?", "Ben hazırım", "Rapor hazır mı"]) assert.equal(gestureOf(text), null, text);
});

test("neighbours do not push each other off a small page", () => {
  const boxes = [{ x: 46, y: 500, w: 176, h: 53, far: 2 }, { x: 273, y: 515, w: 204, h: 53, far: 3 }];
  const at = placeBubbles(boxes, { width: 390, height: 844 });
  boxes.forEach((b, i) => {
    assert.ok(b.x + at[i].dx - b.w / 2 >= 7.9 && b.x + at[i].dx + b.w / 2 <= 382.1, JSON.stringify(at[i]));
  });
  assert.ok(at[1].dy >= 38, "the farther one moves up instead");
});

test("whoever speaks to me stays on the page, also from behind", () => {
  const page = { width: 1280, height: 720, loud: true, half: 40, tall: 90 };
  const place = (at, extra) => anchor({ x: 600, y: 300, ahead: true, right: 0, ...at }, { ...page, ...extra });
  assert.deepEqual(place({}), { x: 600, y: 300, away: 0 });
  assert.deepEqual([-900, -20, -1, 5, 600, 1279, 1300].map(x => place({ x }, { loud: false }).x), [-1760, 0, 38, 40, 600, 1240, 1280], "the name of a silent one leaves with the head");
  assert.deepEqual([place({ x: -5 }).x, place({ x: -5 }).away], [40, -1]);
  assert.deepEqual([place({ x: 1400 }).x, place({ x: 1400 }).away], [1240, 1]);
  assert.deepEqual([place({ ahead: false, right: 2 }).away, place({ ahead: false, right: -2 }).away], [1, -1]);
  assert.ok(place({ y: 20 }).y - 90 >= 50, "a head above the page: the bubble stays below the buttons");
  assert.equal(place({ x: 10 }).x, 40);
  assert.deepEqual([place({ x: -60 }, { loud: false, mine: true }).x, place({ x: 700 }, { loud: false, mine: true }).x], [24, 700], "my own words too");
});

test("the name of somebody close by does not slide under the buttons at the upper edge", () => {
  const place = (y, close = true, upper) => anchor({ x: 600, y, ahead: true, right: 0 }, { width: 1280, height: 720, loud: false, close, half: 40, tall: 26, upper }).y;
  assert.equal(place(300), 300);
  assert.equal(place(20), place(-100));
  assert.ok(place(20) - 26 >= 50);
  assert.deepEqual([place(-600), place(-100, false)], [-600, -100]);
  assert.equal(place(20, true, 110), 136, "from above there may be a second row of buttons");
});

test("a raised bubble comes down only when there is room to spare", () => {
  const row = (x, up) => placeBubbles([{ x: 400, y: 300, w: 200, h: 50, far: 2 }, { x, y: 300, w: 200, h: 50, far: 3, up }], { width: 1280, height: 720 })[1].dy;
  assert.deepEqual([row(448, false), row(448, true) > 50, row(460, true)], [0, true, 0]);
});

test("a name does not lie on somebody's words", () => {
  const words = [{ x: 100, y: 200, half: 90, tall: 60 }];
  const name = (x, y, more) => coveredNames([{ x, y, half: 30, far: 3, ...more }], words)[0];
  assert.deepEqual([name(120, 210), name(120, 236), name(120, 245), name(230, 200), name(120, 210, { keep: true })], [true, true, false, false, false]);
});

test("a name is left out while its head is hidden behind a nearer person", () => {
  const near = { x: 1150, y: 275, far: 2, metre: 320 };
  const behind = (x, y, more) => hiddenHeads([{ x, y, far: 5, metre: 130, ...more }, near])[0];
  assert.deepEqual(hiddenHeads([{ x: 1155, y: 371, far: 5, metre: 130 }, near]), [true, false]);
  assert.ok(!behind(1190, 371), "looks out beside the head");
  assert.ok(behind(1200, 400), "behind the shoulders");
  assert.ok(!behind(1150, 250), "taller than the one in front");
  assert.ok(!behind(1150, 371, { far: 2.1 }), "stands beside them");
  assert.ok(behind(1190, 371, { was: true }), "comes back later than it went");
  assert.deepEqual(hiddenHeads([{ x: 1150, y: 371, far: 5, metre: 130 }, { ...near, metre: 0 }]), [false, false], "who is behind the camera hides nobody");
});

test("of two names on top of each other the nearer one is shown", () => {
  const box = (x, y, far, more) => ({ x, y, half: 40, far, ...more });
  assert.deepEqual(coveredNames([box(0, 0, 5), box(20, 4, 3)]), [true, false]);
  assert.deepEqual(coveredNames([box(0, 0, 5), box(79, 0, 3)]), [false, false]);
  assert.deepEqual(coveredNames([box(0, 0, 5), box(10, 30, 3)]), [false, false]);
  assert.deepEqual(coveredNames([box(0, 0, 5, { keep: true }), box(20, 4, 3)]), [false, true], "whoever speaks keeps the name");
  assert.deepEqual(coveredNames([box(0, 0, 5), box(60, 0, 3)]), [false, false]);
  assert.deepEqual(coveredNames([box(0, 0, 5, { was: true }), box(60, 0, 3)]), [true, false], "comes back later than it went");
});

test("names side by side give way to each other as far as they stay at their heads", () => {
  const tag = (x, more) => ({ x, y: 200, half: 40, ...more });
  assert.deepEqual(spreadNames([tag(300), tag(370)]), [-6.5, 6.5], "13 pixels are missing");
  assert.deepEqual(spreadNames([tag(370), tag(300, { fixed: true })]), [13, 0], "below its words a name stays");
  assert.deepEqual(spreadNames([tag(300), tag(370, { y: 230 })]), [0, 0], "one above the other");
  assert.deepEqual(spreadNames([tag(300), tag(310)]), [-18, 18], "not farther");
  assert.deepEqual(spreadNames([tag(44), tag(114)], 1280), [0, 13], "nor off the page");
  assert.deepEqual(spreadNames([tag(300), tag(383), tag(466)]), [0, 0, 0]);
});

test("several speakers outside the picture stand on top of each other, the newest lowest, as far as there is room", () => {
  const at = [{ y: 288, tall: 80, since: 5 }, { y: 288, tall: 100, since: 9 }, { y: 288, tall: 80, since: 1 }];
  assert.deepEqual(lineUp(at), [288 - 114, 288, null]);
  assert.deepEqual(lineUp([]), []);
});

test("walls and shut doors hide names, open doors and windows do not", () => {
  const house = { houses: [{ minX: 0, maxX: 10, minZ: 0, maxZ: 10, height: 3, floors: [{ y: 0 }],
    walls: [{ axis: "x", at: 5, y: 0, height: 3, from: 0, to: 10, openings: [{ at: 8, width: 1, sill: 0, height: 2.1 }] }] }] };
  assert.equal(sightBlocked(house, { x: 2, y: 1.6, z: 8 }, { x: 2, y: 1.6, z: 2 }), true);
  assert.equal(sightBlocked(house, { x: 8, y: 1.6, z: 8 }, { x: 8, y: 1.6, z: 2 }), false);
  assert.equal(sightBlocked(house, { x: 2, y: 1.6, z: 8 }, { x: 4, y: 1.6, z: 7 }), false);
  const through = [{ x: 8, y: 1.6, z: 8 }, { x: 8, y: 1.6, z: 2 }];
  assert.equal(sightBlocked(house, ...through, () => 3), true, "a leaf in the doorway");
  assert.equal(sightBlocked(house, ...through, (a, d, max) => max), false, "it has swung out of the way");
});

// ------------------------------------------------------------------------------------------- people and seats

test("the list of people starts with my own place, then my building, then the nearest others", () => {
  const all = [at("zeynep", "depo", 30), at("can", null, 8), at("kaptan", "salon", 1, 0, { kind: "agent" }), at("çiğdem", "salon", 2), at("cem", "salon", 3), at("bob", "mutfak", 90)];
  const groups = groupPeople(all, { roomId: "salon", x: 0, z: 0 }, plan);
  assert.deepEqual(groups.map(g => g.roomId), ["salon", "mutfak", null, "depo"]);
  assert.deepEqual(groups[0].people.map(p => p.actor), ["cem", "çiğdem", "kaptan"]);
});

test("sitting down with somebody: at the same table, not back to back at the next one", () => {
  const chair = (id, z, yaw, more) => ({ id, roomId: "salon", kind: "chair", x: 0, z, yaw, ...more });
  const cafe = [chair("mine", 1.89, Math.PI), chair("across", 3.31, 0), chair("behind", 1.31, 0), chair("next", 1.89, Math.PI, { x: 0.9 })];
  const best = (...taken) => seatBeside({ roomId: "salon", seat: cafe[0] }, cafe, id => taken.includes(id)).id;
  assert.equal(best(), "across");
  assert.equal(best("across"), "next");
  assert.equal(best("across", "next"), "behind");
  assert.deepEqual([faces(cafe[1], cafe[0]), faces(cafe[3], cafe[0])], [true, false]);
});

test("sitting down with somebody: no bed, no other room, a desk of somebody else only if nothing else is free", () => {
  const seat = (id, x, more) => ({ id, roomId: "salon", kind: "chair", x, z: 0, yaw: 0, ...more });
  const seats = [seat("sofa", 0.7), seat("chair", 1.4), seat("bed", 0.3, { kind: "bed" }), seat("desk", 0.9, { desk: true }), seat("far", 9), seat("kitchen", 0.1, { roomId: "mutfak" })];
  const best = (...taken) => seatBeside({ roomId: "salon", seat: seat("mine", 0) }, seats, id => taken.includes(id))?.id;
  assert.equal(best(), "sofa");
  assert.equal(best("sofa"), "chair");
  assert.equal(best("sofa", "chair"), "desk");
  assert.equal(best("sofa", "chair", "desk"), undefined);
});

// ---------------------------------------------------------------------------------------------- microphone

test("speech opens at once and does not flicker between words", () => {
  const gate = createGate({ open: 0.02, close: 0.01, pause: 500 });
  assert.equal(gate(0.005, 0), false);
  assert.equal(gate(0.015, 100), false);
  assert.equal(gate(0.05, 200), true);
  assert.equal(gate(0.001, 600), true);
  assert.equal(gate(0.015, 650), true);
  assert.equal(gate(0.001, 1100), true);
  assert.equal(gate(0.001, 1200), false);
});

test("lines go to those who speak first, then to the nearest listeners, and only as many as one can feed", () => {
  const all = Array.from({ length: 12 }, (_, i) => at(`k${i}`, "salon", i + 1));
  const voice = { k9: { mic_on: true }, k3: { mic_on: false } };
  const lines = (extra) => chooseLines({ me: { x: 0, z: 0 }, people: all, voice, micOn: false, ...extra });
  assert.deepEqual(lines(), ["k9"]);
  assert.deepEqual(lines({ micOn: true, max: 4 }), ["k9", "k0", "k1", "k2"]);
  assert.deepEqual(lines({ lines: new Set(["k5"]) }), ["k9", "k5"]);
  const desktop = [at("eski", "salon", 1, 0, { live: false })];
  assert.deepEqual(chooseLines({ me: { x: 0, z: 0 }, people: desktop, voice: {}, micOn: true }), []);
});

test("trouble with the microphone is told in plain words", () => {
  const texts = ["InsecureContext", "NotAllowedError", "NotFoundError", "NotReadableError", "NotSupportedError"].map(name => micProblem({ name }));
  assert.equal(new Set(texts).size, 5);
  assert.match(texts[1], /izin/);
  assert.match(micProblem(new Error("tuhaf")), /tuhaf/);
});

test("an unanswered call is tried again, less and less often", () => {
  assert.deepEqual([0, 1, 2, 9].map(waitAfter), [1500, 3000, 6000, 30000]);
});

test("a sentence speaks to whom it names at its beginning, or with a sign anywhere", () => {
  const people = ["kaptan", "ayla"].map(actor => ({ actor }));
  const to = text => addressed(text, people)?.actor;
  assert.deepEqual(["Kaptan, gemi nerede?", "@kaptan gemi nerede?", "Gemi nerede @Kaptan?", "Sor @ayla"].map(to), ["kaptan", "kaptan", "kaptan", "ayla"]);
  assert.deepEqual(["Bence kaptan bilir", "bana@kaptan.com", "Gemi nerede?"].map(to), [undefined, undefined, undefined]);
  // Written in full there is nothing left to choose, so Enter sends the sentence.
  assert.equal(suggest("Gemi nerede @kap", people).length, 1);
  assert.equal(suggest("Gemi nerede @kaptan", people).length, 0);
});
