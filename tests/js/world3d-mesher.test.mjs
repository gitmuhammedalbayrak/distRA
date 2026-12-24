// The faces from which walls are made.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
const { triangulate } = await import("../../distra/web/js/world3d/buildings/mesher.js");

const hole = (a0, a1, b0, b1) => [[a0, b0], [a0, b1], [a1, b1], [a1, b0]];
const area = ([p, q, r]) => ((q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1])) / 2;

test("a wall with windows and a door in one line has no point in the middle of an edge, where light would shine through", () => {
  for (const windows of [[1], [1, 3], [1, 3, 5, 7], [0.5, 2, 3.5, 5, 6.5, 8]]) {
    const outline = [[0, 0], [9.4, 0], [9.4, 2.1], [9.9, 2.1], [9.9, 0], [10, 0], [10, 3.4], [0, 3.4]];   // with a door at the right
    const holes = windows.map(a => hole(a, a + 1, 0.9, 2.1));
    const points = [outline, ...holes].flat();
    const faces = triangulate(outline, holes).map(t => t.map(i => points[i]));
    assert.ok(faces.every(t => area(t) > 0), "all look at the viewer");
    const whole = 10 * 3.4 - 0.5 * 2.1 - windows.length * 1.2;
    assert.ok(Math.abs(faces.reduce((sum, t) => sum + area(t), 0) - whole) < 1e-9, "they cover the wall once");
    for (const t of faces) {
      t.forEach((p, i) => {
        const q = t[(i + 1) % 3];
        const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
        for (const v of points) {
          const along = ((v[0] - p[0]) * (q[0] - p[0]) + (v[1] - p[1]) * (q[1] - p[1])) / l;
          const away = Math.abs((v[0] - p[0]) * (q[1] - p[1]) - (v[1] - p[1]) * (q[0] - p[0])) / l;
          assert.ok(away > 1e-5 || along < 1e-4 || along > l - 1e-4, `${v} lies on the edge ${p} to ${q}`);
        }
      });
    }
  }
});
