// The library of the city: its shelves open as a window full of books, a book opens as a calm page to read, and a
// document of my own can be put on the shelf. Whoever reads sits down with the book, and everybody in the room sees it.
import { docName, finePointer, fold, glyph, onEscape } from "./glyphs.js";
import { el, pretty } from "./hud.js";
import { personName } from "./names.js";
import { chaptersOf, isReadable, layOut } from "./reading.js";
import { arrowKeys } from "./windows3d.js";

const AGAIN = 12000;            // ms: the others hear again that I still read
const NEAR = 14;                // metres: so far one goes for a chair
const COVERS = ["#2f4a3c", "#1f3a5c", "#6a2a33", "#5c4029", "#1f4e57", "#4b2f50", "#54532b", "#3a4353"];

// ---------------------------------------------------------------------------------------------- pure helpers

/** Whether books are lent there. Older hosts do not say what a building is for. */
export const isLibrary = ({ style, data }) => (data?.venue === undefined ? style === "kutuphane" : data.venue === "library");

/** Books with all words of the query in title, author or subject; those whose title begins with it come first. */
export function findBooks(books, query = "") {
  const text = fold(query).trim();
  const words = text.split(/\s+/);
  const later = (b) => (text && !fold(b.title).startsWith(text) ? 1 : 0);
  return books.filter(b => words.every(w => fold(`${b.title} ${b.author} ${b.subject}`).includes(w)))
    .sort((a, b) => later(a) - later(b) || a.title.localeCompare(b.title, "tr", { numeric: true }));
}

/** Colours of the covers, by book. The title chooses the colour; books that stand together never have the same one. */
export function coversOf(books) {
  const covers = new Map();
  let last = [];
  for (const { id, title } of findBooks(books)) {
    let n = [...title].reduce((sum, c) => (sum * 31 + c.codePointAt(0)) % 9973, 7) % COVERS.length;
    while (last.includes(n)) n = (n + 1) % COVERS.length;
    last = [n, ...last.slice(0, 2)];
    covers.set(id, COVERS[n]);
  }
  return covers;
}

/** The chair for somebody at `at` who wants to read in this room: a near one, and an armchair rather than a place at a table. */
export function chairFor(seats, roomId, at, taken) {
  const far = (s) => Math.hypot(s.x - at.x, s.z - at.z);
  const price = (s) => far(s) + (s.desk ? 3 : 0);
  return seats.filter(s => s.roomId === roomId && s.kind !== "bed" && far(s) < NEAR && !taken(s.id)).sort((a, b) => price(a) - price(b))[0] || null;
}

// Where I stopped in each book, and the book in my hands while the city is built anew.
const marks = new Map();        // book id -> {at, top}
let inHand = null;

export function createLibrary(world) {
  const { hud, bus, plan } = world;
  let libraries = plan.buildings.filter(isLibrary);
  const ask = (path, more) => world.api(`/api/gui/library/${path}?${new URLSearchParams({ actor: world.localActor, ...(world.remote && { remote: "1" }), ...more })}`);
  const booksOf = async (building) => (await ask("books", { building_id: building.id })).books;

  // --- the shelf -----------------------------------------------------------------------------------------------
  const search = el("input", { type: "text", placeholder: "Kitap, yazar veya konu ara", "aria-label": "Kitap ara", autocomplete: "off", spellcheck: "false" });
  const shelf = el("div", { class: "w3-books" });
  const list = el("div", { class: "w3-page" }, search, shelf);
  arrowKeys(shelf);

  // --- the book ------------------------------------------------------------------------------------------------
  const button = (title, picture, onclick) => el("button", { type: "button", class: "w3-btn", title, "aria-label": title, onclick }, glyph(picture));
  const title = el("strong");
  const author = el("span", { class: "w3-muted" });
  const away = el("button", { type: "button", class: "w3-btn", hidden: world.remote });
  const page = el("article", { class: "w3-read", tabindex: "0", lang: "tr" });
  const chapter = el("select", { "aria-label": "Bölüm" });
  const before = el("button", { type: "button", class: "w3-btn", onclick: () => turn(at - 1) }, glyph("back"), "Önceki");
  const next = el("button", { type: "button", class: "w3-btn w3-next", onclick: () => turn(at + 1) }, "Sonraki", glyph("back"));
  const foot = el("div", { class: "w3-read-foot" }, before, chapter, next);
  const book = el("div", { class: "w3-page", hidden: true },
    el("div", { class: "w3-read-head" }, button("Kitaplara dön", "back", () => toShelf()), el("div", {}, title, author), away,
      button("Geniş göster", "resize", () => panel.el.classList.toggle("w3-wide"))),
    page, foot);

  const panel = hud.panel({ id: "twin3d-library-modal", title: "Kütüphane", width: 520, onClose: () => { asked += 1; settled = false; read(false); } });
  panel.el.classList.add("w3-tall");
  panel.body.append(list, book);
  onEscape(panel);

  let here = null;                // library whose books are on show
  let books = [];
  let open = null;                // book in my hands
  let settled = false;            // its text is on the page
  let chapters = [];
  let at = 0;                     // chapter on the page
  let asked = 0;

  function say(box, text, again) {
    box.classList.add("w3-none");
    box.replaceChildren(el("p", { class: again ? "w3-problem" : "w3-muted", role: again ? "alert" : "status" }, text),
      ...(again ? [el("button", { type: "button", class: "w3-btn", onclick: again }, "Yeniden dene")] : []));
  }
  /** Says that one has to wait, but only if it takes longer than most answers. Returns what ends it. */
  function wait(box) {
    const clock = setTimeout(() => say(box, "Getiriliyor…"), 350);
    return () => clearTimeout(clock);
  }

  function showBooks() {
    const found = findBooks(books, search.value);
    if (!found.length) {
      say(shelf, books.length ? "Aradığınız kitap bu rafta yok." : `Raflar henüz boş.${world.remote ? "" : " Masanızda bir belge açıp “Kütüphaneye koy” düğmesiyle ilk kitabı koyabilirsiniz."}`);
      return;
    }
    const covers = coversOf(books);
    shelf.classList.remove("w3-none");
    shelf.replaceChildren(...found.map(b => el("button", { type: "button", class: "w3-book", style: { backgroundColor: covers.get(b.id) }, title: b.title, onclick: () => take(b) },
      el("strong", {}, b.title), b.subject && el("small", {}, b.subject), el("span", {}, b.author))));
  }
  async function fetchBooks() {
    const mine = ++asked;
    const done = wait(shelf);
    try {
      const found = await booksOf(here);
      if (mine !== asked) return;
      books = found;
      showBooks();
    } catch (error) {
      if (mine === asked) say(shelf, error.message, fetchBooks);
    } finally {
      done();
    }
  }
  /** Opens the window of a library. */
  function show(building) {
    if (here !== building) {
      here = building;
      books = [];
      shelf.replaceChildren();
      panel.heading.textContent = pretty(building.name);
    }
    search.value = "";
    list.hidden = false;
    book.hidden = true;
    panel.open();
    if (finePointer()) search.focus();
    return fetchBooks();
  }
  function toShelf() {
    settled = false;
    read(false);
    list.hidden = false;
    book.hidden = true;
    if (books.length) showBooks(); else fetchBooks();
    const [last] = [...shelf.children].filter(b => b.title === open.title);
    (last || search).focus();
  }

  /** Takes a book from the shelf, sits down with it and opens it. */
  async function take(b) {
    const mine = ++asked;
    open = b;
    settled = false;
    title.textContent = b.title;
    author.textContent = [b.author, b.subject].filter(Boolean).join(" · ");
    away.replaceChildren("Raftan kaldır");
    list.hidden = foot.hidden = true;
    book.hidden = false;
    page.replaceChildren();
    page.classList.remove("w3-none");
    page.focus({ preventScroll: true });
    sitDown();
    read(true);
    const done = wait(page);
    try {
      const answer = await ask("book", { evrak_id: b.id });
      if (mine !== asked) return;
      chapters = chaptersOf(answer, b.title);
      chapter.replaceChildren(...chapters.map((c, i) => el("option", { value: i }, `${i + 1}. ${c.title || "Bölüm"}`)));
      const mark = marks.get(b.id);
      turn(Math.min(mark?.at ?? 0, chapters.length - 1), mark?.top);
    } catch (error) {
      if (mine === asked) say(page, error.message, () => take(b));
    } finally {
      done();
    }
  }
  function turn(to, top = 0) {
    if (!chapters[to]) return;
    at = to;
    const { title: name, blocks } = chapters[at];
    page.classList.remove("w3-none");
    page.replaceChildren(...(name ? [el("h3", {}, name)] : []), ...(blocks.length ? layOut(blocks) : [el("p", { class: "w3-read-empty" }, "Bu sayfa boş.")]));
    page.scrollTop = top;
    marks.set(open.id, { at, top });
    settled = true;
    foot.hidden = chapters.length < 2;
    chapter.value = String(at);
    before.disabled = at === 0;
    next.disabled = at === chapters.length - 1;
    if (document.activeElement?.disabled || document.activeElement === document.body) page.focus({ preventScroll: true });
  }
  page.onscroll = () => { if (settled) marks.set(open.id, { at, top: page.scrollTop }); };
  chapter.onchange = () => turn(+chapter.value);
  // While one reads, the keys turn and move the page; nobody gets up or walks away because of them.
  book.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); toShelf(); return; }
    const move = e.target === chapter ? 0 : { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (move) { e.preventDefault(); turn(at + move); }
    if (/^(Arrow|Page| $|Home|End)/.test(e.key)) e.stopPropagation();
  });
  search.oninput = showBooks;
  search.onkeydown = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); shelf.querySelector("button")?.focus(); }
    if (e.key === "Enter") shelf.querySelector("button")?.click();
  };

  // --- the reader ----------------------------------------------------------------------------------------------
  let reading = null;
  /** My body holds the book and looks at it, here and on the screens of the others. */
  function read(on) {
    if (on === !!reading) return;
    clearInterval(reading);
    world.player.entry?.human?.work(on ? "read" : null);
    reading = on ? setInterval(() => world.sync.act("read"), AGAIN) : null;
    if (on) world.sync.act("read");
  }
  function sitDown() {
    const { player, items, sync } = world;
    if (player.seat || plan.rooms[player.roomId]?.buildingId !== here.id) return;
    const chair = chairFor([...items.seats.values()], player.roomId, player.position, id => sync.seats.has(id) && sync.seats.get(id) !== sync.you);
    if (chair) player.sit(chair.id);
  }

  // --- my own documents ----------------------------------------------------------------------------------------
  let shelved = null;             // promise of all books of my city, until something changes
  let offered = null;             // {entry, button} of the document that lies on a sheet
  /** All books that one can read in this city. */
  const all = async () => (await Promise.all(libraries.map(booksOf))).flat();

  /**
   * The button that puts a document of mine on the shelf of the library or takes it back. It stays away where that is
   * not possible. entry: {id, name, kind, title, author}.
   */
  async function offer(entry, put) {
    const possible = !world.remote && libraries.length && entry?.id && isReadable(entry.kind);
    if (!possible || offered?.entry !== entry) put.hidden = true;        // it stays while the shelf is looked at anew
    const mine = offered = { entry, button: put };
    if (!possible) return;
    const { id } = entry;
    shelved ||= all().catch(() => []);
    const copy = (await shelved).find(b => b.source_evrak_id === id || b.id === id);
    if (mine !== offered) return;
    put.hidden = false;
    put.replaceChildren(glyph("book"), copy ? "Kütüphaneden kaldır" : "Kütüphaneye koy");
    put.onclick = () => (copy ? takeBack(copy, put) : giveAway(entry));
  }
  /** books: all books there are now, if that is known already. */
  function changed(books) {
    shelved = books ? Promise.resolve(books) : null;
    if (offered) offer(offered.entry, offered.button);
    if (panel.isOpen && !list.hidden) fetchBooks();
  }

  function giveAway(entry) {
    window.evrakAsk("Kütüphaneye koy", [
      { name: "title", label: "Başlık", value: entry.title || docName(entry.name) },
      { name: "author", label: "Yazar", value: entry.author || personName(world.me) },
      { name: "subject", label: "Konu", optional: true, hint: "İsteğe bağlı" },
      ...(libraries.length > 1 ? [{ name: "building_id", label: "Kütüphane", options: libraries.map(b => [b.id, pretty(b.name)]) }] : []),
      { hint: "Rafa bir kopyası konur. Belgede sonradan yaptıklarınız orada görünmez." },
    ], "Rafa koy", async (values) => {
      const { book: made } = await world.api("/api/gui/venues/library/publish", { building_id: libraries[0].id, source_evrak_id: entry.id, ...values });
      world.toast(`“${made.title}” artık kütüphanede.`, "ok");
      const known = await shelved;
      changed(known && [...known, made]);
    });
  }
  async function takeBack(copy, by) {
    by.disabled = true;
    try {
      await world.api("/api/gui/venues/library/unpublish", { building_id: copy.building_id, published_evrak_id: copy.id });
      world.toast(`“${copy.title}” kütüphaneden kaldırıldı.`, "ok");
      if (open === copy && !book.hidden) {
        books = books.filter(b => b !== copy);
        if (!findBooks(books, search.value).length) search.value = "";
        toShelf();
      }
      const known = await shelved;
      changed(known?.filter(b => b.id !== copy.id));
    } catch (error) {
      world.toast(error.message, "error");
    } finally {
      by.disabled = false;
    }
  }
  // The copy on the shelf may be the last one there is.
  away.onclick = () => {
    if (away.textContent === "Raftan kaldır") away.replaceChildren("Emin misiniz?");
    else takeBack(open, away);
  };
  away.onblur = () => away.replaceChildren("Raftan kaldır");

  /** The library in whose rooms this shelf stands, or null. */
  function shelfIn({ id, kind, label, roomId }) {
    const building = libraries.find(b => b.id === plan.rooms[roomId]?.buildingId);
    return building && (kind === "dolap" ? label === "yayin-raflari" : /^raf/.test(world.items.byId.get(id)?.modelId)) ? building : null;
  }

  const offs = [
    world.interact.on("decor", { label: target => (shelfIn(target) ? "Kitaplara bak" : null), run: target => show(shelfIn(target)) }),
    bus.on("room", ({ roomId }) => { if (panel.isOpen && plan.rooms[roomId]?.buildingId !== here.id) panel.close(); }),
    bus.on("player:seat", ({ seat }) => { if (seat && reading) world.sync.act("read"); }),     // on the way to the chair the book was closed
    bus.on("layout", () => changed()),
    bus.on("plan", () => {
      libraries = plan.buildings.filter(isLibrary);
      if (panel.isOpen && !libraries.some(l => l.id === here.id)) panel.close();
    }),
  ];

  const library = {
    shelfIn, show, offer, all,
    get isOpen() { return panel.isOpen; },
    /** Opens a book of the library in which I am. */
    read(b) {
      show(libraries.find(l => l.id === b.building_id));
      return take(b);
    },
    update() {
      if (!inHand) return;
      const b = inHand;
      inHand = null;
      if (plan.rooms[world.player.roomId]?.buildingId === b.building_id && libraries.some(l => l.id === b.building_id)) library.read(b);
    },
    dispose() {
      offs.forEach(off => off());
      if (panel.isOpen && !book.hidden) inHand = open;
      panel.close();
      panel.el.remove();
    },
  };
  return library;
}
