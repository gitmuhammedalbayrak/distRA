// Cabinets, documents and task boards of the rooms: a panel beside the picture to leaf through folders and files and
// to read and write what is in them.
import { createSheet, createStore, entryButton, inOrder, wholeCommands } from "./documents3d.js";
import { el, pretty } from "./hud.js";
import { docName, glyph, onEscape } from "./glyphs.js";
import { createChooser } from "./newdoc3d.js";
import { arrowKeys, createMore } from "./windows3d.js";

/** What may lie in a cabinet, a folder, a file or on a desk: [[type, name], ...]. */
const INSIDE = { dolap: [["klasor", "Klasör"], ["dosya", "Dosya"]], klasor: [["dosya", "Dosya"]], dosya: [["evrak", "Belge"]], masa: [["evrak", "Belge"]] };
const EMPTY = { dolap: "Bu dolap boş.", klasor: "Bu klasörde henüz dosya yok.", dosya: "Bu dosyada henüz belge yok." };

/** Name and date of a card of the task board as plain words: "Ayşe · 24 Ara". */
export const plainMeta = (text) => text.replace(/\p{Extended_Pictographic}\s*/gu, "")
  .replace(/\d{4}-\d\d-\d\d/g, d => new Date(`${d}T12:00`).toLocaleDateString("tr-TR", { day: "numeric", month: "short" }));

export function createArchive(world) {
  const { hud } = world;
  const store = createStore(world);
  const list = el("div", { class: "w3-shelf" });
  arrowKeys(list);
  const back = el("button", { type: "button", class: "w3-btn", title: "Geri", "aria-label": "Geri", onclick: () => (trail.length > 1 ? goTo(trail.length - 2) : world.desk.open(desk)) }, glyph("back"));
  const path = el("nav", { class: "w3-trail", "aria-label": "Konum" });
  const adds = el("div", { class: "w3-row" });
  const { rename, remove } = wholeCommands(world, store, () => trail[trail.length - 1], {
    renamed: (entry) => {
      if (trail.length === 1) panel.heading.textContent = pretty(entry.name);
      showTrail();
      world.reload?.("evrak");
    },
    removed: leave,
  });
  const more = createMore([rename, remove]);
  const row = el("div", { class: "w3-trail-row" }, back, path, adds, more.el);
  const sheet = createSheet(world, store, {
    onSaved: (entry) => {
      if (entry.type === "evrak") {
        if (trail[trail.length - 1].type === "evrak") trail.pop();
        trail.push(entry);
        arrange("sheet");
      }
      if (!world.remote) world.reload?.("evrak");
    },
    onGone: leave,
  });
  const chooser = createChooser({ plain: () => write(), done: () => goTo(trail.length - 1) });
  const panel = hud.panel({ id: "twin3d-archive-modal", title: "Arşiv", width: 520, onClose: () => { sheet.rest(); trail.length = 0; } });
  panel.body.append(row, list, chooser.el, sheet.el);
  onEscape(panel, e => e.target.blur());

  const trail = [];              // entries from the cabinet down to what is on show
  let desk = null;               // the desk on which the first of them lies, if one came from there
  let asked = 0;
  let shown = "";                // the list as it is on show

  function showTrail() {
    path.hidden = trail.length < 2;                    // the title says enough then
    back.hidden = path.hidden && !desk;
    // The cabinet itself belongs to the furniture.
    more.el.hidden = world.remote || list.hidden || trail[trail.length - 1].type === "dolap";
    row.hidden = back.hidden && more.el.hidden && !adds.children.length;
    path.replaceChildren(...trail.map((e, i) => (i === trail.length - 1
      ? el("span", { "aria-current": "page" }, docName(e.name) || "Yeni belge")
      : el("button", { type: "button", onclick: () => goTo(i) }, docName(e.name)))));
  }
  const goTo = (index) => show(trail.splice(index).shift());
  /** What was on show is gone: back to where it was. */
  async function leave() {
    trail.pop();
    world.reload?.("evrak");
    if (!trail.length) return desk ? world.desk.open(desk) : panel.close();
    await goTo(trail.length - 1);
    return (list.querySelector("button") || back).focus();
  }

  /** What the panel shows below the trail: the "list" of a folder, a "sheet" of paper or the "kinds" of new documents. */
  function arrange(what) {
    panel.el.classList.toggle("w3-tall", what !== "list");
    list.hidden = what !== "list";
    sheet.el.hidden = what !== "sheet";
    chooser.el.hidden = what !== "kinds";
    showAdds(what === "list" && !world.remote);
    showTrail();
  }

  /** Buttons for what may be put into the folder on show; in another city only documents, and only where I may write. */
  function showAdds(on) {
    const { id, type } = trail[trail.length - 1];
    const kinds = (on && INSIDE[type] || []).filter(([kind]) => !world.remote || (kind === "evrak" && !store.closed(id)));
    adds.replaceChildren(...kinds.map(([kind, name]) => el("button", {
      type: "button", class: "w3-btn", title: `Yeni ${name.toLocaleLowerCase("tr")}`, onclick: () => (kind === "evrak" ? add() : askName(kind, name)),
    }, glyph("plus"), name)));
  }
  function askName(kind, name) {
    const field = el("input", { type: "text", placeholder: `${name} adı`, "aria-label": `${name} adı`, maxlength: 80, required: true, autocomplete: "off" });
    const problem = el("p", { class: "w3-problem", role: "alert", hidden: true });
    const here = trail[trail.length - 1];
    const ok = el("button", { type: "submit", class: "w3-btn w3-primary" }, "Ekle");
    const form = el("form", {
      class: "w3-ask", onsubmit: async (e) => {
        e.preventDefault();
        ok.disabled = true;
        try {
          await store.create(here.id, kind, field.value.trim());
          if (trail[trail.length - 1] === here) goTo(trail.length - 1);
        } catch (error) {
          problem.textContent = error.message;
          problem.hidden = false;
          ok.disabled = false;
        }
      },
    }, field, ok);
    list.querySelectorAll("form, [role=alert]").forEach(n => n.remove());
    list.prepend(form, problem);
    field.focus();
  }

  /** Shows a folder or a document as the last part of the trail. */
  async function show(entry) {
    asked += 1;
    trail.push(entry);
    const doc = entry.type === "evrak";
    arrange(doc ? "sheet" : "list");
    if (doc) return sheet.open(entry);
    sheet.rest();
    shown = "";
    const wait = setTimeout(() => { if (!shown && trail[trail.length - 1] === entry) list.replaceChildren(el("p", { class: "w3-muted" }, "Açılıyor…")); }, 300);   // most answers are there sooner
    await fill();
    return clearTimeout(wait);
  }
  /** Lists what is in the folder on show. If nothing has changed, a button that has the focus keeps it. */
  async function fill() {
    const entry = trail[trail.length - 1];
    if (entry.gone) return;
    const mine = ++asked;
    try {
      const inside = inOrder(await store.list(entry.id));
      const now = JSON.stringify([entry.id, inside]);
      if (mine !== asked || now === shown) return;
      shown = now;
      if (world.remote) {
        showAdds(true);                                  // now it is known what I may do here
        showTrail();
      }
      const open = (e) => { if (trail[trail.length - 1] === entry) show(e); };       // once, also with a double click
      const at = list.contains(document.activeElement) ? document.activeElement.title : null;
      list.replaceChildren(...(inside.length ? inside.map(e => entryButton(e, { className: "w3-item", onclick: () => open(e) }))
        : [el("p", { class: "w3-muted" }, EMPTY[entry.type] || "Burası boş.")]));
      if (at) [...list.children].find(b => b.title === at)?.focus();
    } catch (error) {
      if (mine !== asked) return;
      shown = error.message;
      list.replaceChildren(el("p", { class: "w3-problem", role: "alert" }, error.message));
    }
  }

  /** A new document in the file on show. In another city there is only plain text. */
  function add() {
    if (world.remote) { write(); return; }
    const { id, type } = trail[trail.length - 1];
    sheet.blank(id);                                   // it hears what the forms have made
    arrange("kinds");
    chooser.show(id, type);
  }
  function write() {
    const { id } = trail[trail.length - 1];
    trail.push({ name: "", type: "evrak" });
    sheet.blank(id);
    arrange("sheet");
    sheet.el.querySelector("input").focus();
  }

  /** way: the folders above the entry, from the cabinet or the desk down. */
  function start(title, entry, from = null, way = []) {
    trail.splice(0, trail.length, ...way);
    desk = from;
    list.replaceChildren();
    panel.heading.textContent = title;
    panel.open();
    return show(entry);
  }

  // --- task boards: the window of the 2D desktop ---------------------------------------------------------------
  let board = null;
  async function openBoard({ id }) {
    board = await window.openGorevPanosu(id, {
      onDraw: el => el.querySelectorAll(".gp-meta").forEach((m) => { m.textContent = plainMeta(m.textContent); }),
      onChange: () => world.reload?.("pano"),
    });
  }

  const offs = [
    world.interact.on("dolap", {
      label: target => (world.library.shelfIn(target) ? "Kitaplara bak" : "Dolabı aç"),
      run(target) {
        const library = world.library.shelfIn(target);
        if (library) return world.library.show(library);
        return start(pretty(target.label || "Dolap"), { id: target.id, name: target.label || "Dolap", type: "dolap" });
      },
    }),
    // Somebody else works here too, or on the task board.
    world.bus.on("layout", () => {
      if (panel.isOpen && !list.hidden && !list.querySelector("form")) fill();
      if (board?.isConnected) board.refresh();
    }),
    world.interact.on("evrak", { label: ({ label }) => `Oku: ${docName(label)}`, run: target => api.read(target) }),
    world.interact.on("gorev_panosu", { goes: true, label: () => (world.remote ? null : "Görev panosuna bak"), run: openBoard }),
  ];

  const api = {
    get isOpen() { return panel.isOpen; },
    /** Leafs through a folder or file that lies on a desk {id, label, roomId}. */
    browse: (entry, from) => start(pretty(entry.name), entry, from),
    /** Opens a document with the way to it, [cabinet, folder, file]. */
    follow: (way, doc, from) => start(pretty(way[0].name), doc, from, way),
    /** Opens a document that lies in a room; own: it lies in my own city, wherever I am. */
    read({ id, label, own }) {
      const item = world.items.byId.get(id);
      return start("Belge", { id, name: label || item?.name || "Belge", type: "evrak", parentId: item?.supportId || null, kind: null, own });
    },
    close: () => panel.close(),
    dispose() {
      offs.forEach(off => off());
      board?.remove();
      panel.close();
      sheet.dispose();
      panel.el.remove();
    },
  };
  return api;
}
