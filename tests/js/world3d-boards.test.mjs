import test from "node:test";
import assert from "node:assert/strict";
import { shownCards, wobble, wrapText } from "../../distra/web/js/world3d/boards.js";

test("a column of the task board shows every card or says how many are missing", () => {
  assert.deepEqual(shownCards(["a", "b"]), { notes: ["a", "b"], more: 0 });
  assert.deepEqual(shownCards(undefined), { notes: [], more: 0 });
  const nine = shownCards(Array.from({ length: 9 }, (_, i) => `kart ${i}`));
  assert.equal(nine.notes.length + nine.more, 9);
  assert.equal(shownCards(["1", "2", "3", "4", "5", "6"]).more, 0);
});

test("a note keeps its tilt when the board is drawn again", () => {
  assert.equal(wobble("Fatura kes"), wobble("Fatura kes"));
  for (const t of ["", "a", "Çatıyı onar", "Liman"]) assert.ok(wobble(t) >= 0 && wobble(t) < 1);
});

test("text on a note is broken between words, long words inside, too much text ends with dots", () => {
  const measure = (s) => Array.from(s).length;
  assert.deepEqual(wrapText("Kasa sayımı yarın sabah", 11, 5, measure), ["Kasa sayımı", "yarın sabah"]);
  assert.deepEqual(wrapText("Çekoslovakyalılaştıramadıklarımız", 10, 5, measure).map(measure), [10, 10, 10, 3]);
  const cut = wrapText("bir iki üç dört beş altı yedi", 7, 2, measure);
  assert.equal(cut.length, 2);
  assert.ok(cut[1].endsWith("…") && measure(cut[1]) <= 7);
  assert.deepEqual(wrapText("", 7, 2, measure), []);
  assert.deepEqual(wrapText("👩‍👩‍👧", 0.5, 2, measure), ["👩‍👩‍👧"]);
});
