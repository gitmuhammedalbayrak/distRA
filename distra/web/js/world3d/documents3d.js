// Documents in the 3D view: reading and writing them on this computer or, on a visit, through the restricted desk
// terminal of the other city, and the sheet of paper on which they open. Used by the desk and by the archive.
import { el, pretty } from "./hud.js";
import { docName, glyph, storedName } from "./glyphs.js";
import { keyOf } from "./input.js";
import { chaptersOf, isReadable, layOut } from "./reading.js";
import { createMore } from "./windows3d.js";

/** Kinds of formatted documents: icon and name. */
const KINDS = {
  document: ["page", "Yazı belgesi"], letter: ["letter", "Mektup"], envelope: ["letter", "Zarf"], postcard: ["picture", "Kartpostal"],
  petition: ["file", "Dilekçe"], minutes: ["page", "Tutanak"], checklist: ["checks", "Kontrol föyü"],
  table_notebook: ["book", "Tablo defteri"], notebook: ["book", "Defter"], book: ["book", "Kitap"], sheet: ["file", "Yaprak"], leaf: ["file", "Yaprak"],
  workbook: ["grid", "Çalışma kâğıdı"], muhasebe: ["ledger", "Muhasebe defteri"],
  resmi_yazi: ["stamp", "Resmî yazı"], resmi_zarf: ["letter", "Resmî zarf"], kayit_defteri: ["inbox", "Kayıt defteri"],
};
const FOLDERS = { klasor: ["folder", "Klasör"], dosya: ["binder", "Dosya"] };
/** Papers with tables: every row or cell is stored by itself, so nobody writes over what somebody else has written. */
const TABLES = ["table_notebook", "workbook", "muhasebe", "kayit_defteri"];
/** These, and books with their list of chapters beside the page, take the whole width at once. */
const WIDE = [...TABLES, "book"];
const FIELDS = "input, select, textarea, button, [contenteditable='true']";

/** A node of the archive as the lists here show it. kind: type of a formatted document, null for plain text. */
export const entryOf = (node) => ({ id: node.id, name: node.name, type: node.node_type, parentId: node.parent_id, kind: node.metadata?.doc_kind || null });

/** What stands next to the name of an entry: icon and a few words. */
export function describeEntry({ type, kind }) {
  const [icon, text] = type === "evrak" ? KINDS[kind] || ["file", kind ? "Belge" : "Metin"] : FOLDERS[type] || ["cabinet", ""];
  return { icon, text };
}

/** Folders first, then documents, each by name. */
export const inOrder = (entries) => [...entries].sort((a, b) => (a.type === "evrak") - (b.type === "evrak") || a.name.localeCompare(b.name, "tr", { numeric: true }));

/** Name of a desk for people; the first one of a room is called "main". */
export const deskName = (name) => (name === "main" ? "Ana masa" : pretty(name || "Masa"));

/** A name that no document of the list has yet: "not.txt", "not-2.txt", "not-3.txt" ... */
export function freeName(name, taken) {
  const [, stem, ending = ""] = /^(.+?)(\.[^.]*)?$/.exec(name);
  let free = name;
  for (let n = 2; taken.includes(free); n += 1) free = `${stem}-${n}${ending}`;
  return free;
}

/** A formatted paper as it is stored, or null for plain text. */
function paperIn(text) {
  try {
    const paper = JSON.parse(text);
    return paper?.doc_kind ? paper : null;
  } catch {
    return null;
  }
}

const NO_DOCUMENT = "Bu belge artık burada değil.";
/** Says in words that somebody has deleted it; the server names it by its id. */
const lost = (text) => Object.assign(new Error(text), { gone: true });

/**
 * Where documents are kept: {list(nodeId), closed(nodeId): whether one may only read there, known after list(),
 * read(entry) -> {text, paper}, write(entry or {parentId}, name, text) -> entry}, at home also find(id) -> entry, create(parentId, type, name) for folders and files, rename(entry, name) and remove(entry).
 * paper: the whole answer of the server for formatted documents, null for plain text. In another city these are only
 * there to be read: {chapters} instead.
 */
export function createStore(world) {
  const node = (id, text = "Burası artık yok.") => world.api(`/api/gui/node?node_id=${encodeURIComponent(id)}&actor=${encodeURIComponent(world.me)}`)
    .catch((error) => { throw /^Düğüm bulunamadı/.test(error.message) ? lost(text) : error; });
  const home = {
    list: async (id) => (await node(id)).children.map(entryOf),
    closed: () => false,
    find: async (id) => entryOf((await node(id)).current),
    async read(entry) {
      const data = await node(entry.id, NO_DOCUMENT);
      const { title, author } = data.paper_doc?.cover || {};
      Object.assign(entry, { name: data.current.name, parentId: data.current.parent_id, kind: data.paper_doc?.doc_kind || null, title, author });
      return { text: data.evrak_content || "", paper: data.paper_doc ? data : null };
    },
    async write(entry, name, content) {
      if (entry.id && entry.name !== name) await world.api("/api/gui/rename", { node_id: entry.id, new_name: name });
      return entryOf(await world.api("/api/gui/evrak", { parent_id: entry.parentId, name, content, new: !entry.id }));
    },
    create: (parentId, type, name) => world.api("/api/gui/create", { parent_id: parentId, node_type: type, name }),
    rename: async (entry, name) => Object.assign(entry, entryOf(await world.api("/api/gui/rename", { node_id: entry.id, new_name: storedName(entry.name, name) }))),
    async remove(entry) {
      entry.gone = true;         // the news of it may come before the answer: nobody asks for it any more
      try {
        await world.api("/api/gui/delete", { node_id: entry.id });
      } catch (error) {
        entry.gone = false;
        throw error;
      }
    },
  };

  async function ask(id, cmd, about) {
    const { output = "", blocked } = await world.api("/api/gui/terminal", { node_id: id, cmd, ...about });
    if (blocked) throw new Error(output);
    return output;
  }
  const shut = new Set();       // nodes in which I may only read
  let old = false;              // the other city is older than 1.4: it does not say where I may write, and a name is one word there
  const abroad = {
    async list(id) {
      const { items, writable } = await world.api(`/api/gui/travel/remote-ls?path=${encodeURIComponent(await ask(id, "pwd"))}`);
      old = writable === undefined;
      if (writable === false) shut.add(id); else shut.delete(id);
      return items.map(entryOf);
    },
    closed: (id) => shut.has(id),
    /** own: the document lies in my city, a report of my assistant; from here I only read it. */
    async read(entry) {
      let text;
      let paper;
      if (entry.own) {
        const mine = await home.read(entry);
        shut.add(entry.parentId);
        text = mine.text;
        paper = mine.paper?.paper_doc;
      } else {
        text = await ask(entry.parentId, `read ${entry.name}`);
        if (text === `Evrak bulunamadı: ${entry.name}`) throw lost(NO_DOCUMENT);
        paper = paperIn(text);
      }
      if (!paper) return { text, paper: null };
      // A workbook comes with its formulas, not with what they result in.
      if (!isReadable(paper.doc_kind) || paper.doc_kind === "workbook") throw new Error("Bu belge biçimi ziyaret sırasında açılamıyor.");
      return { text: "", paper: null, chapters: chaptersOf({ paper }, docName(entry.name)) };
    },
    async write(entry, title, content) {
      if (!content.trim()) throw new Error("Boş belge kaydedilemez.");
      const name = entry.id ? entry.name : title;        // the documents of others keep their names
      const word = name.replace(/\s+/g, "-");
      if (old && entry.id && word !== name) throw new Error("Bu şehir eski bir sürüm kullanıyor. Adında boşluk olan belgeler orada yalnızca okunabilir.");
      const answer = await ask(entry.parentId, `write ${word} ${content}`, { name, new: !entry.id });
      const [, stored] = /^Kaydedildi: (.+)$/.exec(answer) || [];
      if (!stored) throw new Error(answer);
      return { ...entry, id: entry.id || stored, type: "evrak", name: stored };
    },
  };
  return world.remote ? abroad : home;
}

/** Chapters below each other on one page. */
const pageOf = (chapters) => el("article", { class: "w3-read", tabindex: "0", lang: "tr" },
  ...chapters.flatMap(({ title, blocks }) => [...(title ? [el("h3", {}, title)] : []), ...layOut(blocks)]));

/**
 * The commands for a document, folder or file as a whole, each with a question before it. target() -> the entry;
 * renamed(entry) and removed(entry) follow. For createMore().
 */
export function wholeCommands(world, store, target, { renamed, removed }) {
  return {
    rename: ["pen", "Yeniden adlandır", () => {
      const entry = target();
      const shown = docName(entry.name);
      window.evrakAsk("Yeniden adlandır", [{ name: "name", label: "Ad", value: shown }], "Kaydet", async ({ name }) => {
        if (!name.trim()) throw new Error("Bir ad yazın.");
        if (name.trim() !== shown) await renamed(await store.rename(entry, name));
      });
    }],
    remove: ["trash", "Sil", () => {
      const entry = target();
      const inside = entry.type === "evrak" ? "" : "İçindekiler de silinir. ";
      window.evrakAsk(`“${docName(entry.name)}” silinsin mi?`, [{ hint: `${inside}Bu geri alınamaz.` }], "Sil", async () => {
        await store.remove(entry);
        world.toast(`“${docName(entry.name)}” silindi.`, "ok");
        await removed(entry);
      }).classList.add("w3-takes");
    }],
  };
}

/** Tells two states of a document apart. */
const markOf = ({ text, paper, chapters }) => JSON.stringify([text, paper?.paper_doc, chapters]);

// Unsaved work that made room for another document, the newest last: {entry, clean, known, name, text, view, city, where}.
// It outlives the sheet: the city is built anew when somebody changes its houses, and a journey leads to another one.
const aside = [];
const notices = new Set();     // of all sheets: shows what is waiting there
const remindAll = () => notices.forEach(remind => remind());

/**
 * A sheet of paper with a document on it. ids: {name, body, save, open2d} for the elements; untitled: name for a
 * document that gets none; onSaved(entry) after a document was stored, made or renamed, onGone(entry) after it was deleted;
 * hands(what): "type" | "read" | null, what the person at the table is doing.
 */
export function createSheet(world, store, { ids = {}, untitled = "belge.txt", onSaved, onGone, hands = () => {} }) {
  const name = el("input", { id: ids.name, type: "text", class: "w3-paper-name", placeholder: untitled, title: "Belgenin adı", "aria-label": "Belgenin adı", maxlength: 120, autocomplete: "off", spellcheck: "false" });
  const body = el("textarea", { id: ids.body, class: "w3-paper-text", placeholder: "Yazmaya başlayın", "aria-label": "Belgenin metni", spellcheck: "false" });
  const page = el("div", { class: "w3-paper" }, name, body);
  const formal = el("div", { class: "w3-formal", hidden: true });
  const bring = el("button", { type: "button", class: "w3-link", onclick: () => bringBack() });
  const rescue = el("p", { class: "w3-aside", role: "status", hidden: true }, "", bring);
  const note = el("p", { class: "w3-muted", role: "status" });
  const wide = el("button", { type: "button", class: "w3-btn", title: "Geniş göster", "aria-label": "Geniş göster", hidden: true }, glyph("resize"));
  const lend = el("button", { type: "button", class: "w3-btn", hidden: true });
  const { rename, remove } = wholeCommands(world, store, () => entry, { renamed: next => onSaved?.(next), removed: gone => { forget(gone); return onGone?.(gone); } });
  const more = createMore([rename, ["desk", "2B'de aç", () => world.windows.showFlat(entry?.id || entry?.parentId), ids.open2d], remove]);
  more.el.hidden = world.remote;
  const save = el("button", { type: "button", class: "w3-btn w3-primary", id: ids.save, title: "Kaydet (Ctrl+S)" }, glyph("save"), "Kaydet");
  const root = el("div", { class: "w3-sheet" }, page, formal, rescue, el("div", { class: "w3-sheet-foot" }, note, wide, lend, more.el, save));

  let entry = null;              // document on the sheet; without id: not stored yet
  let clean = { name: "", text: "" };
  let known = null;              // mark of the document as it is stored, as far as I know; null: I have just stored it
  let view = null;               // the drawn page of a formatted paper
  let typed = false;             // something was written into it that is not stored yet
  let deaf = null;               // ends listening to the scripts of the 2D desktop
  let last = null;               // the field of the formatted paper in which one was last
  let sent = [];                 // what was written in its fields when its script sent it to be stored
  let asked = 0;
  let idle = null;
  let table = null;              // the desk or folder on which the sheet lies

  const dirty = () => !!entry && (view ? typed : body.value !== clean.text || (body.value !== "" && name.value !== clean.name));
  const say = (text, bad = false) => {
    if (note.textContent !== text) note.textContent = text;          // a screen reader would read it again at every key
    note.className = bad ? "w3-problem" : "w3-muted";
  };
  const widen = (on) => root.closest(".w3-panel")?.classList.toggle("w3-wide", on);
  const city = world.remote ? world.state.remote_visit.endpoint : "";
  const where = world.remote ? `${pretty(world.state.sovereignty?.arazi || "Başka bir")} şehrinde` : "Kendi şehrinizde";

  /** Is there something on the sheet that is not stored and would be a loss? */
  const loss = () => dirty() && (!!view || !!body.value.trim());
  // Whoever closes the browser's window or loads the page anew is asked first.
  const onUnload = (e) => {
    if (!loss() && !aside.length) return;
    e.preventDefault();
    e.returnValue = true;        // for browsers from before 2024
  };
  globalThis.addEventListener?.("beforeunload", onUnload);

  /** Lays a document on the sheet; mark: of what is stored of it. What is not stored of the present one goes aside. */
  function put(next, title, text, drawn = null, mark = null) {
    const unsaved = loss();
    if (unsaved) aside.push({ entry, clean, known, name: name.value, text: body.value, view, city, where });
    entry = next;
    known = mark;
    clean = { name: title, text };
    name.value = title;
    body.value = text;
    body.scrollTop = 0;
    view = drawn;
    last = null;
    typed = false;
    formal.replaceChildren(...(drawn ? [drawn] : []));
    page.hidden = !!drawn;
    formal.hidden = wide.hidden = !drawn;
    save.hidden = false;
    say("");
    offer();
    if (unsaved) remindAll();
  }
  /** What can be brought back now: what belongs to the document on the sheet, else what went aside last; what was written in another city only when nothing else is left. */
  function waiting() {
    const here = aside.filter(a => a.city === city);
    return here.findLast(a => entry?.id && a.entry.id === entry.id) || here.at(-1)
      || (entry && !store.closed(entry.parentId) ? aside.findLast(a => !a.view) : undefined);
  }
  function remind(why, bad = false) {
    const next = waiting();
    rescue.hidden = !next;
    if (!next) return;
    const title = docName(next.name.trim() || next.clean.name);
    const here = next.city === city;
    rescue.firstChild.textContent = why || (!here ? `${next.where} yazdığınız ${title ? `“${title}”` : "bir metin"} kaydedilmedi.`
      : `${title ? `“${title}” belgesinde` : "Adsız belgenizde"} kaydedilmemiş yazılarınız var.`);
    bring.textContent = here ? "Geri al" : "Buraya al";
    rescue.classList.toggle("w3-problem", bad);
  }
  notices.add(remind);
  /** What one can do with the document as a whole. Where one may only read, there is nothing to write on or to store. */
  function offer() {
    const closed = !!entry && store.closed(entry.parentId);
    const named = world.remote && !!entry?.id;           // a visitor writes in the documents of others, the names are theirs
    body.readOnly = closed;
    name.readOnly = closed || named;
    name.title = named ? "Belgenin adını yalnızca ev sahibi değiştirebilir" : "Belgenin adı";
    name.hidden = closed && !entry.id;
    remind();
    body.placeholder = !closed ? "Yazmaya başlayın" : entry.id ? "" : "Okumak için bir belge seçin";
    if (closed) save.hidden = true;
    lend.disabled = false;
    world.library?.offer(entry, lend);
    more.items[0].hidden = !view || !entry?.id;          // plain text has a line for its name
    more.items[2].hidden = !entry?.id;
  }
  /** Into the text of the document. */
  function enter() {
    const field = view ? formal.querySelector("textarea, [contenteditable='true'], input") || formal.querySelector(FIELDS) : body;
    field?.focus({ preventScroll: true });
  }
  /** Nothing is left of a deleted document, neither on the sheet nor aside. */
  function forget(gone) {
    aside.splice(0, aside.length, ...aside.filter(a => a.entry.id !== gone.id));
    remindAll();
    if (entry !== gone) return;
    entry = null;
    put(null, "", "");
  }
  function bringBack() {
    const found = waiting();
    if (!found) return;
    aside.splice(aside.indexOf(found), 1);
    const { entry: from, clean: before, known: mark, name: title, text, view: drawn } = found;
    asked += 1;
    if (found.city === city) put(from, before.name, before.text, drawn, mark);
    else put({ parentId: entry.parentId }, "", "");      // its desk is in another city: here it is a new document
    remindAll();
    name.value = title;
    body.value = text;
    if (drawn) {
      world.windows.borrow();
      typed = true;
      widen(WIDE.includes(from.kind));
    }
    enter();
    say("Kaydedilmedi");
  }

  // --- formatted papers: drawn and edited by the scripts of the 2D desktop ---------------------------------------
  /** Resolves when the paper is there; some of the scripts ask the server first. */
  async function draw(paper) {
    const box = view;
    world.windows.borrow();
    window.renderPaperDocument(box, paper);
    if (!box.childNodes.length) await new Promise((resolve) => {
      const watch = new MutationObserver(() => { watch.disconnect(); resolve(); });
      watch.observe(box, { childList: true });
    });
  }
  // The parts of a paper that are stored by themselves: the new row of a table, a new entry, a note.
  const partsOf = () => [...formal.querySelectorAll("[data-part]")];
  const fieldsOf = (part) => [...(partsOf()[part] || formal).querySelectorAll(FIELDS)];
  /** What tells a field from the others: the row or note it belongs to (data-entry) and its name there. */
  function nameOf(field) {
    const { id, dataset: d, localName, title, className } = field;
    const name = id || d.colKey || d.newColKey || d.key || field.getAttribute("aria-label") || title || (localName === "button" ? field.textContent : className);
    return `${field.closest("[data-entry]")?.dataset.entry} ${localName} ${name}`;
  }
  const namesakes = (name) => fieldsOf(-1).filter(field => nameOf(field) === name);
  /** The field of the paper in which one is, or null. A button may be gone afterwards: then the one at its place counts, seen from
   *  the end of its part or of the paper, for new rows come above. */
  function fieldNow() {
    const at = document.activeElement;
    const part = partsOf().findIndex(p => p.contains(at));
    const fields = fieldsOf(part);
    if (!fields.includes(at)) return null;
    const name = nameOf(at);
    return {
      at, name, which: namesakes(name).indexOf(at), part, fromEnd: at.matches("button") ? fields.length - fields.indexOf(at) : Infinity,
      caret: [at.selectionStart, at.selectionEnd], top: at.scrollTop,
    };
  }
  const written = (field) => (field.isContentEditable ? field.innerHTML : field.value);
  const allWritten = () => [body, ...formal.querySelectorAll("textarea, input, select, [contenteditable='true']")].map(field => [field, written(field)]);
  /** Whether somebody has gone on writing since then. */
  const goneOn = (then) => then.some(([field, was]) => field.isConnected && written(field) !== was);
  /** Back to this field in the paper drawn anew; from a button, or when it was stored, to the beginning of the row or entry. */
  function backTo(was, stored) {
    if (!was) return;
    const same = namesakes(was.name);
    const field = same[was.which] || same.at(-1) || fieldsOf(was.part).at(-was.fromEnd);
    const row = stored || field?.matches("button") ? field?.closest("tr, [data-part]") : null;
    (row?.querySelector("input") || field)?.focus({ preventScroll: true });
    if (row || !field || was.caret[0] == null) return;               // a date or a number has no caret that one can set
    field.setSelectionRange(...was.caret);
    field.scrollTop = was.top;
  }
  /** One of these scripts has made or changed something and wants to show node `id`. */
  async function hear(id) {
    if (id === entry?.id) {
      known = null;
      return open(entry, true);
    }
    const next = await store.find(id);
    if (next.type === "evrak") await open(next);
    if (next.type === "masa") say(`${deskName(next.name)} üzerine bırakıldı.`);
    return onSaved?.(next);
  }
  const listen = () => { deaf ||= world.windows.onLoad(hear); };

  /** again: the document on the sheet has changed on the server; one stays where one is in it. Resolves true if it is there. */
  async function open(next, again = false) {
    const mine = ++asked;
    const then = again ? allWritten() : [];
    const from = document.activeElement;
    listen();
    if (!again) say("Açılıyor…");
    try {
      const answer = await store.read(next);
      if (mine !== asked) return false;
      if (goneOn(then)) {                                // the page stays: a new one would take these letters away
        typed = true;
        say("Kaydedilmedi");
        return false;
      }
      const { text, paper, chapters } = answer;
      const stored = again && typed;
      if (again) typed = false;
      // Where one is now: one may have gone into another field while the answer was on its way.
      const place = again && { field: fieldNow(), top: formal.scrollTop, line: body.scrollTop, caret: body.selectionEnd, said: note.textContent };
      put(next, next.name, paper ? "" : text, chapters ? pageOf(chapters) : paper && el("div"), markOf(answer));
      if (!again) widen(WIDE.includes(next.kind));
      if (paper) {
        await draw(paper);
        if (mine !== asked) return false;
      }
      if (place) {
        body.setSelectionRange(place.caret, place.caret);
        body.scrollTop = place.line;
        formal.scrollTop = place.top;
        backTo(place.field, stored && place.field?.at === from);
      }
      if (view) save.hidden = !view.querySelector("[data-save]");
      if (stored || place?.said === "Kaydedildi") say("Kaydedildi");
      if (chapters || store.closed(next.parentId)) say("Ziyaret sırasında yalnızca okunabilir.");
      hands("read");
      return true;
    } catch (error) {
      if (mine === asked) say(error.message, true);
      return false;
    }
  }

  // --- others work here too --------------------------------------------------------------------------------------
  /** What others have done to the document since it came onto the sheet: "changed", "gone" or "". Takes over a new name. */
  async function news() {
    const at = entry;
    const now = { ...at };
    let answer;
    try {
      answer = await store.read(now);
    } catch (error) {
      return at === entry && error.gone ? "gone" : "";
    }
    if (at !== entry) return "";
    at.parentId = now.parentId;                          // it may have been carried to another desk
    if (now.name !== at.name) {
      if (name.value === clean.name) name.value = now.name;
      at.name = clean.name = now.name;
    }
    const mark = markOf(answer);
    known ??= mark;
    return known === mark ? "" : "changed";
  }
  /** What the server has now is mine, perhaps without the letters that I typed while it was on its way. */
  function isStored() {
    known = null;
    news();
    say(dirty() ? "Kaydedilmedi" : "Kaydedildi");
  }
  /** Somebody has deleted the document or put it elsewhere. A plain text can be stored anew. */
  function lose() {
    entry.id = null;
    save.hidden = !!view;
    offer();
    say(NO_DOCUMENT, true);
  }
  /** Something was stored in this city. What lies here is shown as it is now, unless I am writing. */
  async function follow() {
    if (!deaf || !entry?.id || entry.gone || save.disabled) return;
    const mine = asked;
    const what = await news();
    if (mine !== asked) return;
    if (what === "gone") lose();
    else if (what && !dirty() && await open(entry, true)) say("Bu belge az önce değişti.");
  }
  /** While I was writing somebody has stored their version. It comes onto the sheet, mine goes aside. */
  async function giveWay() {
    await open(entry);
    if (document.activeElement === document.body) enter();
    const mine = waiting();
    if (mine?.entry !== entry) { say("Bu belge az önce değişti."); return; }
    mine.known = known;                                  // whoever brings it back has seen the other one
    remind("Bu belge siz yazarken değişti. Yazdıklarınız bir kenarda duruyor.", true);
  }
  const offs = [world.bus.on("layout", follow), world.bus.on("document", ({ id }) => { if (id === entry?.id) follow(); })];

  // --- storing ---------------------------------------------------------------------------------------------------
  /** The server would write over a document of the same name, so a new one needs a name of its own. */
  async function nameToKeep() {
    const wanted = name.value.trim();
    if (entry.id) return wanted || entry.name;
    const there = await store.list(entry.parentId).catch((error) => {
      if (!error.gone || entry.parentId === table) throw error;
      entry.parentId = table;                            // somebody has taken away the desk where it was written: it goes to this one
      return store.list(table);
    });
    const taken = there.filter(e => e.type === "evrak").map(e => e.name);
    if (!wanted) return freeName(untitled, taken);
    const plain = (s) => s.replace(/\s+/g, "-");       // as names are written in another city
    if (taken.some(t => plain(t) === plain(wanted))) throw new Error("Bu adda bir belge var. Başka bir ad verin.");
    return wanted;
  }
  /** The paper's own button for what one is writing: for the whole page, or for the new row or entry with the cursor in it. */
  const ownButton = () => view.querySelector("[data-save]") || (typed && document.activeElement.closest("[data-part]")?.querySelector("[data-store]"));
  async function keep() {
    if (!entry || save.disabled) return;
    const own = view && ownButton();
    if (view && !own) {                                  // a changed row is stored as soon as one leaves the cell
      const cell = document.activeElement;
      cell.blur();
      cell.focus({ preventScroll: true });
      return;
    }
    const text = body.value;
    save.disabled = true;
    if (!own) say("Kaydediliyor…");
    try {
      const what = entry.id && !TABLES.includes(entry.kind) ? await news() : "";
      if (what === "gone") lose();
      if (what === "changed") {
        await giveWay();
        return;
      }
      if (view && what) return;
      if (own) {
        own.click();
        return;
      }
      const stored = await store.write(entry, await nameToKeep(), text);
      Object.assign(entry, stored);
      clean = { name: entry.name, text };
      name.value = entry.name;
      isStored();
      offer();
      await onSaved?.(entry);
    } catch (error) {
      say(error.message, true);
    } finally {
      save.disabled = false;
    }
  }

  save.onclick = keep;
  wide.onclick = () => root.closest(".w3-panel").classList.toggle("w3-wide");
  root.onkeydown = (e) => {
    if (!(e.ctrlKey || e.metaKey) || keyOf(e) !== "KeyS") return;
    e.preventDefault();
    keep();
  };
  root.oninput = () => {
    hands("type");
    clearTimeout(idle);
    idle = setTimeout(() => hands("read"), 1400);
    if (view) typed = true;
    lend.disabled = dirty();                             // the library gets what is stored
    say(dirty() ? "Kaydedilmedi" : "");
  };
  formal.addEventListener("focusin", () => { last = fieldNow(); });
  formal.addEventListener("paper:sent", () => { sent = allWritten(); });
  formal.addEventListener("paper:saved", () => {
    const cell = formal.querySelector("[data-input]");   // a work sheet is drawn anew, with what one has typed since then into its next cell
    typed = lend.disabled = goneOn(sent) || (!!cell && cell.value !== cell.defaultValue);
    isStored();
    if (last && !last.at.isConnected && document.activeElement === document.body) backTo(last, true);    // its script has drawn the paper anew
  });

  return {
    el: root, open, offer, listen,
    get entry() { return entry; },
    get dirty() { return dirty(); },
    /** An empty sheet for a new document of this desk or file. */
    blank(parentId) {
      asked += 1;
      table = parentId;
      listen();
      put({ parentId }, "", "");
      widen(false);
    },
    /** The panel around the sheet closes. Plain text stays for the next time, the page of a formatted paper goes. */
    rest() {
      clearTimeout(idle);
      asked += 1;
      deaf?.();
      deaf = null;
      if (view) put(null, "", "");
      hands(null);
    },
    /** The city is built anew: what is not stored waits for the next sheet. */
    dispose() {
      this.rest();
      offs.forEach(off => off());
      notices.delete(remind);
      globalThis.removeEventListener?.("beforeunload", onUnload);
      if (dirty()) put(null, "", "");
    },
  };
}

/** Button for one entry of a list. */
export function entryButton(entry, { className, onclick, current }) {
  const { icon, text } = describeEntry(entry);
  return el("button", { type: "button", class: className, title: entry.name, "aria-current": current && "true", onclick }, glyph(icon), el("span", {}, docName(entry.name)), text && el("small", {}, text));
}
