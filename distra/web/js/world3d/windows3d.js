// Forms for new documents, the task board and small questions are windows of the classic scripts (paper.js,
// evrak_desk.js ...). Above the 3D view they get the manners of the other windows here: the keys of the city rest, the
// focus goes in, stays in and comes back, Escape closes the top one. What these scripts report with the global
// load(id) after every change is heard here as well and leads to the sheet of paper that is in use.
import { finePointer, glyph } from "./glyphs.js";
import { el } from "./hud.js";

const FIELDS = "button, input, select, textarea, a[href], summary, [tabindex='0']";
const CLOSER = "[data-close]";
const SURE = "Yazdıklarınız silinecek. Kapatmak için bir kez daha Esc'e basın.";

/** The box that an arrow key leads to from box number `at` of `boxes` {x, y, width, height}: the nearest one that way; -1 if there is none. */
export function boxBeside(boxes, at, [dx, dy]) {
  const middle = (b) => [b.x + b.width / 2, b.y + b.height / 2];
  const [x, y] = middle(boxes[at]);
  let best = -1;
  let least = Infinity;
  boxes.forEach((b, i) => {
    const [bx, by] = middle(b);
    const ahead = (bx - x) * dx + (by - y) * dy;
    const aside = Math.abs((bx - x) * dy) + Math.abs((by - y) * dx);
    if (i === at || ahead < 4 || (dx && aside > b.height / 2)) return;       // to the side only within the row
    const far = ahead + aside * 2;
    if (far < least) { least = far; best = i; }
  });
  return best;
}

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** The arrow keys go from button to button in this box. */
export function arrowKeys(box) {
  box.addEventListener("keydown", (e) => {
    if (!ARROWS[e.key] || !e.target.matches("button")) return;
    const all = [...box.querySelectorAll("button")].filter(b => !b.disabled && b.getClientRects().length);
    const to = all[boxBeside(all.map(b => b.getBoundingClientRect()), all.indexOf(e.target), ARROWS[e.key])];
    e.preventDefault();
    e.stopPropagation();                      // nobody walks while one chooses
    to?.focus();
  });
}

/**
 * A button that opens a short list of commands beside itself, for what one seldom needs. commands: [[icon, text, run(), id], ...].
 * Returns {el, items}, the box for a row of buttons and the commands in it: a hidden one is not there at the moment.
 */
export function createMore(commands) {
  const items = commands.map(([picture, text, run, id]) => el("button", {
    type: "button", id, role: "menuitem", onclick: () => { show(false); opener.focus({ preventScroll: true }); run(); },
  }, glyph(picture), text));
  const list = el("div", { class: "w3-more-list", role: "menu", "aria-label": "Diğer", hidden: true }, items);
  const opener = el("button", { type: "button", class: "w3-btn", title: "Diğer", "aria-label": "Diğer", "aria-haspopup": "menu", "aria-expanded": "false", onclick: () => show(list.hidden) }, glyph("more"));
  const box = el("div", { class: "w3-more" }, opener, list);
  const outside = (e) => { if (!box.contains(e.target)) show(false); };
  function show(on) {
    list.hidden = !on;
    opener.setAttribute("aria-expanded", String(on));
    for (const type of ["pointerdown", "focusin"]) document[on ? "addEventListener" : "removeEventListener"](type, outside, true);
    if (on) items.find(b => !b.hidden)?.focus({ preventScroll: true });
  }
  arrowKeys(list);
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || list.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    show(false);
    opener.focus({ preventScroll: true });
  });
  return { el: box, items };
}

/** Where Tab goes among `count` places from place `at` (-1: none of them); null if the browser finds the way itself. */
export function roundTrip(count, at, back) {
  if (!count) return null;
  const last = count - 1;
  if (at < 0) return back ? last : 0;
  if (back) return at === 0 ? last : null;
  return at === last ? 0 : null;
}

export function createWindows(world) {
  const { load } = window;
  const open = [];               // [{box, before, release, typed, warned}], the top one last; typed: fields that have been written in
  const ears = [];               // who hears load(id), the newest last
  let stale = false;             // the 2D page behind gave its paper away and has to be drawn again
  let next = null;               // node that the 2D page shows first after the 3D view

  const visible = (box) => [...box.querySelectorAll(FIELDS)].filter(n => !n.disabled && n.getClientRects().length);

  function enter(box) {
    const before = document.activeElement;
    const top = { box, before, release: world.input.block(), typed: new Set(), warned: false };
    open.push(top);
    if (document.pointerLockElement) document.exitPointerLock();
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", box.querySelector("strong")?.textContent || "Pencere");
    box.tabIndex = -1;
    box.addEventListener("input", (e) => { top.typed.add(e.target); if (top.warned) { top.warned = false; say(box, ""); } });
    const [first] = visible(box).filter(n => !n.matches(CLOSER));
    // On a phone a focused text field would bring up the keyboard before one has seen the window.
    (first && (finePointer() || first.matches("button")) ? first : box).focus({ preventScroll: true });
  }
  function leave(box) {
    const at = open.findIndex(w => w.box === box);
    if (at < 0) return;
    const [{ before, release }] = open.splice(at, 1);
    release();
    if (!document.activeElement || document.activeElement === document.body) before?.isConnected && before.focus({ preventScroll: true });
  }
  function say(box, text) {
    const line = box.querySelector("[data-msg]");
    if (line) line.textContent = text;
  }

  const watcher = new MutationObserver((changes) => {
    const windowsIn = (nodes) => [...nodes].filter(n => n.classList?.contains("paper-modal-backdrop"));
    for (const { addedNodes, removedNodes } of changes) {
      windowsIn(removedNodes).forEach(leave);
      windowsIn(addedNodes).filter(n => n.isConnected).forEach(enter);
    }
  });
  watcher.observe(document.body, { childList: true });
  document.querySelectorAll("body > .paper-modal-backdrop").forEach(enter);     // was open while the city was built anew

  function onKey(e) {
    const top = open[open.length - 1];
    if (!top) return;
    e.stopPropagation();                      // the city hears nothing while a window lies above it
    if (e.key === "Enter" && e.repeat) e.preventDefault();       // still held down from the button that opened the window
    if (e.key === "Escape") {
      e.preventDefault();
      const unsaved = [...top.typed].some(f => f.isConnected && f.value);       // a form that is drawn anew has been sent
      if (unsaved && !top.warned && top.box.querySelector("[data-msg]")) {
        top.warned = true;
        say(top.box, SURE);
      } else (top.box.querySelector(CLOSER) || { click: () => top.box.remove() }).click();
    } else if (e.key === "Tab") {
      const all = visible(top.box);
      const to = roundTrip(all.length, all.indexOf(document.activeElement), e.shiftKey);
      if (to === null) return;
      e.preventDefault();
      all[to].focus();
    }
  }
  document.addEventListener("keydown", onKey);

  /** What is wrong with a field, in the language of the page: the browser has its own. */
  function onInvalid({ target }) {
    target.setCustomValidity(target.validity.valueMissing ? "Bu alanı doldurun." : "Bu alanı düzeltin.");
    target.addEventListener("input", () => target.setCustomValidity(""), { once: true });
  }
  document.addEventListener("invalid", onInvalid, true);

  /** Shows a document that nobody waits for: the form was open while the city was built anew. */
  async function show(id) {
    const { current } = await world.api(`/api/gui/node?node_id=${encodeURIComponent(id)}`);
    if (current?.node_type === "evrak") world.archive?.read({ id, label: current.name });
  }
  window.load = (id = null) => {
    const ear = ears[ears.length - 1] || show;
    return id ? Promise.resolve(ear(id)).catch(error => world.toast(error.message, "error")) : load(id);
  };

  return {
    get isOpen() { return open.length > 0; },
    /** fn(id) hears which node the classic scripts load after a change. Returns a function that ends it. */
    onLoad(fn) {
      ears.push(fn);
      return () => { const i = ears.indexOf(fn); if (i >= 0) ears.splice(i, 1); };
    },
    /** The classic scripts find their fields by id, so the paper of the 2D page steps aside for the one shown here. */
    borrow() {
      stale = true;
      document.getElementById("content")?.replaceChildren();
    },
    /** Leaves the 3D view and shows this node on the 2D desktop. */
    showFlat(id) {
      next = id;
      window.switchTab("spaces");
    },
    dispose() {
      watcher.disconnect();
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("invalid", onInvalid, true);
      open.splice(0).forEach(w => w.release());
      window.load = load;
      if (stale || next) load(next).catch(() => {});
    },
  };
}
