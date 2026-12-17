import test from "node:test";
import assert from "node:assert/strict";
import { createSceneLifecycle } from "../../distra/web/js/world3d/lifecycle.js";

test("stop invalidates pending scene initialization", () => {
  const lifecycle = createSceneLifecycle();
  const token = lifecycle.begin();
  lifecycle.stop();
  assert.equal(lifecycle.isCurrent(token), false);
});

test("cleanup runs once on stop and once for each scene", () => {
  const lifecycle = createSceneLifecycle();
  let cleanups = 0;
  const first = lifecycle.begin();
  assert.equal(lifecycle.setCleanup(first, () => { cleanups += 1; }), true);
  lifecycle.stop();
  lifecycle.stop();
  assert.equal(cleanups, 1);

  const second = lifecycle.begin();
  assert.equal(lifecycle.setCleanup(second, () => { cleanups += 1; }), true);
  lifecycle.begin(); // beginning a replacement tears down the old scene
  assert.equal(cleanups, 2);
});

test("late cleanup registration is immediately run", () => {
  const lifecycle = createSceneLifecycle();
  const token = lifecycle.begin();
  lifecycle.stop();
  let cleanups = 0;
  assert.equal(lifecycle.setCleanup(token, () => { cleanups += 1; }), false);
  assert.equal(cleanups, 1);
});
