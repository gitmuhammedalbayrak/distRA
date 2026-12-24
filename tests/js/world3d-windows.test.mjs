// The desk, the cabinet, the library and the search as one uses them: typed into and clicked at, in a small city with a
// made-up server.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { city, node } from "./desks.mjs";
import { press, write } from "./page.mjs";

test("one field finds places, things, documents and books; Enter goes there and opens it", async (t) => {
  const c = await city(t);
  await c.search("TOPLANTI");
  assert.deepEqual(c.hits(), ["Toplantı tutanağı: Aç"]);
  press("Enter");
  await c.pass(100);
  assert.deepEqual([c.finder.hidden, c.desk.hidden, c.desk.querySelector(".w3-docs [aria-current]").title], [true, false, "toplanti-tutanagi.paper"]);

  await c.search("ana");
  assert.deepEqual(c.hits(), ["Ana oda: Buradasınız", "Ana masa: Otur", "Ana dolap: Aç", "Toplantı tutanağı: Aç"]);
  press("ArrowDown");
  press("ArrowDown");
  press("Enter");
  await c.pass(100);
  assert.equal(c.cabinet.hidden, false);
  assert.deepEqual(c.cabinet.querySelectorAll(".w3-item").map(b => b.title), ["2026-faturalar"]);

  await c.search("elektrik");
  press("Enter");
  await c.pass(100);
  assert.equal(c.cabinet.querySelector(".w3-trail").textContent, "Ana dolap2026 faturalarOcak elektrik");
  assert.equal(c.cabinet.querySelector("textarea").value, "1.240 TL");

  await c.search("ruzgar yalin");
  assert.deepEqual(c.hits(), ["Rüzgârın şarkısı: Götür ve aç"], "the library is a few streets away");
  press("Enter");
  await c.pass(500);
  assert.deepEqual([c.player.roomId, c.shelf.hidden, c.shelf.querySelector("h3").textContent], ["salon", false, "Liman"]);
});

test("nothing found and a server that does not answer are told in words", async (t) => {
  const c = await city(t);
  await c.search("zürafa");
  assert.match(c.finder.textContent, /“zürafa” için bir sonuç yok/);
  c.refuse("Sunucuya ulaşılamadı.");
  write(c.finder.querySelector("input"), "masa");
  await c.pass(400);
  assert.match(c.finder.querySelector(".w3-problem").textContent, /Sunucuya ulaşılamadı/);
  assert.deepEqual(c.hits(), ["Ana masa: Otur"], "what the page knows itself is there all the same");
});

test("a new note gets a name of its own and lies on the desk; a refusal stands beside the button", async (t) => {
  const c = await city(t);
  await c.world.desk.open({ id: "masa", label: "main", roomId: "oda" });
  assert.deepEqual([c.desk.querySelector("header strong").textContent, c.player.seat.id], ["Ana masa", "sandalye"]);
  for (const box of [c.desk, c.cabinet, c.shelf, c.finder]) assert.ok(box.contains(document.getElementById(box.getAttribute("aria-labelledby"))), `${box.id} has a name`);
  assert.deepEqual(c.desk.querySelectorAll(".w3-docs button").map(b => b.title || b.textContent), ["Yeni", "alisveris.txt", "toplanti-tutanagi.paper"]);
  const text = c.desk.querySelector("textarea");
  write(text, "Bir");
  c.button(c.desk, "Kaydet (Ctrl+S)").click();
  await c.pass(100);
  assert.deepEqual(c.nodes.at(-1), { ...c.nodes.at(-1), name: "masa-notu.txt", parent_id: "masa" });
  assert.equal(c.desk.querySelector(".w3-sheet-foot p").textContent, "Kaydedildi");
  assert.equal(c.desk.querySelector(".w3-docs [aria-current]").title, "masa-notu.txt");

  c.button(c.desk, "Yeni").click();
  assert.ok(c.desk.querySelectorAll(".w3-kind").length > 15, "every kind of document is offered");
  c.desk.querySelectorAll(".w3-kind")[0].click();
  write(text, "İki");
  c.refuse("Bu masaya yazma yetkiniz yok.");
  c.button(c.desk, "Kaydet (Ctrl+S)").click();
  await c.pass(100);
  assert.equal(c.desk.querySelector(".w3-sheet-foot .w3-problem").textContent, "Bu masaya yazma yetkiniz yok.");
  assert.equal(text.value, "İki", "nothing is lost");
  c.refuse("");
  press("KeyO", { ctrlKey: true, key: "s" });          // the S of another keyboard
  await c.pass(100);
  assert.deepEqual([c.nodes.at(-1).name, c.texts[c.nodes.at(-1).id]], ["masa-notu-2.txt", "İki"]);
});

test("somebody takes my chair while I write: window, letters and cursor stay; when I get up myself the window closes", async (t) => {
  const c = await city(t);
  let steered = 0;
  c.world.input.bind("KeyM", () => { steered += 1; });
  await c.world.desk.open({ id: "masa", label: "main", roomId: "oda" });
  const text = c.desk.querySelector("textarea");
  const up = c.button(c.desk, "Kalk");
  text.focus();
  write(text, "Sayın yetkili, ");
  assert.deepEqual([c.hands.at(-1), up.hidden], ["type", false]);
  c.player.stand({ lost: true });
  assert.deepEqual([c.desk.hidden, document.activeElement === text, text.value, up.hidden], [false, true, "Sayın yetkili, ", true]);
  press("KeyM");
  write(text, "Sayın yetkili, m");
  await c.pass(2000);
  assert.deepEqual([steered, c.hands.at(-1)], [0, null], "the letter is not a key of the city, and nobody stands there with a page in the hands");

  c.player.sit("sandalye");
  write(text, "Sayın yetkili, merhaba");
  assert.deepEqual([c.hands.at(-1), up.hidden], ["type", false], "on another chair it goes on as before");
  c.player.stand();
  assert.deepEqual([c.desk.hidden, c.hands.at(-1)], [true, null]);
  press("KeyM");
  assert.equal(steered, 1);
  await c.world.desk.open({ id: "masa", label: "main", roomId: "oda" });
  assert.equal(text.value, "Sayın yetkili, merhaba", "it still lies there");
});

test("somebody takes my chair while I fill in the form of a new letter: the letter lies on the sheet all the same", async (t) => {
  const c = await city(t);
  let make = null;
  window.openPaperCreateModal = (desk) => {
    make = () => {
      c.nodes.push(node("mektup", "evrak", desk, "mektup.txt"));
      c.texts.mektup = "Sayın İlgili,";
      return window.load("mektup");
    };
  };
  await c.world.desk.open({ id: "masa", label: "main", roomId: "oda" });
  c.button(c.desk, "Yeni").click();
  c.desk.querySelectorAll(".w3-kind").find(b => b.textContent.startsWith("Mektup")).click();
  c.player.stand({ lost: true });
  await make();
  await c.pass(100);
  assert.deepEqual([c.desk.hidden, c.desk.querySelector("textarea").value], [false, "Sayın İlgili,"]);
});

test("a document that is carried to another desk while I write in it is stored there, not twice", async (t) => {
  const c = await city(t);
  c.nodes.push(node("masa-2", "masa", "oda", "masa-2"));
  await c.world.desk.open({ id: "masa", label: "main", roomId: "oda" });
  c.button(c.desk, "alisveris.txt").click();
  await c.pass(100);
  write(c.desk.querySelector("textarea"), "Süt, ekmek, çay");
  c.nodes.find(n => n.id === "liste").parent_id = "masa-2";
  press("KeyS", { ctrlKey: true });
  await c.pass(100);
  assert.deepEqual(c.nodes.filter(n => n.name === "alisveris.txt").map(n => [n.parent_id, c.texts[n.id]]), [["masa-2", "Süt, ekmek, çay"]]);
});

test("a file of the cabinet gets a new document; what is renamed or deleted there changes at once", async (t) => {
  const c = await city(t);
  // The small questions are windows of the classic scripts: this one is answered at once.
  window.evrakAsk = (title, fields, ok, run) => { run({ name: "Elektrik 2026" }); return { classList: { add() {} } }; };
  const trail = () => c.cabinet.querySelector(".w3-trail").textContent;
  c.world.interact.use(c.world.items.byId.get("dolap").group.userData.target);
  await c.pass(100);
  c.button(c.cabinet, "2026-faturalar").click();
  await c.pass(100);
  c.button(c.cabinet, "Yeni belge").click();
  c.cabinet.querySelectorAll(".w3-kind")[0].click();
  assert.equal(trail(), "Ana dolap2026 faturalarYeni belge");
  write(c.cabinet.querySelector("input"), "su.txt");
  write(c.cabinet.querySelector("textarea"), "310 TL");
  press("KeyS", { ctrlKey: true });
  await c.pass(100);
  assert.deepEqual([trail(), c.texts[c.nodes.find(n => n.name === "su.txt").id]], ["Ana dolap2026 faturalarSu", "310 TL"]);

  c.button(c.cabinet, "Geri").click();
  await c.pass(100);
  assert.deepEqual(c.cabinet.querySelectorAll(".w3-item").map(b => b.title), ["ocak-elektrik.txt", "su.txt"]);
  c.button(c.cabinet, "ocak-elektrik.txt").click();
  await c.pass(100);
  c.button(c.cabinet.querySelector(".w3-sheet"), "Sil").click();
  await c.pass(100);
  assert.deepEqual(c.cabinet.querySelectorAll(".w3-item").map(b => b.title), ["su.txt"], "one is back in the file");
  c.button(c.cabinet.querySelector(".w3-trail-row"), "Yeniden adlandır").click();
  await c.pass(100);
  assert.deepEqual([trail(), c.nodes.find(n => n.id === "dosya").name], ["Ana dolapElektrik 2026", "Elektrik 2026"]);
});

test("a book is read in a chair, the arrow keys turn its pages, and it opens again where one stopped", async (t) => {
  const c = await city(t);
  await c.player.walkTo({ roomId: "salon" });
  c.world.interact.use(c.world.items.byId.get("raflar").group.userData.target);
  await c.pass(500);
  assert.equal(c.shelf.querySelector("header strong").textContent, "Şehir kütüphanesi");
  c.button(c.shelf, "Rüzgârın şarkısı").click();
  await c.pass(500);
  assert.deepEqual([c.player.seat.id, c.hands.at(-1), c.shelf.querySelector("h3").textContent], ["koltuk", "read", "Liman"]);
  press("ArrowRight");
  assert.equal(c.shelf.querySelector("h3").textContent, "Fırtına");
  press("ArrowRight");
  assert.equal(c.shelf.querySelector("h3").textContent, "Fırtına", "that was the last page");
  press("Escape");
  assert.deepEqual([c.hands.at(-1), document.activeElement.title], [null, "Rüzgârın şarkısı"], "back at the shelf, with empty hands");
  document.activeElement.click();
  await c.pass(500);
  assert.equal(c.shelf.querySelector("h3").textContent, "Fırtına");
});

test("on a visit one reads what lies on a desk and the books, and is offered nothing else", async (t) => {
  const c = await city(t, { remote: true });
  await c.world.desk.open({ id: "masa", label: "main", roomId: "oda" });
  await c.pass(100);
  assert.deepEqual([c.button(c.desk, "Yeni")?.hidden ?? true, c.button(c.desk, "Kaydet (Ctrl+S)").hidden], [true, true]);
  c.button(c.desk, "alisveris.txt").click();
  await c.pass(100);
  const text = c.desk.querySelector("textarea");
  assert.deepEqual([text.value, text.readOnly], ["Süt, ekmek", true]);
  assert.match(c.desk.querySelector(".w3-sheet-foot").textContent, /yalnızca okunabilir/);

  await c.search("alisveris");
  assert.deepEqual(c.hits(), ["Alışveriş: Aç"], "what lies there is in the picture");
  assert.ok(!c.asked.some(([route]) => route === "search"), "nobody looks through the papers of another city");
  write(c.finder.querySelector("input"), "sarki");
  await c.pass(400);
  press("Enter");
  await c.pass(500);
  assert.ok(c.asked.some(([route, { remote }]) => route === "library/book" && remote === "1"), "it is a book of that city");
  assert.equal(c.shelf.querySelector("h3").textContent, "Liman");
  assert.ok(c.shelf.querySelectorAll("button").filter(b => b.textContent === "Raftan kaldır").every(b => b.hidden));
});

test("the city of a visit does not answer: one is at home, reads why, and can try again or end the visit", async (t) => {
  const c = await city(t, { missed: "Marmara" });
  const notice = c.page.querySelector(".w3-missed");
  const messages = () => c.page.querySelectorAll(".w3-toast").map(e => e.textContent);
  assert.equal(notice.querySelector("span").textContent, "Marmara ile bağlantı kurulamadı, kendi şehrinizdesiniz.");
  const trips = [];
  c.world.travel = { enter: async (trip) => { trips.push(trip); throw new Error("no answer"); } };
  const [again, end] = ["Yeniden dene", "Ziyareti bitir"].map(name => c.button(notice, name));
  again.click();
  assert.deepEqual([again.textContent, again.disabled], ["Bağlanılıyor…", true]);
  await c.pass(10);
  assert.deepEqual([again.textContent, again.disabled, trips], ["Yeniden dene", false, [{ to: "Marmara" }]]);
  assert.deepEqual(messages(), ["Marmara ile yine bağlantı kurulamadı."]);

  c.answers["travel/return"] = () => ({ ok: true });
  c.refuse("Kaydedilemedi.");
  end.click();
  await c.pass(10);
  assert.deepEqual([notice.hidden, messages().at(-1)], [false, "Kaydedilemedi."], "the visit goes on");
  c.refuse("");
  end.click();
  await c.pass(10);
  assert.deepEqual([notice.hidden, c.world.state.remote_visit, c.asked.at(-1)], [true, null, ["travel/return", {}]]);
});

test("a city that cannot be reached: the card says so, and whoever has closed the window is told as well", async (t) => {
  const c = await city(t);
  c.answers["travel/routes"] = () => ({ routes: [{ id: "hat", name: "Marmara", vehicle: "gemi", probe: { online: true } }] });
  c.answers["travel/embark"] = () => { throw Object.assign(new Error("502"), { data: { travel_status: "offline" } }); };
  c.world.travel = { going: false };
  const [lines, box] = [c.world.places.lines, c.panel("transit")];
  const messages = () => c.page.querySelectorAll(".w3-toast").map(e => e.textContent);
  const board = async (leave) => {
    let answer;
    c.answers.wait = { "travel/embark": new Promise((resolve) => { answer = resolve; }) };
    lines.open();
    await c.pass(100);
    c.button(box, "Bin").click();
    leave();
    answer();
    await c.pass(100);
  };
  await board(() => {});
  assert.deepEqual([box.querySelector(".w3-problem").textContent.slice(0, 31), messages()], ["Bu şehre şu an ulaşılamıyor. Ka", []]);
  lines.close();
  await board(() => lines.close());
  assert.match(messages().join(), /^Marmara: Bu şehre şu an ulaşılamıyor\. [^:]+$/);
  await c.pass(9000);
  assert.deepEqual(messages(), []);
  await board(() => { lines.close(); lines.open(); });
  assert.match(messages().join(), /^Marmara: Bu şehre şu an ulaşılamıyor\. [^:]+$/, "the window has a new card, which knows nothing of it");
  assert.equal(c.world.travel.going, false);
});

test("a city that does not answer on arrival: one stays at home, is told so, and is on no visit", async (t) => {
  const c = await city(t);
  Object.assign(c.answers, {
    "travel/routes": () => ({ routes: [{ id: "hat", name: "Marmara", vehicle: "otobus", probe: { online: true } }] }),
    "travel/embark": () => ({ ok: true }), "travel/return": () => ({ ok: true }),
  });
  c.page.append(Object.assign(document.createElement("div"), { id: "twin3d-view" }));      // the picture of the ride lies above the city
  c.world.sync.gone = () => {};
  const trips = [];
  c.world.travel = { going: false, enter: async ({ to }) => { trips.push(to); throw new Error("no answer"); } };
  c.world.places.lines.open();
  await c.pass(100);
  c.button(c.panel("transit"), "Bin").click();
  await c.pass(8000);
  assert.deepEqual(c.asked.map(([route]) => route).filter(route => /embark|return/.test(route)), ["travel/embark", "travel/return"]);
  assert.deepEqual([trips, c.world.travel.going, c.world.sync.silent, c.panel("transit").hidden], [["Marmara"], false, false, false]);
  assert.ok(c.page.querySelectorAll(".w3-toast").some(e => e.textContent === "Marmara yanıt vermedi, durakta kaldınız."));
});

test("Escape asks before it throws away what is written in a window, but not for what has been sent", async (t) => {
  const c = await city(t, { html: true });
  const box = document.createElement("div");
  box.className = "paper-modal-backdrop";
  const form = '<form><input name="baslik"></form><button data-close>Kapat</button><p data-msg></p>';
  box.innerHTML = form;
  document.body.append(box);
  await c.pass(50);
  box.querySelector("[data-close]").onclick = () => box.remove();
  write(box.querySelector("input"), "Afişler");
  press("Escape");
  assert.ok(box.isConnected);
  assert.match(box.querySelector("[data-msg]").textContent, /bir kez daha/);
  write(box.querySelector("input"), "Afişler basılsın");
  assert.equal(box.querySelector("[data-msg]").textContent, "");
  box.innerHTML = form;                         // the task board draws itself anew with the new card
  box.querySelector("[data-close]").onclick = () => box.remove();
  box.querySelector("input").focus();
  press("Escape");
  assert.ok(!box.isConnected);
});

test("while the city is open nothing can be reached of the 2D page behind it, but everything of the city", async (t) => {
  const { page } = await city(t);
  const css = readFileSync(new URL("../../distra/web/world3d.css", import.meta.url), "utf8");
  const [, hidden] = /^(body\.view-3d[^{]*) \{ visibility: hidden; \}/m.exec(css);
  const put = (tag, ...children) => { const e = document.createElement(tag); e.append(...children); return e; };
  const [staff, view, tree, side] = [put("button"), put("button"), put("nav"), put("aside")];
  view.className = "crumb view-cycle";
  page.className = "view-3d";
  page.append(put("main", tree, put("div", ...page.childNodes), side), put("header", staff, view));       // as in index.html
  const gone = page.querySelectorAll(hidden);
  assert.deepEqual(gone.map(e => `${e.localName}.${e.className}`), ["nav.", "aside.", "button."]);
  assert.ok([staff, tree, side].every(e => gone.includes(e)));
  assert.ok(page.querySelectorAll(".w3-panel > header > .w3-x").length > 3, "the windows of the city have headers too");
});
