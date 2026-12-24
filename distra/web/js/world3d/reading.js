// Any document as something to read: chapters of headings, paragraphs, lists and tables, without a field or a button.
// The blocks are those of written documents (distra/documents.py): {type: "heading" | "paragraph" | "list" | "table", ...}.
import { el } from "./hud.js";
import { fold } from "./glyphs.js";

const RESULTS = { pass: "Uygun", fail: "Uygunsuz", na: "Gerekmez", pending: "Bekliyor" };      // as in the form
/** Fields of formatted papers that say how something is laid out or kept, not what is written there. */
const LAYOUT = /^(schema|doc_kind|id|key|type|kind|align|binding|design|margin|orientation|page_kind|palette|paper_size|ruling|template|cover_color|.*_at|.*_id)$/;

/** "2026-12-24" as people write it. Everything else stays as it is. */
export const day = (text) => (/^\d{4}-\d\d-\d\d$/.test(text) ? new Date(`${text}T12:00`).toLocaleDateString("tr-TR", { day: "numeric", month: "long", year: "numeric" }) : text);

const heading = (text, level = 2) => ({ type: "heading", level, runs: [{ text }] });
const paragraph = (text, align) => ({ type: "paragraph", align, runs: String(text).split("**").map((part, i) => ({ text: part, bold: i % 2 === 1 })).filter(r => r.text) });
const right = (...lines) => lines.some(Boolean) && paragraph(lines.filter(Boolean).join("\n"), "right");

/** Typed text as blocks. An empty line ends a paragraph; "# ", "- " and "1. " at the beginning of a line are understood. */
export function blocksOf(text) {
  const out = [];
  let open = null;                              // the block that the next line may go on with
  for (const line of String(text || "").split(/\r?\n/)) {
    const [, marks, title] = /^(#{1,4})\s+(.+)$/.exec(line) || [];
    const [, sign, item] = /^\s*([-*•]|\d+[.)])\s+(.+)$/.exec(line) || [];
    if (!line.trim()) open = null;
    else if (title) { out.push(heading(title, marks.length)); open = null; }
    else if (item) {
      const ordered = /\d/.test(sign);
      if (open?.type !== "list" || open.ordered !== ordered) out.push(open = { type: "list", ordered, items: [] });
      open.items.push(paragraph(item).runs);
    } else if (open?.lines) open.lines.push(line);
    else out.push(open = { lines: [line] });
  }
  return out.map(b => (b.lines ? paragraph(b.lines.join("\n")) : b));
}

/** The sums of the columns with numbers. A paper comes with them, but not from another city. */
const sumsOf = (columns, rows) => Object.fromEntries(columns.filter(c => c.type === "number" && c.sum !== false)
  .map(({ key }) => [key, +rows.reduce((sum, r) => sum + (Number(r.cells?.[key]) || 0), 0).toFixed(4)]));
/** The table on a page of a notebook or a leaf, with the sums below it. */
function tableOf({ columns = [], rows = [], totals = sumsOf(columns, rows) }) {
  const line = (cells) => columns.map(c => day(String(cells?.[c.key] ?? "")));
  const sums = Object.keys(totals).length ? [line(totals)] : [];
  if (sums.length && !sums[0][0]) sums[0][0] = "Toplam";
  return { type: "table", header: true, rows: [columns.map(c => c.label), ...rows.map(r => line(r.cells || r)), ...sums] };
}
const pagesOf = (d) => (d.pages || []).map(p => ({ title: p.chapter || p.title || "", blocks: p.page_kind === "table" ? [tableOf(p)] : blocksOf(p.body ?? p.content) }));

/** The filled part of a sheet with cells "A1", "B2" ...: as wide and as long as it has to be. */
function sheetOf({ name, cells = {} }) {
  const rows = [];
  for (const [at, cell] of Object.entries(cells)) {
    const [, letters, number] = /^([A-Z]+)(\d+)$/.exec(at);
    const column = [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
    (rows[number - 1] ||= [])[column] = String(cell.display ?? cell.input ?? "");
  }
  const wide = Math.max(0, ...rows.map(r => r?.length || 0));
  return { title: name, blocks: [{ type: "table", rows: Array.from(rows, r => Array.from({ length: wide }, (_, i) => r?.[i] || "")) }] };
}

/** Everything that is written in a paper, for kinds that nobody has laid out here. */
function textsOf(value, key = "") {
  if (typeof value === "string") return value.trim() && !LAYOUT.test(key) ? [value.trim()] : [];
  return value && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => textsOf(v, Array.isArray(value) ? key : k)) : [];
}

const one = (...blocks) => [{ title: "", blocks: blocks.flat(2).filter(Boolean) }];
const KINDS = {
  book: pagesOf, notebook: pagesOf, sheet: pagesOf, table_notebook: pagesOf,
  leaf: (d) => one(d.ruling === "ledger" ? tableOf(d) : blocksOf(d.content)),
  document: (d) => one(d.blocks),
  workbook: (d) => d.sheets.map(sheetOf),
  letter: (d) => one(right(day(d.date)), paragraph(d.salutation), blocksOf(d.body), right(d.signature)),
  postcard: ({ back }) => one(blocksOf(back.message), right(back.sender, day(back.date))),
  petition: (d) => one(heading(d.recipient), d.subject && paragraph(`**Konu:** ${d.subject}`), blocksOf(d.request_body), right(day(d.date), d.signer)),
  minutes: (d) => one(
    paragraph([["Tarih", day(d.date)], ["Yer", d.location], ["Katılanlar", (d.participants || []).join(", ")]].filter(([, v]) => v).map(([k, v]) => `**${k}:** ${v}`).join("\n")),
    d.agenda && [heading("Gündem"), blocksOf(d.agenda)],
    d.decisions?.length && [heading("Kararlar"), { type: "list", ordered: true, items: d.decisions.map(x => [{ text: typeof x === "string" ? x : x.text || textsOf(x).join(", ") }]) }]),
  checklist: (d) => one(right(day(d.date), d.inspector),
    { type: "table", header: true, rows: [["Madde", "Sonuç", "Not"], ...d.items.map(i => [i.item, RESULTS[i.result] || "", i.note || ""])] }),
  resmi_yazi: ({ resmi: r }) => one(right(r.sayi, r.tarih), paragraph(`**Konu:** ${r.konu}`), heading([r.muhatap?.ad, r.muhatap?.birim].filter(Boolean).join("\n")),
    r.ilgi?.length && { type: "list", ordered: true, items: r.ilgi.map(text => [{ text: String(text) }]) }, r.metin.map(t => paragraph(t)), r.kapanis && paragraph(r.kapanis),
    (r.imzacilar || []).map(i => right([i.ad, i.soyad].filter(Boolean).join(" "), i.unvan))),
};

/** Whether a document of this kind (null: plain text) is something to read; envelopes and registers are not. */
export const isReadable = (kind) => !kind || kind in KINDS;

/**
 * What one reads in a document: [{title, blocks}, ...], at least one chapter. answer: {content, paper} of the library;
 * name: title of the book, which is not repeated at the top of the page.
 */
export function chaptersOf({ content, paper }, name = "") {
  const read = !paper ? () => one(blocksOf(content)) : KINDS[paper.doc_kind] || ((d) => one(textsOf(d).map(t => paragraph(t))));
  const chapters = read(paper).filter(c => c.title || c.blocks.length);
  if (!chapters.length) return one();
  const [first] = chapters;
  if (name && fold(first.blocks[0]?.runs?.map(r => r.text).join("")) === fold(name)) first.blocks = first.blocks.slice(1);
  return chapters;
}

/** The blocks of a chapter as elements. */
export function layOut(blocks) {
  const notes = [];
  const write = (runs = []) => runs.map(({ text, bold, italic, underline, footnote }) => {
    if (footnote) return el("sup", {}, String(notes.push(footnote)));
    let part = text;
    if (bold) part = el("strong", {}, part);
    if (italic) part = el("em", {}, part);
    return underline ? el("u", {}, part) : part;
  });
  const side = (align) => ({ style: align && align !== "left" ? { textAlign: align === "justify" ? "" : align } : undefined });
  const nodes = blocks.map((b) => {
    if (b.type === "heading") return el(b.level > 2 ? "h5" : "h4", side(b.align), ...write(b.runs));
    if (b.type === "list") return el(b.ordered ? "ol" : "ul", {}, ...b.items.map(i => el("li", {}, ...write(i))));
    if (b.type === "table") {
      return el("div", { class: "w3-read-table" }, el("table", {}, ...b.rows.map((r, i) => el("tr", {}, ...r.map(c => el(b.header && !i ? "th" : "td", {}, String(c ?? "")))))));
    }
    return b.type === "paragraph" ? el("p", side(b.align), ...write(b.runs)) : null;
  });
  return [...nodes, notes.length && el("ol", { class: "w3-read-notes" }, ...notes.map(n => el("li", {}, n)))].filter(Boolean);
}
