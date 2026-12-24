// Overlay of the 3D view: corner slots, icon buttons, panels, messages, the context hint and the crosshair.
// Other modules put their own controls into it and never position anything themselves.

const PATHS = {
  close: "M6 6l12 12M18 6L6 18",
  chat: "M4 5h16v11H9l-5 4z",
  people: "M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20c.6-4 3-6 6.5-6s5.9 2 6.5 6M16 4.5a3.5 3.5 0 010 6.5M18 14.5c2 .9 3.2 2.7 3.5 5.5",
  map: "M9 4L3 6.5v13.5l6-2.5 6 2.5 6-2.5V4l-6 2.5zM9 4v13.5M15 6.5V20",
  settings: "M4 7h10M18 7h2M4 17h2M10 17h10M16 4.5v5M8 14.5v5",
  camera: "M4 8h3l1.5-2.5h7L17 8h3v11H4zM12 16.5a3.5 3.5 0 100-7 3.5 3.5 0 000 7z",
  exit: "M14 4h5v16h-5M4 12h11M11 8l4 4-4 4",
  build: "M4 20h16M6 20V9l6-5 6 5v11M10 20v-6h4v6",
  sofa: "M5 12V8a2 2 0 012-2h10a2 2 0 012 2v4M3 12.5a2 2 0 012-2 2 2 0 012 2V15h10v-2.5a2 2 0 014 0V18H3zM6 18v2M18 18v2",
  bus: "M5 5h14v12H5zM5 11h14M8 17v2.5M16 17v2.5M8 14.2h.1M16 14.2h.1",
  mic: "M12 4a2.5 2.5 0 012.5 2.5v5a2.5 2.5 0 01-5 0v-5A2.5 2.5 0 0112 4zM6.5 11.5a5.5 5.5 0 0011 0M12 17v3.5",
  micOff: "M9.5 9v2.5a2.5 2.5 0 004 2M14.5 10V6.5a2.5 2.5 0 00-4.7-1.2M6.5 11.5a5.5 5.5 0 008.7 4.5M12 17v3.5M4 4l16 16",
  smile: "M12 20.5a8.5 8.5 0 100-17 8.5 8.5 0 000 17zM8.5 14c.8 1.2 2 1.8 3.5 1.8s2.7-.6 3.5-1.8M9 9.5h.1M15 9.5h.1",
  send: "M4 12l16-8-5 16-3.5-6.5z",
  person: "M12 12a4 4 0 100-8 4 4 0 000 8zM4.5 20.5c.8-4.3 3.5-6.5 7.5-6.5s6.7 2.2 7.5 6.5",
  bag: "M5 8h14l-1 12H6zM9 8V6.5a3 3 0 016 0V8",
  fish: "M3 12c3-5 9-6 13-1l5-3.5v9L16 13c-4 5-10 4-13-1zM8 11h.1",
  help: "M12 20.5a8.5 8.5 0 100-17 8.5 8.5 0 000 17zM9.8 9.5a2.3 2.3 0 114 1.5c-.9.8-1.8 1.2-1.8 2.5M12 16.7h.1",
  full: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  target: "M12 19a7 7 0 100-14 7 7 0 000 14zM12 2v5M12 17v5M2 12h5M17 12h5",
  home: "M4 11l8-7 8 7M6 9.5V20h12V9.5",
  up: "M6 14.5l6-6 6 6",
  down: "M6 9.5l6 6 6-6",
  cut: "M4 19h16M5 19v-6h5v6M14 19v-6h5v6M5 9V5h14v4",
  vr: "M4 8h16v9h-5l-3-3-3 3H4zM4 11H2.5M20 11h1.5",
  bot: "M6 8h12v10H6zM12 8V4.5M9.5 12.5h.1M14.5 12.5h.1M10 15.5h4M3.5 11.5v3M20.5 11.5v3",
};

export function icon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[name] || PATHS.help}"/></svg>`;
}

/** Small DOM helper: el("div", {class, title, onclick, ...}, child, "text", ...). Text is never parsed as HTML. */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "icon") node.insertAdjacentHTML("afterbegin", icon(v));
    else if (k === "style" || k === "dataset") Object.assign(node[k], v);
    else if (k.startsWith("on")) node[k] = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return node;
}

export { pretty } from "./names.js";

const SLOTS = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"];

export function createHud(world, container) {
  const root = el("div", { class: "w3-hud" });
  const slots = {};
  SLOTS.forEach(name => { slots[name] = el("div", { class: `w3-slot w3-${name}` }); root.append(slots[name]); });
  const crosshair = el("div", { class: "w3-crosshair", id: "twin3d-crosshair" });
  const place = el("div", { class: "w3-place" }, el("strong"), el("span"));
  const hint = el("div", { class: "w3-hint", id: "twin3d-hud", hidden: true });
  let hintText = "";
  const toasts = el("div", { class: "w3-toasts", role: "status", "aria-live": "polite" });
  slots["top-left"].append(place);
  slots["top-center"].append(toasts);
  slots["bottom-center"].append(hint);
  const curtain = el("div", { class: "w3-curtain" });
  root.append(crosshair, curtain);
  container.append(root);

  const open = [];  // open panels, topmost last

  const hud = {
    root, slots, crosshair,
    /** Icon button; setPressed(on) draws its state. minor: small screens do without it. */
    button({ id, icon: name, title, slot = "top-right", key, onClick, text, minor }) {
      const b = el("button", { id, type: "button", class: `w3-btn${minor ? " w3-minor" : ""}`, title: key ? `${title} (${key})` : title, "aria-label": title, icon: name },
        text ? el("span", {}, text) : null);
      b.onclick = (e) => {
        if (e.detail) b.blur();       // after a click with the mouse the space bar jumps, it does not press the button again
        onClick(b);
      };
      b.setPressed = (on) => b.setAttribute("aria-pressed", String(!!on));
      slots[slot].append(b);
      return b;
    },
    /**
     * Panel with a title bar. side: "center" | "left" | "right". modal panels stop walking while open.
     * Returns {el, body, open, close, toggle, isOpen}. Esc closes the topmost panel.
     */
    panel({ id, title, side = "right", width = 340, modal = side === "center", onOpen, onClose }) {
      const heading = el("strong", { id: `${id}-title` }, title);
      const body = el("div", { class: "w3-panel-body" });
      const box = el("section", { id, class: `w3-panel w3-panel-${side}`, role: "dialog", "aria-labelledby": heading.id, tabindex: "-1", hidden: true, style: { width: `min(${width}px, 94vw)` } },
        el("header", {}, heading, el("button", { type: "button", class: "w3-x", title: "Kapat (Esc)", "aria-label": "Kapat", icon: "close", onclick: () => api.close() })), body);
      root.append(box);
      let unblock = null;
      let before = null;      // the button with which the keyboard opened the panel
      const api = {
        el: box, body, heading,
        get isOpen() { return !box.hidden; },
        open() {
          if (!box.hidden) return;
          // Side panels share one place; dialogs lie on top.
          open.filter(p => p.side === side).forEach(p => p.close());
          before = document.activeElement?.matches("button, a") ? document.activeElement : null;
          box.hidden = false;
          open.push(api);
          world.bus.emit("ui:panel", { open: true });
          if (modal) unblock = world.input.block();
          if (document.pointerLockElement) document.exitPointerLock();
          onOpen?.();
          if (!box.contains(document.activeElement)) box.focus({ preventScroll: true });
        },
        close() {
          if (box.hidden) return;
          const inside = box.contains(document.activeElement);
          box.hidden = true;
          open.splice(open.indexOf(api), 1);
          unblock?.();
          unblock = null;
          if (inside) {
            document.activeElement.blur();
            before?.focus({ preventScroll: true });
          }
          world.bus.emit("ui:panel", { open: open.length > 0 });
          onClose?.();
        },
        toggle() { if (box.hidden) api.open(); else api.close(); },
        side,
      };
      return api;
    },
    /** Closes the topmost panel; false if none was open. */
    closeTop() {
      const top = open[open.length - 1];
      top?.close();
      return !!top;
    },
    get panelOpen() { return open.length > 0; },
    /** What keys would do right now: [["E", "Masayı aç"], ["Boşluk", "Kalk"]]; with a function as third part a button for fingers. */
    prompt(list) {
      const text = JSON.stringify(list);
      if (text === hintText) return;
      hintText = text;
      hint.hidden = !list.length;
      hint.replaceChildren(...list.flatMap(([key, label, tap]) => (tap
        ? el("button", { type: "button", class: "w3-btn", onclick: tap }, label) : [el("kbd", {}, key), el("span", {}, label)])));
    },
    setPlace(title, sub) {
      place.firstChild.textContent = title;
      place.lastChild.textContent = sub || "";
    },
    /** Is there a message to read? */
    get hasMessage() { return toasts.children.length > 0; },
    /** A message for `ms` milliseconds, or for good (Infinity), until the one who shows it takes the element away. */
    toast(text, kind = "info", ms = 3800) {
      const t = el("div", { class: `w3-toast w3-${kind}${ms < Infinity ? "" : " w3-stays"}` }, text);
      toasts.append(t);
      while (toasts.children.length > 3) (toasts.querySelector(".w3-toast:not(.w3-stays)") || toasts.firstChild).remove();
      if (ms < Infinity) setTimeout(() => t.remove(), ms);
      return t;
    },
    /** Fades the picture to dark (true) or back (false); resolves when done. */
    curtain(on, ms = 220) {
      curtain.style.transitionDuration = `${ms}ms`;
      curtain.classList.toggle("on", on);
      return new Promise(resolve => setTimeout(resolve, ms));
    },
    dispose() { root.remove(); open.length = 0; },
  };
  return hud;
}
