// Ceiling lamps: which one hangs in a room and where, what light it gives, and how it is made.
import { frameOf } from "./mesher.js";
import { paint } from "./finishes.js";

/** Height of the light below the ceiling, brightness and reach of the real light, glow on the walls around it. */
const KINDS = {
  globe: { drop: 0.82, intensity: 4.2, distance: 8 },
  shade: { drop: 0.86, intensity: 3.6, distance: 7 },
  bell: { drop: 1.05, intensity: 4.0, distance: 7.5 },
  enamel: { drop: 0.95, intensity: 3.8, distance: 7.5 },
  mosaic: { drop: 1.1, intensity: 3.2, distance: 6.5 },
  crown: { drop: 1.02, intensity: 6.5, distance: 9.5 },
};
const BY_ROOM = { hall: "globe", bed: "shade", archive: "enamel", library: "bell", cafe: "mosaic", council: "globe", guest: "shade", office: "globe" };
const WARM = 0xffd6a0;

/** Lamps of a room (rooms.js: shapesOf): {kind, x, z, top, y, color, intensity, distance}, y being where the light is. */
export function lampsOf(s, style) {
  const { room, kind } = s.finish;
  const grand = style === "saray" && kind !== "archive";
  const name = grand ? "crown" : style === "kutuphane" ? "bell" : BY_ROOM[kind];
  const lamp = KINDS[name];
  const [w, l] = [room.width, room.depth];
  const cols = Math.max(1, Math.round(w / (grand ? 6.4 : 5)));
  const rows = grand ? 1 : Math.max(1, Math.round(l / 4.4));
  const top = s.y + s.h;
  return Array.from({ length: cols * rows }, (_, i) => ({
    kind: name, top, y: top - lamp.drop, color: WARM, intensity: lamp.intensity, distance: lamp.distance,
    x: room.minX + (w * ((i % cols) + 0.5)) / cols, z: room.minZ + (l * (Math.floor(i / cols) + 0.5)) / rows,
  }));
}

const BRASS = paint(0xb98d45, 0.28, 1);
const OPAL = paint(0xfbe6c4, 0.35, 0, 0.2);
const BULB = paint(0xffe2b0, 0.4, 0, 0.95);
const CORD = paint(0x2a2521, 0.6);
const GLASS = [0xf0dcae, 0x1c7f86, 0xa32a22, 0xd08a24, 0x24478c].map(c => paint(c, 0.22, 0, 0.13));

/** The low tier has no reflections: there the gleam is painted on, bright towards the ceiling and the front windows. */
const gleam = ([x, back, up]) => 0.72 + 0.28 * up + 0.9 * Math.max(0, 0.5 * x - 0.7 * back + 0.5 * up) ** 4;

/** Draws a lamp. light: place of the ceiling above it in the light picture. */
export function hang(k, lamp, light) {
  const { m, detail } = k;
  const f = frameOf([lamp.x, lamp.top, lamp.z], [1, 0, 0], [0, 0, -1], () => light);  // c = height below the ceiling, negative
  if (!detail) f.shade = gleam;
  const drop = lamp.top - lamp.y;
  const seg = detail ? 20 : 12;
  const turn = (skin, profile, segments = seg, at = [0, 0, 0]) => m.lathe(f, skin, at, profile, { segments, axis: "c" });
  const cord = (to, r = 0.006, skin = BRASS) => m.tube(f, skin, [[0, 0, 0], [0, 0, to]], r, { sides: detail ? 6 : 3 });
  turn(BRASS, [[0.012, -0.055], [0.03, -0.045], [0.06, -0.022], [0.066, -0.006], [0.066, 0]], detail ? 16 : 6);
  if (lamp.kind === "globe") {
    const r = 0.155;
    cord(-drop + r + 0.05);
    turn(BRASS, [[0.055, -drop + r - 0.02], [0.062, -drop + r + 0.005], [0.05, -drop + r + 0.03], [0.012, -drop + r + 0.06]], detail ? 16 : 6);
    turn(OPAL, ball(r, -drop, detail ? 9 : 6));
  } else if (lamp.kind === "shade") {
    cord(-drop + 0.02, 0.005, CORD);
    const [r0, r1, b, t] = [0.27, 0.21, -drop - 0.13, -drop + 0.13];
    const cloth = paint(0xf3e2c2, 0.8, 0, 0.17);
    turn(cloth, [[r0, b], [r1, t]]);
    turn(paint(0xffedcf, 0.8, 0, 0.36), [[r1 - 0.004, t], [r0 - 0.004, b]]);
    if (detail) for (const [r, y] of [[r0, b], [r1, t]]) turn(BRASS, [[r - 0.003, y - 0.004], [r + 0.004, y], [r - 0.003, y + 0.004]]);
    turn(BULB, ball(0.045, -drop - 0.02, detail ? 5 : 3), detail ? 10 : 6);
  } else if (lamp.kind === "bell" || lamp.kind === "enamel") {
    const bell = lamp.kind === "bell";
    const [r, h] = bell ? [0.2, 0.17] : [0.23, 0.14];
    const outside = bell ? paint(0x1f5a43, 0.16, 0, 0.1) : paint(0x27433b, 0.3);
    cord(-drop + h + 0.02, 0.0055, bell ? BRASS : CORD);
    const line = bell ? [[r, 0], [r * 0.97, h * 0.3], [r * 0.78, h * 0.62], [r * 0.45, h * 0.86], [0.03, h]] : [[r, 0], [r * 0.72, h * 0.42], [0.05, h * 0.78], [0.035, h]];
    turn(outside, line.map(([x, y]) => [x, y - drop]));
    turn(paint(0xfff6e4, 0.5, 0, 0.3), [...line].reverse().map(([x, y]) => [Math.max(0.004, x - 0.005), y - 0.004 - drop]));
    turn(BRASS, [[0.036, h - drop - 0.004], [0.034, h - drop + 0.03], [0.012, h - drop + 0.05]], detail ? 12 : 6);
    turn(BULB, ball(0.045, 0.045 - drop, detail ? 5 : 3), detail ? 10 : 6);
  } else if (lamp.kind === "mosaic") {
    cord(-drop + 0.2, 0.005);
    const r = 0.125;
    turn(BRASS, [[0.035, -drop + r - 0.015], [0.052, -drop + r + 0.02], [0.02, -drop + r + 0.05], [0.008, -drop + r + 0.1]], detail ? 14 : 6);
    turn(BRASS, [[0, -drop - r - 0.07], [0.012, -drop - r - 0.045], [0.02, -drop - r - 0.02], [0.045, -drop - r + 0.012]], detail ? 12 : 6);
    mosaic(k, f, r, -drop);
  } else crown(k, f, drop, turn);
}

const ball = (r, y, n) => Array.from({ length: n + 1 }, (_, i) => { const t = -Math.PI / 2 + (Math.PI * i) / n; return [Math.max(0, r * Math.cos(t)), y + r * Math.sin(t)]; });

/** Glass ball of small coloured pieces in a pattern of stars, the lamp of every bazaar. */
function mosaic({ m, detail }, f, r, y) {
  const [rows, cols] = detail ? [9, 20] : [7, 15];  // a star is five columns wide
  const at = (i, j) => { const [t, q] = [-Math.PI / 2 + (Math.PI * i) / rows, (Math.PI * 2 * j) / cols]; return [Math.cos(t) * Math.cos(q), Math.cos(t) * Math.sin(q), Math.sin(t)]; };
  for (let i = 0; i < rows; i += 1) {
    for (let j = 0; j < cols; j += 1) {
      const from = Math.abs(i - (rows - 1) / 2) + Math.abs((j % 5) - 2);  // distance from the middle of a star
      const skin = GLASS[[2, 3, 1, 0, 4, 1, 4][Math.round(from)]];
      const corners = [at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i + 1, j)].filter((_, q) => (i === 0 ? q !== 1 : i < rows - 1 || q !== 2));
      m.poly(f, skin, corners.map(p => [p[0] * r, p[1] * r, p[2] * r + y]), { normals: corners });
    }
  }
}

/** Brass chandelier with candle lights on curved arms. */
function crown({ m, detail }, f, drop, turn) {
  m.tube(f, BRASS, [[0, 0, 0], [0, 0, -drop + 0.3]], 0.008, { sides: detail ? 5 : 3 });
  turn(BRASS, [[0, -0.3], [0.018, -0.275], [0.01, -0.245], [0.04, -0.21], [0.066, -0.16], [0.06, -0.11], [0.022, -0.07], [0.034, 0], [0.012, 0.06], [0.013, 0.2], [0.03, 0.225], [0.01, 0.27], [0.008, 0.31]]
    .map(([r, y]) => [r, y - drop]), detail ? 12 : 8);
  const arms = detail ? 7 : 5;
  for (let i = 0; i < arms; i += 1) {
    const t = ((i + 0.5) / arms) * Math.PI * 2;
    const at = (r, y) => [r * Math.cos(t), r * Math.sin(t), y - drop];
    const n = detail ? 7 : 4;
    const line = Array.from({ length: n + 1 }, (_, j) => { const q = j / n; return at(0.045 + 0.375 * q, -0.13 - 0.1 * Math.sin(q * Math.PI * 0.95) + 0.12 * q * q); });
    m.tube(f, BRASS, line, 0.0095, { sides: detail ? 4 : 3 });
    const [x, y, z] = line[n];
    m.lathe(f, BRASS, [x, y, z], [[0, -0.024], [0.013, -0.006], [0.042, 0.014], [0.012, 0.02], [0.013, 0.08]], { segments: detail ? 8 : 5, axis: "c" });
    m.lathe(f, BULB, [x, y, z], [[0.01, 0.078], [0.02, 0.108], [0.008, 0.155], [0, 0.175]], { segments: detail ? 6 : 4, axis: "c" });
  }
}
