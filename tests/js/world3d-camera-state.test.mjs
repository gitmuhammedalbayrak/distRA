import test from "node:test";
import assert from "node:assert/strict";
import { createCameraState } from "../../distra/web/js/world3d/camera-state.js";

test("camera state supplies the existing defaults", () => {
  assert.deepEqual(createCameraState(), {
    camMode: "fps", activeTopFloor: 0, wallViewMode: "cutaway", hideRoof: true,
    topdownZoom: 22, topdownTarget: { x: 0, z: 0 },
  });
});

test("camera state preserves saved controls and copies target coordinates", () => {
  const target = { x: 12, z: -4 };
  const state = createCameraState({ camMode: "top", activeTopFloor: 2, wallViewMode: "full", hideRoof: false, topdownZoom: 30, topdownTarget: target });
  assert.deepEqual(state, { camMode: "top", activeTopFloor: 2, wallViewMode: "full", hideRoof: false, topdownZoom: 30, topdownTarget: { x: 12, z: -4 } });
  assert.notEqual(state.topdownTarget, target);
});

test("first building supplies the initial top down target", () => {
  assert.deepEqual(createCameraState({}, { bx: 7, bz: 9 }).topdownTarget, { x: 7, z: 9 });
});
