// Grows the trees and bushes of the 3D world and writes distra/web/assets/nature/trees.glb.
// A skeleton grows towards random points in a crown shape (space colonisation), becomes tubes of bark, and
// carries leaf cards at its tips. Every vertex knows how much sky it sees and how much sun reaches it from
// any direction (four numbers), so crowns shade themselves at any distance without a shadow map.
// Usage: node nature/trees.mjs <cards.json> <out.glb> [species ...]
import fs from "node:fs";
import { Document, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { meshopt } from "@gltf-transform/functions";
import { MeshoptEncoder } from "meshoptimizer";
import { Vector3 } from "three";

const [, , cardFile, outFile, ...only] = process.argv;
const cards = JSON.parse(fs.readFileSync(cardFile, "utf8"));
const V = (x, y, z) => new Vector3(x, y, z);
const UP = V(0, 1, 0);

/** Small seeded random source (mulberry32) with the helpers used below. */
function random(seed) {
  let a = seed >>> 0;
  const r = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  r.range = (lo, hi) => lo + (hi - lo) * r();
  r.gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  r.pick = (list) => list[Math.floor(r() * list.length)];
  r.dir = () => { const y = r.range(-1, 1); const t = r() * 2 * Math.PI; const s = Math.sqrt(1 - y * y); return V(s * Math.cos(t), y, s * Math.sin(t)); };
  return r;
}

// ---- skeleton ----
/** Points along a curve that starts at `from`, runs in direction `dir` and wanders. */
function curve(rnd, from, dir, length, steps, wander = 0.1, pull = V(0, 0, 0)) {
  const pts = [from.clone()];
  const d = dir.clone().normalize();
  for (let i = 0; i < steps; i += 1) {
    d.addScaledVector(rnd.dir(), wander).addScaledVector(pull, 1 / steps).normalize();
    pts.push(pts[pts.length - 1].clone().addScaledVector(d, length / steps));
  }
  return pts;
}

/** Nodes {pos, parent, children, lobe}; `stems` are the given first pieces, `lobes` the leafy volumes to reach. */
function grow(rnd, { stems, lobes, points, step, reach, kill, up = 0.1, jitter = 0.12 }) {
  const nodes = [];
  const add = (pos, parent, lobe = -1) => {
    const n = { pos, parent, children: [], lobe, id: nodes.length };
    nodes.push(n);
    if (parent) parent.children.push(n);
    return n;
  };
  const root = add(stems[0][0].clone(), null);
  for (const s of stems) {
    let at = s === stems[0] ? root : nodes.reduce((m, n) => (n.pos.distanceToSquared(s[0]) < m.pos.distanceToSquared(s[0]) ? n : m), root);
    for (const p of s.slice(1)) at = add(p.clone(), at);
  }
  let targets = [];
  const volume = lobes.reduce((s, l) => s + l.r.x * l.r.y * l.r.z, 0);
  lobes.forEach((l, li) => {
    const n = Math.round((points * l.r.x * l.r.y * l.r.z) / volume);
    for (let i = 0; i < n; i += 1) targets.push({ pos: rnd.dir().multiplyScalar(rnd.range(0.5, 1) ** 0.6).multiply(l.r).add(l.at), lobe: li });
  });
  const live = stems.length > 1 ? 0 : Math.floor(stems[0].length * 0.7);
  for (let round = 0; round < 140 && targets.length; round += 1) {
    const pulls = new Map();
    for (const t of targets) {
      let best = null;
      let dist = reach * reach;
      for (let i = live; i < nodes.length; i += 1) {
        const d = nodes[i].pos.distanceToSquared(t.pos);
        if (d < dist) { dist = d; best = nodes[i]; }
      }
      if (!best) continue;
      const p = pulls.get(best) || { dir: V(0, 0, 0), lobe: t.lobe };
      p.dir.add(t.pos.clone().sub(best.pos).normalize());
      pulls.set(best, p);
    }
    if (!pulls.size) break;
    const fresh = [];
    for (const [n, p] of pulls) {
      const d = p.dir.normalize().addScaledVector(UP, up).addScaledVector(rnd.dir(), jitter).normalize();
      if (n.children.some(c => c.pos.clone().sub(n.pos).normalize().dot(d) > 0.97)) continue;
      fresh.push(add(n.pos.clone().addScaledVector(d, step), n, p.lobe));
    }
    if (!fresh.length) break;
    targets = targets.filter(t => !fresh.some(n => n.pos.distanceToSquared(t.pos) < kill * kill));
  }
  return nodes;
}

/** Radii by the pipe model, then stretched so that the root has radius `trunk`. */
function thicken(nodes, { trunk, tip, power = 2.35, gamma = 1 }) {
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const n = nodes[i];
    n.raw = n.children.length ? n.children.reduce((s, c) => s + c.raw ** power, 0) ** (1 / power) : 1;
  }
  const max = nodes[0].raw;
  nodes.forEach(n => { n.r = tip + (trunk - tip) * ((n.raw - 1) / (max - 1)) ** gamma; });
}

/** Splits the skeleton into limbs: each follows its thickest child; side branches start a new limb. */
function limbs(nodes) {
  const out = [];
  const queue = [[nodes[0], null]];
  while (queue.length) {
    const [start, from] = queue.shift();
    const line = from ? [{ pos: from.pos, r: Math.min(from.r, start.r * 1.15), lobe: from.lobe }] : [];
    let n = start;
    while (n) {
      line.push(n);
      const next = n.children.reduce((m, c) => (!m || c.raw > m.raw ? c : m), null);
      n.children.filter(c => c !== next).forEach(c => queue.push([c, n]));
      n = next;
    }
    out.push(line);
  }
  return out;
}

const smooth = (line, rounds = 2) => {
  let pts = line.map(n => ({ ...n, pos: n.pos.clone() }));
  for (let k = 0; k < rounds; k += 1) {
    pts = pts.map((p, i) => (i === 0 || i === pts.length - 1 ? p : { ...p, pos: p.pos.clone().multiplyScalar(2).add(pts[i - 1].pos).add(pts[i + 1].pos).multiplyScalar(0.25) }));
  }
  return pts;
};

/** Drops points that lie closer than `eps` to the straight line between their neighbours. */
function simplify(line, eps) {
  if (line.length < 3) return line;
  const a = line[0];
  const b = line[line.length - 1];
  const ab = b.pos.clone().sub(a.pos);
  let worst = 0;
  let at = 0;
  for (let i = 1; i < line.length - 1; i += 1) {
    const t = Math.max(0, Math.min(1, line[i].pos.clone().sub(a.pos).dot(ab) / ab.lengthSq()));
    const d = line[i].pos.distanceTo(a.pos.clone().addScaledVector(ab, t)) + Math.abs(line[i].r - (a.r + (b.r - a.r) * t)) * 0.8;
    if (d > worst) { worst = d; at = i; }
  }
  if (worst < eps) return [a, b];
  return [...simplify(line.slice(0, at + 1), eps), ...simplify(line.slice(at), eps).slice(1)];
}

// ---- meshes ----
const mesh = () => ({ pos: [], nor: [], uv: [], col: [], light: [], index: [] });
const count = (m) => m.pos.length / 3;
const triangles = (m) => m.index.length / 3;

/**
 * Bark tube. The texture repeats a whole number of times around, so there is no seam; `size` = metres per repeat.
 * patch: uv rectangle of a piece of bark in the leaf picture, used instead (up and down again every 4 metres).
 */
function tube(m, line, { sides, size, flare = null, wind = 0, patch = null }) {
  const n = line.length;
  const base = count(m);
  const turns = Math.max(1, Math.round((2 * Math.PI * line[Math.min(1, n - 1)].r) / size));
  let side = null;
  let along = 0;
  for (let i = 0; i < n; i += 1) {
    const p = line[i];
    const dir = line[Math.min(i + 1, n - 1)].pos.clone().sub(line[Math.max(i - 1, 0)].pos).normalize();
    side = (side || V(1, 0, 0.01)).clone().addScaledVector(dir, -(side || V(1, 0, 0.01)).dot(dir)).normalize();
    const other = dir.clone().cross(side);
    if (i) along += p.pos.distanceTo(line[i - 1].pos);
    for (let k = 0; k <= sides; k += 1) {
      const t = (2 * Math.PI * k) / sides;
      const out = side.clone().multiplyScalar(Math.cos(t)).addScaledVector(other, Math.sin(t));
      const r = p.r * (flare ? flare(p.pos.y, t) : 1);
      const at = p.pos.clone().addScaledVector(out, r);
      m.pos.push(at.x, at.y, at.z);
      m.nor.push(out.x, out.y, out.z);
      if (patch) m.uv.push(patch[0] + (patch[2] - patch[0]) * (k / sides), patch[1] + (patch[3] - patch[1]) * Math.abs(((along / 4) % 2) - 1));
      else m.uv.push((k / sides) * turns * size, along);
      m.col.push(1, wind * Math.min(1, along / 3), 0.5, 0);
      m.light.push(1, 0, 0, 0);
    }
  }
  for (let i = 0; i + 1 < n; i += 1) {
    for (let k = 0; k < sides; k += 1) {
      const a = base + i * (sides + 1) + k;
      const b = a + sides + 1;
      m.index.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
}

function barkMesh(lines, { size, minR, eps, sides, flare, patch }) {
  const m = mesh();
  lines.forEach((line, i) => {
    if (line[Math.min(1, line.length - 1)].r < minR) return;
    let end = line.length;
    while (end > 2 && line[end - 1].r < minR * 0.8) end -= 1;
    const pts = simplify(smooth(line.slice(0, end)), eps * (i ? 1 : 0.6));
    // The trunk needs rings where the roots spread.
    if (i === 0 && flare) {
      const a = pts[0];
      const b = pts[1];
      const ring = (y) => { const t = (y - a.pos.y) / (b.pos.y - a.pos.y); return { pos: a.pos.clone().lerp(b.pos, t), r: a.r + (b.r - a.r) * t }; };
      pts.splice(1, 0, ...[0.1, 0.28, 0.6].filter(y => y < b.pos.y - 0.15).map(ring));
    }
    tube(m, pts, { sides: sides(pts[Math.min(1, pts.length - 1)].r), size, flare: i === 0 ? flare : null, wind: i ? 0.4 : 0, patch });
  });
  return m;
}

/**
 * One leaf card: {at, dir (from the twig outwards), face, name, scale, centre (of its lobe)}. Bent cards have a
 * middle row. Normals lean away from the lobe, which gives soft shading instead of flat paper.
 */
function addCard(m, c, crown, bend, soft) {
  const card = cards[c.name];
  const y = c.dir.clone().normalize();
  const x = y.clone().cross(c.face).normalize();
  const z = x.clone().cross(y).normalize();
  const [u0, v0, u1, v1] = card.uv;
  const w = card.size[0] * c.scale;
  const h = card.size[1] * c.scale;
  const left = card.left * c.scale;
  const rows = bend ? [0, 0.5, 1] : [0, 1];
  const base = count(m);
  for (const t of rows) {
    for (const s of [0, 1]) {
      const p = c.at.clone().addScaledVector(x, left + w * s).addScaledVector(y, h * t).addScaledVector(z, bend * h * (Math.sin(Math.PI * t) - 0.55 * t));
      const n = p.clone().sub(c.centre).normalize().multiplyScalar(0.62)
        .add(p.clone().sub(crown).normalize().multiplyScalar(0.38)).multiplyScalar(soft)
        .add(z.clone().multiplyScalar((1 - soft) * Math.sign(z.dot(p.clone().sub(crown)) || 1))).normalize();
      m.pos.push(p.x, p.y, p.z);
      m.nor.push(n.x, n.y, n.z);
      m.uv.push(c.flip ? u1 + (u0 - u1) * s : u0 + (u1 - u0) * s, v0 + (v1 - v0) * t);
      m.col.push(1, 0.25 + 0.75 * t, c.tint, 1);
      m.light.push(1, 0, 0, 0);
    }
  }
  for (let i = 0; i + 1 < rows.length; i += 1) {
    const a = base + i * 2;
    m.index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
}

// ---- light inside the crown ----
/** Leaf density on a grid; `depth(p, dir)` gives the area of the leaves on the way out, per square metre. */
function foliage(list, cell, cover) {
  const grid = new Map();
  const key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (const c of list) {
    const size = cards[c.name].size;
    const area = size[0] * size[1] * c.scale * c.scale * cover;
    for (const t of [0.25, 0.5, 0.75]) {
      const p = c.at.clone().addScaledVector(c.dir.clone().normalize(), size[1] * c.scale * t);
      const k = key(p.x, p.y, p.z);
      grid.set(k, (grid.get(k) || 0) + area / 3 / (cell * cell * cell));
    }
  }
  return (p, dir) => {
    let depth = 0;
    const q = p.clone();
    for (let i = 0; i < 24; i += 1) {
      q.addScaledVector(dir, cell * (i ? 0.75 : 0.95));
      depth += (grid.get(key(q.x, q.y, q.z)) || 0) * cell * 0.75;
    }
    return depth;
  };
}
const SPHERE = Array.from({ length: 48 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 48;
  const t = i * 2.399963;
  return V(Math.sqrt(1 - y * y) * Math.cos(t), y, Math.sqrt(1 - y * y) * Math.sin(t));
});
/** The sun of the day's sky stands at this height (sine); trees are turned, so it can come from any side. */
const SUN = 0.743;
const FLAT = Math.sqrt(1 - SUN * SUN);
const SIDES_OF_SUN = Array.from({ length: 24 }, (_, i) => V(FLAT * Math.cos((i / 12) * Math.PI), SUN, FLAT * Math.sin((i / 12) * Math.PI)));
/**
 * Red: how much light of the sky reaches a point. _light: how much of the sun, as x + dot(yzw, direction of the sun).
 * Leaves at random angles hide half of their area; light of the sky also gets on from leaf to leaf.
 */
function shadeMesh(m, depth, { ground = 0.4, floor = 0.24 } = {}) {
  for (let i = 0; i < count(m); i += 1) {
    const p = V(m.pos[i * 3], m.pos[i * 3 + 1], m.pos[i * 3 + 2]);
    const n = V(m.nor[i * 3], m.nor[i * 3 + 1], m.nor[i * 3 + 2]);
    let sky = 0;
    let weight = 0;
    for (const d of SPHERE) {
      const w = Math.max(0.12, 0.5 + 0.5 * d.dot(n)) * (d.y > 0 ? 1 : ground);
      sky += w * Math.exp(-0.42 * depth(p, d));
      weight += w;
    }
    const c = [0, 0, 0, 0];
    for (const d of SIDES_OF_SUN) {
      const t = Math.exp(-0.55 * depth(p, d)) / 24;
      c[0] += t;
      c[1] += (2 * t * d.x) / (FLAT * FLAT);
      c[3] += (2 * t * d.z) / (FLAT * FLAT);
    }
    m.col[i * 4] = floor + (1 - floor) * (sky / weight);
    m.light.splice(i * 4, 4, ...c.map(v => Math.max(-1, Math.min(1, v))));
  }
}

// ---- species ----
const SIDES = (r) => (r > 0.22 ? 12 : r > 0.12 ? 9 : r > 0.06 ? 6 : r > 0.03 ? 4 : 3);
const FEW = (r) => (r > 0.2 ? 7 : r > 0.1 ? 5 : 3);
const buttress = (amount, ripples, phase) => (y, t) => 1 + amount * Math.exp(-Math.max(0, y) / 0.32) * (1 + 0.45 * Math.cos(ripples * t + phase)) + 0.045 * Math.cos(3 * t + 1.7 * y + phase);

/** Lobes on a dome: ellipsoids that give the crown its clumps. */
function dome(rnd, { at, r, n, from, lobe, inner = 0.66, flat = 0.8 }) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const y = 1 - (1 - from) * ((i + 0.5) / n);
    const t = i * 2.399963 + rnd.range(-0.35, 0.35);
    const s = Math.sqrt(Math.max(0, 1 - y * y));
    const k = rnd.range(lobe[0], lobe[1]);
    out.push({
      at: V(s * Math.cos(t) * r.x, y * r.y, s * Math.sin(t) * r.z).multiplyScalar(inner * rnd.range(0.9, 1.1)).add(at),
      r: V(k, k * flat, k),
    });
  }
  return out;
}

/** Cards at the tips and along the last piece of every limb. */
function leafCards(rnd, lines, lobes, { names, scale, along, perTip, droop = 0, out = 0.5, minLobe = true, spread = 0.7 }) {
  const list = [];
  const centre = (n) => (n.lobe >= 0 ? lobes[n.lobe].at : lobes.reduce((m, l) => (l.at.distanceToSquared(n.pos) < m.at.distanceToSquared(n.pos) ? l : m), lobes[0]).at);
  const put = (n, dir) => {
    const c = centre(n);
    const away = n.pos.clone().sub(c).normalize();
    const d = dir.clone().multiplyScalar(1 - out).addScaledVector(away, out).addScaledVector(rnd.dir(), spread * 0.45).addScaledVector(UP, -droop).normalize();
    const face = away.clone().multiplyScalar(0.55).addScaledVector(UP, 0.35).addScaledVector(rnd.dir(), spread).normalize();
    if (Math.abs(face.dot(d)) > 0.94) face.addScaledVector(rnd.dir(), 1).normalize();
    list.push({ at: n.pos.clone(), dir: d, face, name: rnd.pick(names), scale: rnd.range(scale[0], scale[1]), centre: c, flip: rnd() < 0.5, tint: rnd() });
  };
  for (const line of lines) {
    const tip = line[line.length - 1];
    if (minLobe && tip.lobe < 0) continue;
    const dir = tip.pos.clone().sub(line[Math.max(0, line.length - 3)].pos).normalize();
    for (let i = 0; i < perTip; i += 1) put(tip, dir);
    for (let i = line.length - 1 - along.every; i > 0; i -= along.every) {
      if (line[i].r > along.maxR || line[i].lobe < 0) break;
      put(line[i], line[i].pos.clone().sub(line[i - 1].pos).normalize().addScaledVector(rnd.dir(), 0.9).normalize());
    }
  }
  return list;
}

/** `n` cards spread evenly over the crown (farthest point sampling), for the version seen from far away. */
function thin(rnd, list, n, grow_) {
  if (list.length <= n) return list;
  const mid = list.map(c => c.at.clone().addScaledVector(c.dir, 0.4 * cards[c.name].size[1] * c.scale));
  const dist = new Float64Array(list.length).fill(1e9);
  const out = [];
  let at = Math.floor(rnd() * list.length);
  for (let k = 0; k < n; k += 1) {
    out.push({ ...list[at], scale: list[at].scale * grow_ });
    let far = 0;
    for (let i = 0; i < list.length; i += 1) {
      dist[i] = Math.min(dist[i], mid[i].distanceToSquared(mid[at]));
      if (dist[i] > dist[far]) far = i;
    }
    at = far;
  }
  return out;
}

const SPECIES = {
  /** Oriental plane: short massive trunk, wide crown of big clumps. 11 m. */
  cinar() {
    const rnd = random(41);
    const trunk = curve(rnd, V(0, -0.15, 0), V(0.05, 1, 0.03), 3.1, 9, 0.055);
    const lobes = dome(rnd, { at: V(0.15, 6.7, 0.05), r: V(4.75, 4.5, 4.6), n: 17, from: -0.38, lobe: [1.45, 2.05] });
    const nodes = grow(rnd, { stems: [trunk], lobes, points: 1150, step: 0.3, reach: 4.2, kill: 0.62, up: 0.06 });
    thicken(nodes, { trunk: 0.4, tip: 0.008, gamma: 1.0 });
    const lines = limbs(nodes);
    const crown = V(0.15, 6.3, 0.05);
    const list = leafCards(rnd, lines, lobes, { names: ["cinar_a", "cinar_b"], scale: [0.95, 1.3], perTip: 4, along: { every: 2, maxR: 0.05 }, out: 0.42, droop: 0.1, spread: 0.85 });
    return { lines, list, crown, bark: { size: 1.3, patch: "bark_cinar", flare: buttress(0.42, 5, 0.4) }, far: { n: 230, grow: 1.7 }, max: 760, cover: 0.42 };
  },
  /** Stone pine: bare trunk under a flat umbrella. 10 m. */
  cam() {
    const rnd = random(7);
    const trunk = curve(rnd, V(0, -0.15, 0), V(0.1, 1, -0.04), 6.6, 14, 0.05, V(-0.12, 0, 0.05));
    const top = trunk[trunk.length - 1];
    const lobes = dome(rnd, { at: V(top.x, 8.15, top.z), r: V(4.3, 2.0, 4.2), n: 17, from: -0.02, lobe: [1.05, 1.5], inner: 0.74, flat: 0.62 });
    const nodes = grow(rnd, { stems: [trunk], lobes, points: 900, step: 0.27, reach: 4.4, kill: 0.52, up: 0.03, jitter: 0.1 });
    thicken(nodes, { trunk: 0.25, tip: 0.008, gamma: 0.95 });
    const lines = limbs(nodes);
    const crown = V(top.x, 7.4, top.z);
    const list = leafCards(rnd, lines, lobes, { names: ["cam_a", "cam_b"], scale: [1.05, 1.45], perTip: 5, along: { every: 2, maxR: 0.04 }, out: 0.45, droop: -0.4, spread: 0.95 });
    return { lines, list, crown, bark: { size: 2.0, patch: "bark_pine", flare: buttress(0.3, 4, 1.2) }, far: { n: 220, grow: 1.65 }, max: 760, cover: 0.42 };
  },
  /** Olive: short twisted trunk, airy silver crown. 4.6 m. */
  zeytin() {
    const rnd = random(23);
    const trunk = curve(rnd, V(0, -0.12, 0), V(0.16, 1, 0.1), 1.35, 6, 0.12);
    const lobes = dome(rnd, { at: V(0.1, 2.95, 0.05), r: V(2.35, 1.75, 2.25), n: 14, from: -0.42, lobe: [0.62, 0.95] });
    const nodes = grow(rnd, { stems: [trunk], lobes, points: 850, step: 0.16, reach: 2.4, kill: 0.33, up: 0.03, jitter: 0.24 });
    thicken(nodes, { trunk: 0.23, tip: 0.005, gamma: 0.85 });
    const lines = limbs(nodes);
    const list = leafCards(rnd, lines, lobes, { names: ["zeytin_a", "zeytin_b"], scale: [0.85, 1.25], perTip: 5, along: { every: 2, maxR: 0.04 }, out: 0.4, droop: 0.05, spread: 0.95 });
    return { lines, list, crown: V(0.1, 2.75, 0.05), bark: { size: 2.2, patch: "bark_dark", flare: (y, t) => 1.12 + 0.55 * Math.exp(-Math.max(0, y) / 0.25) + 0.2 * Math.sin(2 * t + 2.6 * y) + 0.1 * Math.cos(5 * t - 2 * y) }, far: { n: 190, grow: 1.8 }, max: 720, cover: 0.32 };
  },
  /** Judas tree in blossom: several thin stems, pink along every twig. 5 m. */
  erguvan() {
    const rnd = random(57);
    const stems = [curve(rnd, V(0, -0.12, 0), V(0.1, 1, 0), 1.0, 5, 0.08)];
    for (let k = 0; k < 4; k += 1) {
      const t = (k / 4) * 2 * Math.PI + 0.5;
      stems.push(curve(rnd, stems[0][1 + (k % 2)], V(Math.cos(t) * 0.62, 1, Math.sin(t) * 0.62), 1.7, 8, 0.1, V(0, 0.4, 0)));
    }
    const lobes = dome(rnd, { at: V(0, 3.25, 0), r: V(2.35, 1.95, 2.35), n: 15, from: -0.3, lobe: [0.62, 0.95] });
    const nodes = grow(rnd, { stems, lobes, points: 850, step: 0.17, reach: 2.2, kill: 0.33, up: 0.1, jitter: 0.2 });
    thicken(nodes, { trunk: 0.13, tip: 0.005, gamma: 0.8 });
    const lines = limbs(nodes);
    const list = leafCards(rnd, lines, lobes, { names: ["erguvan_a", "erguvan_a", "erguvan_b"], scale: [0.85, 1.2], perTip: 4, along: { every: 2, maxR: 0.04 }, out: 0.3, droop: -0.1, spread: 0.9 });
    return { lines, list, crown: V(0, 2.9, 0), bark: { size: 2.2, patch: "bark_dark", flare: buttress(0.35, 3, 0.8) }, far: { n: 190, grow: 1.7 }, max: 620, cover: 0.27 };
  },
  /** Cypress: a closed dark column. 10 m. */
  servi() {
    const rnd = random(13);
    const height = 10;
    const radius = (t) => 0.86 * Math.min(1, (t + 0.05) / 0.16) ** 0.6 * (1 - Math.max(0, (t - 0.2) / 0.8) ** 1.55) + 0.04;
    const trunk = curve(rnd, V(0, -0.15, 0), V(0, 1, 0), height * 0.9, 18, 0.012);
    const line = trunk.map((pos, i) => ({ pos, r: 0.17 * (1 - 0.85 * (i / 18)), lobe: -1 }));
    const list = [];
    const n = 800;
    for (let i = 0; i < n; i += 1) {
      const t = ((i + 0.5) / n) ** 0.86;
      const turn = i * 2.399963;
      const r = radius(t) * rnd.range(0.42, 0.82);
      const out = V(Math.cos(turn), 0, Math.sin(turn));
      const at = V(0, 0.32 + t * (height - 1.25), 0).addScaledVector(out, r);
      list.push({
        at, dir: UP.clone().addScaledVector(out, rnd.range(0.05, 0.3) * (1 - 0.6 * t)).addScaledVector(rnd.dir(), 0.07).normalize(),
        face: out.clone().addScaledVector(rnd.dir(), 0.75).normalize(), name: rnd.pick(["servi_a", "servi_b"]),
        scale: rnd.range(0.85, 1.2) * (1.06 - 0.42 * t), centre: V(0, at.y - 0.25, 0), flip: rnd() < 0.5, tint: rnd(),
      });
    }
    return { lines: [line], list, crown: V(0, 4.4, 0), bark: { size: 2.2, patch: "bark_pine", flare: buttress(0.3, 4, 0) }, far: { n: 330, grow: 1.42 }, max: 800, cover: 0.65, bend: 0.05 };
  },
  /** Round garden bush, 1.2 m. */
  cali() {
    const rnd = random(5);
    const lobes = dome(rnd, { at: V(0, 0.42, 0), r: V(0.52, 0.62, 0.52), n: 9, from: -0.1, lobe: [0.3, 0.42] });
    const list = [];
    for (let i = 0; i < 190; i += 1) {
      const l = lobes[i % lobes.length];
      const d = rnd.dir();
      if (d.y < -0.25) d.y = -d.y;
      const at = d.clone().multiply(l.r).multiplyScalar(rnd.range(0.05, 0.5)).add(l.at);
      list.push({ at, dir: d.clone().addScaledVector(UP, 0.6).normalize(), face: d.clone().addScaledVector(rnd.dir(), 0.8).normalize(), name: rnd.pick(["cali_a", "cali_b"]), scale: rnd.range(0.55, 0.8), centre: l.at, flip: rnd() < 0.5, tint: rnd() });
    }
    return { lines: [], list, crown: V(0, 0.4, 0), far: { n: 46, grow: 1.75 }, max: 190, cover: 0.6, bend: 0.08 };
  },
  /** One metre of clipped hedge: 0.62 m deep, 0.95 m high. */
  cit() {
    const rnd = random(9);
    const list = [];
    const w = 1.0;
    const h = 0.9;
    const d = 0.56;
    for (let i = 0; i < 230; i += 1) {
      const f = rnd();
      const x = rnd.range(-w / 2, w / 2);
      const [at, n] = f < 0.36 ? [V(x, h - 0.2, rnd.range(-d / 2, d / 2) * 0.85), V(0, 1, 0)]
        : [V(x, rnd.range(0.0, h - 0.22), (f < 0.68 ? 1 : -1) * (d / 2 - 0.13)), V(0, 0.18, f < 0.68 ? 1 : -1)];
      const dir = n.clone().multiplyScalar(0.75).addScaledVector(UP, 0.45).addScaledVector(rnd.dir(), 0.45).normalize();
      list.push({ at, dir, face: n.clone().addScaledVector(rnd.dir(), 0.75).normalize(), name: rnd.pick(["cali_a", "cali_b"]), scale: rnd.range(0.34, 0.46), centre: at.clone().addScaledVector(n, -0.5), flip: rnd() < 0.5, tint: rnd() });
    }
    return { lines: [], list, crown: V(0, 0.4, 0), far: { n: 44, grow: 1.9 }, max: 230, cover: 0.6, bend: 0.06, clip: true };
  },
};

// ---- output ----
const doc = new Document();
const buffer = doc.createBuffer();
const scene = doc.createScene("trees");
const material = doc.createMaterial("nature");
function addMesh(name, m) {
  const acc = (type, array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const prim = doc.createPrimitive().setMaterial(material)
    .setIndices(acc("SCALAR", new Uint16Array(m.index)))
    .setAttribute("POSITION", acc("VEC3", new Float32Array(m.pos)))
    .setAttribute("NORMAL", acc("VEC3", new Float32Array(m.nor)))
    .setAttribute("TEXCOORD_0", acc("VEC2", new Float32Array(m.uv)))
    .setAttribute("COLOR_0", acc("VEC4", Uint8Array.from(m.col, v => Math.round(255 * Math.max(0, Math.min(1, v))))).setNormalized(true))
    .setAttribute("_LIGHT", acc("VEC4", Int8Array.from(m.light, v => Math.round(127 * v))).setNormalized(true));
  scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
}

const info = {};
for (const [name, make] of Object.entries(SPECIES)) {
  if (only.length && !only.includes(name)) continue;
  const s = make();
  const rnd = random(99);
  // Keep the crown even when there are more cards than the budget allows.
  const near = s.list.length > s.max ? thin(rnd, s.list, s.max, 1) : s.list;
  const far = thin(rnd, near, s.far.n, s.far.grow);
  const depth = foliage(near, name === "cali" || name === "cit" ? 0.2 : 0.45, s.cover);
  const out = { cards: near.length };
  // Detailed version: bark and leaves are two meshes. Light version: one mesh, its bark comes from the leaf picture.
  if (s.lines.length) {
    const bark = barkMesh(s.lines, { size: s.bark.size, minR: 0.014, eps: 0.035, sides: SIDES, flare: s.bark.flare });
    shadeMesh(bark, depth);
    addMesh(`${name}_bark`, bark);
    out.bark = triangles(bark);
  }
  const leaf = mesh();
  near.forEach(c => addCard(leaf, c, s.crown, s.bend ?? 0.12, s.clip ? 0.75 : 0.86));
  shadeMesh(leaf, depth);
  addMesh(`${name}_leaf`, leaf);
  out.leaf = triangles(leaf);
  const light = s.lines.length
    ? barkMesh(s.lines, { size: s.bark.size, minR: 0.05, eps: 0.12, sides: FEW, flare: s.bark.flare, patch: cards[s.bark.patch].uv }) : mesh();
  far.forEach(c => addCard(light, c, s.crown, 0, s.clip ? 0.75 : 0.86));
  shadeMesh(light, depth);
  addMesh(`${name}_light`, light);
  out.light = triangles(light);
  let r = 0;
  let top = 0;
  near.forEach(c => { const p = c.at.clone().addScaledVector(c.dir, 0.7 * cards[c.name].size[1] * c.scale); r = Math.max(r, Math.hypot(p.x, p.z)); top = Math.max(top, p.y); });
  info[name] = { ...out, radius: +r.toFixed(2), height: +top.toFixed(2) };
}
console.table(info);

await MeshoptEncoder.ready;
await doc.transform(meshopt({ encoder: MeshoptEncoder, level: "high", quantizePosition: 13, quantizeNormal: 8, quantizeTexcoord: 13, quantizeColor: 8, quantizeGeneric: 8 }));
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.encoder": MeshoptEncoder });
const bytes = await io.writeBinary(doc);
fs.writeFileSync(outFile, bytes);
console.log(outFile, (bytes.length / 1024).toFixed(0), "KB");
