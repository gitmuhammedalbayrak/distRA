// The forms of the classic scripts for new papers (paper.js, evrak_desk.js): what they ask for and how it is written.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const page = vm.createContext({ window: {}, document: { addEventListener() {} }, state: { actor: "ayla" } });
const run = (code) => vm.runInContext(code, page);
for (const name of ["paper", "evrak_desk"]) run(readFileSync(new URL(`../../distra/web/js/${name}.js`, import.meta.url), "utf8"));

test("a new plan is for this week, the first days of January may belong to the old year", () => {
  const week = (...day) => run(`paperWeek(new Date(${day.join()}))`);
  assert.deepEqual([week(2026, 11, 24), week(2026, 0, 1), week(2024, 11, 30), week(2021, 0, 3)], ["2026-W52", "2026-W01", "2025-W01", "2020-W53"]);
});

test("every kind of paper has a form, with a name for whoever makes it", () => {
  const asks = JSON.parse(run("JSON.stringify(Object.fromEntries(Object.entries(PAPER_FORMS).map(([kind, form]) => [kind, form.ask()])))"));
  assert.deepEqual(Object.keys(asks).sort(), Object.keys(JSON.parse(run("JSON.stringify(PAPER_DOC_LABELS)"))).sort());
  assert.equal(asks.book.find(f => f.name === "author").value, "ayla");
  assert.ok(Object.values(asks).flat().every(f => f.label && (!f.options || f.options.some(([value]) => value === f.value))), "a list begins with something that is in it");
});

test("what people have typed is text and never markup", () => {
  const field = (what) => run(`evrakField(${JSON.stringify(what)})`);
  const typed = field({ name: "title", label: "Başlık", value: '"><img src=x>' });
  assert.ok(!typed.includes("<img"));
  assert.match(typed, /required/);
  assert.match(field({ name: "size", label: "Boyut", value: "A5", options: [["A4", "A4"], ["A5", "A5"]] }), /<option value="A5" selected>/);
  assert.ok(!field({ name: "konu", label: "Konu", optional: true }).includes("required"));
  assert.match(field({ hint: "Bu geri alınamaz. <b>" }), /^<p [^>]*>Bu geri alınamaz\. &lt;b&gt;<\/p>$/, "only a line of text");
});
