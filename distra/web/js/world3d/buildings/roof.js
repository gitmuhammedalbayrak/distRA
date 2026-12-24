// Roofs: hip roofs with rows of round tiles or sheets of lead, the small gable roof of a bay, boxed eaves, gutters,
// chimneys, and domes on drums with a gilded finial.
import { frameOf } from "./mesher.js";
import { planFrame, ringOf } from "./facade.js";
import { noise } from "./atlas.js";
import { curve } from "./shapes.js";
import { shaded } from "./finishes.js";

const TILE = 0.183;   // one column of round tiles and one course of them, as in the picture of "roof.tiles"
const COURSE = 0.31;
const SHEET = 0.6;    // sheet of lead between two rolls, as in the picture of "roof.lead"
const HIGH = 5;       // roofs above this height, and back slopes, need fewer faces
const WORLD = frameOf([0, 0, 0], [1, 0, 0], [0, 1, 0]);

/** The four slopes of a hip roof over `rect` (already with its overhang), eaves at height y: front, right, back, left. */
function slopesOf(rect, y, pitch) {
  const w = rect.x1 - rect.x0;
  const l = rect.z1 - rect.z0;
  const half = Math.min(w, l) / 2;
  const [sn, cs] = [Math.sin(pitch), Math.cos(pitch)];
  return {
    half, slope: half / cs, rise: half * Math.tan(pitch),
    faces: [
      { f: frameOf([rect.x0, y, rect.z1], [1, 0, 0], [0, sn, -cs]), w },
      { f: frameOf([rect.x1, y, rect.z1], [0, 0, -1], [-cs, sn, 0]), w: l },
      { f: frameOf([rect.x1, y, rect.z0], [-1, 0, 0], [0, sn, cs]), w },
      { f: frameOf([rect.x0, y, rect.z0], [0, 0, 1], [cs, sn, 0]), w: l },
    ],
  };
}
/** How far up the slope the roof reaches above point a of the eaves. */
const climb = (a, w, r) => (Math.min(a, w - a, r.half) / r.half) * r.slope;

/**
 * Hip roof over the walls `rect`, which end at height y. gap: [x0, x1] on the front where no eaves are, because
 * something higher goes through them. Returns the height of its ridge and the numbers a bay roof needs to join it.
 */
export function hipRoof(k, rect, y, { pitch, over, kind, skins, gap = null }) {
  const outer = { x0: rect.x0 - over, x1: rect.x1 + over, z0: rect.z0 - over, z1: rect.z1 + over };
  const top = y + 0.17;
  const r = slopesOf(outer, top, pitch);
  r.faces.forEach(({ f, w }, i) => {
    f.light = k.weather.roof(i);
    const cut = i === 0 && gap ? { a0: gap[0] - outer.x0, a1: gap[1] - outer.x0, b: over / Math.cos(pitch) } : null;
    const notch = cut ? [[cut.a0, 0], [cut.a0, cut.b], [cut.a1, cut.b], [cut.a1, 0]] : [];
    const line = [[0, 0], ...notch, [w, 0], ...(w > r.half * 2 + 0.01 ? [[w - r.half, r.slope], [r.half, r.slope]] : [[w / 2, r.slope]])];
    k.core?.face(f, { bucket: "core" }, line, [], -0.06);
    const span = (a) => [cut && a > cut.a0 && a < cut.a1 ? cut.b : 0, climb(a, w, r)];
    if (kind === "tiles") { k.m.face(f, shaded(skins.roof, 0.4), line, [], 0); tileRows(k, f, w, span, skins.roof, y < HIGH && i !== 2); } else leadSheets(k, f, w, span, [r.half, w - r.half, ...(cut ? [cut.a0, cut.a1] : [])], skins.roof);
  });
  ridges(k, outer, top, r, kind, skins.roof);
  eaves(k, rect, outer, y, skins, kind, gap, Math.tan(pitch));
  return { top: top + r.rise, eave: top, z: outer.z1, tan: Math.tan(pitch) };
}

/** Columns of round tiles that run up the slope from span(a)[0] to span(a)[1] and end open at the eaves. */
function tileRows(k, f, w, span, skin, fine = true) {
  const n = Math.round(w / TILE);
  const pitch = w / n;
  const rad = pitch * 0.44;
  const bends = k.detail && fine ? 5 : 3;
  const round = Array.from({ length: bends + 1 }, (_, i) => { const t = (i / bends) * Math.PI; return [Math.cos(t), Math.sin(t)]; });
  for (let i = 0; i < n; i += 1) {
    const a = pitch * (i + 0.5);
    const [eaves, b1] = span(a);
    if (b1 - eaves < 0.1) continue;
    const open = eaves === 0;
    const b0 = open ? -0.05 : eaves;
    const s = shaded(skin, 0.86 + 0.14 * noise(i * 0.37, 2, 5));
    const slide = ((i * 5) % 8) * COURSE + 0.09 * Math.sin(i * 12.9);  // no two columns alike side by side
    const lift = 0.006 * Math.sin(i * 7.3);
    for (let q = 0; q < bends; q += 1) {
      const [p0, p1] = [round[q], round[q + 1]];
      const at = (p, b) => [a + p[0] * rad, b, p[1] * rad + lift];
      const uv = (p, b) => [(i + 0.5 + p[0] * 0.4) * TILE, b + slide];
      k.m.poly(f, s, [at(p0, b0), at(p0, b1), at(p1, b1), at(p1, b0)], { normals: [p0, p0, p1, p1].map(p => [p[0], 0, p[1]]), uv: [uv(p0, b0), uv(p0, b1), uv(p1, b1), uv(p1, b0)] });
    }
    if (open && k.detail) k.m.poly(f, shaded(s, 0.3), round.map(p => [a + p[0] * rad, b0 + 0.02, p[1] * rad + lift]).reverse());
  }
}

/** Slope covered with sheets of lead; their long edges are rolled up over battens. breaks: where its outline bends. */
function leadSheets(k, f, w, span, breaks, skin) {
  const n = Math.floor(w / 2 / SHEET);
  const rolls = Array.from({ length: n * 2 + 1 }, (_, i) => w / 2 + (i - n) * SHEET);
  const edges = [0, w, ...rolls, ...breaks].filter(a => a >= 0 && a <= w).sort((p, q) => p - q);
  for (let i = 1; i < edges.length; i += 1) {
    const [a0, a1] = [edges[i - 1], edges[i]];
    if (a1 - a0 < 0.01) continue;
    const low = span((a0 + a1) / 2)[0];
    const s = { ...shaded(skin, 0.9 + 0.1 * noise(a0 * 1.7, 3, 11)), shift: [-w / 2, 0.23 * Math.sin(a0 * 5)] };
    const line = [[a0, low], [a1, low], [a1, span(a1)[1]], [a0, span(a0)[1]]].filter(([, b], j) => j < 2 || b > low + 0.01);
    if (line.length > 2) k.m.face(f, s, line, [], 0);
  }
  for (const a of rolls) {
    const [b0, b1] = span(a);
    if (b1 - b0 < 0.1) continue;
    k.m.sweep(f, { ...skin, shift: [0.3, 0] }, [[a, b0], [a, b1]], [[0.028, 0], [0, 0.034], [-0.028, 0]]);
  }
}

/** Half round tile from p to q (thinner towards q) that lies on an edge of the roof. */
function ridgeTile(k, skin, p, q, seed) {
  const d = q.map((v, i) => v - p[i]);
  const len = Math.hypot(...d);
  const t = d.map(v => v / len);
  const side = [-t[2], 0, t[0]].map(v => v / Math.hypot(t[0], t[2]));
  const up = [side[1] * t[2] - side[2] * t[1], side[2] * t[0] - side[0] * t[2], side[0] * t[1] - side[1] * t[0]].map(v => -v);
  const f = { ...frameOf(p, side.map(v => -v), t), n: up };
  const [r0, r1] = [0.118, 0.098];
  const bends = k.detail && p[1] < HIGH ? 6 : 3;
  const [c, r] = [seed % 8, (seed * 3) % 8];
  const ring = Array.from({ length: bends + 1 }, (_, i) => { const w = -0.25 + (i / bends) * (Math.PI + 0.5); return [Math.cos(w), Math.sin(w)]; });
  for (let i = 0; i < bends; i += 1) {
    const [a, b] = [ring[i], ring[i + 1]];
    const uv = (e, v) => [(c + 0.5 + e[0] * 0.4) * TILE, (r + 0.04 + v * 0.92) * COURSE];
    k.m.poly(f, skin, [[a[0] * r0, 0, a[1] * r0], [a[0] * r1, len, a[1] * r1], [b[0] * r1, len, b[1] * r1], [b[0] * r0, 0, b[1] * r0]],
      { normals: [a, a, b, b].map(e => [e[0], 0, e[1]]), uv: [uv(a, 0), uv(a, 1), uv(b, 1), uv(b, 0)] });
  }
  if (k.detail) k.m.poly(f, shaded(skin, 0.4), ring.map(e => [e[0] * r0, 0.01, e[1] * r0]).reverse());
}

/** Line of tiles or a roll of lead along an edge of the roof, from low to high. */
function ridge(k, p, q, kind, skin) {
  const d = q.map((v, i) => v - p[i]);
  const len = Math.hypot(...d);
  if (len < 0.1) return;
  if (kind !== "tiles") { k.m.tube(WORLD, skin, [p, q], 0.045, { sides: 6 }); return; }
  const n = Math.max(1, Math.round(len / (k.detail ? 0.34 : 1.2)));
  for (let i = 0; i < n; i += 1) {
    const at = (t) => p.map((v, j) => v + d[j] * t + (j === 1 ? 0.012 : 0));
    ridgeTile(k, skin, at(i / n), at((i + 1.1) / n), i * 5 + Math.round(p[0] * 3 + p[2] * 7 + 400));
  }
}

function ridges(k, rect, y, r, kind, skin) {
  const cx = (rect.x0 + rect.x1) / 2;
  const cz = (rect.z0 + rect.z1) / 2;
  const [hx, hz] = [(rect.x1 - rect.x0) / 2 - r.half, (rect.z1 - rect.z0) / 2 - r.half];
  const peak = y + r.rise;
  const ends = [[cx - hx, peak, cz + hz], [cx + hx, peak, cz - hz]];
  for (const [x, z] of [[rect.x0, rect.z1], [rect.x1, rect.z1], [rect.x1, rect.z0], [rect.x0, rect.z0]]) {
    const near = ends.reduce((p, q) => (Math.hypot(q[0] - x, q[2] - z) < Math.hypot(p[0] - x, p[2] - z) ? q : p));
    ridge(k, [x, y, z], near, kind, skin);
  }
  ridge(k, ends[0], ends[1], kind, skin);
}

/** Boxed eaves: boarded underside, fascia, gutter with downpipes. The stretch `gap` of the front stays open. */
function eaves(k, rect, outer, y, skins, kind, gap, tan) {
  const { m, core, detail } = k;
  const soffit = frameOf([0, y, 0], [1, 0, 0], [0, 0, 1]);  // looks down
  const [i, o] = [rect, outer];
  const ring = (g) => [[g[1], i.z1], [i.x1, i.z1], [i.x1, i.z0], [i.x0, i.z0], [i.x0, i.z1], [g[0], i.z1], [g[0], o.z1], [o.x0, o.z1], [o.x0, o.z0], [o.x1, o.z0], [o.x1, o.z1], [g[1], o.z1]].reverse();
  const middle = (i.x0 + i.x1) / 2;
  const line = ring(gap || [middle, middle]);
  if (skins.soffit) m.face(soffit, skins.soffit, line, [], 0);
  core?.face(soffit, { bucket: "core" }, line, [], -0.05);
  const [a, b, c, d] = ringOf(outer);
  const path = gap ? [[gap[1], a[1]], b, c, d, a, [gap[0], a[1]]] : [a, b, c, d];
  m.sweep(planFrame(y), skins.fascia, path, [[-0.03, -0.045], [0.005, -0.045], [0.005, 0.1], [0.02, 0.115], [0.02, 0.165], [-0.1, 0.19]], { closed: !gap });
  if (gap) {  // where the eaves are cut, their ends are boarded
    const reach = o.z1 - i.z1;
    for (const [x, u] of [[gap[0], [0, 0, -1]], [gap[1], [0, 0, 1]]]) {
      const f = frameOf([x, y, u[2] < 0 ? o.z1 : i.z1], u, [0, 1, 0]);
      const [near, far] = [0.17, 0.17 + reach * tan];
      m.poly(f, skins.fascia, [[0, 0, 0], [reach, 0, 0], [reach, u[2] < 0 ? far : near, 0], [0, u[2] < 0 ? near : far, 0]]);
    }
  }
  if (kind !== "tiles") return;
  if (detail && skins.soffit) battens(k, soffit, rect, outer, skins.soffit, gap);
  gutters(k, rect, outer, y, skins, gap);
}

/** Rafter ends below the boards of the eaves. */
function battens(k, f, rect, outer, skin, gap) {
  const { m } = k;
  const step = f.o[1] < HIGH ? 0.5 : 0.65;
  const n = Math.round((outer.x1 - outer.x0) / step);
  for (let i = 0; i <= n; i += 1) {
    const x = outer.x0 + 0.03 + ((outer.x1 - outer.x0 - 0.06) * i) / n;
    for (const [z0, z1] of [[outer.z0 + 0.02, rect.z0], [rect.z1, outer.z1 - 0.02]]) {
      if (gap && z1 > rect.z1 && x > gap[0] && x < gap[1]) continue;
      m.box(f, skin, x - 0.03, x + 0.03, z0, z1, 0, 0.055, { faces: "FLR" });
    }
  }
  const l = Math.round((rect.z1 - rect.z0) / step);
  for (let i = 0; i <= l; i += 1) {
    const z = rect.z0 + ((rect.z1 - rect.z0) * i) / l;
    for (const [x0, x1] of [[outer.x0 + 0.02, rect.x0], [rect.x1, outer.x1 - 0.02]]) m.box(f, skin, x0, x1, z - 0.03, z + 0.03, 0, 0.055, { faces: "FTB" });
  }
}

/** Half round gutters at the front and the back, with downpipes at the corners of the front. */
function gutters(k, rect, outer, y, skins, gap) {
  const { m, detail } = k;
  const zinc = skins.zinc;
  const plan = planFrame(y);
  const bends = detail ? 5 : 3;
  const bowl = Array.from({ length: bends + 1 }, (_, i) => { const t = Math.PI + (i / bends) * Math.PI; return [0.085 + 0.065 * Math.cos(t), 0.15 + 0.065 * Math.sin(t)]; });
  const [a, b, c, d] = ringOf(outer);
  const runs = [...(gap ? [[a, [gap[0], a[1]]], [[gap[1], b[1]], b]] : [[a, b]]), [c, d]];
  for (const [p, q] of runs) {
    m.sweep(plan, zinc, [p, q], bowl, { caps: true });
    if (detail && y < HIGH) m.sweep(plan, shaded(zinc, 0.55), [p, q], [...bowl].reverse());
  }
  for (const x of [rect.x0 + 0.14, rect.x1 - 0.14]) {
    const [z, out] = [rect.z1, outer.z1 + 0.085];
    const pts = [[x, y + 0.1, out], [x, y - 0.03, out], [x, y - 0.3, z + 0.1], [x, y - 0.42, z + 0.07], [x, 0.22, z + 0.07], [x, 0.1, z + 0.12], [x, 0.07, z + 0.2]];
    m.tube(WORLD, zinc, pts, 0.042, { sides: detail ? 8 : 5 });
    if (detail) for (const h of [0.75, y * 0.5, y - 0.6]) m.lathe(WORLD, zinc, [x, h, z + 0.07], [[0.05, 0], [0.05, 0.035], [0.042, 0.035]], { segments: 8 });
  }
}

/**
 * Gable roof whose ridge runs from the front `z` of a bay back into the main roof. half: distance from the ridge at x to its
 * eaves, y: height of the eaves, main: what hipRoof() returned.
 */
export function gableRoof(k, { x, z, half, y, pitch, main }, skins) {
  const { m, core } = k;
  const [tan, cs, sn] = [Math.tan(pitch), Math.cos(pitch), Math.sin(pitch)];
  const slope = half / cs;
  const peak = y + half * tan;
  const back = (s) => z - (main.z - (peak - s * tan - main.eave) / main.tan);  // from the front to the main roof, s beside the ridge
  const [low, high] = [back(half), back(0)];
  const from = (a) => (a <= low ? 0 : slope * Math.min(1, (a - low) / (high - low)));
  for (const side of [1, -1]) {
    // Seen from outside the front is on the left of the right slope and on the right of the left one.
    const f = side > 0 ? frameOf([x + half, y, z], [0, 0, -1], [-cs, sn, 0]) : frameOf([x - half, y, z - high], [0, 0, 1], [cs, sn, 0]);
    f.light = k.weather.roof(side > 0 ? 1 : 3);
    const turn = (a) => (side > 0 ? a : high - a);
    const line = [[0, 0], [low, 0], [high, slope], [0, slope]].map(([a, b]) => [turn(a), b]);
    if (side < 0) line.reverse();
    m.face(f, shaded(skins.roof, 0.4), line, [], 0);
    m.face(f, skins.soffit, line, [], -0.07, { back: true });
    core?.face(f, { bucket: "core" }, line, [], -0.04);
    tileRows(k, f, high, a => [from(turn(a)), slope], skins.roof, main.eave < HIGH);
  }
  // Barge boards with a rounded lower edge, and the edge of the tiles above them.
  const g = frameOf([x, y, z], [1, 0, 0], [0, 1, 0]);
  const rake = [[half + 0.02, -0.02 * tan], [0, half * tan], [-half - 0.02, -0.02 * tan]];
  m.sweep(g, skins.fascia, rake, [[0.02, -0.03], [0.02, 0.012], [-0.03, 0.012], [-0.045, 0.026], [-0.13, 0.026], [-0.15, 0.012], [-0.15, -0.03]], { caps: true });
  m.sweep(g, shaded(skins.roof, 0.8), rake, [[0.085, -0.12], [0.085, 0.03], [0.02, 0.05], [0.01, -0.02]], { caps: true });
  for (const side of [1, -1]) {  // small fascia along the eaves
    const e = side > 0 ? frameOf([x + half, y, z], [0, 0, -1], [0, 1, 0]) : frameOf([x - half, y, z - low], [0, 0, 1], [0, 1, 0]);
    m.box(e, skins.fascia, 0, low, -0.1, 0.03, -0.03, 0.005, { faces: "FB" });
  }
  ridge(k, [x, peak + 0.01, z + 0.02], [x, peak + 0.011, z - high + 0.1], "tiles", skins.roof);
  return peak;
}

/** Dome on a drum with small windows, which ends above the ceiling of the last storey. */
export function dome(k, { x, z, y, radius, drum }, skins) {
  const { m, core, detail } = k;
  const seg = detail ? 40 : 20;
  const f = frameOf([x, y, z], [1, 0, 0], [0, 1, 0]);
  const R = radius;
  const foot = Math.max(-1.6, k.d.top + 0.02 - y);
  m.lathe(f, skins.wall, [0, 0, 0], [[R + 0.05, foot], [R + 0.05, drum - 0.16]], { segments: seg });
  m.lathe(f, skins.marble, [0, 0, 0], [[R + 0.05, drum - 0.16], [R + 0.09, drum - 0.16], [R + 0.09, drum - 0.12], ...curve([R + 0.09, drum - 0.12], [R + 0.2, drum - 0.02], "cavetto", 2), [R + 0.2, drum + 0.03]], { segments: seg });
  const cap = [[R + 0.2, drum + 0.03], [R + 0.22, drum + 0.03], [R + 0.22, drum + 0.06], [R + 0.03, drum + 0.12]];
  const n = detail ? 10 : 7;
  const bowl = Array.from({ length: n + 1 }, (_, i) => { const t = (i / n) * (Math.PI / 2); return [R * Math.cos(t) ** 0.94, drum + 0.12 + R * 0.93 * Math.sin(t)]; });
  bowl[n][0] = 0;
  const ribs = 24;
  m.lathe(f, skins.roof, [0, 0, 0], [...cap, ...bowl], { segments: seg, around: ribs * SHEET });
  core?.lathe(f, { bucket: "core" }, [0, 0, 0], [[R - 0.02, foot], [R - 0.02, drum + 0.1], ...bowl.map(([r, h]) => [Math.max(0, r - 0.06), h - 0.06])], { segments: 24 });
  if (detail) {
    for (let i = 0; i < ribs; i += 1) {
      const t = (i / ribs) * Math.PI * 2;
      const pts = bowl.slice(0, -1).map(([r, h]) => [(r + 0.006) * Math.cos(t), h + 0.003, -(r + 0.006) * Math.sin(t)]);
      m.tube(f, skins.roof, pts, pts.map((_, j) => 0.026 * (1 - (0.55 * j) / pts.length)), { sides: 3 });
    }
  }
  const windows = 8;
  for (let i = 0; i < windows; i += 1) {
    const t = ((i + 0.5) / windows) * Math.PI * 2;
    k.drumWindow?.(frameOf([x + (R + 0.055) * Math.cos(t), y, z - (R + 0.055) * Math.sin(t)], [-Math.sin(t), 0, -Math.cos(t)], [0, 1, 0]), drum - 0.16);
  }
  const peak = drum + 0.12 + R * 0.93;
  finial(k, frameOf([x, y + peak - 0.03, z], [1, 0, 0], [0, 1, 0]), R * 0.42, skins.gold);
}

/** Alem: stacked gilded balls with a crescent. */
function finial(k, f, h, skin) {
  const u = h / 1.1;
  const ball = (r, y) => Array.from({ length: 6 }, (_, i) => { const t = -Math.PI / 2 + (i / 5) * Math.PI; return [Math.max(0.012, r * Math.cos(t)) * u, (y + r * 0.9 * Math.sin(t)) * u]; });
  const profile = [[0.16 * u, 0], [0.13 * u, 0.04 * u], [0.05 * u, 0.1 * u], ...ball(0.12, 0.24), ...ball(0.085, 0.46), ...ball(0.055, 0.63), [0.014 * u, 0.7 * u], [0.012 * u, 0.8 * u]];
  k.m.lathe(f, skin, [0, 0, 0], profile, { segments: k.detail ? 10 : 6 });
  const [R, c] = [0.15 * u, 0.94 * u];
  const pts = Array.from({ length: 13 }, (_, i) => { const t = -Math.PI / 2 + 0.42 + ((i / 12) * (Math.PI * 2 - 0.84)); return [R * Math.sin(t + Math.PI / 2), c - R * Math.cos(t + Math.PI / 2), 0]; });
  k.m.tube(f, skin, pts, pts.map((_, i) => (0.006 + 0.022 * Math.sin((i / 12) * Math.PI)) * u + 0.004), { sides: 4 });
}

/** Chimney with a moulded head and a small roof over the flue. */
export function chimney(k, x, z, y0, y1, skins) {
  const [w, d] = [0.62, 0.5];
  const f = frameOf([x, 0, z], [1, 0, 0], [0, 1, 0]);
  const box = (a, b, c0, c1, s) => k.m.box(f, s, -a / 2, a / 2, c0, c1, -b / 2, b / 2, { faces: "FKLRTB" });
  box(w, d, y0, y1, skins.chimney);
  box(w + 0.1, d + 0.1, y1 - 0.16, y1 - 0.06, skins.chimney);
  box(w + 0.18, d + 0.18, y1 - 0.06, y1 + 0.03, skins.chimney);
  for (const s of [-1, 1]) k.m.box(f, skins.chimney, s * (w / 2 - 0.05) - 0.05, s * (w / 2 - 0.05) + 0.05, y1 + 0.03, y1 + 0.25, -d / 2, d / 2, { faces: "FKLR" });
  k.m.poly(f, shaded(skins.chimney, 0.06), [[-w / 2 + 0.05, y1 + 0.038, d / 2 - 0.04], [w / 2 - 0.05, y1 + 0.038, d / 2 - 0.04], [w / 2 - 0.05, y1 + 0.038, -d / 2 + 0.04], [-w / 2 + 0.05, y1 + 0.038, -d / 2 + 0.04]]);
  // Two rows of tiles lean against each other above the flue.
  for (const s of [-1, 1]) {
    const e = s * (w / 2 + 0.12);
    const [p, q] = [[e, y1 + 0.2], [0, y1 + 0.42]];
    const quad = [[p[0], p[1], d / 2 + 0.1], [p[0], p[1], -d / 2 - 0.1], [q[0], q[1], -d / 2 - 0.1], [q[0], q[1], d / 2 + 0.1]];
    const uv = [[0, 0], [0.732, 0], [0.732, 0.31], [0, 0.31]];
    k.m.poly(f, skins.roof, s > 0 ? quad : [...quad].reverse(), { uv: s > 0 ? uv : [...uv].reverse() });
    k.m.poly(f, shaded(skins.roof, 0.5), (s > 0 ? [...quad].reverse() : quad).map(v => [v[0], v[1] - 0.03, v[2]]));
  }
  k.core?.box(f, { bucket: "core" }, -w / 2 + 0.03, w / 2 - 0.03, y0, y1 + 0.3, -d / 2 + 0.03, d / 2 - 0.03, { faces: "FKLRT" });
}
