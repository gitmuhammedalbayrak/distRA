import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { createInput } from "../../distra/web/js/world3d/input.js";
import { openPage, press } from "./page.mjs";

function keyboard(covered) {
  const target = new EventTarget();
  const input = createInput(target, covered);
  const key = (type, code, more = {}) => target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { code, ...more }));
  return { input, target, press: (code, more) => key("keydown", code, more), release: (code, more) => key("keyup", code, more) };
}

/** Where a keyboard has its letters: position -> letter. */
const layout = (...rows) => Object.fromEntries(["KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight",
  "KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Backslash", "KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash"]
  .flatMap((codes, i) => codes.split(" ").map((code, n) => [code, [...rows[i]][n]])));
const KEYBOARDS = {
  "Turkish Q": layout("qwertyuıopğü", "asdfghjklşi,", "zxcvbnmöç."),
  "Turkish F": layout("fgğıodrnhpqw", "uieaütkmlyşx", "jövcçzsb.,"),
  Russian: layout("йцукенгшщзхъ", "фывапролджэ\\", "ячсмитьбю."),
  Greek: layout(";ςερτυθιοπ[]", "ασδφγηξκλ΄'\\", "ζχψωβνμ,./"),
  Hebrew: layout("/'קראטוןםפ][", "שדגכעיחלךף,\\", "זסבהנמצתץ."),
};
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

test("a key that was pressed and let go between two pictures counts for one picture", () => {
  const { input, press, release } = keyboard();
  press("Space");
  release("Space");
  assert.equal(input.down("Space"), true);
  input.next();
  assert.equal(input.down("Space"), false);
});

test("the row of digits means digits, also where it types letters", () => {
  const { input, press } = keyboard();
  const chosen = [];
  for (const code of ["Digit2", "Digit7", "Digit9", "Digit0"]) input.bind(code, () => chosen.push(code));
  for (const [code, key] of [["Digit2", "é"], ["Digit7", "è"], ["Digit9", "ç"], ["Digit0", "à"]]) press(code, { key });      // France
  assert.deepEqual(chosen, ["Digit2", "Digit7", "Digit9", "Digit0"]);
});

test("a held key stays down until it is let go", () => {
  const { input, press, release } = keyboard();
  press("KeyW");
  input.next();
  input.next();
  assert.equal(input.down("KeyS", "KeyW"), true);
  release("KeyW");
  assert.equal(input.down("KeyW"), false);
});

test("behind the loading screen only the way out works; whoever still holds a key when it goes walks on", () => {
  let covered = true;
  const { input, press } = keyboard(() => covered);
  const done = [];
  input.bind("KeyX", () => done.push("edit"));
  input.bind("KeyM", () => done.push("2D"), { early: true });
  for (const code of ["KeyX", "KeyM", "KeyW"]) press(code);
  assert.deepEqual([done, input.down("KeyW")], [["2D"], false]);
  covered = false;
  press("KeyX");
  press("KeyW", { repeat: true });
  assert.deepEqual([done, input.down("KeyW")], [["2D", "edit"], true]);
});

test("nobody walks while a window blocks the keys, and not right after it either", () => {
  const { input, press } = keyboard();
  press("KeyW");
  const free = input.block();
  assert.equal(input.down("KeyW"), false);
  press("KeyW");
  free();
  assert.equal(input.down("KeyW"), false);
});

test("the newest action whose condition holds gets the key, once per press", () => {
  const { input, press } = keyboard();
  const said = [];
  let open = true;
  input.bind("Escape", () => said.push("page"));
  const off = input.bind("Escape", () => said.push("window"), { when: () => open });
  press("Escape");
  press("Escape", { repeat: true });
  open = false;
  press("Escape");
  off();
  assert.deepEqual(said, ["window", "page"]);
  assert.equal(input.down("Escape"), false, "an action does not count as a held key");
  press("Escape", { ctrlKey: true });
  assert.equal(said.length, 2, "shortcuts of the browser stay with the browser");
});

test("only an action that asks for it goes on while its key is held", () => {
  const { input, press, release } = keyboard();
  const steps = { once: 0, on: 0 };
  input.bind("KeyR", () => { steps.once += 1; });
  input.bind("ArrowLeft", () => { steps.on += 1; }, { repeat: true });
  for (const code of ["KeyR", "ArrowLeft"]) {
    press(code);
    press(code, { repeat: true });
    press(code, { repeat: true });
    release(code);
  }
  assert.deepEqual(steps, { once: 1, on: 3 });
});

test("the letter in the hint is the one that counts, with Shift and Caps Lock too, wherever a Turkish keyboard has it", () => {
  for (const name of ["Turkish Q", "Turkish F"]) {
    const { input, press, release } = keyboard();
    const ran = [];
    for (const letter of LETTERS) input.bind(`Key${letter}`, () => ran.push(letter));
    for (const [code, letter] of Object.entries(KEYBOARDS[name])) {
      const own = LETTERS.includes(letter.toUpperCase()) ? [letter.toUpperCase()] : letter === "i" ? ["I"] : [];
      for (const key of [letter, letter.toLocaleUpperCase("tr")]) {
        ran.length = 0;
        press(code, { key });
        release(code, { key });
        assert.deepEqual(ran, own, `${name}: ${key} at ${code}`);
      }
    }
    for (const letter of LETTERS.replace("I", "")) assert.ok(Object.values(KEYBOARDS[name]).includes(letter.toLowerCase()), `${name} has ${letter}`);
  }
});

test("a keyboard without Latin letters goes by the positions, and so does one that tells no letter", () => {
  for (const name of ["Russian", "Greek", "Hebrew"]) {
    const { input, press, release } = keyboard();
    for (const [code, key] of Object.entries(KEYBOARDS[name]).filter(([c]) => c.startsWith("Key"))) {
      press(code, { key });
      assert.ok(input.down(code), `${name}: ${key} at ${code}`);
      release(code, { key: key.toUpperCase() });
      input.next();
      assert.ok(!input.down(code));
    }
  }
  const { input, press } = keyboard();
  press("KeyW", { key: "Process" });       // an input method for Chinese or Japanese is at work
  press("KeyA", { key: "Dead" });
  press("ShiftLeft", { key: "Shift" });
  press("Digit1", { key: "!" });
  assert.ok(["KeyW", "KeyA", "ShiftLeft", "Digit1"].every(code => input.down(code)));
});

test("one walks with the letters W A S D, and stops when the key is let go, whatever it would type by then", () => {
  for (const [name, code, key, later] of [["Turkish Q", "KeyW", "w", "W"], ["Turkish Q", "KeyW", "W", "w"], ["Turkish F", "BracketRight", "w", "W"], ["Turkish F", "KeyM", "S", "s"], ["Turkish F", "KeyY", "d", "€"], ["Russian", "KeyA", "ф", "a"]]) {
    const { input, press, release } = keyboard();
    const way = LETTERS.includes(key.toUpperCase()) ? `Key${key.toUpperCase()}` : code;
    press(code, { key });
    press(code, { key: later, repeat: true, ctrlKey: true });
    input.next();
    assert.ok(input.down(way), `${name}: ${key}`);
    release(code, { key: later, ctrlKey: true });
    assert.ok(!input.down("KeyW", "KeyA", "KeyS", "KeyD"), `${name}: ${key}, then ${later}`);
  }
  const { input, press, release } = keyboard();
  press("KeyG", { key: "ü" });
  assert.ok(!input.down("KeyG"), "the G of a Turkish F keyboard is elsewhere");
  press("KeyW", { key: "w" });
  press("MetaLeft", { key: "Meta" });
  release("MetaLeft", { key: "Meta" });      // on a Mac W may have been let go meanwhile, and nobody has told
  input.next();
  assert.ok(!input.down("KeyW"));
});

test("what lasts as long as its key is down ends with this key, or when nobody can tell any more", () => {
  const { input, target, press, release } = keyboard();
  const said = [];
  input.bind("KeyN", () => said.push("begins"), { end: () => said.push("ends") });
  const talk = (...rest) => { said.length = 0; press("KeyI", { key: "n" }); press("KeyI", { key: "n", repeat: true }); rest.forEach(run => run()); return said.join(" "); };
  assert.equal(talk(), "begins");
  assert.equal(talk(() => release("KeyN", { key: "z" })), "begins", "that is the Z of this keyboard");
  assert.equal(talk(() => release("KeyI", { key: "N", altKey: true }), () => release("KeyI", { key: "n" })), "begins ends");
  assert.equal(talk(() => target.dispatchEvent(new Event("blur")), () => release("KeyI", { key: "n" })), "begins ends");
  assert.equal(talk(() => release("MetaLeft", { key: "Meta" })), "begins ends");
  assert.equal(talk(() => input.block(), () => release("KeyI", { key: "n" })), "begins ends", "also under a window");
});

test("a tap on N switches the microphone; held down it is on until the key is let go, wherever the keyboard has its N", async (t) => {
  globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
  const body = openPage();
  const { createVoice } = await import("../../distra/web/js/world3d/voice3d.js");
  const { createBus } = await import("../../distra/web/js/world3d/world.js");
  let open = false;
  const track = { stop() { open = false; } };
  const mediaDevices = { getUserMedia: async () => { open = true; return { getAudioTracks: () => [track], getTracks: () => [track] }; } };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaDevices, userActivation: { hasBeenActive: false } } });
  const { input, press, release } = keyboard();
  const voice = createVoice({
    bus: createBus(), input, chat: { tools: body }, player: { position: { x: 0, z: 0 }, roomId: "ofis" }, people: { find: () => null, list: () => [] },
    sync: { connected: true, asleep: false, room: "ofis", you: "ayla", voice: {}, presence: new Map() }, social: { isSilenced: () => false }, toast() {}, api: async () => ({}),
  });
  t.after(() => voice.dispose());
  const on = async () => { await new Promise(done => setTimeout(done, 5)); return open; };
  for (const code of ["KeyN", "KeyI"]) {           // of a Turkish Q and of a Turkish F keyboard
    press(code, { key: "n" });
    release(code, { key: "n" });
    assert.equal(await on(), true, "a tap: on");
    press(code, { key: "n" });
    release(code, { key: "n" });
    assert.equal(await on(), false, "another tap: off");
    press(code, { key: "n" });
    assert.equal(await on(), true);
    await new Promise(done => setTimeout(done, 380));
    release(code, { key: "N", ctrlKey: true });
    assert.equal(await on(), false, "held, then let go");
  }
});

test("a switch or a slider that has the focus keeps only its own keys: letters and Esc go to the city", (t) => {
  const page = openPage();
  const input = createInput();
  t.after(() => input.dispose());
  const done = [];
  for (const code of ["Escape", "KeyO", "Space"]) input.bind(code, () => done.push(code));
  /** What the city hears while such a field has the focus. */
  const heard = (type) => {
    const field = Object.assign(document.createElement("input"), { type });
    page.append(field);
    field.focus();
    done.length = 0;
    for (const code of ["Escape", "KeyO", "Space", "KeyW", "ArrowLeft"]) press(code);
    const held = ["KeyW", "ArrowLeft"].filter(code => input.down(code));
    input.next();
    return [...done, ...held];
  };
  assert.deepEqual(heard("checkbox"), ["Escape", "KeyO", "KeyW", "ArrowLeft"]);
  assert.deepEqual(heard("range"), ["Escape", "KeyO", "KeyW"]);
  assert.deepEqual(heard("text"), []);
});

test("no other part of the page looks for the position of a letter", () => {
  const folder = new URL("../../distra/web/js/world3d/", import.meta.url);
  for (const file of readdirSync(folder, { recursive: true }).map(String).filter(f => f.endsWith(".js"))) {
    assert.doesNotMatch(readFileSync(new URL(file.replaceAll("\\", "/"), folder), "utf8"), /\.code\b[^\n]*Key[A-Z]\b/, file);
  }
});
