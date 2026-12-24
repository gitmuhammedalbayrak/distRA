// Files that get lost on the way to the page. Whoever needs one asks for it only once, so it has to come all the same.
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { openPage, stopClock } from "./page.mjs";
import { addon, loadJSON, onProgress } from "../../distra/web/js/world3d/assets.js";
import { createMaterials } from "../../distra/web/js/world3d/materials.js";
import { TIERS } from "../../distra/web/js/world3d/quality.js";

openPage();
const clock = stopClock();
const sent = text => ({ ok: true, status: 200, text: async () => text });
const refused = status => ({ ok: false, status });
const lost = async () => { throw new TypeError("Failed to fetch"); };

let asked;                         // when a file was asked for, ms after the first time
let answer;                        // (turn) => the answer of the server, turn from 1
let n = 0;
beforeEach(() => { asked = []; });
globalThis.fetch = async () => {
  asked.push(performance.now());
  return answer(asked.length);
};
/** Asks for a new file, and says how that goes on: {value} or {error} when it has ended. */
function want(file = `test/${n += 1}.json`) {
  const job = {};
  loadJSON(file).then((value) => { job.value = value; }, (error) => { job.error = error; });
  return Object.assign(job, { file });
}
const times = () => asked.map(at => at - asked[0]);

test("a file that gets lost on the way is asked for again", async () => {
  const accidents = {
    "no line": lost,
    "the server is just starting": () => refused(502),
    "the line breaks in the middle": () => ({ ...sent(), text: lost }),
  };
  for (const [name, accident] of Object.entries(accidents)) {
    asked = [];
    answer = turn => (turn === 1 ? accident() : sent("[7]"));
    const job = want();
    await clock.pass(900);
    assert.deepEqual([asked.length, job.value], [1, undefined], name);
    await clock.pass(200);
    assert.deepEqual([asked.length, job.value], [2, [7]], name);
  }
});

test("a file that does not exist is asked for once", async () => {
  answer = () => refused(404);
  const job = want();
  await clock.settle();
  assert.match(job.error.message, /404/);
  await clock.pass(20000);
  assert.equal(asked.length, 1);
});

test("a file that never comes is given up, and the next one who wants it tries anew", async () => {
  answer = lost;
  const heard = [];
  const job = want();
  const off = onProgress(({ loaded, total }) => heard.push(total - loaded));
  await clock.pass(13900);
  assert.equal(job.error, undefined);
  await clock.pass(200);
  assert.match(job.error.message, /fetch/);
  assert.deepEqual(times(), [0, 1000, 4000, 14000]);
  assert.deepEqual(heard, [1, 0], "a new try is no progress: the loading screen would wait on and on");
  off();
  answer = () => sent("[8]");
  const later = want(job.file);
  await clock.settle();
  assert.deepEqual(later.value, [8]);
});

test("nobody waits on when the computer is back on the net", async () => {
  answer = turn => (turn < 3 ? lost() : sent("[9]"));
  const job = want();
  await clock.pass(2000);
  assert.equal(asked.length, 2);
  globalThis.dispatchEvent({ type: "online" });
  await clock.settle();
  assert.deepEqual(job.value, [9]);
});

test("whoever waits for the pictures of surfaces goes on without them when they do not come", async () => {
  answer = () => refused(404);
  let done = false;
  createMaterials({ quality: { settings: TIERS.medium } }).preload(["wall.stucco"]).then(() => { done = true; });
  await clock.settle();
  assert.ok(done);
});

test("a part of three.js that did not come is asked for under another address, and so is what it imports", async () => {
  globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
  const addresses = [];
  const gone = new Set();          // as in some browsers: nobody can have these any more
  registerHooks({
    resolve(name, context, next) {
      const address = name.startsWith("..") ? new URL(name, context.parentURL).href : "";
      return address.includes("/vendor/three/") ? { url: address, format: "module", shortCircuit: true } : next(name, context);
    },
    load(address, context, next) {
      if (!address.includes("BufferGeometryUtils")) return next(address, context);
      if (!addresses.length) gone.add(address);
      addresses.push(address);
      if (gone.has(address)) throw new TypeError("Failed to fetch dynamically imported module");
      return next(address, context);
    },
  });
  const job = {};
  addon("loaders/GLTFLoader.js").then((module) => { job.module = module; }, (error) => { job.error = error; });
  for (let i = 0; i < 400 && !job.module && !job.error; i += 1) {
    await new Promise(resolve => setImmediate(resolve));
    if (addresses.length) await clock.pass(100);
  }
  assert.ok(job.module?.GLTFLoader, job.error?.message);
  assert.equal(addresses.length, 2);
});
