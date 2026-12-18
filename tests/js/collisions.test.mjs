import test from "node:test";
import assert from "node:assert/strict";
import { createCollisionWorld } from "../../distra/web/js/world3d/collisions.js";

test("player clears the nearest face while retaining tangential movement", () => {
  const { addCollider, resolveXZ } = createCollisionWorld();
  addCollider(0, 3, 0, 2);
  assert.deepEqual(resolveXZ(0.1, 1, 0), [-0.35, 1]);
  assert.deepEqual(resolveXZ(1, 2.2, 0), [1, 2.35]);
  assert.deepEqual(resolveXZ(1, 1, 5), [1, 1]);
});

test("raised obstacles collide at head height and stay local to their scene", () => {
  const { addCollider, resolveXZ } = createCollisionWorld();
  addCollider(0, 3, 0, 2, 3, 4);
  assert.deepEqual(resolveXZ(1, 0, 1), [1, 0]);
  assert.deepEqual(resolveXZ(1, 0, 2), [1, -0.35]);
  assert.deepEqual(createCollisionWorld().resolveXZ(1, 0, 2), [1, 0]);
});
