// Town houses (style "bina"). All have a stone plinth, casements with louvred shutters, a panelled entrance with the name of
// the house and lanterns, and, where the plan leaves room, a bay above the door. Three kinds of walls: painted boards as
// on the Bosphorus, white render between dark timbers as in Safranbolu, and coloured render with corner stones.
import { shifted } from "./mesher.js";
import { around, aroundTower, CORNICE, STRING, topOf, without } from "./facade.js";
import { bayOf, buildBay } from "./bay.js";
import { board, doorway, flowerBox, hood, laid, lantern, pilaster, transom } from "./fittings.js";
import { casing, glazing, shutters, sill } from "./windows.js";
import { chimney, hipRoof } from "./roof.js";
import { shaded } from "./finishes.js";
import { noise } from "./atlas.js";

const PLINTH = 0.52;
const PITCH = (25 * Math.PI) / 180;
const SURROUND = 1.24;   // half of what the entrance takes from the front

/** What has to be known before anything is drawn: see createExterior(). */
export function plan(d, sides) {
  const door = sides[0].openings.find(o => o.type === "door");
  door.over = 0.37;      // the light above the door is an opening of the outer face only
  door.foot = SURROUND;
  for (const side of sides) for (const o of side.openings) if (o.type === "window" && !o.blind) o.leaf = leafWidth(side, o);
  const width = Math.min(d.outer.x1 - d.outer.x0, d.outer.z1 - d.outer.z0);
  const ridge = d.top + 0.17 + (width / 2 + d.eaves) * Math.tan(PITCH);
  const bay = bayOf(d, door.at);
  const fits = door.a - bay.half > 1 && sides[0].width - door.a - bay.half > 1 && ridge > bay.peak + 0.05;
  for (const side of sides) side.boarded = d.colours.wood === "boards";
  if (fits) bay.sides.forEach((s) => { s.boarded = d.colours.wood === "boards"; });
  return { plinth: { height: PLINTH, out: 0.05 }, bay: fits ? bay : null, extra: fits ? bay.sides : [] };
}

export function dress(k) {
  const { d, sides, skins, plan: { bay } } = k;
  const front = sides[0];
  const gap = bay && bay.gap;
  for (const side of [...sides, ...(bay ? bay.sides : [])]) {
    if (side.boarded) boards(k, side);
    else if (d.colours.wood === "frame") timbers(k, side); else quoins(k, side);
    if (side.boarded || d.colours.wood === "frame") cornerBoards(k, side);
    for (const o of side.openings) if (o.type === "window") window(k, side, o);
  }
  if (d.colours.wood !== "frame") d.storeys.slice(1).forEach(s => around(k, s.y - 0.18, skins.trim, STRING));
  around(k, d.top - 0.26, skins.trim, CORNICE, gap);
  const door = front.openings.find(o => o.type === "door");
  entrance(k, shifted(front.f, door.a), door);

  const main = hipRoof(k, d.outer, d.top, { pitch: PITCH, over: d.eaves, kind: "tiles", skins, gap });
  if (d.tower) {
    hipRoof(k, d.tower, d.towerTop, { pitch: PITCH, over: 0.4, kind: "tiles", skins });
    aroundTower(k, d.towerTop - 0.26, skins.trim, CORNICE);
  }
  if (bay) buildBay(k, bay, main);
  chimney(k, d.outer.x0 + 3.1, d.b.z - 1.6, d.top + 0.6, main.top + 0.5, skins);
}

function window(k, side, o) {
  const { skins, d } = k;
  const f = shifted(side.f, o.a, o.b);
  const depth = 0.1;
  casing(k, f, o, depth, skins.trim);
  sill(k, f, o, depth, skins.trim);
  if (d.colours.wood !== "frame") hood(k, f, skins.trim, -o.width / 2 - 0.11, o.width / 2 + 0.11, o.height + 0.1, 0.02, side.bay ? 0.045 : 0.07, { plain: o.plain });
  if (o.blind) { shutters(k, f, o, skins.shutter, { closed: true }); return; }
  glazing(k, f, o, depth, skins.frame, side.bay ? { rows: 2, fake: true } : { fake: o.fake });
  if (o.leaf > 0.24) shutters(k, f, o, skins.shutter, { wide: o.leaf, on: d.colours.wood === "frame" ? 0.012 : 0.032 });  // clear of boards and corner stones
  const box = side.name === "front" && (side.bay || (d.seed >> (Math.round(o.a) % 7)) & 1);
  if (box) flowerBox(k, f, -o.width / 2 + 0.04, o.width / 2 - 0.04, 0.006, (d.seed % 1000) + Math.round(o.a * 10), { near: !o.plain && !side.bay, through: !o.fake && !side.bay });
}

/** How wide the leaves of a shutter can be so that they find room on the wall beside the window. */
function leafWidth(side, o) {
  let wide = o.width / 2;
  const [l, r] = [o.a - o.width / 2, o.a + o.width / 2];
  for (const n of side.openings) {
    if (n === o || n.floor !== o.floor) continue;
    const gap = n.a > o.a ? n.a - n.width / 2 - r : l - n.a - n.width / 2;
    wide = Math.min(wide, n.type === "door" ? gap - (SURROUND - n.width / 2) - 0.16 : (gap - 0.32) / 2);
  }
  for (const [p, q] of side.parts) if (o.a > p && o.a < q) wide = Math.min(wide, l - p - 0.4, q - r - 0.4);
  return wide;
}

/** Stretches of a side between the heights b0 and b1 that no window or door takes. */
function free(side, b0, b1, edge = 0.09) {
  const taken = side.openings.filter(o => o.b - 0.06 < b1 && topOf(o) + (o.over || 0) + (o.type === "door" ? 0 : edge) > b0);
  return without(side.parts, taken.map(o => { const w = o.width / 2 + (o.type === "door" ? 0 : edge); return [o.a - w, o.a + w]; }));
}

/** Overlapping horizontal boards: every one leans out at its foot and throws a thin line of shade. */
function boards(k, side) {
  const { m, skins } = k;
  const from = side.bay ? 0 : PLINTH - 0.02;
  const to = side.height - (side.bay ? 0 : 0.2);
  const n = Math.round((to - from) / 0.15);
  const h = (to - from) / n;
  for (let i = 0; i < n; i += 1) {
    const [b0, b1] = [from + h * i, from + h * (i + 1)];
    const near = k.detail && side.f.o[1] + b0 < 3 && side.name !== "back";
    for (const [p, q] of free(side, b0, b1)) {
      const joints = [p, ...(q - p > 3 ? [p + (q - p) * (0.25 + 0.5 * noise(i * 3.7, p, 21))] : []), q];
      for (let j = 1; j < joints.length; j += 1) {
        const [l, r] = [joints[j - 1], joints[j]];
        const skin = shaded(skins.siding, 0.9 + 0.18 * noise(i * 5.3, l * 2.1, 8));
        const at = (b) => 0.026 - (0.019 * (b - b0)) / h;
        const strip = (p0, p1, tones) => m.poly(side.f, skin, [[l, p0, at(p0)], [r, p0, at(p0)], [r, p1, at(p1)], [l, p1, at(p1)]], { tones });
        if (!near) { strip(b0, b1, [1.1, 1.1, 0.8, 0.8]); continue; }  // from afar the thin edge would break up into dashes
        strip(b0, b1 - 0.014);
        strip(b1 - 0.014, b1, [0.62, 0.62, 0.4, 0.4]);
        m.poly(side.f, shaded(skin, 0.55), [[l, b0, 0], [r, b0, 0], [r, b0, 0.026], [l, b0, 0.026]]);
      }
    }
  }
}

/** Dark timbers that show in the white render: at every floor, above the windows and below the eaves. */
function timbers(k, side) {
  const levels = side.bay ? [[0.06, 0.2], [side.height - 0.13, side.height]] : [
    [PLINTH + 0.03, PLINTH + 0.17], [side.height - 0.4, side.height - 0.26],
    ...k.d.storeys.map(s => [s.y + 2.71, s.y + 2.84]), ...k.d.storeys.slice(1).map(s => [s.y - 0.12, s.y + 0.08]),
  ];
  for (const [b0, b1] of levels) {
    const near = b1 < 3 && side.name !== "back";
    for (const [p, q] of free(side, b0, b1)) k.m.box(side.f, shaded(k.skins.trim, 0.9 + 0.2 * noise(p, b0 * 9, 4)), p, q, b0, b1, 0, 0.022, { faces: "FTBLR", bevel: near ? 0.006 : 0 });
  }
}

/** Corner stones, long and short in turns: blocks that turn around the corners of the front and the back. */
function quoins(k, side) {
  if (side.tower || (side.name !== "front" && side.name !== "back")) return;
  const { m, d, skins } = k;
  const b0 = side.bay ? 0.06 : PLINTH + 0.03;
  const top = side.height - (side.bay ? 0 : 0.26);
  const n = Math.round((top - b0) / 0.3);
  const h = (top - b0) / n;
  const [w, c, e] = [side.width, 0.026, 0.016];
  const f = laid(side.f, 0);
  const beside = d.tower && side.name === "front" && !side.bay ? d.outer.z1 - d.tower.z1 - 0.01 : 1;  // the stair tower leaves this much of the right wall
  for (let i = 0; i < n; i += 1) {
    const [p, q] = [b0 + h * i + 0.006, b0 + h * (i + 1) - 0.006];
    const [along, around] = i % 2 ? [0.44, 0.27] : [0.27, 0.44];
    const near = side.f.o[1] + q < 3.2 && side.name !== "back";
    const profile = near ? [[0, p], [c - e, p], [c, p + e], [c, q - e], [c - e, q], [0, q]] : [[0, p], [c, p], [c, q], [0, q]];
    const stone = (s) => shaded(skins.quoin, 0.86 + 0.2 * noise(i * 3.1, w * s, 6));
    m.sweep(f, stone(1), [[0, around], [0, 0], [along, 0]], profile, { caps: true });
    m.sweep(f, stone(2), [[w - along, 0], [w, 0], [w, Math.min(around, beside)]], profile, { caps: true });
  }
}

/** Upright boards that cover the corners of a timber house; those of the front and the back turn around the corner. */
function cornerBoards(k, side) {
  const [b0, b1] = side.bay ? [0.04, side.height + 0.05] : [PLINTH, side.height - 0.25];
  const [wide, c, e] = [side.bay ? 0.13 : 0.17, 0.035, 0.008];
  const turn = side.name === "front" || side.name === "back" ? [[e - c, c], [-c, c - e], [-c, 0]] : [[0, c]];
  const profile = [[wide, 0], [wide, c - e], [wide - e, c], ...turn];
  const board = (at, path) => { if (!side.nooks.includes(at)) k.m.sweep(side.f, k.skins.trim, path, profile); };
  for (const [p, q] of side.parts) {
    if (p === 0) board(p, [[p, b0], [p, b1]]);
    if (q === side.width) board(q, [[q, b1], [q, b0]]);  // downwards: the other way round
  }
}

/** Pilasters, a light above the door, a frieze with the name, a cornice, two lanterns and the number of the house. */
function entrance(k, f, o) {
  const { m, skins } = k;
  const w = o.width / 2;
  const top = o.b + o.height + o.over;
  doorway(k, f, o, skins.trim, skins.step);
  transom(k, f, o, skins.door);
  for (const s of [-1, 1]) {
    pilaster(k, f, skins.trim, s < 0 ? -w - 0.24 : w - 0.002, s < 0 ? -w + 0.002 : w + 0.24, 0, top, 0.07, skins.step);
    lantern(k, f, s * (w + 0.13), 2.2);
  }
  const a = w + 0.27;
  m.box(f, skins.trim, -a, a, top, top + 0.06, 0, 0.075, { faces: "FLRB" });
  m.box(f, skins.trim, -a + 0.02, a - 0.02, top + 0.06, top + 0.44, 0, 0.06, { faces: "FLR" });
  m.box(f, shaded(skins.trim, 0.9), -a + 0.12, a - 0.12, top + 0.085, top + 0.415, 0.06, 0.072, { faces: "FLRTB", bevel: 0.008 });
  board(k, f, 0, top + 0.25, 0.285 * k.prints.aspect("name"), 0.285, 0.076);
  hood(k, f, skins.trim, -a, a, top + 0.44, 0.06, 0.17, { cover: skins.lead });
  m.box(f, skins.enamel, w + 0.055, w + 0.205, 1.5, 1.65, 0.05, 0.082, { bevel: 0.004 });
  board(k, f, w + 0.13, 1.575, 0.138, 0.138, 0.086, "small");
}
