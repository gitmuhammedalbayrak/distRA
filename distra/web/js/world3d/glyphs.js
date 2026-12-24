// Small pieces shared by the map, travel, building and document panels: line icons (same style as icon() in hud.js),
// a segmented switch, Esc in text fields and text helpers.
import { el, pretty } from "./hud.js";
import { isTyping } from "./input.js";

const PATHS = {
  back: "M14.5 5.5L8 12l6.5 6.5",
  binder: "M6 3.5h9.5A2.5 2.5 0 0118 6v14.5H6zM8.8 3.5v17M11.8 8.5h3.4M11.8 12h3.4",
  board: "M4 4.5h16v15H4zM9.3 4.5v15M14.7 4.5v15M5.9 8h1.6M11.2 8h1.6M11.2 11h1.6M16.5 8h1.6",
  book: "M12 6.5C10 5 7.5 4.6 4 4.8v13.4c3.5-.2 6 .2 8 1.8 2-1.6 4.5-2 8-1.8V4.8c-3.5-.2-6 .2-8 1.7zM12 6.5V20",
  building: "M6 20.5v-16h8v16M14 9.5h4.5v11M4 20.5h17M9 8h2M9 11.5h2M9 15h2",
  bus: "M5 5h14v12H5zM5 11h14M8 17v2.5M16 17v2.5M8 14.2h.1M16 14.2h.1",
  cabinet: "M5.5 3.5h13v17h-13zM5.5 9.2h13M5.5 14.8h13M10.5 6.4h3M10.5 12h3M10.5 17.6h3",
  check: "M5 12.5l4.5 4.5L19.5 7",
  checks: "M4 7.2l1.7 1.7 3-3.2M4 15.7l1.7 1.7 3-3.2M12 7.8h8M12 16.3h8",
  cup: "M5 8.5h11v6a4 4 0 01-4 4H9a4 4 0 01-4-4zM16 10h1.5a2.3 2.3 0 010 4.6H16M8.5 5.5V4M12.5 5.5V4",
  desk: "M3.5 8.5h17M5.5 8.5v10M18.5 8.5v10M12.5 8.5v4.8h6",
  door: "M6.5 20.5v-16h11v16M4 20.5h16M14.3 12.5h.1",
  file: "M6.5 3.5H14l4 4v13H6.5zM14 3.5v4h4M9.5 12H15M9.5 15.5H15",
  fish: "M3 12c3-5 9-6 13-1l5-3.5v9L16 13c-4 5-10 4-13-1zM8 11h.1",
  grid: "M4 5h16v14H4zM4 9.7h16M4 14.3h16M9.3 5v14M14.7 5v14",
  folder: "M3.5 7A1.5 1.5 0 015 5.5h4.5l2 2.2H19a1.5 1.5 0 011.5 1.5v8.3A1.5 1.5 0 0119 19H5a1.5 1.5 0 01-1.5-1.5z",
  inbox: "M4.5 13.5L7 5h10l2.5 8.5V19h-15zM4.5 13.5h4.3l1 2.2h4.4l1-2.2h4.3",
  ledger: "M4.5 4.5h15v15h-15zM4.5 8.8h15M12 8.8v10.7M7 12.2h2.5M14.5 12.2H17M7 15.6h2.5M14.5 15.6H17",
  letter: "M3.5 6h17v12h-17zM4 6.5l8 6.5 8-6.5",
  minus: "M5 12h14",
  more: "M6 13a1 1 0 100-2 1 1 0 000 2zM12 13a1 1 0 100-2 1 1 0 000 2zM18 13a1 1 0 100-2 1 1 0 000 2z",
  page: "M6 3.5h12v17H6zM9 7.5h4M9 11h6M9 14h6M9 17h3",
  palace: "M4.5 20.5v-9h15v9M3.5 20.5h17M7 11.5c0-3.3 2.2-5 5-6.5 2.8 1.5 5 3.2 5 6.5M12 5V3M10 20.5v-5h4v5",
  pen: "M5 19l.8-3.8L16.2 4.8a1.8 1.8 0 012.6 0l.4.4a1.8 1.8 0 010 2.6L8.8 18.2zM14.5 6.5l3 3",
  picture: "M4 5h16v14H4zM4 15.5l4.5-4.5 4.2 4.2 2.6-2.6 4.7 4.4M15.6 8.8h.1",
  pin: "M12 21s6.5-6 6.5-11a6.5 6.5 0 10-13 0c0 5 6.5 11 6.5 11zM12 12.3a2.3 2.3 0 100-4.6 2.3 2.3 0 000 4.6z",
  plus: "M12 5v14M5 12h14",
  refresh: "M19.5 9A8 8 0 005.3 8M4.5 4.5V8H8M4.5 15a8 8 0 0014.2 1M19.5 19.5V16H16",
  resize: "M4.5 9.5v-5h5M19.5 14.5v5h-5M4.5 4.5l6 6M19.5 19.5l-6-6",
  river: "M3 8.5c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0M3 14.5c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0",
  rotate: "M19.5 12a7.5 7.5 0 11-2.4-5.5M19.5 3.5v4h-4",
  save: "M5 4.5h11l3 3v12H5zM8.5 4.5v4.8h6V4.5M8.5 19.5V14h7v5.5",
  search: "M10.8 17.6a6.8 6.8 0 100-13.6 6.8 6.8 0 000 13.6zM15.8 15.8l4.7 4.7",
  ship: "M4 14.5h16L17.8 19H6.2zM6.5 14.5v-4h11v4M9 10.5V7h6v3.5M12 7V4.5",
  sofa: "M5 12V8a2 2 0 012-2h10a2 2 0 012 2v4M3 12.5a2 2 0 012-2 2 2 0 012 2V15h10v-2.5a2 2 0 014 0V18H3zM6 18v2M18 18v2",
  stack: "M8 4h11.5v13.5H8zM4.5 7.5V21H16",
  stamp: "M10 13.5c0-3-2-4-2-6.3a4 4 0 018 0c0 2.3-2 3.3-2 6.3M6 13.5h12V17H6zM6 20h12",
  stand: "M12 6.2a1.7 1.7 0 100-3.4 1.7 1.7 0 000 3.4zM12 9v6M8.8 12.2L12 9l3.2 3.2M9.5 21l2.5-6 2.5 6",
  terminal: "M4 5h16v14H4zM7.5 9.5l3 2.5-3 2.5M12.5 15h4",
  trash: "M5 7h14M9.5 7V4.5h5V7M7 7l.8 12.5h8.4L17 7M10.3 10.5V16M13.7 10.5V16",
  undo: "M8 5L4 9l4 4M4 9h10a5.5 5.5 0 010 11H9",
  wall: "M4 6h16v12H4zM4 12h16M10 6v6M15 12v6M8 12v6",
};

/** Icon as an SVG element, to be put into a button next to its text. */
export function glyph(name) {
  const box = document.createElement("template");
  box.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[name] || PATHS.file}"/></svg>`;
  return box.content.firstChild;
}

/** Switch with a few choices. options: [[value, text], ...]. Returns the element; `set(value)` marks a choice. */
export function segment(label, options, value, onChange) {
  const box = el("div", { class: "w3-segment", role: "group", "aria-label": label });
  box.set = (v) => {
    box.value = v;
    [...box.children].forEach((b, i) => b.setAttribute("aria-pressed", String(options[i][0] === v)));
  };
  options.forEach(([v, text]) => box.append(el("button", { type: "button", onclick: () => { box.set(v); onChange?.(v); } }, text)));
  box.set(value);
  return box;
}

/** Esc in a text field does not reach the keys of the scene, so the panel around the field handles it. */
export function onEscape(panel, run = () => panel.close()) {
  panel.el.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !isTyping(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    run(e);
  });
}

/** A mouse or trackpad is in use; on phones a focused field would bring up the keyboard at once. */
export const finePointer = () => matchMedia("(pointer: fine)").matches;

const PLAIN = { ı: "i", ş: "s", ğ: "g", ç: "c", ö: "o", ü: "u", â: "a", î: "i", û: "u" };
/** Text for searching: lower case and without Turkish letters, so that "calisma" finds "Çalışma". */
export const fold = (text) => String(text ?? "").toLocaleLowerCase("tr").replace(/[ışğçöüâîû]/g, c => PLAIN[c]);

const ENDING = /\.(txt|md|json|log|csv|paper)$/i;
/** Name of a document for people: "karar-taslagi.txt" -> "Karar taslağı". */
export const docName = (name) => pretty(String(name ?? "").replace(ENDING, ""));
/** The name for the city when people call a document or folder `shown` that was called `old` so far: its ending stays. */
export function storedName(old, shown) {
  const [ending = ""] = ENDING.exec(old) || [];
  const name = shown.trim();
  return name.endsWith(ending) ? name : name + ending;
}
