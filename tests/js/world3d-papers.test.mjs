// Pure logic of the windows for documents: the choice of kinds, the keys in them, reading any document, the library.
import assert from "node:assert/strict";
import test from "node:test";

import { createStore, deskName, describeEntry } from "../../distra/web/js/world3d/documents3d.js";
import { chairFor, coversOf, findBooks, isLibrary } from "../../distra/web/js/world3d/library3d.js";
import { kindsAt } from "../../distra/web/js/world3d/newdoc3d.js";
import { blocksOf, chaptersOf, day, isReadable } from "../../distra/web/js/world3d/reading.js";
import { boxBeside, roundTrip } from "../../distra/web/js/world3d/windows3d.js";

/** The blocks of a chapter in short: "h Title", "p text", "ul a | b", "table a,b;c,d". */
const short = (blocks) => blocks.map(b => (b.type === "table" ? `table ${b.rows.map(r => r.join(",")).join(";")}`
  : b.type === "list" ? `${b.ordered ? "ol" : "ul"} ${b.items.map(i => i.map(r => r.text).join("")).join(" | ")}`
    : `${b.type[0]}${b.align === "right" ? ">" : ""} ${b.runs.map(r => (r.bold ? `*${r.text}*` : r.text)).join("")}`));

test("arrow keys go to the nearest button that way, to the side only within the row", () => {
  // Two columns, the last row holds one button only.
  const boxes = [[0, 0], [110, 0], [0, 50], [110, 50], [0, 100]].map(([x, y]) => ({ x, y, width: 100, height: 40 }));
  const go = (at, dx, dy) => boxBeside(boxes, at, [dx, dy]);
  assert.deepEqual([go(0, 1, 0), go(1, -1, 0), go(0, 0, 1), go(3, 0, -1)], [1, 0, 2, 1]);
  assert.equal(go(1, 1, 0), -1, "nothing further to the right");
  assert.equal(go(4, 1, 0), -1, "not up into another row");
  assert.equal(go(3, 0, 1), 4, "down into the shorter row");
});

test("Tab stays inside a window", () => {
  assert.deepEqual([roundTrip(3, 2, false), roundTrip(3, 0, true)], [0, 2]);
  assert.deepEqual([roundTrip(3, 0, false), roundTrip(3, 1, true)], [null, null], "in between the browser knows the way");
  assert.deepEqual([roundTrip(3, -1, false), roundTrip(3, -1, true), roundTrip(0, -1, false)], [0, 2, null]);
});

test("every kind of document can be made at a desk; the registry, folders and files belong to desks only", () => {
  const names = (place) => kindsAt(place).flatMap(([, kinds]) => kinds.map(([, name]) => name));
  assert.equal(names("masa").length, 19);
  assert.equal(names("masa")[0], "Düz metin");
  assert.deepEqual(names("masa").filter(n => !names("dosya").includes(n)), ["Evrak servisi", "Klasör", "Dosya"]);
  assert.deepEqual(kindsAt("dosya").map(([group]) => group), ["Yazı", "Defter ve tablo", "Resmî işler"]);
  assert.ok(kindsAt("masa").flatMap(([, kinds]) => kinds).slice(1).every(([, , about, form]) => about && typeof form === "function"));
});

test("entries say what they are, desks have names", () => {
  const says = (type, kind = null) => describeEntry({ type, kind }).text;
  assert.deepEqual([says("evrak"), says("evrak", "workbook"), says("evrak", "resmi_yazi"), says("evrak", "etwas"), says("klasor"), says("masa")],
    ["Metin", "Çalışma kâğıdı", "Resmî yazı", "Belge", "Klasör", ""]);
  assert.deepEqual([deskName("main"), deskName("masa-2"), deskName("")], ["Ana masa", "Masa 2", "Masa"]);
});

test("plain text reads like a page: paragraphs, headings and lists", () => {
  assert.deepEqual(short(blocksOf("# Liman\nSabah erken.\nDeniz sakin.\n\n- ip\n- **uzun** kanca\n1. önce\n2. sonra\nSon.")),
    ["h Liman", "p Sabah erken.\nDeniz sakin.", "ul ip | uzun kanca", "ol önce | sonra", "p Son."]);
  assert.deepEqual(blocksOf(""), []);
  assert.deepEqual([day("2026-01-05"), day("5 Ocak")], ["5 Ocak 2026", "5 Ocak"]);
});

test("every kind of paper has something to read", () => {
  const read = (paper, name) => chaptersOf({ content: "", paper }, name);
  assert.deepEqual(chaptersOf({ content: "Notlar\n\nLiman", paper: null }, "NOTLAR").map(c => short(c.blocks)), [["p Liman"]], "the title stands above already");
  const book = read({ doc_kind: "book", pages: [{ chapter: "Bir", body: "a" }, { chapter: "İki", body: "" }] });
  assert.deepEqual(book.map(c => [c.title, short(c.blocks)]), [["Bir", ["p a"]], ["İki", []]]);
  const table = { page_kind: "table", title: "Pazartesi", columns: [{ key: "t", label: "Tarih" }, { key: "n", label: "Adet" }], rows: [{ cells: { t: "2026-01-05", n: 3 } }], totals: { n: 3 } };
  assert.deepEqual(short(read({ doc_kind: "table_notebook", pages: [table] })[0].blocks), ["table Tarih,Adet;5 Ocak 2026,3;Toplam,3"]);
  const abroad = { ...table, totals: undefined, columns: [table.columns[0], { key: "n", label: "Adet", type: "number" }], rows: [...table.rows, { cells: { n: "4.5" } }, { cells: {} }] };
  assert.deepEqual(short(read({ doc_kind: "table_notebook", pages: [abroad] })[0].blocks), ["table Tarih,Adet;5 Ocak 2026,3;,4.5;,;Toplam,7.5"], "another city sends no sums");
  const cells = { A1: { input: "Kira" }, B2: { input: "=1+1", display: "2" } };
  assert.deepEqual(short(read({ doc_kind: "workbook", sheets: [{ name: "Sayfa1", cells }] })[0].blocks), ["table Kira,;,2"]);
  assert.deepEqual(short(read({ doc_kind: "letter", date: "2026-01-05", salutation: "Sayın Ayla,", body: "Gel.", signature: "Deniz" })[0].blocks),
    ["p> 5 Ocak 2026", "p Sayın Ayla,", "p Gel.", "p> Deniz"]);
  assert.deepEqual(short(read({ doc_kind: "minutes", date: "2026-01-05", participants: ["ayla", "bora"], agenda: "- liman", decisions: ["Kurulacak"] })[0].blocks),
    ["p *Tarih:* 5 Ocak 2026\n*Katılanlar:* ayla, bora", "h Gündem", "ul liman", "h Kararlar", "ol Kurulacak"]);
  assert.deepEqual(short(read({ doc_kind: "resmi_yazi", resmi: { konu: "Davet", muhatap: { ad: "Belediye" }, metin: ["Bir."], imzacilar: [{ ad: "Ali", soyad: "Kaya", unvan: "Müdür" }] } })[0].blocks),
    ["p *Konu:* Davet", "h Belediye", "p Bir.", "p> Ali Kaya\nMüdür"], "a draft has no number and no date yet");
  assert.deepEqual(short(read({ doc_kind: "checklist", items: [{ item: "Kapı", result: "pass" }, { item: "Cam", result: "fail", note: "kırık" }] })[0].blocks),
    ["table Madde,Sonuç,Not;Kapı,Uygun,;Cam,Uygunsuz,kırık"]);
  assert.deepEqual(short(read({ doc_kind: "yeni_tur", id: "x1", created_at: "2026", parts: [{ text: "Merhaba" }] })[0].blocks), ["p Merhaba"], "a kind that nobody knows here");
  assert.deepEqual(read({ doc_kind: "book", pages: [] }), [{ title: "", blocks: [] }], "always one page");
  assert.deepEqual([null, "book", "envelope", "muhasebe"].map(isReadable), [true, true, false, false]);
});

const BOOKS = [
  { title: "Yıllık rapor", author: "Deniz", subject: "Üretim" }, { title: "Rüzgârın şarkısı", author: "Deniz Yalın", subject: "Roman" },
  { title: "Şarkılar", author: "İpek Işık", subject: "" },
];

test("on a visit papers are there to be read, whatever the other city answers is told", async () => {
  const desk = {
    "menu.txt": "çay 10", "davet.paper": '{"doc_kind":"letter","salutation":"Sayın Ayşe,","body":"Davetlisiniz."}',
    "hesap.paper": '{"doc_kind":"workbook","sheets":[]}', "zarf.paper": '{"doc_kind":"envelope"}',
  };
  const store = createStore({ remote: true, api: async (url, { cmd }) => {
    const name = cmd.replace("read ", "");
    return name === "mühürlü.paper" ? { blocked: true, output: "Bu zarf mühürlü." } : { output: desk[name] || `Evrak bulunamadı: ${name}` };
  } });
  const read = (name, kind = null) => store.read({ name, parentId: "masa", kind });
  assert.deepEqual(await read("menu.txt"), { text: "çay 10", paper: null });
  assert.match(JSON.stringify((await read("davet.paper")).chapters), /Sayın Ayşe.*Davetlisiniz/, "also if one only sees it lie on a desk");
  for (const name of ["hesap.paper", "zarf.paper"]) await assert.rejects(read(name), /ziyaret sırasında açılamıyor/);
  await assert.rejects(read("eski.paper", "letter"), { message: "Bu belge artık burada değil.", gone: true });
  await assert.rejects(read("mühürlü.paper", "envelope"), /mühürlü/);
});

test("at home the server is told who reads: a sealed envelope opens for its recipient", async () => {
  const asked = [];
  const paper = { doc_kind: "envelope", locked: false };
  const store = createStore({ remote: false, me: "ayşe", api: async (url) => {
    asked.push(decodeURIComponent(url));
    return { current: { id: "z", name: "zarf.paper", parent_id: "masa" }, children: [], evrak_content: "", paper_doc: paper };
  } });
  const entry = { id: "z" };
  assert.equal((await store.read(entry)).paper.paper_doc, paper);
  assert.deepEqual([asked, entry.kind, entry.parentId], [["/api/gui/node?node_id=z&actor=ayşe"], "envelope", "masa"]);
});

test("what somebody has deleted is told in words, not with the id that the server names", async () => {
  let answer = "Düğüm bulunamadı: 2a3e8de2e2a3";
  const store = createStore({ remote: false, api: async () => { throw new Error(answer); } });
  await assert.rejects(store.read({ id: "2a3e8de2e2a3" }), { message: "Bu belge artık burada değil.", gone: true });
  await assert.rejects(store.list("2a3e8de2e2a3"), { message: "Burası artık yok.", gone: true });
  answer = "Sunucuya ulaşılamadı.";
  await assert.rejects(store.read({ id: "2a3e8de2e2a3" }), (error) => error.message === answer && !error.gone, "it may still be there");
});

test("the other city says at which desks a visitor may write; an older one says nothing, there one tries", async () => {
  const places = { "/kafe/masa": { items: [], writable: false }, "/ev/masa": { items: [{ id: "n", name: "not.txt", node_type: "evrak", parent_id: "ev" }], writable: true }, "/eski/masa": { items: [] } };
  const store = createStore({ remote: true, api: async (url, body) => (body ? { output: `/${body.node_id}/masa` } : places[decodeURIComponent(url.split("path=")[1])]) });
  assert.deepEqual((await store.list("ev")).map(e => e.name), ["not.txt"]);
  await Promise.all([store.list("kafe"), store.list("eski")]);
  assert.deepEqual(["kafe", "ev", "eski"].map(store.closed), [true, false, false]);
  places["/kafe/masa"].writable = true;                  // the host has given me the right meanwhile
  await store.list("kafe");
  assert.ok(!store.closed("kafe"));
});

test("books are found by title, author and subject however one types; titles that begin so come first", () => {
  const found = (query) => findBooks(BOOKS, query).map(b => b.title);
  assert.deepEqual(found(""), ["Rüzgârın şarkısı", "Şarkılar", "Yıllık rapor"]);
  assert.deepEqual(found("SARKI"), ["Şarkılar", "Rüzgârın şarkısı"]);
  assert.deepEqual([found("deniz roman"), found("isik"), found("uretim"), found("yok")], [["Rüzgârın şarkısı"], ["Şarkılar"], ["Yıllık rapor"], []]);
});

test("books that stand together have covers of different colours, and keep them", () => {
  const shelf = ["Çalışma notları", "Rüzgârın şarkısı", "Yıllık rapor", "Zeytin"].map((title, i) => ({ id: String(i), title, author: "", subject: "" }));
  const covers = coversOf(shelf);
  assert.equal(new Set(covers.values()).size, 4);
  assert.deepEqual(coversOf(shelf.toReversed()), covers);
});

test("a library is what lends books; older hosts only show how the house looks", () => {
  assert.ok(isLibrary({ style: "kutuphane", data: { venue: "library" } }));
  assert.ok(isLibrary({ style: "modern", data: { venue: "library" } }));
  assert.ok(isLibrary({ style: "kutuphane", data: {} }));
  assert.ok(!isLibrary({ style: "kutuphane", data: { venue: null } }));
  assert.ok(!isLibrary({ style: "kafe", data: { venue: "cafe" } }));
});

test("one reads in a free chair that is near, in an armchair rather than at a table", () => {
  const seat = (id, x, extra = {}) => ({ id, x, z: 0, roomId: "salon", kind: "chair", desk: false, ...extra });
  const seats = [seat("masa", 1, { desk: true }), seat("koltuk", 3), seat("yatak", 0, { kind: "bed" }), seat("uzak", 30), seat("oda", 0, { roomId: "ofis" })];
  const at = { x: 0, z: 0 };
  assert.equal(chairFor(seats, "salon", at, () => false).id, "koltuk");
  assert.equal(chairFor(seats, "salon", at, id => id === "koltuk").id, "masa");
  assert.equal(chairFor(seats, "salon", at, () => true), null);
});
