// Buildings of dressed stone: the library (courses of stone and brick, round arches, a saw-tooth cornice of bricks) and
// the palace (iron grilles below relieving arches with tiles, pointed windows above, painted eaves); both have a stone
// gate, a roof of lead and a dome.
import { frameOf, shifted } from "./mesher.js";
import { around, aroundTower, CORNICE, moulding, STRING, topOf, without } from "./facade.js";
import { fountain } from "./fountain.js";
import { nicheLine, portal } from "./portal.js";
import { casing, glazing, grille, sill, tiles, voussoirs } from "./windows.js";
import { lowArch, overOpening } from "./shapes.js";
import { dome, hipRoof } from "./roof.js";
import { paint, shaded } from "./finishes.js";

const GATES = {
  kutuphane: { half: 1.75, top: 4.72, out: 0.25, niche: 1.24, spring: 2.95, rise: 0.72, name: { b: 4.1, width: 2.5 }, head: "shell" },
  saray: { half: 2.16, top: 4.4, out: 0.25, niche: 1.52, spring: 3.4, rise: 0.56, name: { b: 3.145, width: 2.5 }, head: "stalactites", rosettes: { a: 1.72, b: 3.8, r: 0.17 } },
};
const PITCH = (21 * Math.PI) / 180;

export function plan(d, sides) {
  const gate = GATES[d.style];
  const door = sides[0].openings.find(o => o.type === "door");
  door.niche = nicheLine(gate);
  door.foot = gate.half - 0.02;
  // On the street side of the palace's stair tower a fountain takes the place of the lowest window.
  const tower = d.style === "saray" ? sides.find(s => s.tower && s.name === "front") : null;
  if (tower) tower.openings = tower.openings.filter(o => o.floor > 0);
  return { plinth: { height: 0.72, out: 0.06 }, gate, tower, extra: [] };
}

export function dress(k) {
  const { d, sides, skins, plan: { gate, tower } } = k;
  const palace = d.style === "saray";
  for (const side of sides) for (const o of side.openings) if (o.type === "window") window(k, side, o, palace);
  const door = sides[0].openings.find(o => o.type === "door");
  const gap = gate.top > d.top ? [door.at - gate.half, door.at + gate.half] : null;  // a gate that goes through the eaves
  if (palace) {
    for (const side of sides) if (side.name !== "back" && !side.tower) tilePanels(k, side);
    d.storeys.slice(1).forEach(s => around(k, s.y - 0.18, skins.marble, STRING));
    around(k, d.top - 0.26, skins.marble, CORNICE, gap);
  } else {
    sawTooth(k, gap);
    if (!k.detail) brickCourses(k);
  }
  portal(k, shifted(sides[0].f, door.a), door, gate);
  if (tower) fountain(k, shifted(tower.f, tower.width / 2));

  k.drumWindow = (f, h) => drumWindow(k, f, h);
  const main = hipRoof(k, d.outer, d.top, { pitch: PITCH, over: d.eaves, kind: "lead", skins, gap });
  if (palace) paintedEaves(k, d.outer, d.top, d.eaves, gap);
  if (d.tower) {
    hipRoof(k, d.tower, d.towerTop, { pitch: PITCH, over: 0.4, kind: "lead", skins: { ...skins, soffit: skins.fascia } });
    aroundTower(k, d.towerTop - 0.26, skins.marble, CORNICE);
  }
  const [x, z] = [(d.outer.x0 + d.outer.x1) / 2, (d.outer.z0 + d.outer.z1) / 2];
  if (palace) dome(k, { x, z, y: main.top - 0.75, radius: 2.7, drum: 1.6 }, skins);
  else dome(k, { x, z, y: main.top - 1.0, radius: 2.2, drum: 1.15 }, skins);
}

function window(k, side, o, palace) {
  const { skins } = k;
  const f = shifted(side.f, o.a, o.b);
  const depth = 0.1;
  const upper = palace && o.floor > 0;
  const flush = o.plain;  // the stones of the arch lie in the wall
  casing(k, f, o, depth, skins.marble, 0.13, 0.03);
  sill(k, f, o, depth, skins.marble, 0.17);
  if (o.head !== "flat") {
    voussoirs(k, f, overOpening(o.width + 0.26, o.height, o.head, { steps: 16 }).slice(1, -1), 0.2, [skins.voussoir, skins.stone], { count: flush ? 13 : 15, proud: flush ? 0 : 0.027 });
  } else if (palace) relieving(k, f, o);
  glazing(k, f, o, depth, skins.frame, { rows: upper || !palace ? 4 : 3, fake: o.fake || o.blind, plaster: upper });
  if (palace && !upper) grille(k, f, o, -0.045, skins.iron);
}

/** Low arch that carries the wall above a rectangular window; İznik tiles fill it. */
function relieving(k, f, o) {
  const { skins } = k;
  const g = shifted(f, 0, o.height + 0.145);
  const w = o.width + 0.12;
  const path = lowArch(w, 0.42, 12);
  tiles(k, g, path, 0.004);
  voussoirs(k, g, path, 0.17, [skins.voussoir, skins.stone], { count: 9, proud: 0.03 });
}

/** Painted tiles in a marble frame between the windows of the upper storeys. */
function tilePanels(k, side) {
  const { m, skins } = k;
  const windows = side.openings.filter(o => o.type === "window" && o.floor > 0);
  windows.forEach((o, i) => {
    const next = windows.slice(i + 1).find(q => q.floor === o.floor);
    if (!next || next.a - o.a > 3.2) return;
    const w = Math.min(0.32, (next.a - o.a - o.width) / 2 - 0.27);
    if (w < 0.2) return;
    const f = shifted(side.f, (o.a + next.a) / 2, o.b + 0.1);
    const h = 1.36;
    const rim = k.detail ? 0.085 : 0;  // of the border
    const field = [[w - rim, rim], [w - rim, h - rim], [0, h - rim], [-w + rim, h - rim], [-w + rim, rim]];
    tiles(k, f, field, 0.004, 0.3);  // four of them are just higher than the field
    // Border: the strip of white vines on blue lies between v = 0.25 and 0.375 of the picture.
    const s = 0.121 / rim;
    const around = [[-w, 0], [w, 0], [w, h], [-w, h]];
    if (k.detail) m.sweep(f, { ...skins.ornament, scale: s, shift: [0, 0.252] }, around, [[0, 0.004], [-rim, 0.004]], { closed: true });
    m.sweep(f, skins.marble, around, [[0.05, 0], [0.042, 0.028], [0.008, 0.028], [0, 0.004]], { closed: true });
  });
}

/** Double courses of brick between the stones; the higher tiers have them in the texture of the wall. */
function brickCourses({ m, sides, plan: { gate } }) {
  const [rise, high, c] = [1.2, 0.24, 0.008];
  const row = paint(0xb07f6a, 0.9);  // bricks and the mortar between them
  const ring = 0.36;  // of the casing and the stones around an arch
  for (const { f, parts, height, openings } of sides) {
    for (let b = rise; b < height - 0.6; b += rise) {
      const gaps = openings.filter(o => o.b < b + high && (o.foot ? gate.top : topOf(o) + ring) > b).map((o) => {
        const w = o.foot || o.width / 2 + (b + high > o.b + o.height ? ring : 0.05);  // 0.05: it ends behind the casing
        return [o.a - w, o.a + w];
      });
      for (const [p, q] of without(parts, gaps)) {
        for (const y of [b + 0.048, b + 0.144]) m.poly(f, row, [[p, y, c], [q, y, c], [q, y + 0.05, c], [p, y + 0.05, c]]);
      }
    }
  }
}

/** Two rows of bricks set at an angle below the eaves ("kirpi saçak"), between projecting courses. */
function sawTooth(k, gap) {
  const { m, d, sides, skins, detail } = k;
  const top = d.top;
  const pitch = !detail ? 0.6 : top > 5 ? 0.2 : 0.15;  // high up fewer bricks do
  sides.filter(s => !s.tower).forEach((side) => {
    const skip = gap && side.name === "front" ? gap.map(side.f.along) : null;
    for (let row = 0; row < 2; row += 1) {
      const [b0, b1, c] = [top - 0.27 + row * 0.12, top - 0.19 + row * 0.12, 0.04 + row * 0.07];
      m.box(side.f, skins.brick, -c, side.width + c, b1, b1 + 0.04, 0, c + 0.045, { faces: "FLRB" });
      m.box(side.f, skins.mortar, -c + 0.02, side.width + c - 0.02, b0, b1, 0, c - 0.02, { faces: "FLR" });
      const n = Math.round((side.width + c * 2) / pitch);
      for (let i = 0; i < n; i += 1) {
        const a = -c + ((side.width + c * 2) * (i + 0.5)) / n;
        if (skip && a > skip[0] && a < skip[1]) continue;
        const h = pitch * 0.46;
        const tone = shaded(skins.brick, 0.82 + ((i * 7 + row * 3) % 5) * 0.09);
        m.poly(side.f, tone, [[a - h, b0, c - 0.02], [a, b0, c + 0.035], [a, b1, c + 0.035], [a - h, b1, c - 0.02]]);
        m.poly(side.f, tone, [[a, b0, c + 0.035], [a + h, b0, c - 0.02], [a + h, b1, c - 0.02], [a, b1, c + 0.035]]);
        m.poly(side.f, shaded(tone, 0.7), [[a - h, b0, c - 0.02], [a + h, b0, c - 0.02], [a, b0, c + 0.035]]);
      }
    }
    m.box(side.f, skins.brick, -0.02, side.width + 0.02, top - 0.31, top - 0.27, 0, 0.03, { faces: "FLRB" });
  });
}

/** Underside of the wide eaves: a painted band between gilded mouldings, divided by timber ribs. */
function paintedEaves(k, rect, y, over, gap) {
  const { m, skins, detail } = k;
  const strip = (skin, profile) => moulding(k, rect, y, skin, profile, { front: gap });
  const flat = (d0, d1, skin) => strip(skin, [[d0, 0], [d1, 0]]);
  flat(0, 0.14, skins.fascia);
  flat(over - 0.13, over, skins.fascia);
  const band = over - 0.27;
  const s = 0.121 / band;
  // The strip of cream vines lies between v = 0.375 and 0.5 of the picture.
  if (detail) flat(0.14, over - 0.13, { ...skins.ornament, scale: s, shift: [0, 0.377] }); else flat(0.14, over - 0.13, skins.wallTrim);
  if (!detail) return;
  for (const d of [0.14, over - 0.13]) strip(skins.gold, [[d - 0.02, 0], [d - 0.014, -0.018], [d + 0.014, -0.018], [d + 0.02, 0]]);
  const down = frameOf([0, y, 0], [1, 0, 0], [0, 0, 1]);
  const [w, l] = [rect.x1 - rect.x0, rect.z1 - rect.z0];
  const [nx, nz] = [Math.round(w / 1.2), Math.round(l / 1.2)];
  for (let i = 0; i <= nx; i += 1) {
    const x = rect.x0 + (w * i) / nx;
    const open = gap && x > gap[0] && x < gap[1];
    for (const [z0, z1] of [[rect.z0 - over, rect.z0], ...(open ? [] : [[rect.z1, rect.z1 + over]])]) m.box(down, skins.fascia, x - 0.045, x + 0.045, z0 + 0.02, z1 - 0.02, 0, 0.05, { faces: "FLR" });
  }
  for (let i = 0; i <= nz; i += 1) {
    const z = rect.z0 + (l * i) / nz;
    for (const [x0, x1] of [[rect.x0 - over, rect.x0], [rect.x1, rect.x1 + over]]) m.box(down, skins.fascia, x0 + 0.02, x1 - 0.02, z - 0.045, z + 0.045, 0, 0.05, { faces: "FTB" });
  }
}

/** Small arched window in the drum of a dome; f: its foot on the drum, h: height of the drum. */
function drumWindow(k, f, h) {
  const { m, skins } = k;
  const o = { width: 0.42, height: h * 0.42, head: "round" };
  const g = shifted(f, 0, h * 0.2, 0.004);
  const line = overOpening(o.width, o.height, o.head, { steps: 8 });
  // It mirrors the sky, more so towards the top.
  m.poly(g, skins.pane, line.map(([p, q]) => [p, q, 0]), { tones: line.map(p => 1.5 + (6 * p[1]) / h) });
  m.sweep(g, skins.stone, line, [[0.1, 0], [0.1, 0.035], [0, 0.035], [0, 0]]);
  if (!k.detail) return;
  for (let i = 1; i < 3; i += 1) m.box(g, skins.stone, -o.width / 2, o.width / 2, (o.height * i) / 3 - 0.01, (o.height * i) / 3 + 0.01, 0, 0.02, { faces: "FTB" });
  m.box(g, skins.stone, -0.011, 0.011, 0, o.height + o.width * 0.46, 0, 0.02, { faces: "FLR" });
}
