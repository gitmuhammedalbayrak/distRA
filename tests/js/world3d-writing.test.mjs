// Writing in documents: on the papers that the classic scripts draw (paper.js, evrak_desk.js), in another city, and what
// becomes of a text that nobody has stored.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { city, node } from "./desks.mjs";
import { openPage, press, type, write } from "./page.mjs";

openPage();
const firstPage = document;      // the classic scripts listen to this one, every test opens another
globalThis.state = { actor: "deniz" };
for (const name of ["paper", "evrak_desk", "gorev_panosu"]) vm.runInThisContext(readFileSync(new URL(`../../distra/web/js/${name}.js`, import.meta.url), "utf8"));

const DESK = { id: "masa", label: "main", roomId: "oda" };
const note = (c) => c.desk.querySelector(".w3-sheet-foot p").textContent;
const store = async (c) => { press("KeyS", { ctrlKey: true }); await c.pass(100); };
const notice = (c, box = c.desk) => { const line = box.querySelector(".w3-aside"); return line.hidden ? "" : line.childNodes.map(n => n.textContent).join(" | "); };

/** This paper lies on the desk of Deniz and is open. */
async function open(t, paper) {
  const c = await city(t, { html: true });
  globalThis.api = (url, { body } = {}) => c.world.api(url, body && JSON.parse(body));
  c.nodes.push(node("kagit", "evrak", "masa", "kagit.paper", paper.doc_kind));
  c.papers.kagit = paper;
  const stored = () => ({ paper: structuredClone(paper) });
  let ids = 0;
  const numbered = (list) => list.map(entry => ({ ...entry, id: entry.id || `yeni-${ids += 1}` }));
  Object.assign(c.answers, {
    "paper/page-content": ({ page_no: no, content }) => { paper.pages.find(p => p.page_no === no).content = content; return stored(); },
    "paper/page": ({ title }) => { paper.pages.push({ page_no: paper.pages.length + 1, page_kind: "lined", title, content: "" }); return stored(); },
    "paper/suggest": ({ note: text }) => { paper.suggestions.push({ id: `not-${paper.suggestions.length}`, page_no: 1, author: "mert", status: "pending", note: text }); return stored(); },
    "paper/resolve-suggestion": ({ suggestion_id: id, accept }) => { paper.suggestions.find(s => s.id === id).status = accept ? "accepted" : "rejected"; return stored(); },
    "paper/update": ({ fields }) => { Object.assign(paper, fields, fields.decisions && { decisions: numbered(fields.decisions) }); return stored(); },
    "paper/envelope/seal": () => { paper.sealed = true; return stored(); },
    "workbook/cells": ({ cells }) => { for (const [addr, { input }] of Object.entries(cells)) paper.sheets[0].cells[addr] = { input, value: input, display: input }; return stored(); },
    workbook: stored,
  });
  await c.world.desk.open(DESK);
  c.button(c.desk, "kagit.paper").click();
  await c.pass(100);
  /** The answer to this question comes when the test calls the function that it gets. */
  c.hold = (route) => { let come; c.answers.wait = { [route]: new Promise((resolve) => { come = resolve; }) }; return come; };
  return c;
}
const notebook = () => ({ doc_kind: "notebook", suggestions: [], pages: [{ page_no: 1, page_kind: "lined", title: "Pazartesi", content: "Bugün limana indik. Hava güzeldi." }] });

test("whoever closes the window or loads the page anew is asked first if something is not stored", async (t) => {
  const c = await open(t, { doc_kind: "letter", body: "Merhaba." });
  const goes = () => dispatchEvent(new CustomEvent("beforeunload", { cancelable: true }));      // false: the browser asks
  const text = () => c.desk.querySelector("#lt-body");
  assert.equal(goes(), true);
  type(" Geldim.", text(), "Merhaba.");
  assert.equal(goes(), false);
  await store(c);
  assert.equal(goes(), true);
  type(" Döndüm.", text(), "Geldim.");
  c.world.desk.close();
  await c.pass(100);
  assert.deepEqual([text(), goes()], [null, false], "it waits for the next time");
  await c.world.desk.open(DESK);
  c.button(c.desk, "Geri al").click();
  await c.pass(100);
  await store(c);
  assert.deepEqual([text().value, goes()], ["Merhaba. Geldim. Döndüm.", true]);
});

for (const [paper, selector, route, text] of [
  [notebook(), ".paper-text-surface", "paper/page-content", p => p.pages[0].content],
  [{ doc_kind: "book", pages: [{ page_no: 1, chapter: "Liman", content: "Bugün limana indik. Hava güzeldi." }] }, "#book-page-editor", "paper/page-content", p => p.pages[0].content],
  [{ doc_kind: "letter", body: "Bugün limana indik. Hava güzeldi." }, "#lt-body", "paper/update", p => p.body],
  [{ doc_kind: "petition", subject: "Liman", request_body: "Bugün limana indik. Hava güzeldi." }, "#pet-body", "paper/update", p => p.request_body],
  [{ doc_kind: "leaf", content: "Bugün limana indik. Hava güzeldi." }, "[data-text]", "paper/update", p => p.content],
]) {
  test(`Ctrl+S in the middle of a ${paper.doc_kind}: one writes on where one is, and no letter is lost`, async (t) => {
    const c = await open(t, paper);
    const field = c.desk.querySelector(selector);
    type(" akşam", field, "Bugün");
    assert.equal(note(c), "Kaydedilmedi");
    const answer = c.hold(route);
    await store(c);
    type(" erkenden");
    answer();
    await c.pass(100);
    assert.deepEqual([field.isConnected, document.activeElement === field, field.value, field.selectionStart], [true, true, "Bugün akşam erkenden limana indik. Hava güzeldi.", "Bugün akşam erkenden".length]);
    assert.deepEqual([text(paper), note(c)], ["Bugün akşam limana indik. Hava güzeldi.", "Kaydedilmedi"], "the last word is not there yet, and the sheet says so");
    await store(c);
    assert.deepEqual([text(paper), note(c)], ["Bugün akşam erkenden limana indik. Hava güzeldi.", "Kaydedildi"]);
  });
}

test("a click on “Kaydet” does not take the cursor out of the text", () => {
  const presses = (stores) => {
    const button = firstPage.createElement("button");
    if (stores) button.dataset.save = "";
    firstPage.body.append(button);
    return button.dispatchEvent(new CustomEvent("mousedown"));      // false: the browser leaves the focus where it is
  };
  assert.deepEqual([presses(true), presses(false)], [false, true]);
});

test("what was typed on a page is stored before a note is left, a suggestion decided or a page added", async (t) => {
  const paper = notebook();
  const c = await open(t, paper);
  const page = () => c.desk.querySelector(".paper-text-surface");
  const says = () => [paper.pages[0].content, page().value, note(c), notice(c)];
  type(" Bir.", page(), "güzeldi.");
  write(c.desk.querySelector("#ps-note"), "Hangi liman?");
  c.button(c.desk, "Notu bırak").click();
  await c.pass(100);
  assert.deepEqual([...says(), paper.suggestions.length], ["Bugün limana indik. Hava güzeldi. Bir.", "Bugün limana indik. Hava güzeldi. Bir.", "Kaydedildi", "", 1]);
  type(" İki.", page(), "Bir.");
  c.button(c.desk, "Kabul et").click();
  await c.pass(100);
  assert.deepEqual([...says(), paper.suggestions[0].status], ["Bugün limana indik. Hava güzeldi. Bir. İki.", "Bugün limana indik. Hava güzeldi. Bir. İki.", "Kaydedildi", "", "accepted"]);
  type(" Üç.", page(), "İki.");
  window.evrakAsk = (title, fields, ok, run) => run({ title: "Salı", date: "" }).then(window.load);       // a small window that is answered at once
  c.button(c.desk, "Sayfa ekle").click();
  await c.pass(100);
  assert.deepEqual(says(), ["Bugün limana indik. Hava güzeldi. Bir. İki. Üç.", "", "Kaydedildi", ""], "the new page lies open");
});

test("on the task board the keyboard goes on with the card that has moved, and after a new card with the next one", async () => {
  const cards = [{ id: "a", baslik: "Liman raporu", sutun: "yapilacak" }, { id: "b", baslik: "Fatura", sutun: "yapilacak" }];
  globalThis.api = async (url, { body } = {}) => {
    const { kart_id: id, sutun, baslik } = body ? JSON.parse(body) : {};
    if (url.endsWith("/tasi")) cards.find(k => k.id === id).sutun = sutun;
    if (url.endsWith("/kart")) cards.push({ id: "c", baslik, sutun: "yapilacak" });
    return { yazabilir: true, sutunlar: { yapilacak: "Yapılacak", yapiliyor: "Yapılıyor", bitti: "Bitti" }, kartlar: structuredClone(cards) };
  };
  const at = () => { const n = document.activeElement; return n.getAttribute("aria-label") || n.localName; };
  const drawn = () => new Promise(done => setImmediate(done));
  for (const touch of [false, true]) {
    openPage({ html: true, touch });
    const board = await openGorevPanosu("pano", {});
    const use = async (button) => { button.focus(); button.click(); await drawn(); };
    const [first] = board.querySelectorAll('[data-kart="a"] button').reverse();
    await use(first);
    if (!touch) {
      assert.deepEqual([at(), cards[0].sutun], ["Liman raporu: sağa taşı", "yapiliyor"]);
      await use(document.activeElement);
    }
    assert.deepEqual([at(), cards[0].sutun], ["Liman raporu: sola taşı", touch ? "yapiliyor" : "bitti"], "there is no other way");
    write(board.querySelector("[name=baslik]"), "Çay al");
    const add = board.querySelector("[type=submit]");
    add.focus();
    board.querySelector("form").onsubmit({ preventDefault() {} });
    await drawn();
    assert.equal(at(), touch ? "button" : "Kart başlığı", "on a phone the keyboard does not come up by itself");
    assert.match(board.textContent, /Çay al/);
    assert.equal(board.querySelector("[name=baslik]").value, "", "the line is free for the next card");
  }
});

test("what one writes on the task board stays while cards move, and cards of others come by themselves", async () => {
  openPage({ html: true });
  const cards = [{ id: "a", baslik: "Liman raporu", sutun: "yapilacak" }];
  const add = (id, baslik) => cards.push({ id, baslik, sutun: "yapilacak" });
  const answer = () => ({ yazabilir: true, sutunlar: { yapilacak: "Yapılacak", yapiliyor: "Yapılıyor", bitti: "Bitti" }, kartlar: structuredClone(cards) });
  let hold = null;
  globalThis.api = async (url, { body } = {}) => {
    const { kart_id: id, sutun, baslik } = body ? JSON.parse(body) : {};
    if (url.endsWith("/tasi")) cards.find(k => k.id === id).sutun = sutun;
    if (url.endsWith("/kart")) add("yeni", baslik);
    const now = answer();
    if (hold && !body) await hold;
    return now;
  };
  const drawn = () => new Promise(done => setImmediate(done));
  let draws = 0;
  const board = await openGorevPanosu("pano", { onDraw: () => { draws += 1; } });
  const line = board.querySelector("[name=baslik]");
  const titles = () => board.querySelectorAll(".gp-title").map(n => n.textContent);
  line.focus();
  write(line, "Yarım kalan");
  board.querySelector("[data-move]").click();
  await drawn();
  assert.deepEqual([cards[0].sutun, line.isConnected, line.value, document.activeElement === line], ["yapiliyor", true, "Yarım kalan", true], "a card has moved");
  add("b", "Fatura");
  await board.refresh();
  assert.deepEqual([titles(), line.value, document.activeElement === line, draws], [["Fatura", "Liman raporu"], "Yarım kalan", true, 3], "somebody else's card");
  await board.refresh();
  assert.equal(draws, 3, "nothing new: nothing is drawn");
  let release;
  hold = new Promise((done) => { release = done; });
  add("c", "Kira");
  const old = board.refresh();                                 // asked before my card, answered after it
  board.querySelector("form").onsubmit({ preventDefault() {} });
  write(line, "Sıradaki");
  await drawn();
  release();
  await old;
  assert.deepEqual([titles(), line.value], [["Fatura", "Kira", "Yarım kalan", "Liman raporu"], "Sıradaki"], "an old answer does not take my card away, nor what I write next");
});

test("an envelope is sealed for the one who stands on it", async (t) => {
  const paper = { doc_kind: "envelope", sender: "deniz", recipient: "ayşe", subject: "", enclosed_doc: { doc_kind: "letter", body: "Gel." } };
  const c = await open(t, paper);
  write(c.desk.querySelector("#env-recipient"), "mert");
  c.button(c.desk, "Kapat ve mühürle").click();
  await c.pass(100);
  assert.deepEqual([paper.recipient, paper.sealed], ["mert", true]);
  assert.deepEqual(c.asked.map(([route]) => route).filter(r => r.startsWith("paper/")), ["paper/update", "paper/envelope/seal"]);
});

test("a decision that one is still writing is stored with the minutes, and one writes on in the table", async (t) => {
  const paper = { doc_kind: "minutes", title: "Toplantı", decisions: [], participants: [] };
  const c = await open(t, paper);
  type("Bütçe onay", c.desk.querySelector("#min-new-decision"));
  await store(c);
  const [{ id }] = paper.decisions;
  type("landı");
  write(c.desk.querySelector("#min-title"), "Bütçe toplantısı");
  await store(c);
  assert.deepEqual(paper.decisions, [{ id, topic: "", decision: "Bütçe onaylandı", owner: "" }]);
  assert.equal(c.desk.querySelector(".paper-title").textContent, "Bütçe toplantısı");
});

test("somebody else's row arrives while I go into a field: I am still in it, and so is what I type", async (t) => {
  const row = (id, is) => ({ id, cells: { is } });
  const paper = { doc_kind: "table_notebook", title: "Plan", suggestions: [], pages: [{ page_no: 1, page_kind: "table", title: "Plan", columns: [{ key: "is", label: "İş", type: "text" }], rows: [row("r1", "Boya")] }] };
  const c = await open(t, paper);
  const rows = () => c.desk.querySelectorAll("[data-col-key=is]").map(field => field.value);
  for (const [field, others] of [[() => c.desk.querySelector("[data-new-col-key=is]"), "Çatı"], [() => c.desk.querySelector("[data-col-key=is]"), "Kapı"]]) {
    c.button(c.desk, "kagit.paper").focus();
    const answer = c.hold("node");
    paper.pages[0].rows.push(row(others, others));
    c.world.bus.emit("document", { id: "kagit" });
    await c.pass(300);
    assert.equal(rows().includes(others), false, "the row is still on its way");
    field().focus();
    answer();
    await c.pass(300);
    assert.equal(rows().includes(others), true);
    assert.equal(document.activeElement, field(), "the cursor is where I have put it");
  }
});

/** A cell or a line of a form, as one who writes there knows it. */
const placeOf = (field) => [field.closest("[data-entry]")?.dataset.entry, field.id || field.getAttribute("aria-label") || field.className, field.value].join(" / ");
for (const [paper, others] of [
  [{ doc_kind: "notebook", pages: [{ page_no: 1, page_kind: "lined", title: "Pazartesi", content: "Hava güzel." }], suggestions: [{ id: "s1", page_no: 1, author: "mert", status: "pending", note: "Hangi liman?" }] },
    p => p.suggestions.push({ id: "s2", page_no: 1, author: "ada", status: "pending", note: "Saat kaçta?" })],
  [{ doc_kind: "minutes", title: "Kurul", agenda: "Bütçe", decisions: [{ id: "k1", topic: "Bütçe", decision: "Onay", owner: "ada" }, { id: "k2", topic: "Boya", decision: "Mavi", owner: "mert" }] },
    p => p.decisions.unshift({ id: "k0", topic: "Açılış", decision: "Yapıldı", owner: "ali" })],
  [{ doc_kind: "checklist", title: "Denetim", inspector: "deniz", items: [{ id: "m1", item: "Kapı", result: "pass", note: "" }, { id: "m2", item: "Çatı", result: "fail", note: "akıyor" }] },
    p => p.items.unshift({ id: "m0", item: "Temel", result: "pass", note: "" })],
  [{ doc_kind: "leaf", ruling: "ledger", columns: [{ key: "is", label: "İş" }, { key: "tutar", label: "Tutar", type: "number" }], rows: [{ cells: { is: "Boya", tutar: 10 } }] },
    p => p.rows.push({ cells: { is: "Çatı", tutar: 20 } })],
]) {
  test(`somebody else adds something to the ${paper.doc_kind} that I am reading: I stay in the line in which I am`, async (t) => {
    const c = await open(t, paper);
    const fields = () => c.desk.querySelectorAll(".w3-formal input, .w3-formal textarea, .w3-formal select");
    const places = fields().map(placeOf);
    assert.ok(places.length > 2, "there are lines to stand in");
    for (const at of places) {
      const before = fields().length;
      fields().find(field => placeOf(field) === at).focus();
      others(paper);
      c.world.bus.emit("document", { id: "kagit" });
      await c.pass(300);
      assert.ok(paper.doc_kind === "notebook" || fields().length > before, "the paper has been drawn anew");
      assert.equal(placeOf(document.activeElement), at);
    }
  });
}

test("in a work sheet one is in the next cell at once; a refusal leads back to its cell", async (t) => {
  const paper = { doc_kind: "workbook", sheets: [{ name: "Sayfa1", cells: {} }] };
  const c = await open(t, paper);
  const at = () => [c.desk.querySelector("[data-addr-label]").textContent, c.desk.querySelector("[data-input]").value];
  c.desk.querySelector("[data-input]").focus();
  type("12");
  const answer = c.hold("workbook/cells");
  press("Enter");
  type("1");
  assert.deepEqual(at(), ["A2", "1"]);
  answer();
  await c.pass(100);
  assert.deepEqual([at(), note(c)], [["A2", "1"], "Kaydedilmedi"], "only the first cell is stored");
  type("3");
  assert.deepEqual([at(), c.desk.querySelector("[data-addr=A1]").textContent], [["A2", "13"], "12"]);
  press("Enter");
  await c.pass(100);
  assert.deepEqual([at(), Object.values(paper.sheets[0].cells).map(cell => cell.input)], [["A3", ""], ["12", "13"]]);
  type("14");
  c.refuse("Bu masaya yazma yetkiniz yok.");
  press("Enter");
  await c.pass(100);
  assert.deepEqual([at(), c.desk.querySelector("[data-msg]").textContent], [["A3", "14"], "Bu masaya yazma yetkiniz yok."]);
  c.refuse("");
  press("Enter");
  await c.pass(100);
  assert.deepEqual([at(), paper.sheets[0].cells.A3.input, note(c)], [["A4", ""], "14", "Kaydedildi"]);
});

test("what is written in a cell while the last one is stored waits when one opens another document", async (t) => {
  const paper = { doc_kind: "workbook", sheets: [{ name: "Sayfa1", cells: {} }] };
  const c = await open(t, paper);
  c.desk.querySelector("[data-input]").focus();
  type("12");
  const answer = c.hold("workbook/cells");
  press("Enter");
  type("250");
  answer();
  await c.pass(100);
  c.button(c.desk, "alisveris.txt").click();
  await c.pass(100);
  assert.match(notice(c), /“Kağıt” belgesinde kaydedilmemiş yazılarınız var/);
  c.button(c.desk, "Geri al").click();
  await c.pass(100);
  assert.equal(c.desk.querySelector("[data-input]").value, "250");
  await store(c);
  assert.deepEqual([Object.values(paper.sheets[0].cells).map(cell => cell.input), notice(c)], [["12", "250"], ""]);
});

test("somebody takes away the desk at which one writes: the text can be stored on the next one", async (t) => {
  const c = await city(t);
  c.nodes.push(node("masa-2", "masa", "oda", "masa-2"));
  await c.world.desk.open(DESK);
  const text = c.desk.querySelector("textarea");
  write(text, "Sayın yetkili, merhaba");
  c.nodes.splice(c.nodes.findIndex(n => n.id === "masa"), 1);
  await store(c);
  assert.equal(note(c), "Burası artık yok.");
  await c.world.desk.open({ ...DESK, id: "masa-2", label: "masa-2" });
  await c.pass(100);
  assert.equal(text.value, "");
  c.button(c.desk, "Geri al").click();
  await store(c);
  const { id, parent_id: at } = c.nodes.at(-1);
  assert.deepEqual([note(c), at, c.texts[id]], ["Kaydedildi", "masa-2", "Sayın yetkili, merhaba"]);
});

test("on a visit one writes in the document that one has opened, and a new one never takes the place of another", async (t) => {
  const c = await city(t, { remote: "ege", writable: true });
  c.nodes.push(node("not", "evrak", "masa", "Toplantı notu.txt"));
  c.texts.not = "Pazartesi 10:00";
  await c.world.desk.open(DESK);
  c.button(c.desk, "Toplantı notu.txt").click();
  await c.pass(100);
  const [name, text] = [c.desk.querySelector("input"), c.desk.querySelector("textarea")];
  assert.deepEqual([name.readOnly, text.readOnly], [true, false], "the names are those of the host");
  write(text, "Salı 14:00\nYer aynı");
  await store(c);
  assert.deepEqual([c.texts.not, note(c), c.nodes.filter(n => n.parent_id === "masa").length], ["Salı 14:00\nYer aynı", "Kaydedildi", 3]);

  c.button(c.desk, "Yeni").click();
  assert.equal(name.readOnly, false);
  write(name, "Alışveriş listesi.txt");
  write(text, "Zeytin");
  c.answers["travel/remote-ls"] = () => ({ items: [], writable: true });          // somebody makes one of this name right now
  c.nodes.push(node("baska", "evrak", "masa", "Alışveriş listesi.txt"));
  c.texts.baska = "Peynir";
  await store(c);
  assert.deepEqual([note(c), text.value, c.texts.baska], ["Burada bu adda bir belge var.", "Zeytin", "Peynir"]);
  write(name, "Alışveriş 2.txt");
  await store(c);
  assert.equal(c.texts[c.nodes.find(n => n.name === "Alışveriş 2.txt").id], "Zeytin");
});

test("in a city before 1.4 a document with a blank in its name is not copied by mistake", async (t) => {
  const c = await city(t, { remote: "ege", writable: null });
  c.nodes.push(node("not", "evrak", "masa", "Toplantı notu.txt"));
  c.texts.not = "Pazartesi 10:00";
  await c.world.desk.open(DESK);
  c.button(c.desk, "Toplantı notu.txt").click();
  await c.pass(100);
  write(c.desk.querySelector("textarea"), "Salı 14:00");
  await store(c);
  assert.match(note(c), /eski bir sürüm/);
  assert.deepEqual([c.texts.not, c.nodes.filter(n => n.parent_id === "masa").length], ["Pazartesi 10:00", 3]);
  write(c.desk.querySelector("textarea"), "Pazartesi 10:00");
});

test("a text that was not stored waits for its own city; in another one it can become a new document", async (t) => {
  const text = (c) => c.desk.querySelector("textarea");
  const ege = await city(t, { remote: "ege", writable: true });
  await ege.world.desk.open(DESK);
  ege.button(ege.desk, "alisveris.txt").click();
  await ege.pass(100);
  write(text(ege), "Süt, ekmek, zeytin");
  ege.world.desk.dispose();

  const ada = await city(t, { remote: "ada", writable: true });
  await ada.world.desk.open(DESK);
  assert.equal(notice(ada), "Ege şehrinde yazdığınız “Alışveriş” kaydedilmedi. | Buraya al");
  ada.button(ada.desk, "alisveris.txt").click();         // it has the same id there: both cities began with the same example
  await ada.pass(100);
  assert.match(notice(ada), /^Ege şehrinde/);
  ada.button(ada.desk, "Buraya al").click();
  assert.deepEqual([text(ada).value, notice(ada)], ["Süt, ekmek, zeytin", ""]);
  await store(ada);
  assert.equal(note(ada), "Bu adda bir belge var. Başka bir ad verin.");
  write(ada.desk.querySelector("input"), "ege.txt");
  await store(ada);
  assert.deepEqual([ada.texts.liste, ada.texts[ada.nodes.find(n => n.name === "ege.txt").id]], ["Süt, ekmek", "Süt, ekmek, zeytin"]);

  write(text(ada), "Süt, ekmek, zeytin, sabun");
  ada.world.desk.dispose();
  const again = await city(t, { remote: "ada", writable: true });
  await again.world.desk.open(DESK);
  assert.equal(notice(again), "“Ege” belgesinde kaydedilmemiş yazılarınız var. | Geri al");
  again.button(again.desk, "Geri al").click();
  assert.equal(text(again).value, "Süt, ekmek, zeytin, sabun");
  write(text(again), "");
});

test("a text is brought back once, whichever window offers it", async (t) => {
  const c = await city(t);
  await c.world.desk.open(DESK);
  c.button(c.desk, "alisveris.txt").click();
  await c.pass(100);
  write(c.desk.querySelector("textarea"), "Süt, ekmek, bal");
  c.button(c.desk, "toplanti-tutanagi.paper").click();
  await c.pass(100);
  c.world.interact.use(c.world.items.byId.get("dolap").group.userData.target);
  for (const next of ["2026-faturalar", "ocak-elektrik.txt"]) {
    await c.pass(100);
    c.button(c.cabinet, next).click();
  }
  await c.pass(100);
  assert.deepEqual([notice(c), notice(c, c.cabinet)], Array(2).fill("“Alışveriş” belgesinde kaydedilmemiş yazılarınız var. | Geri al"));
  c.button(c.cabinet, "Geri al").click();
  assert.deepEqual([notice(c), notice(c, c.cabinet), c.cabinet.querySelector("textarea").value], ["", "", "Süt, ekmek, bal"]);
  await store(c);
  assert.equal(c.texts.liste, "Süt, ekmek, bal");
});

test("away from home the reports of my assistant are read at home", async (t) => {
  const c = await city(t, { remote: "ege", writable: true });
  c.nodes.push(node("rapor", "evrak", "ev-masasi", "haftalik-rapor.txt"));
  c.texts.rapor = "Bu hafta her şey yolunda.";
  await c.world.archive.read({ id: "rapor", label: "Haftalık rapor", own: true });
  await c.pass(100);
  assert.deepEqual([c.cabinet.querySelector("textarea").value, c.cabinet.querySelector("textarea").readOnly], ["Bu hafta her şey yolunda.", true]);
  assert.ok(!c.asked.some(([route]) => route === "terminal"), "the other city is not asked for it");
});
