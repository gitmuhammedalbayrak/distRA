// Working at a desk: one sits down, and a panel beside the picture shows the documents of the desk, the sheet in
// work and the desk computer's terminal.
import { createSheet, createStore, deskName, entryButton, inOrder } from "./documents3d.js";
import { el } from "./hud.js";
import { glyph, onEscape } from "./glyphs.js";
import { createChooser } from "./newdoc3d.js";
import { arrowKeys } from "./windows3d.js";

/** Terminal of the desk computer; full on this computer's palace desks, restricted elsewhere. */
function createTerminal(world) {
  const out = el("pre", { id: "desk-term-out", tabindex: 0, "aria-label": "Terminal çıktısı", "aria-live": "polite" });
  const input = el("input", { id: "desk-term-input", type: "text", placeholder: "Komut yazın (help)", "aria-label": "Komut", autocomplete: "off", autocapitalize: "off", spellcheck: "false" });
  const run = el("button", { id: "desk-term-run", type: "submit", class: "w3-btn", title: "Çalıştır (Enter)" }, "Çalıştır");
  const badge = el("span", { id: "desk-term-badge" }, "Bağlanıyor");
  const past = [];
  let back = 0;                 // how far one has gone back in the earlier commands
  let node = null;

  async function send(cmd) {
    const at = node;
    try {
      const res = await world.api("/api/gui/terminal", { node_id: at, cmd });
      if (at !== node) return;
      const full = res.mode === "full";
      badge.textContent = full ? "Yönetim Merkezi: Tam Linux Terminali" : "Kısıtlı Masa Terminali";
      badge.classList.toggle("w3-on", full);
      out.textContent = cmd === "help" ? res.output || "" : `${out.textContent}\n$ ${cmd}\n${res.output || ""}\n`;
    } catch (error) {
      if (at === node) out.textContent += `\n[Hata] ${error.message}\n`;
    }
    out.scrollTop = out.scrollHeight;
  }
  input.onkeydown = (e) => {
    const step = { ArrowUp: 1, ArrowDown: -1 }[e.key];
    if (!step || !past.length) return;
    e.preventDefault();
    back = Math.min(past.length, Math.max(0, back + step));
    input.value = back ? past[past.length - back] : "";
  };
  return {
    el: el("section", { class: "w3-terminal", "aria-label": "Masa bilgisayarı" }, el("header", {}, glyph("terminal"), badge), out,
      el("form", {
        class: "w3-term-line", onsubmit: (e) => {
          e.preventDefault();
          const cmd = input.value.trim();
          if (!cmd) return;
          past.push(cmd);
          back = 0;
          input.value = "";
          send(cmd);
        },
      }, el("span", { "aria-hidden": "true" }, "$"), input, run)),
    open(id) {
      if (id === node) return;
      node = id;
      out.textContent = "Masa bilgisayarı açılıyor…";
      send("help");
    },
  };
}

export function createDesk(world) {
  const { hud, bus } = world;
  const store = createStore(world);
  const terminal = createTerminal(world);
  let seated = false;            // on a chair, and not getting up from it
  /** What my body does with its hands; whoever is on their feet keeps them free. */
  const hands = (what) => { if (seated) world.player.entry?.human?.work(what); };
  const sheet = createSheet(world, store, {
    ids: { name: "desk-modal-evrak-name", body: "desk-modal-evrak-body", save: "desk-modal-save-btn", open2d: "desk-modal-open2d-btn" },
    untitled: "masa-notu.txt",
    onSaved: async ({ id, name, type }) => {
      choose(false);
      await showDocs();
      if (!world.remote) world.reload?.("evrak");        // the new sheet appears on the desk as well
      if (["klasor", "dosya"].includes(type)) take({ id, name, type });      // to put something in
    },
    onGone: async () => {
      sheet.blank(desk.id);
      world.reload?.("evrak");
      await showDocs();
      fresh.focus();
    },
    hands,
  });
  const docs = el("div", { id: "desk-modal-docs", class: "w3-docs", role: "group", "aria-label": "Masadaki belgeler" });
  arrowKeys(docs);
  const fresh = el("button", { type: "button", class: "w3-chip w3-new", onclick: () => (world.remote ? blank() : choose(chooser.el.hidden)) }, glyph("plus"), el("span", {}, "Yeni"));
  const chooser = createChooser({ plain: blank, done: () => { choose(false); fresh.focus(); } });
  const up = el("button", { type: "button", id: "stand-up-btn", class: "w3-btn", title: "Masadan kalk", onclick: () => { panel.close(); world.player.stand(); } }, glyph("stand"), "Kalk");
  const panel = hud.panel({ id: "twin3d-desk-modal", title: "Masa", width: 520, onClose: () => sheet.rest() });
  panel.heading.id = "desk-modal-title";
  panel.el.setAttribute("aria-labelledby", panel.heading.id);
  panel.el.classList.add("w3-tall");
  panel.el.querySelector("header").insertBefore(up, panel.el.querySelector(".w3-x"));
  panel.body.append(docs, chooser.el, sheet.el, terminal.el);
  onEscape(panel, e => e.target.blur());

  let desk = null;               // target of the open desk: {id, label, roomId}
  let shown = "";                // the list of documents as it is on show

  /** The choice of a new document takes the place of the sheet. */
  function choose(on) {
    chooser.el.hidden = !on;
    sheet.el.hidden = terminal.el.hidden = on;
    fresh.setAttribute("aria-pressed", String(on));
    if (on) chooser.show(desk.id, "masa");
  }
  function blank() {
    choose(false);
    sheet.blank(desk.id);
    mark();
    sheet.el.querySelector("input").focus();
  }

  async function showDocs() {
    const at = desk.id;
    try {
      const list = inOrder((await store.list(at)).filter(e => e.type !== "masa"));
      if (at !== desk.id) return;
      const now = JSON.stringify([at, list]);
      if (now !== shown) {                               // a button that has the focus keeps it
        docs.replaceChildren(fresh, ...list.map(e => entryButton(e, { className: "w3-chip", onclick: () => take(e) })));
        shown = now;
      }
      fresh.hidden = store.closed(at);
      if (fresh.hidden) sheet.offer();
      mark();
    } catch (error) {
      docs.replaceChildren(el("p", { class: "w3-problem", role: "alert" }, error.message));
      shown = "";
    }
  }
  function take(entry) {
    if (entry.type !== "evrak") return world.archive.browse(entry, desk);
    choose(false);
    return sheet.open(entry).then(mark);
  }
  /** Marks the document that lies on the sheet. */
  function mark() {
    for (const b of docs.children) {
      if (sheet.entry?.name && b.title === sheet.entry.name) b.setAttribute("aria-current", "true");
      else b.removeAttribute("aria-current");
    }
    docs.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }

  /** Sits down at the desk if one is in the room: where one works, or across from whoever works there. */
  function takeSeat({ id, roomId }) {
    const { player, items, sync, people } = world;
    if (player.roomId !== roomId || player.seat?.deskId === id) return;
    const { x, z } = player.position;
    const staff = new Set(people.list().map(p => p.seat?.id));     // they would get up for me
    const [chair] = [...items.seats.values()].filter(s => s.deskId === id && !staff.has(s.id) && (!sync.seats.has(s.id) || sync.seats.get(s.id) === sync.you))
      .sort((a, b) => b.desk - a.desk || Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
    if (chair) player.sit(chair.id);
  }

  const offs = [
    world.interact.on("masa", {
      goes: true,
      label: ({ id }) => (world.player.seat?.deskId === id ? "Masada çalış" : "Masaya otur"),
      run: target => api.open(target),
    }),
    bus.on("player:seat", ({ seat, lost }) => {
      if (!seat && panel.isOpen) hands(null);            // nobody walks about with the page in the hands
      seated = !!seat;
      up.hidden = !seat;
      // Somebody has taken my chair, perhaps while I am writing: without the window the next letters would steer the city.
      if (!seat && !lost) panel.close();
    }),
    bus.on("layout", () => { if (panel.isOpen) showDocs(); }),      // somebody has laid something on this desk
  ];

  const api = {
    get isOpen() { return panel.isOpen; },
    /** entry: a document of this desk that is wanted on the sheet at once. */
    open(target, entry) {
      takeSeat(target);                                  // first, for getting up from another desk closes the window
      const same = desk?.id === target.id;
      desk = target;
      up.hidden = world.player.seat?.deskId !== target.id;       // one stays on one's feet where somebody else has the only chair
      panel.heading.textContent = deskName(target.label);
      if (same && sheet.dirty) sheet.listen(); else sheet.blank(target.id);      // what I have not stored yet still lies there
      choose(false);
      world.crew.atDesk(panel.body, target);
      panel.open();
      terminal.open(target.id);
      return Promise.all([showDocs(), entry && take(entry)]);
    },
    close: () => panel.close(),
    dispose() {
      offs.forEach(off => off());
      panel.close();
      sheet.dispose();
      panel.el.remove();
    },
  };
  return api;
}
