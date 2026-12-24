// Stone rings around the trees of the square: a seat of hewn stone around the planes, a low edge around smaller trees.
import { WEATHERED, patch } from "./shade.js";
import { clamp01, hash, lerp, smooth } from "./site.js";
import { createSolid } from "./solid.js";

const STONE = [1, 0.97, 0.9];
const EARTH = [0.2, 0.155, 0.115];
const JOINT = 0.012;      // metres over which a stone gets dark towards its neighbour

/** Ring with sharp edges and round sides. profile: cross section as [radius, height], counterclockwise. */
function turned(profile, angles) {
  const pos = [];
  const nor = [];
  profile.forEach(([r0, y0], i) => {
    const [r1, y1] = profile[(i + 1) % profile.length];
    const long = Math.hypot(r1 - r0, y1 - y0);
    const [out, up] = [(y1 - y0) / long, (r0 - r1) / long];
    angles.slice(1).forEach((b, k) => {
      const a = angles[k];
      for (const [t, r, y] of [[a, r0, y0], [b, r0, y0], [b, r1, y1], [a, r0, y0], [b, r1, y1], [a, r1, y1]]) {
        pos.push(Math.sin(t) * r, y, Math.cos(t) * r);
        nor.push(Math.sin(t) * out, up, Math.cos(t) * out);
      }
    });
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  return geo;
}

export function createRings({ materials, quality }, site, shared) {
  const detailed = quality.settings.pbr;
  const group = new THREE.Group();
  group.name = "tree rings";
  const solid = createSolid();

  site.rings.forEach((ring, n) => {
    const { r, top, wide } = ring;
    const matrix = new THREE.Matrix4().makeTranslation(ring.x, 0, ring.z);
    /** One course of `count` stones; `from` turns it, so that joints do not lie above each other. */
    function course(profile, count, from) {
      const edge = (JOINT * count) / (2 * Math.PI * r);
      const cuts = detailed ? [0, edge, 1 / 3, 2 / 3, 1 - edge] : [0, 0.5];
      const angles = Array.from({ length: count }, (_, i) => cuts.map(c => i + c)).flat().concat(count).map(a => ((a + from) / count) * 2 * Math.PI);
      const shade = (p) => {
        const at = (Math.atan2(p.x - ring.x, p.z - ring.z) / (2 * Math.PI)) * count - from + 2 * count + 1e-4;
        const beside = Math.min(at % 1, 1 - (at % 1)) / edge;
        // Dirt gathers at the foot and splashes up a hand's breadth.
        return (0.86 + 0.24 * hash(Math.floor(at) % count, n, 321)) * (detailed ? lerp(0.3, 1, clamp01(beside)) : 1) * lerp(0.62, 1, smooth(0, 0.16, p.y));
      };
      solid.add("stone", turned(profile, angles), { matrix, tint: STONE, shade, shift: n * 0.7 + from });
    }
    if (ring.seat) {
      const under = top - 0.095;
      course([[r - wide + 0.05, -0.04], [r - 0.045, -0.04], [r - 0.045, under], [r - wide + 0.05, under]], 11, 0);
      course([[r - wide, under], [r - 0.012, under], [r, under + 0.012], [r, top - 0.022], [r - 0.022, top], [r - wide, top]], 9, 0.4);
    } else course([[r - wide, -0.04], [r, -0.04], [r, top - 0.03], [r - 0.03, top], [r - wide + 0.015, top], [r - wide, top - 0.015]], 8, 0);
    const earth = new THREE.ConeGeometry(r - wide + 0.02, 0.07, detailed ? 24 : 12, 1, true);
    solid.add("stone", earth.translate(0, ring.earth + 0.035, 0), { matrix, tint: EARTH });
  });
  const stone = materials.surface("wall.stucco", { variant: "tree-ring", tint: 0xc9bda6, roughness: 0.95 });
  stone.vertexColors = true;
  solid.build(group, { stone: patch(stone, "bridge-stone", { uNoise: shared.uNoise }, WEATHERED) });
  return { group, dispose() { group.children.forEach(m => m.geometry.dispose()); } };
}
