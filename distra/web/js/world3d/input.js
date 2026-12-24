// Keyboard of the 3D view: one place that knows which keys are held, which actions are bound, and when typing
// in a text field must win over walking.

const NO_TEXT = /^(checkbox|radio|range|button|submit|reset|color|file|image)$/;
/** Do letters go in there? Not into a switch or a slider: these have only a few keys of their own. */
export function isTyping(el = globalThis.document?.activeElement) {
  return !!el && (el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName) || (el.tagName === "INPUT" && !NO_TEXT.test(el.type)));
}

/**
 * What bind() and down() call the key of an event: the letter that it types, because that one stands on the key and in every
 * hint, and on a Turkish F keyboard it is elsewhere; a key that types no Latin letter goes by its position, and so does the
 * row of digits, which types é, è, ç and à in France.
 */
export function keyOf({ key = "", code }) {
  const letter = key === "İ" ? "I" : key.toUpperCase();        // the page knows one I; "ı" and "i" are that one already
  return /^\p{Script=Latin}$/u.test(letter) && !/^Digit/.test(code) ? `Key${letter}` : code;
}

/** Enter and Space belong to a button or a switch that was reached with the keyboard, not to the game; the arrows to a slider. */
function hasOwnUse({ code, target }) {
  if (/^(Enter|NumpadEnter|Space)$/.test(code)) return !!target?.matches?.(":is(button, a, summary, input, [role=button]):focus-visible");
  return target?.type === "range" && /^(Arrow|Home|End|Page)/.test(code);
}

/** covered(): a loading screen lies over the view, and nobody sees what a key does there. */
export function createInput(target = globalThis, covered = () => false) {
  const held = new Map();      // position of a key that is down -> its name then; with Shift or Alt it may type something else now
  const ends = new Map();      // position of a key that is down -> what has to run when it is let go
  const fresh = new Set();     // names of keys that went down since the last picture
  const bindings = [];
  let blocked = 0;

  function onDown(e) {
    if (isTyping(e.target) || hasOwnUse(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    const name = keyOf(e);
    const hit = bindings.findLast(b => b.code === name && (b.early || !covered()) && (!b.when || b.when()));
    if (hit) {
      e.preventDefault();
      if (e.repeat && !hit.repeat) return;
      if (hit.end) ends.set(e.code, hit.end);
      hit.fn(e);
      return;
    }
    if (blocked || covered()) return;
    held.set(e.code, name);
    fresh.add(name);
    if (/^(Arrow|Space)/.test(e.code)) e.preventDefault();
  }
  function onUp(e) {
    if (e.key === "Meta") onLost(e);       // a Mac does not tell which keys were let go while Cmd was down
    held.delete(e.code);
    ends.get(e.code)?.(e);
    ends.delete(e.code);
  }
  const release = () => { held.clear(); fresh.clear(); };
  /** From now on nobody tells whether a key is still down. */
  function onLost(e) {
    release();
    ends.forEach(end => end(e));
    ends.clear();
  }
  // A text field that takes the focus must not leave the person walking on.
  const onFocus = (e) => { if (isTyping(e.target)) release(); };

  target.addEventListener("keydown", onDown);
  target.addEventListener("keyup", onUp);
  target.addEventListener("blur", onLost);
  target.document?.addEventListener("focusin", onFocus);

  return {
    /**
     * Run fn when the key goes down, with `repeat` again and again until it is let go, and `end` when it is let go, whatever
     * has the focus by then; `early`: also behind a loading screen. The last binding whose `when()` holds wins. Returns an
     * unbind function.
     */
    bind(code, fn, { label = "", keys = "", when, repeat = false, end, early = false } = {}) {
      const b = { code, fn, label, keys: keys || code.replace(/^(Key|Digit)/, ""), when, repeat, end, early };
      bindings.push(b);
      return () => { const i = bindings.indexOf(b); if (i >= 0) bindings.splice(i, 1); };
    },
    /** Is one of these keys down? Also true for a key that was pressed and let go since the last picture. */
    down: (...codes) => !blocked && [...held.values(), ...fresh].some(name => codes.includes(name)),
    /** Called after every picture. */
    next: () => fresh.clear(),
    /** While at least one block is active nobody walks (menus, dialogs). Returns the release function. */
    block() {
      blocked += 1;
      release();
      let open = true;
      return () => { if (open) { open = false; blocked -= 1; } };
    },
    help: () => bindings.filter(b => b.label).map(b => ({ keys: b.keys, label: b.label })),
    dispose() {
      target.removeEventListener("keydown", onDown);
      target.removeEventListener("keyup", onUp);
      target.removeEventListener("blur", onLost);
      target.document?.removeEventListener("focusin", onFocus);
      bindings.length = 0;
      ends.clear();
      release();
    },
  };
}
