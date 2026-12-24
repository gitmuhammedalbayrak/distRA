// Soft dark patches where things touch the ground. They stand in for the daylight that a trunk, a bench or a planter
// keeps away from the ground beside it, which no shadow map shows; at low quality they are the only shadows of small things.
import { evenShade } from "../materials.js";
import { after, instead, patch } from "./shade.js";

/** One patch: half sizes of the thing, width of the soft edge around it, darkness at the foot. */
const spot = (x, z, halfX, halfZ, soft, dark, turn = 0) => ({ x, z, halfX, halfZ, soft, dark, turn });
/** Around a trunk the patch is a ring: it is drawn in front of the ground, so under the trunk it would blacken its foot. */
const ring = ({ x, z, trunk }) => spot(x, z, -0.9 * trunk, -0.9 * trunk, 0.35 + trunk * 1.5, 0.62);

function patches(site) {
  const f = site.fountain;
  const s = site.stop;
  return [
    ...site.trees.map(t => (t.kind === "erguvan" ? spot(t.x, t.z, 0.12, 0.12, 0.6, 0.62) : ring(t))),   // this one has several thin stems
    ...site.lamps.map(l => spot(l.x, l.z, 0.09, 0.09, 0.3, 0.6)),
    ...site.benches.map(b => spot(b.x, b.z, 0.72, 0.1, 0.42, 0.5, b.turn)),
    ...site.bins.map(b => spot(b.x, b.z, 0.1, 0.1, 0.32, 0.6)),
    ...site.planters.map(p => spot(p.x, p.z, 0.36, 0.36, 0.3, 0.62)),
    ...site.rings.flatMap(({ x, z, r, seat }) => [0, Math.PI / 4].map(turn => spot(x, z, r * 0.72, r * 0.72, seat ? 0.75 : 0.4, 0.45, turn))),
    ...site.hedges.map(h => spot(h.x, h.z, 0.45, 0.1, 0.45, 0.42, h.turn)),
    ...site.bushes.filter(b => !b.up).map(b => spot(b.x, b.z, 0.12 * b.s, 0.12 * b.s, 0.75 * b.s, 0.5)),
    spot(site.signpost.x, site.signpost.z, 0.05, 0.05, 0.26, 0.55), spot(site.post.x, site.post.z, 0.05, 0.05, 0.26, 0.55),
    spot(f.x, f.z, 1.55, 1.55, 0.9, 0.5), spot(f.x, f.z, 1.55, 1.55, 0.9, 0.5, Math.PI / 4),
    spot(s.x - 0.3, s.z + 0.4, 1.4, 0.05, 0.5, 0.34), spot(s.x + 1.9, s.z + 0.02, 0.05, 0.58, 0.3, 0.45),
    spot(s.x + 2.75, s.z - 0.72, 0.03, 0.03, 0.2, 0.5),
  ];
}

export function createContact(world, site) {
  const group = new THREE.Group();
  group.name = "contact shadows";
  const list = patches(site);
  const pos = new Float32Array(list.length * 12);
  const at = new Float32Array(list.length * 8);
  const size = new Float32Array(list.length * 16);
  const index = [];
  list.forEach((p, i) => {
    const [wide, deep] = [Math.abs(p.halfX) + p.soft, Math.abs(p.halfZ) + p.soft];
    [[-1, -1], [-1, 1], [1, 1], [1, -1]].forEach(([sx, sz], k) => {
      const [lx, lz] = [sx * wide, sz * deep];
      const x = p.x + lx * Math.cos(p.turn) + lz * Math.sin(p.turn);
      const z = p.z - lx * Math.sin(p.turn) + lz * Math.cos(p.turn);
      pos.set([x, site.heightAt(x, z) + 0.014, z], (i * 4 + k) * 3);
      at.set([lx, lz], (i * 4 + k) * 2);
      size.set([p.halfX, p.halfZ, p.soft, p.dark], (i * 4 + k) * 4);
    });
    index.push(...[0, 1, 2, 0, 2, 3].map(k => k + i * 4));
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aAt", new THREE.BufferAttribute(at, 2));
  geo.setAttribute("aSize", new THREE.BufferAttribute(size, 4));
  geo.setIndex(index);

  const mat = new THREE.MeshBasicMaterial({ color: 0x0a0c08, transparent: true, depthWrite: false, fog: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -20 });
  patch(mat, "contact", {}, {
    vertexShader: [["", "attribute vec2 aAt; attribute vec4 aSize; varying vec2 vAt; varying vec4 vSize; varying float vFar;"],
      after("project_vertex", "vAt = aAt; vSize = aSize; vFar = -mvPosition.z;")],
    fragmentShader: [
      ["", "varying vec2 vAt; varying vec4 vSize; varying float vFar;"],
      instead("map_fragment", `
        float gap = vSize.x < 0.0 ? length(vAt) + vSize.x : length(max(abs(vAt) - vSize.xy, 0.0));
        float near = 1.0 - smoothstep(0.0, vSize.z, gap);
        if (vSize.x < 0.0) near *= smoothstep(0.0, 0.07, gap);
        diffuseColor.a = vSize.w * near * near * (1.0 - smoothstep(45.0, 75.0, vFar));`),
    ],
  });
  const mesh = new THREE.Mesh(geo, evenShade(mat));
  mesh.name = "contact shadows";
  mesh.matrixAutoUpdate = false;
  mesh.renderOrder = -10;   // on the ground, before water and glass
  group.add(mesh);
  return { group, dispose() { geo.dispose(); mat.dispose(); } };
}
