// What dresses the walls and ceilings of a room besides plaster: panelling or tiles up to the window sills, painted
// friezes and ceiling roses in the palace, radiators below the windows, switches and sockets.
import { shifted } from "./mesher.js";
import { shaded } from "./finishes.js";
import { DADO_T as T, along, board, endings, run, stretches, topOf } from "./rooms.js";

const HEIGHT = 0.79;        // of panelling: ends just below the sill boards
const ORNAMENT = { bucket: "ornament", color: [1, 1, 1] };   // picture of tools/assets/buildings/ornaments.mjs
const NAVY = [0.25, 0.375];                                  // its strips: lower and upper v
const CREAM = [0.375, 0.5];
/**
 * Panelling has a back of its own colour, `k` times as bright: renderers without exact edges show what is behind it in the
 * joints. It belongs to the plaster, which interior.js sets back behind all mouldings.
 */
const BACK = 0.003;
const backOf = (skin, k) => ({ bucket: "wall", color: (skin.mean || skin.color).map(v => v * k) });

/** s: shape of a room (rooms.js) with its lamps. */
export function* dressRoom(k, s) {
  const { dado, art, rose, tint } = s.finish;
  // A frieze runs all around the room, above the highest window.
  const foot = Math.max(s.h - 0.43, ...s.sides.flatMap(side => side.openings.map(topOf))) + 0.01;
  for (const side of s.sides) {
    // The low tier has no picture of the tiles, which would be one more draw call.
    if (dado) for (const [p, q, h] of zones(side)) DADOS[dado === "tiles" && !k.detail ? "painted" : dado](k, side, p, q, h);
    if (art && k.detail) frieze(k, side, foot);
    if (dado === "painted" && k.detail) fields(k, side, k.skins.wall(tint));
    for (const o of side.openings) if (o.type === "niche") radiator(k, shifted(side.f, o.a), k.skins.wall(tint), o.width / 2, o.height);
    if (k.detail) electrics(k, side, dado ? T : 0);
    yield;
  }
  if (!k.detail) return;
  k.m.inBin(2, () => {
    if (art) painted(k, s); else border(k, s);
    for (const lamp of s.lamps) if (rose) ceilingRose(k, s, lamp, art);
  });
}

/** Stretches of a wall for panelling, with its height there: windows of shops reach lower than others. */
function zones(side) {
  const low = side.openings.filter(o => o.type === "window" && o.sill < HEIGHT + 0.05);
  return stretches(side).flatMap(([p, q]) => {
    const out = [];
    let from = p;
    for (const o of low) {
      const [l, r] = [o.a - o.width / 2 - 0.13, o.a + o.width / 2 + 0.13];
      if (r < from || l > q) continue;
      out.push([from, l, HEIGHT], [Math.max(from, l), Math.min(q, r), o.sill - 0.06]);
      from = r;
    }
    out.push([from, q, HEIGHT]);
    return out.filter(([a, b]) => b - a > 0.02);
  });
}

/** Moulded rail that ends a panelling; profile for the detailed and the plain version. */
const RAIL = [
  [[0.02, 0], [0.02, 0.028], [-0.02, 0.028], [-0.02, T]],
  [[0.026, 0], [0.026, 0.026], [0.016, 0.03], [0.004, 0.026], [-0.01, 0.024], [-0.026, T]],
];

/** Stiles and rails with sunk panels above the foot line [[a, b], ...], which may climb with a flight of stairs. */
export function panelling(k, f, skin, line, h = HEIGHT) {
  const { m, detail } = k;
  m.sweep(f, along(skin), [...line].reverse().map(([a, b]) => [a, b + h]), RAIL[detail]);
  for (let i = 1; i < line.length; i += 1) {
    const [[p, foot], [q, end]] = [line[i - 1], line[i]];
    const [low, high, top] = [0.24, h - 0.09, h - 0.02];
    const quad = (a0, a1, b0, b1, c) => [[a0, b0], [a1, b0], [a1, b1], [a0, b1]].map(([x, y]) => [x, y + foot + ((x - p) / (q - p)) * (end - foot), c]);
    const n = Math.max(1, Math.round((q - p) / 0.75));
    const step = (q - p) / n;
    const edge = Math.min(0.045, step * 0.2);
    if (!detail) {  // the panels are only painted on, with the shadow of the upper edge and the light on the lower one
      m.poly(f, skin, quad(p, q, 0, top, T));
      for (let j = 0; j < n; j += 1) {
        const [l, r] = [p + step * j + edge, p + step * (j + 1) - edge];
        m.poly(f, shaded(skin, 0.88), quad(l, r, low, high, T + 0.002));
        m.poly(f, shaded(skin, 0.6), quad(l, r, high - 0.016, high, T + 0.004));
        m.poly(f, shaded(skin, 1.12), quad(l, r, low, low + 0.014, T + 0.004));
      }
      continue;
    }
    m.poly(f, backOf(skin, 0.6), quad(p, q, 0, top, BACK));
    for (let j = 0; j <= n; j += 1) {
      const [l, r] = [j ? p + step * j - edge : p, j < n ? p + step * j + edge : q];
      const wood = (nr) => board(skin, i * 97 + j * 4 + nr);
      m.poly(f, wood(0), quad(l, r, 0, top, T));
      if (j === n) break;
      const next = p + step * (j + 1) - edge;
      m.poly(f, along(wood(1)), quad(r, next, 0, low, T));
      m.poly(f, along(wood(2)), quad(r, next, high, top, T));
      m.sweep(f, along(skin), quad(r, next, low, high), [[0, T], [-0.005, T + 0.003], [-0.012, T - 0.002], [-0.02, T - 0.012]], { closed: true });
      m.poly(f, wood(3), quad(r + 0.02, next - 0.02, low + 0.02, high - 0.02, T - 0.012));
    }
  }
}

/** Narrow upright boards with grooves between them. */
function boarded(k, f, skin, p, q, h) {
  const { m, detail } = k;
  run(k, f, skin, p, q, h, RAIL[detail]);
  const top = h - 0.02;
  if (!detail) { m.poly(f, skin, [[p, 0, T], [q, 0, T], [q, top, T], [p, top, T]]); return; }
  const n = Math.max(1, Math.round((q - p) / 0.1));
  const step = (q - p) / n;
  const g = 0.007;
  const dark = shaded(skin, 0.5);
  m.poly(f, backOf(skin, 0.5), [[p, 0.1, BACK], [q, 0.1, BACK], [q, top, BACK], [p, top, BACK]]);
  for (let i = 0; i < n; i += 1) {
    const [l, r] = [p + step * i, p + step * (i + 1)];
    m.poly(f, i % 3 === 1 ? shaded(skin, 0.965) : skin, [[l + g, 0.1, T], [r - g, 0.1, T], [r - g, top, T], [l + g, top, T]]);
    m.poly(f, dark, [[r - g, 0.1, T], [r + g, 0.1, T], [r + g, top, T], [r - g, top, T]].map(([a, b, c], j) => [j === 0 || j === 3 ? a : r, b, j === 0 || j === 3 ? c : T - 0.008]));
    m.poly(f, dark, [[l, 0.1, T - 0.008], [l + g, 0.1, T], [l + g, top, T], [l, top, T - 0.008]]);
  }
}

/** Three rows of glazed tiles of 0.2 m under a strip of marble. */
function tiled(k, side, p, q, h) {
  const { m, skins } = k;
  const { f } = side;
  const [b0, b1] = [h - 0.64, h - 0.04];
  const n = Math.max(1, Math.round((q - p) / 0.8));  // the picture is four tiles wide
  const step = (q - p) / n;
  for (let i = 0; i < n; i += 1) {
    const [l, r] = [p + step * i, p + step * (i + 1)];
    m.poly(f, ORNAMENT, [[l, b0, T], [r, b0, T], [r, b1, T], [l, b1, T]], { uv: [[0.5, 0.625], [1, 0.625], [1, 1], [0.5, 1]] });
  }
  const strip = [[0.02, 0], [0.02, 0.024], [0.008, 0.028], [-0.03, 0.022], [-0.04, T]];
  run(k, f, skins.marble, p, q, h, strip);
  endings(k, side, skins.marble, p, q, h, strip);
}

const sectionOf = (k, h) => [...RAIL[k.detail].map(([b, c]) => [b + h, c]), [0, T]];
const DADOS = {
  wood(k, side, p, q, h) {
    panelling(k, side.f, k.skins.panel, [[p, 0], [q, 0]], h);
    endings(k, side, k.skins.panel, p, q, 0, sectionOf(k, h));
  },
  painted(k, side, p, q, h) {
    panelling(k, side.f, k.skins.dado, [[p, 0], [q, 0]], h);
    endings(k, side, k.skins.dado, p, q, 0, sectionOf(k, h));
  },
  boards(k, side, p, q, h) {
    boarded(k, side.f, k.skins.dado, p, q, h);
    endings(k, side, k.skins.dado, p, q, 0, sectionOf(k, h));
  },
  tiles: tiled,
};

/** Moulded frames with a gilt line on the wall between the openings, their fields a little deeper in colour. */
function fields(k, side, wall) {
  const { m, skins } = k;
  const { f, w, h, openings } = side;
  let left = [[0, w]];
  for (const o of openings) {
    const r = o.width / 2 + (o.type === "window" && o.head === "flat" ? 0.36 : 0.09);  // curtains hang beside these windows
    left = left.flatMap(([p, q]) => [[p, Math.min(q, o.a - r)], [Math.max(p, o.a + r), q]]);
  }
  for (const [p, q] of left) {
    const n = Math.ceil((q - p - 0.14) / 2);
    const step = (q - p - 0.14) / n;
    if (!n || step < 0.4) continue;
    for (let i = 0; i < n; i += 1) {
      const frame = (d) => { const [l, r, b, t] = [p + 0.14 + step * i + d, p + step * (i + 1) - d, HEIGHT + 0.14 + d, h - 0.42 - d]; return [[l, b], [r, b], [r, t], [l, t]]; };
      m.poly(f, shaded(wall, 0.9), frame(0).map(([a, b]) => [a, b, 0.002]));
      m.sweep(f, skins.stucco, frame(0), [[0.022, 0], [0.016, 0.014], [-0.004, 0.018], [-0.02, 0.002]], { closed: true });
      m.sweep(f, skins.gold, frame(0.065), [[0.012, 0.002], [0.004, 0.01], [-0.004, 0.01], [-0.012, 0.002]], { closed: true });
    }
  }
}

/** Painted strip below the crown moulding; `foot`: its lower edge. */
function frieze(k, { f, w, h }, foot) {
  const top = h - 0.2;
  const u = w / ((top - foot) * 8);
  k.m.poly(f, ORNAMENT, [[0, foot, 0.003], [w, foot, 0.003], [w, top, 0.003], [0, top, 0.003]], { uv: [[0, NAVY[0]], [u, NAVY[0]], [u, NAVY[1]], [0, NAVY[1]]] });
}

/** Moulding that runs around the ceiling. */
function border(k, s) {
  const [w, l, d] = [s.x1 - s.x0, s.z1 - s.z0, 0.42];
  k.m.sweep(s.ceiling, k.skins.stucco, [[d, d], [w - d, d], [w - d, l - d], [d, l - d]], [[0.028, 0], [0.018, 0.012], [-0.018, 0.012], [-0.028, 0]], { closed: true });
}

/** Painted border around a ceiling between two gilt lines. */
function painted(k, s) {
  const { m, skins } = k;
  const f = s.ceiling;
  const [w, l] = [s.x1 - s.x0, s.z1 - s.z0];
  const frame = (d) => [[d, d], [w - d, d], [w - d, l - d], [d, l - d]];
  const band = (d0, d1, c, skin, strip) => {
    const [out, into] = [frame(d0), frame(d1)];
    for (let i = 0; i < 4; i += 1) {
      const j = (i + 1) % 4;
      const long = Math.hypot(out[j][0] - out[i][0], out[j][1] - out[i][1]);
      const r = (d1 - d0) * 8;
      const e = (d1 - d0) / r;
      m.poly(f, skin, [[...out[i], c], [...out[j], c], [...into[j], c], [...into[i], c]], strip && { uv: [[0, strip[0]], [long / r, strip[0]], [long / r - e, strip[1]], [e, strip[1]]] });
    }
  };
  band(0.42, 0.7, 0.002, ORNAMENT, CREAM);
  band(0.395, 0.42, 0.004, skins.gold);
  band(0.7, 0.725, 0.004, skins.gold);
}

/** Round ornament above a lamp: painted in the palace, plain stucco elsewhere. */
function ceilingRose({ m, skins }, s, lamp, art) {
  const f = shifted(s.ceiling, lamp.x - s.x0, lamp.z - s.z0);
  const turn = (skin, segments, profile) => m.lathe(f, skin, [0, 0, 0], profile, { segments, axis: "c" });
  if (!art) {
    turn(skins.stucco, 24, [[0.36, 0], [0.35, 0.014], [0.32, 0.014], [0.31, 0.006], [0.23, 0.01], [0.17, 0.026], [0.12, 0.026], [0.1, 0.012]]);
    return;
  }
  const r = 1.15;
  const ring = Array.from({ length: 40 }, (_, i) => { const t = (i / 40) * Math.PI * 2; return [Math.cos(t), Math.sin(t)]; });
  m.poly(f, ORNAMENT, ring.map(([x, y]) => [x * r, y * r, 0.003]), { uv: ring.map(([x, y]) => [0.25 + x * 0.248, 0.75 + y * 0.248]) });
  turn(skins.gold, 40, [[r + 0.06, 0], [r + 0.05, 0.02], [r + 0.02, 0.026], [r - 0.012, 0]]);
}

/** Radiator in its niche, 2 w wide and `height` high; f: frame in the wall face with a = 0 in the middle of the niche. */
function radiator(k, f, wall, w, height) {
  const { m, skins, detail } = k;
  const deep = 0.12;
  const side = shaded(wall, 0.8);
  m.poly(f, shaded(wall, 0.7), [[-w, 0, -deep], [w, 0, -deep], [w, height, -deep], [-w, height, -deep]]);
  m.poly(f, side, [[-w, 0, 0], [-w, 0, -deep], [-w, height, -deep], [-w, height, 0]]);
  m.poly(f, side, [[w, 0, -deep], [w, 0, 0], [w, height, 0], [w, height, -deep]]);
  m.poly(f, shaded(wall, 0.45), [[-w, 0, 0], [w, 0, 0], [w, 0, -deep], [-w, 0, -deep]]);
  const [b0, b1, c0, c1] = [0.1, height - 0.13, -0.1, -0.008];
  const half = w - 0.07;
  if (!detail) { m.box(f, skins.radiator, -half, half, b0, b1, c0, c1, { faces: "FLRT" }); return; }
  const n = Math.round((half * 2) / 0.066);
  const step = (half * 2) / n;
  const line = [[0, -0.05, -0.9, 0.3], [0.14, -0.012, -0.6, 0.8], [0.5, 0, 0, 1], [0.86, -0.012, 0.6, 0.8], [1, -0.05, 0.9, 0.3]];
  for (let i = 0; i < n; i += 1) {
    const at = ([t, c]) => [-half + step * (i + t), c1 + c];
    for (let j = 0; j + 1 < line.length; j += 1) {
      const [[l, z0], [r, z1]] = [at(line[j]), at(line[j + 1])];
      const [n0, n1] = [line[j], line[j + 1]].map(v => [v[2], 0, v[3]]);
      m.poly(f, skins.radiator, [[l, b0, z0], [r, b0, z1], [r, b1, z1], [l, b1, z0]], { normals: [n0, n1, n1, n0] });
    }
    const [l, r] = [at([0.08])[0], at([0.92])[0]];
    m.poly(f, skins.radiator, [[l, b1, c1 - 0.02], [r, b1, c1 - 0.02], [r, b1 + 0.012, c0], [l, b1 + 0.012, c0]]);
  }
  for (const a of [-half + 0.04, half - 0.04]) m.box(f, skins.radiator, a - 0.016, a + 0.016, 0, b0, c0 + 0.02, c1 - 0.02, { faces: "FLR" });
  m.lathe(f, skins.brass, [half + 0.03, b0 + 0.05, -0.05], [[0.012, -0.03], [0.012, 0.02], [0.02, 0.022], [0.02, 0.05], [0.014, 0.056], [0, 0.057]], { segments: 8 });
}

/** A switch beside every door and sockets along the walls; `c`: thickness of the panelling. */
function electrics({ m, skins }, side, c) {
  const plate = (a, b, z) => {
    m.box(side.f, skins.plate, a - 0.041, a + 0.041, b - 0.041, b + 0.041, z, z + 0.009, { faces: "FLRTB", bevel: 0.004 });
    return z + 0.009;
  };
  const door = side.openings.find(o => o.type === "door");
  if (door) {
    const a = door.a + door.width / 2 + 0.24;
    if (a < side.w - 0.1 && !side.openings.some(o => o !== door && Math.abs(o.a - a) < o.width / 2 + 0.15)) {
      const z = plate(a, 1.12, 0);
      m.box(side.f, skins.plate, a - 0.022, a + 0.022, 1.09, 1.15, z, z + 0.005, { faces: "FTB", bevel: 0.003 });
    }
  }
  for (const [p, q] of stretches(side)) {
    if (q - p < 1.6) continue;
    const a = p + Math.min(0.5, (q - p) * 0.3);
    const z = plate(a, 0.29, c);
    m.lathe(side.f, shaded(skins.plate, 0.6), [a, 0.29, z], [[0.021, 0.001], [0, 0.001]], { segments: 10, axis: "c" });
  }
}
