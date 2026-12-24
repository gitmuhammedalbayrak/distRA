// The stone bridge over the river: three slightly pointed arches with cut stones, breakwaters, a parapet with a raised
// middle stone and four corner posts. All sizes follow plan.bridge; the deck has the height people walk at.
import { bridgeHeight } from "../layout.js";
import { WEATHERED, patch } from "./shade.js";
import { WATER_Y, hash, lerp, smooth } from "./site.js";
import { createSolid } from "./solid.js";

const STONE = [0.93, 0.88, 0.79];
const PARAPET = 0.8;

/** Height of an arch above its springing line; t = -1..1 across the opening. */
const archAt = (t) => 0.86 * Math.sqrt(Math.max(0, 1 - t * t)) + 0.14 * (1 - Math.abs(t));

export function createBridge({ materials, plan, quality }, site, shared) {
  const { bridge } = plan;
  const detailed = quality.settings.pbr;
  const group = new THREE.Group();
  group.name = "bridge";
  const solid = createSolid();
  const half = bridge.length / 2;
  const wide = bridge.width / 2;
  const deck = (u) => bridgeHeight(bridge, bridge.z + u);

  // Openings: a wide one in the middle, two smaller ones beside it.
  const spring = WATER_Y - 0.12;
  const main = Math.min(2.5, bridge.length * 0.24);
  const side = main * 0.78;
  const pier = 0.55;
  const arches = [[0, main], [main / 2 + pier + side / 2, side], [-(main / 2 + pier + side / 2), side]]
    .map(([at, width]) => ({ at, a: width / 2, h: deck(Math.abs(at) + width * 0.2) - 0.3 - spring }));

  /** Dark and green where the water splashes, dusty under the edge of the deck. */
  const shade = (p) => lerp(0.42, 1, smooth(WATER_Y - 0.05, WATER_Y + 0.55, p.y));
  const stone = (i, k) => { const g = 0.88 + 0.22 * hash(i, k, 301); return [STONE[0] * g, STONE[1] * g * (0.985 + 0.03 * hash(i, k, 302)), STONE[2] * g * (0.96 + 0.07 * hash(i, k, 303))]; };

  // The body seen from the side, pushed through to the other face; x of the shape runs along the bridge.
  const outline = new THREE.Shape();
  const steps = detailed ? 24 : 12;
  outline.moveTo(-half, -1.3);
  for (const o of [arches[2], arches[0], arches[1]]) {
    outline.lineTo(o.at - o.a, -1.3);
    for (let i = 0; i <= steps; i += 1) { const t = (2 * i) / steps - 1; outline.lineTo(o.at + o.a * t, spring + o.h * archAt(t)); }
    outline.lineTo(o.at + o.a, -1.3);
  }
  outline.lineTo(half, -1.3);
  for (let i = steps; i >= 0; i -= 1) { const u = half * ((2 * i) / steps - 1); outline.lineTo(u, deck(u) - 0.012); }
  // Shape (along, up) and depth (across) become z, y and x of the world.
  const turn = new THREE.Matrix4().set(0, 0, 1, bridge.x - wide, 0, 1, 0, 0, 1, 0, 0, bridge.z, 0, 0, 0, 1);
  solid.add("wall", new THREE.ExtrudeGeometry(outline, { depth: wide * 2, bevelEnabled: false, curveSegments: 1 }), { matrix: turn, tint: STONE, shade });

  // Wedge stones around the openings, standing out from the wall a little.
  if (detailed) {
    arches.forEach((o, k) => {
      const n = Math.max(9, Math.round((o.a * 2 + o.h) / 0.27) | 1);
      const point = (i, grow) => {
        const t = -Math.cos((Math.PI * i) / n);
        const p = [o.a * t, o.h * archAt(t)];
        const e = 0.01;
        const q = [o.a * Math.max(-1, t - e), o.h * archAt(Math.max(-1, t - e))];
        const r = [o.a * Math.min(1, t + e), o.h * archAt(Math.min(1, t + e))];
        const l = Math.hypot(r[0] - q[0], r[1] - q[1]);
        return [o.at + p[0] - ((r[1] - q[1]) / l) * grow, spring + p[1] + ((r[0] - q[0]) / l) * grow];
      };
      for (let i = 0; i < n; i += 1) {
        const s = new THREE.Shape();
        const gap = 0.012;
        const [a, b, c, d] = [point(i + gap, 0), point(i + 1 - gap, 0), point(i + 1 - gap, 0.27), point(i + gap, 0.27)];
        s.moveTo(...a);
        s.lineTo(...b);
        s.lineTo(...c);
        s.lineTo(...d);
        for (const face of [-1, 1]) {
          const m = turn.clone().setPosition(bridge.x + (face < 0 ? -wide - 0.035 : wide - 0.2), 0, bridge.z);
          solid.add("block", new THREE.ExtrudeGeometry(s, { depth: 0.235, bevelEnabled: false }), { matrix: m, tint: stone(i, k), shade, shift: i * 0.37 + k });
        }
      }
    });
    // Breakwaters: pointed against the current on one side, blunt on the other, with a sloping cap.
    for (const o of [arches[1], arches[2]]) {
      const at = Math.sign(o.at) * (main / 2 + pier / 2);
      const top = spring + arches[0].h * 0.62;
      for (const face of [-1, 1]) {
        const r = pier * 0.5 + 0.04;
        const geo = new THREE.CylinderGeometry(r, r * 1.08, top + 1.3, face < 0 ? 3 : 10, 1);
        const m = new THREE.Matrix4().makeTranslation(bridge.x + face * (wide + (face < 0 ? 0.08 : 0)), (top - 1.3) / 2, bridge.z + at)
          .multiply(new THREE.Matrix4().makeRotationY(-Math.PI / 2)).multiply(new THREE.Matrix4().makeScale(1, 1, face < 0 ? 1.5 : 1));
        solid.add("block", geo, { matrix: m, tint: stone(3, at > 0 ? 1 : 2), shade });
        const cap = new THREE.ConeGeometry(r * 1.12, 0.2, face < 0 ? 3 : 10, 1);
        solid.add("block", cap, { matrix: m.clone().setPosition(bridge.x + face * (wide + (face < 0 ? 0.08 : 0)), top + 0.1, bridge.z + at), tint: stone(5, at > 0 ? 1 : 2) });
      }
    }
  }

  /** A slab that follows the deck through the places us along the bridge: cross section [x0, x1] and heights above the deck. */
  function slab(key, us, x0, x1, y0, y1, opts, chamfer = 0) {
    const pos = [];
    const at = (u, x, y) => [bridge.x + x, deck(u) + y, bridge.z + u];
    const ring = (u) => (chamfer
      ? [at(u, x0, y0), at(u, x1, y0), at(u, x1, y1 - chamfer), at(u, x1 - chamfer, y1), at(u, x0 + chamfer, y1), at(u, x0, y1 - chamfer)]
      : [at(u, x0, y0), at(u, x1, y0), at(u, x1, y1), at(u, x0, y1)]);
    const rings = us.map(ring);
    const tri = (...pts) => pts.forEach(p => pos.push(...p));
    rings.slice(1).forEach((b, k) => {
      const a = rings[k];
      for (let i = 0; i < a.length; i += 1) { const j = (i + 1) % a.length; tri(a[i], b[j], b[i], a[i], a[j], b[j]); }
    });
    const [a, b] = [rings[0], rings.at(-1)];
    for (let i = 1; i + 1 < a.length; i += 1) { tri(a[0], a[i + 1], a[i]); tri(b[0], b[i], b[i + 1]); }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    solid.add(key, geo, opts);
  }
  const n = detailed ? 8 : 4;
  for (const face of [-1, 1]) {
    const mid = face * (wide - 0.12);
    const joint = detailed ? 0.005 : 0;
    /** Darker at the foot, and in the joints, which the shadow map is too coarse for. */
    const worn = (p, q) => {
      const up = p.y - deck(p.z - bridge.z);
      return lerp(0.72, 1, smooth(0, 0.35, up)) * (Math.abs(q.z) > 0.9 && up < PARAPET + 0.01 ? 0.25 : 1);
    };
    for (let i = 0; i < n; i += 1) {
      const [u0, u1] = [i, i + 1].map(k => (-1 + (2 * k) / n) * (half - 0.16));
      const between = detailed ? [(u0 + u1) / 2] : [];
      const us = [u0 + joint, ...between, u1 - joint];
      const top = PARAPET + (i === n / 2 - 1 || i === n / 2 ? 0.12 : 0);
      const opts = { tint: stone(i, face + 9), shift: i * 0.73 + face };
      slab("block", us, mid - 0.1, mid + 0.1, -0.02, top, { ...opts, shade: worn }, 0.045);
      // Mortar fills the joints: the same shape, a little smaller all around.
      if (detailed) slab("block", [u0, ...between, u1], mid - 0.093, mid + 0.093, -0.02, top - 0.007, { tint: [0.5, 0.46, 0.4], shade: worn }, 0.045);
      // Course under the parapet, outside.
      slab("block", us, face * wide - (face > 0 ? 0.05 : 0.07), face * wide + (face > 0 ? 0.07 : 0.05), -0.1, 0.02, opts);
    }
    for (const end of [-1, 1]) {
      const u = end * (half - 0.02);
      const y = deck(u);
      const x = bridge.x + mid;
      const z = bridge.z + u;
      const tint = stone(end + 4, face + 20);
      solid.box("block", [x - 0.17, y - 0.5, z - 0.17], [x + 0.17, y + 0.98, z + 0.17], { tint, shade: (p) => lerp(0.7, 1, smooth(0, 0.4, p.y)) });
      solid.box("block", [x - 0.2, y + 0.98, z - 0.2], [x + 0.2, y + 1.05, z + 0.2], { tint });
      solid.add("block", new THREE.SphereGeometry(0.15, detailed ? 14 : 8, detailed ? 9 : 5).scale(1, 1.1, 1), { matrix: new THREE.Matrix4().makeTranslation(x, y + 1.17, z), tint });
    }
  }
  // The deck itself: setts like the street, running out level with it at both ends.
  const RAMP = 0.45;
  const us = [-half - RAMP, ...Array.from({ length: steps + 1 }, (_, i) => (-1 + (2 * i) / steps) * half), half + RAMP];
  const pos = [];
  const nor = [];
  us.slice(1).forEach((u1, i) => {
    const u0 = us[i];
    const y = (u) => (Math.abs(u) > half + 0.01 ? 0.012 : deck(u));
    const slope = (u) => { const d = (y(Math.min(u + 0.2, us.at(-1))) - y(Math.max(u - 0.2, us[0]))) / 0.4; return [0, 1, -d]; };
    for (const [u, x] of [[u0, -1], [u1, -1], [u1, 1], [u0, -1], [u1, 1], [u0, 1]]) {
      pos.push(bridge.x + x * (wide - 0.22), y(u), bridge.z + u);
      nor.push(...slope(u));
    }
  });
  const top = new THREE.BufferGeometry();
  top.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  top.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  solid.add("deck", top);

  const own = (name, opts = {}) => {
    const mat = materials.surface(name, { variant: "bridge", ...opts });
    mat.vertexColors = true;
    return mat;
  };
  const weathered = (mat) => patch(mat, "bridge-stone", { uNoise: shared.uNoise }, WEATHERED);
  solid.build(group, {
    wall: weathered(own("wall.ashlar")),
    block: weathered(own("wall.stucco", { tint: 0xc9bda6, roughness: 0.95 })),
    deck: shared.cobbles,
  });
  group.children.forEach(m => { if (m.name === "deck") m.castShadow = false; });
  return { group, dispose() { group.children.forEach(m => m.geometry.dispose()); } };
}
