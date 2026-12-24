// As much of a web page as the panels of the 3D view need, for tests without a browser: elements, simple selectors, events,
// focus, and a clock that only runs when it is told to. Strings of HTML are kept as they are, unless openPage is told to read them.
class PageEvent {
  constructor(type, more = {}) { Object.assign(this, { type, bubbles: true, defaultPrevented: false, stopped: false, ended: false }, more); }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this.stopped = true; }
  stopImmediatePropagation() { this.stopped = this.ended = true; }
}

const captures = (options) => options === true || !!options?.capture;
class Target {
  ears = [];
  addEventListener(type, run, options) {
    const capture = captures(options);
    if (!this.ears.some(e => e.type === type && e.run === run && e.capture === capture)) this.ears.push({ type, run, capture, once: !!options?.once });
  }
  removeEventListener(type, run, options) { this.ears = this.ears.filter(e => !(e.type === type && e.run === run && e.capture === captures(options))); }
  hear(event, capture) {
    event.currentTarget = this;
    for (const ear of [...this.ears]) {
      if (ear.type !== event.type || ear.capture !== capture || event.ended) continue;
      if (ear.once) this.ears = this.ears.filter(e => e !== ear);
      ear.run.call(this, event);
    }
    if (!capture && !event.ended) this[`on${event.type}`]?.(event);
  }
  dispatchEvent(event) {
    event.target ||= this;
    const way = [];
    for (let node = this; node; node = node.parentNode) way.push(node);
    if (way.at(-1) === document) way.push(window);
    for (const node of way.toReversed()) if (!event.stopped) node.hear(event, true);
    for (const node of event.bubbles ? way : [this]) if (!event.stopped) node.hear(event, false);
    return !event.defaultPrevented;
  }
}

/** The parts of a selector between commas, and between blanks, that are not inside brackets. */
const choices = (selector) => selector.match(/(?:[^,([]|\([^()]*\)|\[[^\]]*\])+/g).map(s => s.trim());
const steps = (selector) => selector.match(/(?:[^\s([]|\([^()]*\)|\[[^\]]*\])+/g);
const RULES = [
  [/^\*/, () => true],
  [/^[a-z][\w-]*/i, (node, [tag]) => node.localName === tag.toLowerCase()],
  [/^\.([\w-]+)/, (node, [, name]) => node.classList.contains(name)],
  [/^#([\w-]+)/, (node, [, id]) => node.id === id],
  [/^\[([\w-]+)(?:=["']?([^\]"']*)["']?)?\]/, (node, [, key, value]) => node.hasAttribute(key) && (value === undefined || node.getAttribute(key) === value)],
  [/^:not\(([^)]*)\)/, (node, [, inner]) => !choices(inner).some(s => isLike(node, s))],
  [/^:is\(([^)]*)\)/, (node, [, inner]) => choices(inner).some(s => isLike(node, s))],
  [/^:(disabled|checked)/, (node, [, key]) => node.hasAttribute(key)],
  [/^:focus-visible/, node => node === document.activeElement],        // nobody uses a mouse here
  [/^:(hover|focus-within)/, (node, [, key]) => node.contains(key === "hover" ? document.pointed : document.activeElement)],
];
function isLike(node, selector) {
  for (let rest = selector; rest;) {
    const rule = RULES.find(([pattern]) => pattern.test(rest));
    if (!rule) throw new Error(`The page for tests does not know “${rest}”`);
    const found = rule[0].exec(rest);
    if (!rule[1](node, found)) return false;
    rest = rest.slice(found[0].length);
  }
  return true;
}
const fits = (node, selector) => choices(selector).some((choice) => {
  const parts = steps(choice);
  if (!isLike(node, parts.pop())) return false;
  for (let at = node.parentNode; parts.length; at = at.parentNode) {
    const child = parts.at(-1) === ">";
    if (!at?.localName) return false;
    if (isLike(at, parts.at(child ? -2 : -1))) parts.splice(child ? -2 : -1);
    else if (child) return false;
  }
  return true;
});

const EMPTY = ["input", "br", "hr", "img", "col"];
const SIGNS = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: "\u00a0", larr: "←", rarr: "→", bull: "•" };
const plain = (text) => text.replace(/&(#?\w+);/g, (all, name) => SIGNS[name] ?? all);
let reads = false;
/** The nodes of a piece of HTML, as far as the classic scripts write it. */
function parse(html) {
  const top = new Element("template");
  let at = top;
  for (const [, end, tag, rest, text] of html.matchAll(/<(?:\/([\w-]+)|([a-z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*))>|([^<]+)/g)) {
    if (text && at.localName === "textarea") at.written += plain(text);
    else if (text) at.append(plain(text));
    else if (end) at = at.closest(end)?.parentNode ?? at;
    else {
      const node = new Element(tag);
      for (const [, key, a, b] of rest.matchAll(/([^\s=/]+)(?:="([^"]*)"|='([^']*)')?/g)) node.setAttribute(key, plain(a ?? b ?? ""));
      at.append(node);
      if (node.hasAttribute("selected")) node.closest("select").value = node.value;
      if (!EMPTY.includes(tag)) at = node;
    }
  }
  return [...top.childNodes];
}

const kebab = (key) => `data-${key.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`;
class Words {
  constructor(text) { this.textContent = text; }
  remove() { Element.prototype.remove.call(this); }
}
class Element extends Target {
  attributes = new Map();
  childNodes = [];
  parentNode = null;
  style = { setProperty(key, value) { this[key] = value; }, removeProperty(key) { delete this[key]; } };
  scrollTop = 0; scrollHeight = 0; clientHeight = 0; offsetHeight = 20; offsetWidth = 100;
  written = "";
  constructor(tag) {
    super();
    this.localName = tag;
    this.tagName = tag.toUpperCase();
    this.dataset = new Proxy({}, {
      get: (_, key) => this.getAttribute(kebab(key)) ?? undefined,
      set: (_, key, value) => { this.setAttribute(kebab(key), value); return true; },
      deleteProperty: (_, key) => { this.removeAttribute(kebab(key)); return true; },
    });
    const all = () => (this.getAttribute("class") || "").split(/\s+/).filter(Boolean);
    this.classList = {
      contains: name => all().includes(name),
      add: (...names) => this.setAttribute("class", [...new Set([...all(), ...names])].join(" ")),
      remove: (...names) => this.setAttribute("class", all().filter(n => !names.includes(n)).join(" ")),
      toggle: (name, on = !all().includes(name)) => { this.classList[on ? "add" : "remove"](name); return on; },
    };
  }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  setAttribute(key, value) { this.attributes.set(key, String(value)); if (key === "value") this.written = String(value); }
  hasAttribute(key) { return this.attributes.has(key); }
  removeAttribute(key) { this.attributes.delete(key); }
  toggleAttribute(key, on = !this.hasAttribute(key)) { if (on) this.setAttribute(key, ""); else this.removeAttribute(key); return on; }
  get value() { return this.written || (this.localName === "select" && this.children[0]?.getAttribute("value")) || ""; }
  set value(text) { this.written = String(text); this.selectionStart = this.selectionEnd = this.written.length; }
  get children() { return this.childNodes.filter(n => n instanceof Element); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get firstElementChild() { return this.children[0] ?? null; }
  get lastElementChild() { return this.children.at(-1) ?? null; }
  get parentElement() { return this.parentNode?.localName ? this.parentNode : null; }
  get isConnected() { return document.contains(this); }
  get textContent() { return this.childNodes.map(n => n.textContent).join(""); }
  set textContent(text) { this.replaceChildren(...(text ? [String(text)] : [])); }
  get options() { return this.querySelectorAll("option"); }
  set innerHTML(html) {
    if (this.localName === "template") this.content = { firstChild: Object.assign(new Element("svg"), { html }) };
    else if (reads) this.replaceChildren(...parse(html));
    else this.replaceChildren(...(html ? [Object.assign(new Element("parsed"), { html })] : []));
  }
  insertAdjacentHTML(where, html) { this[where === "afterbegin" ? "prepend" : "append"](...(reads ? parse(html) : [Object.assign(new Element("svg"), { html })])); }
  take(nodes) {
    return nodes.map((n) => {
      const node = n instanceof Element || n instanceof Words ? n : new Words(String(n));
      node.remove();
      node.parentNode = this;
      return node;
    });
  }
  append(...nodes) {
    const addedNodes = this.take(nodes);
    this.childNodes.push(...addedNodes);
    if (nodes.length) this.tell({ addedNodes, removedNodes: [] });
  }
  /** What a MutationObserver of this node hears. */
  tell(change) { this.watchers?.forEach(w => queueMicrotask(() => w.run([change]))); }
  appendChild(node) { this.append(node); return node; }
  after(...nodes) { const at = this.parentNode; at.childNodes.splice(at.childNodes.indexOf(this) + 1, 0, ...at.take(nodes)); }
  prepend(...nodes) { this.childNodes.unshift(...this.take(nodes)); }
  insertBefore(node, next) { const [taken] = this.take([node]); this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, taken); }
  replaceChildren(...nodes) { [...this.childNodes].forEach(n => n.remove()); this.append(...nodes); }
  replaceWith(...nodes) { const at = this.parentNode; const i = at.childNodes.indexOf(this); this.remove(); at.childNodes.splice(i, 0, ...at.take(nodes)); }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.childNodes = this.parentNode.childNodes.filter(n => n !== this);
    this.parentNode.tell({ addedNodes: [], removedNodes: [this] });
    this.parentNode = null;
  }
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  isEqualNode(node) {
    const looks = n => JSON.stringify([n.localName, n.html, [...n.attributes].sort()]);
    return node instanceof Element && looks(node) === looks(this) && node.childNodes.length === this.childNodes.length
      && this.childNodes.every((n, i) => (n instanceof Element ? n.isEqualNode(node.childNodes[i]) : !(node.childNodes[i] instanceof Element) && n.textContent === node.childNodes[i].textContent));
  }
  closest(selector) { for (let n = this; n?.localName; n = n.parentNode) if (fits(n, selector)) return n; return null; }
  matches(selector) { return fits(this, selector); }
  all() { return this.children.flatMap(n => [n, ...n.all()]); }
  querySelectorAll(selector) { return this.all().filter(n => fits(n, selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20, x: 0, y: 0 }; }
  getClientRects() { return this.closest("[hidden]") ? [] : [this.getBoundingClientRect()]; }
  focus() {
    const before = document.activeElement;
    if (before === this || this.disabled || !this.isConnected || this.closest("[hidden]")) return;
    document.focused = this;
    before.dispatchEvent(new PageEvent("blur", { bubbles: false }));
    before.dispatchEvent(new PageEvent("focusout", { relatedTarget: this }));
    this.dispatchEvent(new PageEvent("focus", { bubbles: false }));
    this.dispatchEvent(new PageEvent("focusin", { relatedTarget: before }));
  }
  blur() { if (document.activeElement === this) document.body.focus(); }
  click() { if (!this.disabled) this.dispatchEvent(new PageEvent("click")); }
  setSelectionRange(from, to) { this.selectionStart = from; this.selectionEnd = to; }
  select() {}
  scrollIntoView() {}
  setPointerCapture() {}
}
for (const key of ["id", "title", "type", "className"]) {
  const attribute = key === "className" ? "class" : key;
  Object.defineProperty(Element.prototype, key, { get() { return this.getAttribute(attribute) ?? ""; }, set(value) { this.setAttribute(attribute, value); } });
}
for (const key of ["hidden", "disabled", "checked", "required", "readOnly"]) {
  Object.defineProperty(Element.prototype, key, { get() { return this.hasAttribute(key); }, set(on) { this.toggleAttribute(key, !!on); } });
}

/** Tells of new children. */
class Watcher {
  constructor(run) { this.run = run; }
  observe(node) { this.node = node; (node.watchers ??= new Set()).add(this); }
  disconnect() { this.node?.watchers.delete(this); this.run = () => {}; }
}

class Document extends Element {
  title = "distRA";
  hidden = false;
  body = new Element("body");
  constructor() { super("#document"); this.localName = ""; this.append(this.body); }
  createElement(tag) { return new Element(tag); }
  getElementById(id) { return this.all().find(n => n.id === id) ?? null; }
  contains(node) { return super.contains(node); }
  get activeElement() { return this.focused?.isConnected ? this.focused : this.body; }
}

/** An empty page in place of a browser; returns its body. html: it reads the HTML that scripts put into it. */
export function openPage({ touch = false, html = false } = {}) {
  reads = html;
  const window = new Target();
  for (const key of ["addEventListener", "removeEventListener", "dispatchEvent"]) globalThis[key] = window[key].bind(window);
  globalThis.hear = window.hear.bind(window);
  const kept = new Map();
  Object.assign(globalThis, {
    window: globalThis, document: new Document(), HTMLElement: Element, CustomEvent: PageEvent, innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1,
    matchMedia: query => ({ matches: query.includes(touch ? "coarse" : "fine"), addEventListener() {}, removeEventListener() {} }),
    ResizeObserver: class { observe() {} disconnect() {} }, MutationObserver: html ? Watcher : class { observe() {} disconnect() {} },
    localStorage: { getItem: key => kept.get(key) ?? null, setItem: (key, value) => { kept.set(key, String(value)); }, removeItem: key => { kept.delete(key); } },
    requestAnimationFrame: run => setTimeout(() => run(performance.now()), 16), cancelAnimationFrame: id => clearTimeout(id),
  });
  return document.body;
}

export function press(code, more = {}) {
  const target = document.activeElement;
  for (const type of ["keydown", "keyup"]) target.dispatchEvent(new PageEvent(type, { code, key: code.startsWith("Key") ? code.slice(3).toLowerCase() : code, timeStamp: performance.now(), ...more }));
}
export function write(field, text) {
  field.focus();
  field.value = text;
  field.dispatchEvent(new PageEvent("input"));
}

/** Types this where the cursor is, or in the middle of `field` after the words `behind`. */
export function type(text, field = document.activeElement, behind = null) {
  field.focus();
  const at = behind === null ? field.selectionStart ?? field.value.length : field.value.indexOf(behind) + behind.length;
  field.value = field.value.slice(0, at) + text + field.value.slice(at);
  field.setSelectionRange(at + text.length, at + text.length);
  field.dispatchEvent(new PageEvent("input"));
}

/** performance.now, Date.now, setTimeout and setInterval stand still; pass(ms, each) lets the time run and calls each(now) every 100 ms. */
export function stopClock() {
  let now = 1000;
  let last = 0;
  const waiting = new Map();
  const begin = Date.UTC(2026, 5, 1, 9);
  performance.now = () => now;
  Date.now = () => begin + now;
  globalThis.setTimeout = (run, ms = 0) => { last += 1; waiting.set(last, { at: now + ms, run }); return last; };
  globalThis.setInterval = (run, ms) => { last += 1; const id = last; const again = () => waiting.set(id, { at: now + ms, run: () => { again(); run(); } }); again(); return id; };
  globalThis.clearTimeout = globalThis.clearInterval = (id) => { waiting.delete(id); };
  const settle = async () => { for (let i = 0; i < 30; i += 1) await null; };
  return {
    settle,
    async pass(ms, each = () => {}) {
      for (const end = now + ms; now < end;) {
        now = Math.min(end, now + 100);
        for (const [id, timer] of [...waiting].sort((a, b) => a[1].at - b[1].at)) if (timer.at <= now && waiting.delete(id)) timer.run();
        await settle();
        each(now);
      }
    },
  };
}
