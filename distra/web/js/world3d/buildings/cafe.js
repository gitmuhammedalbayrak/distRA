// The café: timber shop fronts with stall risers around the large windows, a fascia with the name in gilt letters, a
// striped awning, small lamps above the board and a hanging sign.
import { shifted } from "./mesher.js";
import { around, aroundTower, CORNICE, STRING, without } from "./facade.js";
import { board, doorway, flowerBox, hood, lantern, panelled, pilaster, transom } from "./fittings.js";
import { back, casing, glazing, shadowBoard, shutters, sill } from "./windows.js";
import { chimney, hipRoof } from "./roof.js";
import { shaded } from "./finishes.js";

const PITCH = (25 * Math.PI) / 180;
const FASCIA = [2.98, 3.44];
const POST = 0.2;            // width of the pilasters beside a shop window
const isShop = (o) => o.type === "window" && o.width > 1.6 && !o.blind;

export function plan(d, sides) {
  const door = sides[0].openings.find(o => o.type === "door");
  door.over = 0.37;          // the light above the door is an opening of the outer face only
  door.foot = 1.24;
  sides[0].openings.filter(isShop).forEach((o) => { o.foot = o.width / 2 + POST + 0.03; });
  return { plinth: { height: 0.46, out: 0.05 }, extra: [] };
}

export function dress(k) {
  const { d, sides, skins } = k;
  const front = sides[0];
  for (const side of sides) for (const o of side.openings) if (o.type === "window") (isShop(o) ? shopWindow : window)(k, side, o);
  d.storeys.slice(1).forEach(s => around(k, s.y - 0.18, skins.wallTrim, STRING));
  around(k, d.top - 0.26, skins.wallTrim, CORNICE);
  const door = front.openings.find(o => o.type === "door");
  const f = shifted(front.f, door.a);
  const w = door.width / 2;
  doorway(k, f, door, skins.trim, skins.step);
  transom(k, f, door, skins.trim, { panes: 4 });
  for (const s of [-1, 1]) {
    pilaster(k, f, skins.trim, s < 0 ? -w - 0.24 : w - 0.002, s < 0 ? -w + 0.002 : w + 0.24, 0, FASCIA[0], 0.07);
    lantern(k, f, s * (w + 0.13), 2.25);
  }
  fascia(k, front);
  menu(k, front, door);
  hangingSign(k, shifted(front.f, front.width - 0.45, 2.62));
  const main = hipRoof(k, d.outer, d.top, { pitch: PITCH, over: d.eaves, kind: "tiles", skins });
  if (d.tower) {
    hipRoof(k, d.tower, d.towerTop, { pitch: PITCH, over: 0.4, kind: "tiles", skins });
    aroundTower(k, d.towerTop - 0.26, skins.wallTrim, CORNICE);
  }
  chimney(k, d.outer.x1 - 3.4, d.b.z - 1.6, d.top + 0.6, main.top + 0.5, skins);
}

function window(k, side, o) {
  const f = shifted(side.f, o.a, o.b);
  casing(k, f, o, 0.1, k.skins.trim);
  sill(k, f, o, 0.1, k.skins.wallTrim);
  if (o.blind) { shutters(k, f, o, k.skins.shutter, { closed: true }); return; }
  glazing(k, f, o, 0.1, k.skins.frame, { fake: o.fake });
  if (side.name === "front" && o.floor > 0) flowerBox(k, f, -o.width / 2 + 0.04, o.width / 2 - 0.04, 0.006, Math.round(o.a * 10), { through: !o.fake });
}

/** Large window with small panes at the top, pilasters at its sides and a panelled stall riser below. */
function shopWindow(k, side, o) {
  const { m, skins } = k;
  const f = shifted(side.f, o.a, 0);
  const w = o.width / 2;
  const [b0, b1] = [o.b, o.b + o.height];
  for (const s of [-1, 1]) pilaster(k, f, skins.trim, s < 0 ? -w - POST : w, s < 0 ? -w : w + POST, 0, FASCIA[0], 0.07);
  // Stall riser with its sill board.
  const n = 3;
  const step = (w * 2) / n;
  const panels = Array.from({ length: n }, (_, i) => ({ a0: -w + step * i + 0.09, a1: -w + step * (i + 1) - 0.09, b0: 0.17, b1: b0 - 0.12 }));
  panelled(k, f, skins.trim, -w, w, 0, b0 - 0.03, 0.055, panels, 0.02);
  m.box(f, skins.trim, -w, w, b0 - 0.03, b0, -0.1, 0.09, { faces: "FTB", bevel: 0.01 });
  shadowBoard(k, f, -w, w, b0 - 0.02, b0 - 0.01, 0.06);
  // Lining of the reveal, frame, posts, transom rail.
  const z = -0.1;
  m.sweep(f, skins.trim, [[w, b0], [w, b1], [-w, b1], [-w, b0]], [[0, 0], [0, z]]);
  m.box(f, skins.trim, -w, w, b1, FASCIA[0], 0, 0.05, { faces: "FB" });
  const bar = 0.06;
  const rail = b1 - 0.52;
  m.sweep(f, skins.frame, [[-w, b0], [w, b0], [w, b1], [-w, b1]], [[0.005, z], [-bar, z], [-bar - 0.01, z - 0.012], [-bar - 0.01, z - 0.07], [0.005, z - 0.07]], { closed: true });
  m.box(f, skins.frame, -w + bar, w - bar, rail - 0.03, rail + 0.03, z - 0.07, z + 0.006, { faces: "FKTB", bevel: 0.008 });
  for (let i = 1; i < n; i += 1) m.box(f, skins.frame, -w + step * i - 0.028, -w + step * i + 0.028, b0 + bar, b1 - bar, z - 0.07, z, { faces: "FKLR", bevel: 0.008 });
  for (let i = 1; i < n * 3; i += 1) if (i % 3) m.box(f, skins.frame, -w + (step * i) / 3 - 0.012, -w + (step * i) / 3 + 0.012, rail + 0.03, b1 - bar, z - 0.05, z - 0.015, { faces: "FKLR" });
  for (let i = 0; i < n; i += 1) {
    const [l, r] = [-w + step * i, -w + step * (i + 1)];
    for (const [p, q] of [[b0 + 0.03, rail], [rail, b1 - 0.03]]) {
      const tilt = [(((i * 7 + side.width * 10) % 5) - 2) * 0.005, 0.004 * (i - 1), 1];
      m.poly(f, { bucket: "glass", color: [1, 1, 1] }, [[l, p, z - 0.035], [r, p, z - 0.035], [r, q, z - 0.035], [l, q, z - 0.035]], { normals: [tilt, tilt, tilt, tilt] });
    }
    shadowBoard(k, f, l - 0.03, l + 0.03, b0, b1, z - 0.03);
  }
  shadowBoard(k, f, -w, w, rail - 0.03, rail + 0.03, z - 0.03);
  back(k, shifted(f, 0, b0), { ...o, head: "flat" }, k.detail ? z - 0.1 : z - 0.042);
  awning(k, f, w + 0.3);
}

/** Blackboard with what there is today, on the side of the door where the wall has more room. */
function menu(k, front, door) {
  const edge = door.width / 2 + 0.24;
  const [from, to] = without([[0, front.width]], front.openings.filter(isShop).map(o => [o.a - o.foot, o.a + o.foot])).find(p => p[1] > door.a);
  const [left, right] = [door.a - edge - from, to - door.a - edge];
  const [half, room] = [0.27, Math.max(left, right)];
  if (room < half * 2 + 0.3) return;
  const f = shifted(front.f, door.a + (right >= left ? 1 : -1) * (edge + Math.min(0.62, room / 2)), 1.66);
  const h = half / k.prints.aspect("menu");
  k.m.sweep(f, k.skins.trim, [[-half, -h], [half, -h], [half, h], [-half, h]], [[0.04, 0], [0.04, 0.03], [0.03, 0.036], [0.006, 0.036], [0, 0.02]], { closed: true });
  board(k, f, 0, 0, half * 2, h * 2, 0.02, "menu");
  shadowBoard(k, f, -half, half, -h, h, 0.015);
}

/** Board that runs along the front above door and windows. */
function fascia(k, front) {
  const { m, skins } = k;
  const [b0, b1] = FASCIA;
  const [l, r] = [0.12, front.width - 0.12];
  m.box(front.f, skins.trim, l, r, b0, b1 + 0.012, 0, 0.085, { faces: "FLRB", bevel: 0.008 });  // reaches behind the moulding above
  const name = 0.4 * k.prints.aspect("name");
  board(k, front.f, front.width / 2, (b0 + b1) / 2, name, 0.4, 0.089);
  hood(k, front.f, skins.trim, l, r, b1, 0.085, 0.13, { cover: skins.lead });
  for (const a of [front.width / 2 - name * 0.36, front.width / 2 - name * 0.12, front.width / 2 + name * 0.12, front.width / 2 + name * 0.36]) swanNeck(k, shifted(front.f, a, b1 + 0.02));
}

/** Small lamp on a bent arm that lights the board from above. */
function swanNeck(k, f) {
  const { m, skins } = k;
  const pts = Array.from({ length: 8 }, (_, i) => { const t = (i / 7) * Math.PI * 0.86; return [0, 0.1 + 0.14 * Math.sin(t), 0.1 + 0.32 * (1 - Math.cos(t)) / 2 * 1.1]; });
  m.tube(f, skins.iron, [[0, 0.1, 0], ...pts], 0.009, { sides: 5 });
  const [, b, c] = pts[7];
  m.lathe(shifted(f, 0, b - 0.1, c + 0.01), skins.enamel, [0, 0, 0], [[0.088, 0], [0.075, 0.03], [0.03, 0.07], [0.018, 0.1], [0, 0.105]], { segments: 12 });
  m.lathe(shifted(f, 0, b - 0.1, c + 0.01), skins.lamp, [0, 0, 0], [[0, -0.012], [0.03, 0.004], [0.034, 0.02]], { segments: 8 });
}

/** Striped canvas on a frame: slope, scalloped valance and the triangles at its sides. `half`: half its width. */
function awning(k, f, half) {
  const { m, detail } = k;
  const [cloth0, cloth1] = k.skins.awning;
  const [b0, b1, out] = [2.42, 2.93, 1.25];  // front edge, wall edge, reach
  const n = Math.round((half * 2) / 0.155) | 1;
  const step = (half * 2) / n;
  const rows = detail ? 5 : 1;
  const at = (t) => [b1 + (b0 - b1) * t - 0.05 * Math.sin(t * Math.PI), 0.1 + (out - 0.1) * t];  // the cloth sags a little
  for (let i = 0; i < n; i += 1) {
    const skin = i % 2 ? cloth1 : cloth0;
    const [l, r] = [-half + step * i, -half + step * (i + 1)];
    for (let j = 0; j < rows; j += 1) {
      const [[p0, c0], [p1, c1]] = [at(j / rows), at((j + 1) / rows)];
      m.poly(f, skin, [[l, p1, c1], [r, p1, c1], [r, p0, c0], [l, p0, c0]]);
      m.poly(f, shaded(skin, 0.62), [[r, p1 - 0.004, c1], [l, p1 - 0.004, c1], [l, p0 - 0.004, c0], [r, p0 - 0.004, c0]]);
    }
    const scallop = detail ? Array.from({ length: 6 }, (_, j) => { const t = (j / 5) * Math.PI; return [(l + r) / 2 - (step / 2) * Math.cos(t), b0 - 0.13 - 0.055 * Math.sin(t)]; }) : [[l, b0 - 0.16], [r, b0 - 0.16]];
    const c = out + 0.004 + 0.012 * Math.sin(i * 1.9);
    m.poly(f, skin, [...scallop.map(([a, b]) => [a, b, c]), [r, b0, out], [l, b0, out]]);
    m.poly(f, shaded(skin, 0.7), [[l, b0, out - 0.003], [r, b0, out - 0.003], ...[...scallop].reverse().map(([a, b]) => [a, b, c - 0.003])]);
  }
  const iron = k.skins.iron;
  m.tube(f, iron, [[-half, b0 - 0.014, out - 0.016], [half, b0 - 0.014, out - 0.016]], 0.013, { sides: 5 });
  for (const s of [-1, 1]) {
    m.tube(f, iron, [[s * (half - 0.02), 2.36, 0.08], [s * (half - 0.02), b0 - 0.014, out - 0.02]], 0.011, { sides: 5 });
    m.box(f, iron, s * (half - 0.02) - 0.03, s * (half - 0.02) + 0.03, 2.3, 2.42, 0.07, 0.09);
  }
  m.box(f, cloth0, -half, half, b1 - 0.02, b1 + 0.045, 0.085, 0.17, { bevel: 0.01 });  // roller under the board
  k.core?.poly(f, { bucket: "core" }, [[-half, b0 - 0.01, out - 0.02], [half, b0 - 0.01, out - 0.02], [half, b1 - 0.01, 0.1], [-half, b1 - 0.01, 0.1]]);
  shadowBoard(k, f, -half, half, b0 - 0.15, b0, out - 0.01);
}

/** Round sign on a scrolled bracket that stands out from the wall. */
function hangingSign(k, f) {
  const { m, skins } = k;
  const [r, out] = [0.27, 0.42];
  const iron = skins.iron;
  m.box(f, iron, -0.02, 0.02, 0.0, 0.62, 0, 0.012, { bevel: 0.004 });
  m.tube(f, iron, [[0, 0.56, 0], [0, 0.56, 0.8]], 0.012, { sides: 6, caps: true });
  m.tube(f, iron, Array.from({ length: 12 }, (_, i) => { const t = (i / 11) * Math.PI * 0.5; return [0, 0.08 + 0.46 * Math.sin(t), 0.01 + 0.62 * (1 - Math.cos(t))]; }), 0.009, { sides: 5 });
  for (const c of [out - 0.14, out + 0.14]) m.tube(f, iron, [[0, 0.555, c], [0, 0.49, c]], 0.004, { sides: 4 });
  // The disc hangs across the pavement: its faces look along the street.
  for (const s of [-1, 1]) {
    const g = { ...f, u: f.n.map(v => -v * s), n: f.u.map(v => v * s), light: null };
    const ring = Array.from({ length: 28 }, (_, i) => { const t = (i / 28) * Math.PI * 2; return [Math.cos(t), Math.sin(t)]; });
    m.poly(g, skins.print, ring.map(([x, y]) => [-out * s + x * r, 0.24 + y * r, 0.012]), { uv: ring.map(([x, y]) => k.prints.uv("small", 0.5 + x * 0.47, 0.5 + y * 0.47)) });
  }
  m.lathe({ ...f, u: f.n.map(v => -v), n: f.u, light: null }, skins.trim, [-out, 0.24, 0], [[r - 0.004, -0.018], [r + 0.012, -0.018], [r + 0.012, 0.018], [r - 0.004, 0.018]], { segments: 28, axis: "c" });
}
