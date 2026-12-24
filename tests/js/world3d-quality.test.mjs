import test from "node:test";
import assert from "node:assert/strict";
import { TIERS, chosenQuality, createQuality, tierForDriver } from "../../distra/web/js/world3d/quality.js";

globalThis.document = { hidden: false };
const memory = () => {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
};

/**
 * A computer that needs `fixed` ms for every picture and, side by side with it, `pixels` ms for the points of a picture as fine
 * as the page (the square of the ratio), in front of a screen with `hz` pictures per second. ahead: it may begin the next
 * picture before the last one is on the screen, as most do. Draws for `minutes`, returns how often the size changed.
 */
function watch(q, { fixed = () => 4, pixels = () => 4, hz = 60, ahead = true }, minutes = 5) {
  const beat = 1000 / hz;
  let n = 600;                   // beats of the screen so far
  let done = n * beat;
  let changes = 0;
  const end = n + minutes * 60 * hz;
  const off = q.on(() => { changes += 1; });
  while (n < end) {
    done = Math.max(done, n * beat) + Math.max(fixed(q), pixels(q) * q.pixelRatio ** 2);
    n = Math.max(n + 1, Math.ceil(done / beat - (ahead ? 1 : 0) - 1e-6));
    q.frame(n * beat);
  }
  off();
  return changes;
}
const build = (options, device = 2) => { globalThis.devicePixelRatio = device; return createQuality({ search: "", storage: memory(), ...options }); };

test("the graphics card decides about the level, a choice of the user comes first", () => {
  const cards = { "ANGLE (NVIDIA, GeForce RTX 3060)": "high", "Apple M2": "high", "ANGLE (Intel, Iris(R) Xe Graphics)": "medium", "Google SwiftShader": "low", llvmpipe: "low", "Mali-G78": "medium", "": "medium" };
  for (const [name, tier] of Object.entries(cards)) assert.equal(tierForDriver(name), tier, name);
  assert.equal(tierForDriver("Apple M2", { mobile: true }), "medium");
  const storage = memory();
  assert.equal(chosenQuality("", storage), "auto");
  storage.setItem("distra.quality", "low");
  assert.equal(chosenQuality("", storage), "low");
  assert.equal(chosenQuality("?quality=high", storage), "high");
  assert.equal(chosenQuality("?quality=nonsense", storage), "low");
});

test("a strong card draws every pixel of a fine screen", () => {
  const q = build({ driver: "GeForce RTX 3060" });
  assert.equal(watch(q, { pixels: () => 2 }), 0);
  assert.deepEqual([q.tier, q.pixelRatio], ["high", 2]);
});

test("a card that is too weak for a very fine picture gets a slightly coarser one, and runs smoothly", () => {
  for (const pixels of [4.6, 5.5, 6.5, 7.5, 9, 11, 14]) {
    for (const ahead of [true, false]) {
      for (const hz of [60, 120]) {
        const q = build({ driver: "Apple M1" });
        const changes = watch(q, { pixels: () => pixels, ahead, hz }, 4.9);
        const about = `${pixels} ms, ${hz} Hz, ${ahead}: ${q.fps.toFixed(1)} at ${q.pixelRatio}, ${changes} changes in five minutes`;
        assert.ok(q.fps >= 47 || q.pixelRatio <= 1, about);
        assert.ok(q.pixelRatio > Math.sqrt(1000 / 60 / pixels) * 0.8, about);
        assert.equal(q.tier, "high");
        assert.ok(changes <= 9, about);
      }
    }
  }
});

test("a picture as coarse as the page is kept while it runs passably", () => {
  const q = build({ driver: "Iris Xe" }, 1);
  assert.equal(watch(q, { pixels: () => 28 }), 0);          // 36 pictures per second
  assert.equal(q.pixelRatio, 1);
});

test("where the picture is not what takes the time it stays sharp", () => {
  for (const slow of [{ fixed: () => 30 }, { hz: 30 }]) {
    const q = build({ driver: "GeForce GTX 1060" });
    const changes = watch(q, slow);
    assert.deepEqual([q.tier, q.pixelRatio], ["high", 2]);
    assert.ok(changes <= 12, `${changes} changes in five minutes`);
  }
});

test("a computer that stays slow gets a simpler world, and starts with it the next time", () => {
  const storage = memory();
  const load = { fixed: q => ({ high: 90, medium: 60, low: 25 }[q.tier]) };
  const q = build({ driver: "GeForce 940MX", storage });
  watch(q, load, 0.4);
  assert.notEqual(q.tier, "high");
  watch(q, load, 1);
  assert.equal(q.tier, "low");
  // Only the work for a picture gets less. Light, shadows and materials stay as they are until the next opening: rooms and
  // people that come later have to match those that are there.
  const { label, minPixelRatio, post, shadowEvery, humanFps, fullHumans } = TIERS.low;
  assert.deepEqual(q.settings, { ...TIERS.high, label, minPixelRatio, post, shadowEvery, humanFps, fullHumans });
  const next = build({ driver: "GeForce 940MX", storage });
  assert.deepEqual([next.tier, next.settings], ["low", TIERS.low]);
  assert.equal(build({ driver: "GeForce RTX 4070", storage }).tier, "high");    // another card in this computer
  q.choose("auto");
  assert.equal(build({ driver: "GeForce 940MX", storage }).tier, "high");       // asked for a new try
});

test("a level that the user has chosen is kept however slow it is", () => {
  const storage = memory();
  storage.setItem("distra.quality", "high");
  const q = build({ driver: "Google SwiftShader", storage });
  watch(q, { fixed: () => 100 }, 1);
  assert.equal(q.tier, "high");
});

test("without a graphics card the picture gets as coarse as it must", () => {
  const q = build({ driver: "Google SwiftShader" }, 1);
  assert.equal(q.pixelRatio, 0.75);
  watch(q, { fixed: () => 20, pixels: () => 220 });         // eight pictures per second at first
  assert.equal(q.pixelRatio, TIERS.low.minPixelRatio);
  assert.ok(q.fps > 17, `${q.fps}`);
});

test("after a load that passes the picture is sharp again", () => {
  const q = build({ driver: "GeForce RTX 3060" });
  watch(q, { pixels: () => 9 }, 0.5);
  assert.ok(q.pixelRatio < 1.7);
  watch(q, { pixels: () => 2 }, 2);
  assert.equal(q.pixelRatio, 2);
});

test("a page that slept is not taken for a slow one", () => {
  const q = build({ driver: "GeForce RTX 3060" });
  let now = 1e4;
  for (let i = 0; i < 40; i += 1) {
    for (let k = 0; k < 100; k += 1) q.frame(now += 16.7);
    q.frame(now += 60000);
  }
  assert.deepEqual([q.tier, q.pixelRatio], ["high", 2]);
});
