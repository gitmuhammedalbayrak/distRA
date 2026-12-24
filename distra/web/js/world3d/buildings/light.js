// Daylight in the rooms, worked out once while a house is built and kept in a small picture per storey: what falls in
// through every window (sky from above the horizon, sunlit ground from below), what the walls, the floor and the sun
// patches pass on, and the shade in the corners. The sun itself is not in the picture where the shadow map draws it.
import { OUTER_T } from "../layout.js";
import { createAtlas, fbm } from "./atlas.js";
import { LIGHT_RANGE } from "./finishes.js";

const CELL = 0.62;             // least size of the patches that pass light on, metres
const PATCHES = 640;           // about as many in a large room; the work grows with the square of their number
const BOUNCES = 5;
const SUN = { dir: [0.553, 0.743, 0.377], color: [1.655, 1.44, 1.14] };  // render.js, as brightness of a white surface
/** Brightness of the sky and of the ground outside, by the side of the house that a window is on. */
const OUTSIDE = {
  front: { sky: [0.5, 0.55, 0.64], ground: [0.4, 0.36, 0.28] },
  right: { sky: [0.52, 0.57, 0.66], ground: [0.42, 0.38, 0.3] },
  back: { sky: [0.37, 0.42, 0.51], ground: [0.24, 0.23, 0.2] },
  left: { sky: [0.36, 0.41, 0.5], ground: [0.24, 0.23, 0.2] },
};
const PANE = 0.72;             // part of the light that glass and frames let through
/** What an eye that is used to rooms makes of it: medium brightness, and how much of contrast and colour stays. */
const EYE = { ref: 0.034, level: 0.65, contrast: 0.82, rooms: 0.3, colour: 0.6 };

const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const smooth = (v) => { const t = v < 0 ? 0 : v > 1 ? 1 : v; return t * t * (3 - 2 * t); };

/** Part of the half sphere above a point that a rectangle fills, weighted by the angle of incidence. The rectangle
 * [x0, x1] x [y0, y1] lies `z` in front of the point; axis: 0 = the point looks along +x, 1 = -x, 2 = +y, 3 = -y,
 * 4 = towards the plane of the rectangle. */
function seen(axis, x0, x1, y0, y1, z) {
  if (axis === 4) {
    const corner = (x, y) => {
      const [p, q] = [Math.sqrt(x * x + z * z), Math.sqrt(y * y + z * z)];
      return (x / p) * Math.atan(y / p) + (y / q) * Math.atan(x / q);
    };
    return Math.max(0, (corner(x1, y1) - corner(x0, y1) - corner(x1, y0) + corner(x0, y0)) / (2 * Math.PI));
  }
  if (axis === 1) return seen(0, -x1, -x0, y0, y1, z);
  if (axis === 2) return seen(0, y0, y1, x0, x1, z);
  if (axis === 3) return seen(0, -y1, -y0, x0, x1, z);
  if (x0 < 0) x0 = 0;
  if (x1 <= x0) return 0;
  const [p, q] = [Math.sqrt(x0 * x0 + z * z) || 1e-6, Math.sqrt(x1 * x1 + z * z)];
  return Math.max(0, (z / (2 * Math.PI)) * ((Math.atan(y1 / p) - Math.atan(y0 / p)) / p - (Math.atan(y1 / q) - Math.atan(y0 / q)) / q));
}

/** Faces of a room for the light: size, position (o + u a + v b), normal, own colour and which part of it is open. */
function facesOf(s, tones) {
  const { floor, ceiling } = s;
  const w = s.x1 - s.x0;
  const l = s.z1 - s.z0;
  return [
    ...s.sides.map(side => ({ ...side.f, w: side.w, h: side.h, color: tones.wall, openings: side.openings, side })),
    { ...floor, o: [s.minX, floor.o[1], floor.o[2]], w: s.maxX - s.minX, h: l, color: tones.floor, openings: [], level: "floor" },
    { ...ceiling, w, h: l, color: tones.ceiling, openings: [], level: "ceiling" },
  ];
}

/** Openings that let light in: windows from outside, passages from the next room. */
function sourcesOf(s, eaves) {
  const out = [];
  for (const side of s.sides) {
    for (const o of side.openings) {
      const glazed = o.type === "window";
      if (!glazed && o.type !== "arch") continue;
      const src = {
        f: side.f, opening: o, passage: !glazed, depth: glazed ? OUTER_T : 0.001,
        a0: Math.max(0, o.a - o.width / 2) + 0.03, a1: Math.min(side.w, o.a + o.width / 2) - 0.03, b0: o.sill + 0.03, b1: o.sill + o.height * (o.head === "flat" ? 1 : 1.06) - 0.03,
      };
      if (glazed) Object.assign(src, { sky: OUTSIDE[side.name].sky.map(v => v * PANE), ground: OUTSIDE[side.name].ground.map(v => v * PANE), over: eaves.over, high: eaves.y - s.y });
      out.push(src);
    }
  }
  return out;
}

/** Position of a point of `face` in the frame of a source: [a, b, c] as linear functions of its own (a, b). */
function relation(face, src) {
  const { f } = src;
  const d = face.o.map((v, i) => v - f.o[i]);
  const m = [f.u, f.v, f.n].map(axis => [dot(d, axis), dot(face.u, axis), dot(face.v, axis)]);
  const n = [f.u, f.v, f.n].map(axis => Math.round(dot(face.n, axis)));
  const axis = n[0] ? (n[0] > 0 ? 0 : 1) : n[1] ? (n[1] > 0 ? 2 : 3) : n[2] < 0 ? 4 : -1;
  return { m, axis };
}

/** Light from a source on a point of a face; adds to out[0..2]. */
function direct(src, rel, a, b, out) {
  if (rel.axis < 0) return;
  const { m } = rel;
  const pa = m[0][0] + m[0][1] * a + m[0][2] * b;
  const pb = m[1][0] + m[1][1] * a + m[1][2] * b;
  const pc = Math.max(0.004, m[2][0] + m[2][1] * a + m[2][2] * b);
  const z = pc + src.depth;
  // The thickness of the wall hides part of the outer opening, and the eaves hide the sky high above.
  const k = z / pc;
  const x0 = Math.max(src.a0, pa + (src.a0 - pa) * k) - pa;
  const x1 = Math.min(src.a1, pa + (src.a1 - pa) * k) - pa;
  if (x1 <= x0) return;
  const y0 = Math.max(src.b0, pb + (src.b0 - pb) * k) - pb;
  let y1 = Math.min(src.b1, pb + (src.b1 - pb) * k) - pb;
  if (src.passage) {
    if (y1 <= y0) return;
    const f = seen(rel.axis, x0, x1, y0, y1, z);
    for (let i = 0; i < 3; i += 1) out[i] += f * src.glow[i];
    return;
  }
  y1 = Math.min(y1, ((src.high - pb) * z) / (z + src.over));
  if (y1 <= y0) return;
  if (y1 > 0) {
    const f = seen(rel.axis, x0, x1, Math.max(0, y0), y1, z);
    for (let i = 0; i < 3; i += 1) out[i] += f * src.sky[i];
  }
  if (y0 < 0) {
    const f = seen(rel.axis, x0, x1, y0, Math.min(0, y1), z);
    for (let i = 0; i < 3; i += 1) out[i] += f * src.ground[i];
  }
}

/**
 * Light in a window reveal, which is much brighter than the wall around it. way: where a face looks, 0 into the room,
 * 1 up, 2 sideways, 3 down; d: distance from the pane. Adds to out[0..2].
 */
function reveal(src, way, d, out) {
  const [w, h] = [src.a1 - src.a0, src.b1 - src.b0];
  const z = d + 0.02;
  const [up, down] = way === 1 ? [seen(2, -w / 2, w / 2, 0.05, h, z), 0]
    : way === 3 ? [0, seen(3, -w / 2, w / 2, -h, -0.05, z)]
      : way === 2 ? [seen(0, 0.05, w, 0, h / 2, z), seen(0, 0.05, w, -h / 2, 0, z)] : [0, 0];
  for (let i = 0; i < 3; i += 1) out[i] += up * src.sky[i] + down * src.ground[i];
}

/** Sun that reaches a point through a window, 0..1, with an edge `soft` metres wide. */
function sunAt(src, sunIn, rel, a, b, soft) {
  const c = -sunIn[2];
  if (c < 0.05 || src.passage) return 0;
  const { m } = rel;
  const pa = m[0][0] + m[0][1] * a + m[0][2] * b;
  const pb = m[1][0] + m[1][1] * a + m[1][2] * b;
  const pc = m[2][0] + m[2][1] * a + m[2][2] * b;
  let lit = 1;
  for (const depth of [0, src.depth]) {
    const t = (pc + depth) / c;
    const [x, y] = [pa + sunIn[0] * t, pb + sunIn[1] * t];
    const inside = Math.min(x - src.a0, src.a1 - x, y - src.b0, src.b1 - y);
    lit = Math.min(lit, inside / soft + 0.5);
    if (lit <= 0) return 0;
  }
  const y = pb + (sunIn[1] * (pc + src.depth + src.over)) / c;
  return Math.max(0, Math.min(lit, (src.high - y) / soft + 0.5));
}

/** Cuts a face into patches of about `cell` metres and adds them to P, with the light e that falls in on them. */
function addPatches(P, face, sources, cell) {
  const [nx, ny] = [Math.max(2, Math.round(face.w / cell)), Math.max(2, Math.round(face.h / cell))];
  const [dx, dy] = [face.w / nx, face.h / ny];
  const rels = sources.map(src => relation(face, src));
  const suns = sources.map(src => [src.f.u, src.f.v, src.f.n].map(axis => dot(SUN.dir, axis)));
  const facing = dot(SUN.dir, face.n);
  const e = [0, 0, 0];
  for (let j = 0; j < ny; j += 1) {
    for (let i = 0; i < nx; i += 1) {
      const [a, b] = [(i + 0.5) * dx, (j + 0.5) * dy];
      let free = dx * dy;
      for (const o of face.openings) {
        const wide = Math.min(a + dx / 2, o.a + o.width / 2) - Math.max(a - dx / 2, o.a - o.width / 2);
        const high = Math.min(b + dy / 2, o.sill + o.height) - Math.max(b - dy / 2, o.sill);
        if (wide > 0 && high > 0 && (o.type === "window" || o.type === "arch")) free -= wide * high;
      }
      if (free < 0.02) continue;
      e.fill(0);
      sources.forEach((src, q) => {
        direct(src, rels[q], a, b, e);
        if (facing <= 0) return;
        let lit = 0;
        for (let t = 0; t < 9; t += 1) lit += sunAt(src, suns[q], rels[q], a + (((t % 3) - 1) * dx) / 3, b + ((Math.floor(t / 3) - 1) * dy) / 3, 0.1);
        for (let c = 0; c < 3; c += 1) e[c] += (lit / 9) * facing * SUN.color[c] * PANE * 0.7;
      });
      P.x.push(face.o[0] + face.u[0] * a + face.v[0] * b);
      P.y.push(face.o[1] + face.u[1] * a + face.v[1] * b);
      P.z.push(face.o[2] + face.u[2] * a + face.v[2] * b);
      P.nx.push(face.n[0]);
      P.ny.push(face.n[1]);
      P.nz.push(face.n[2]);
      P.area.push(free);
      for (let c = 0; c < 3; c += 1) { P.r[c].push(face.color[c]); P.e[c].push(e[c]); }
      P.n += 1;
    }
  }
}

/** Which part of the light of patch i reaches each patch after it, and the other way round. */
function shareLight(P, share, i) {
  const { n } = P;
  for (let j = i + 1; j < n; j += 1) {
    const [dx, dy, dz] = [P.x[j] - P.x[i], P.y[j] - P.y[i], P.z[j] - P.z[i]];
    const ci = dx * P.nx[i] + dy * P.ny[i] + dz * P.nz[i];
    const cj = -(dx * P.nx[j] + dy * P.ny[j] + dz * P.nz[j]);
    if (ci <= 1e-4 || cj <= 1e-4) continue;
    const rr = dx * dx + dy * dy + dz * dz;
    const g = (ci * cj) / rr;
    share[i * n + j] = (g * P.area[j]) / (Math.PI * rr + P.area[j]);
    share[j * n + i] = (g * P.area[i]) / (Math.PI * rr + P.area[i]);
  }
}

/** Light that the patches give back after a few bounces, for one of the three colours. */
function bounce({ n }, share, emit, r) {
  let b = Float32Array.from(emit, (v, i) => v * r[i]);
  for (let k = 0; k < BOUNCES; k += 1) {
    const next = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      let sum = emit[i];
      const row = i * n;
      for (let j = 0; j < n; j += 1) sum += share[row + j] * b[j];
      next[i] = sum * r[i];
    }
    b = next;
  }
  return b;
}

/** Works out how much light the patches of a room give back: positions, normals, areas, own colours r and light back[c]. */
function* solve(faces, sources) {
  const P = { n: 0, x: [], y: [], z: [], nx: [], ny: [], nz: [], area: [], r: [[], [], []], e: [[], [], []], back: [] };
  const cell = Math.max(CELL, Math.sqrt(faces.reduce((sum, f) => sum + f.w * f.h, 0) / PATCHES));
  for (const face of faces) { addPatches(P, face, sources, cell); yield; }
  const share = new Float32Array(P.n * P.n);
  for (let i = 0; i < P.n; i += 1) { shareLight(P, share, i); if (i % 128 === 127) yield; }
  for (let c = 0; c < 3; c += 1) { P.back[c] = bounce(P, share, P.e[c], P.r[c]); yield; }
  return P;
}

/** Mean light on (incoming) and from (back) all patches. */
function averages(P) {
  const total = P.area.reduce((sum, v) => sum + v, 0);
  const over = (f) => [0, 1, 2].map(c => P.area.reduce((sum, v, i) => sum + v * f(c, i), 0) / total);
  return { back: over((c, i) => P.back[c][i]), incoming: over((c, i) => P.back[c][i] / P.r[c][i]) };
}

const grey = (e) => Math.max(1e-5, 0.25 * e[0] + 0.65 * e[1] + 0.1 * e[2]);

/** How an eye that has got used to room r sees the light e (changed in place). */
function adapt(e, { mean, level }, k = 1) {
  const y = grey(e);
  const to = level * (y / mean) ** EYE.contrast * k;
  for (let c = 0; c < 3; c += 1) e[c] = to * (1 + (e[c] / y - 1) * EYE.colour);
}

/** Light that the patches throw on a grid of points of a face, edges included; returns a function that adds it for (a, b). */
function* gather(face, P) {
  const [nx, ny] = [Math.max(2, Math.ceil(face.w / 0.5)), Math.max(2, Math.ceil(face.h / 0.5))];
  const grid = new Float32Array((nx + 1) * (ny + 1) * 3);
  for (let j = 0; j <= ny; j += 1) {
    for (let i = 0; i <= nx; i += 1) {
      const [a, b] = [(i / nx) * face.w, (j / ny) * face.h];
      const [x, y, z] = [0, 1, 2].map(q => face.o[q] + face.u[q] * a + face.v[q] * b + face.n[q] * 0.02);
      let [r, g, bl] = [0, 0, 0];
      for (let p = 0; p < P.n; p += 1) {
        const [dx, dy, dz] = [P.x[p] - x, P.y[p] - y, P.z[p] - z];
        const ci = dx * face.n[0] + dy * face.n[1] + dz * face.n[2];
        const cj = -(dx * P.nx[p] + dy * P.ny[p] + dz * P.nz[p]);
        if (ci <= 0 || cj <= 0) continue;
        const rr = dx * dx + dy * dy + dz * dz;
        const f = (ci * cj * P.area[p]) / (rr * (Math.PI * rr + P.area[p]));
        r += f * P.back[0][p];
        g += f * P.back[1][p];
        bl += f * P.back[2][p];
      }
      grid.set([r, g, bl], (j * (nx + 1) + i) * 3);
    }
    if (j % 5 === 4) yield;
  }
  return (a, b, out) => {
    const [u, v] = [Math.min(nx - 1e-4, Math.max(0, (a / face.w) * nx)), Math.min(ny - 1e-4, Math.max(0, (b / face.h) * ny))];
    const [i, j] = [Math.floor(u), Math.floor(v)];
    const [s, t] = [u - i, v - j];
    const at = (j * (nx + 1) + i) * 3;
    const up = (nx + 1) * 3;
    for (let c = 0; c < 3; c += 1) {
      out[c] += (grid[at + c] * (1 - s) + grid[at + 3 + c] * s) * (1 - t) + (grid[at + up + c] * (1 - s) + grid[at + up + 3 + c] * s) * t;
    }
  };
}

/** Edges of a face that touch another surface (and not an open passage), as functions of (a, b). */
function cornerShade(face) {
  const { w, h, openings } = face;
  const passage = openings.filter(o => o.type === "arch");
  const open = (at) => passage.some(o => (at === 0 ? o.a - o.width / 2 < 0.03 : o.a + o.width / 2 > w - 0.03));
  const [left, right] = [open(0) ? 0 : 1, open(w) ? 0 : 1];
  const dark = (d) => 1 - 0.17 * Math.exp(-d / 0.16) - 0.11 * Math.exp(-d / 0.6);
  return (a, b) => (left ? dark(a) : 1) * (right ? dark(w - a) : 1) * dark(b) * dark(h - b);
}

const DEPTH = 0.24;  // metres in front of a pane that the picture of a reveal covers
const TEXELS = 9000;  // of the picture, times the windows of the room, that are painted at once

/**
 * Light picture for `shapes` (rooms.js: shapesOf). It gives every frame of the shapes its place in the picture, every
 * window a function reveal(way, d) with the place of its reveal (see reveal() above), and returns {texture, work}:
 * work() is a generator that does the work, a few milliseconds up to each `yield`, so that it can be spread over several
 * frames. toneOf(shape) -> {wall, floor, ceiling} linear colours; lampsOf(shape) -> [{x, y, z, power}].
 */
export function createRoomLight(shapes, { eaves, density, sunny, toneOf, lampsOf }) {
  const rooms = shapes.map(s => ({ s, faces: facesOf(s, toneOf(s)), sources: sourcesOf(s, eaves), lamps: lampsOf(s) }));
  for (const r of rooms) r.panes = r.sources.filter(src => !src.passage);
  const atlas = createAtlas(rooms.flatMap(r => [...r.faces.map(f => [f.w, f.h]), ...r.panes.map(() => [3, DEPTH, 1])]), density);
  const rects = [...atlas.rects];
  for (const r of rooms) {
    for (const face of r.faces) {
      const rect = face.rect = rects.shift();
      if (face.level === "floor") r.s.floor.light = (a, b) => rect.uv(a + r.s.x0 - r.s.minX, b);
      else (face.level === "ceiling" ? r.s.ceiling : face.side.f).light = (a, b) => rect.uv(a, b);
    }
    for (const src of r.panes) {
      const rect = src.rect = rects.shift();
      src.opening.reveal = (way, d) => rect.uv(way, d);
    }
  }
  const texture = atlas.texture();
  const { data } = texture.image;
  // Evenly bright until the light is worked out.
  const plain = [...new THREE.Color(0.72, 0.7, 0.66).multiplyScalar(1 / LIGHT_RANGE).convertLinearToSRGB().toArray(), 1].map(v => Math.round(v * 255));
  for (let i = 0; i < data.length; i += 1) data[i] = plain[i % 4];

  /** Room on the other side of a passage. */
  const beyond = (r, src) => rooms.find(o => o !== r && o.sources.some(q => q.passage && q.opening.wall === src.opening.wall && q.opening.at === src.opening.at)) || r;
  function* settle(r, sources) {
    r.P = yield* solve(r.faces, sources);
    const { back, incoming } = averages(r.P);
    r.glow = back;
    r.mean = grey(incoming);
    // Rooms with few windows are darker than others, but the eye adapts to a good part of that.
    r.level = EYE.level * Math.min(1.25, Math.max(0.72, (r.mean / EYE.ref) ** EYE.rooms));
  }
  function* paint(r, face) {
    const { P, sources } = r;
    const rels = sources.map(src => relation(face, src));
    const suns = sources.map(src => [src.f.u, src.f.v, src.f.n].map(axis => dot(SUN.dir, axis)));
    const facing = Math.max(0, dot(SUN.dir, face.n));
    const rest = yield* gather(face, P);
    const shade = cornerShade(face);
    const e = [0, 0, 0];
    const lightAt = (a, b) => {
      e.fill(0);
      for (let q = 0; q < sources.length; q += 1) direct(sources[q], rels[q], a, b, e);
      rest(a, b, e);
      adapt(e, r, shade(a, b) * (0.975 + 0.05 * fbm(a * 1.3 + face.o[0], b * 1.3 + face.o[2], 3)));
      for (const lamp of r.lamps) {
        const [dx, dy, dz] = [lamp.x, lamp.y, lamp.z].map((v, q) => v - face.o[q] - face.u[q] * a - face.v[q] * b);
        const rr = dx * dx + dy * dy + dz * dz + 0.12;
        const c = (dx * face.n[0] + dy * face.n[1] + dz * face.n[2]) / Math.sqrt(rr);
        if (c <= 0) continue;
        const v = (lamp.power * c) / rr;
        e[0] += v;
        e[1] += v * 0.72;
        e[2] += v * 0.42;
      }
      if (sunny && facing) {
        let lit = 0;
        for (let q = 0; q < sources.length; q += 1) lit = Math.max(lit, sunAt(sources[q], suns[q], rels[q], a, b, 0.12));
        for (let c = 0; c < 3; c += 1) e[c] += smooth(lit) * facing * SUN.color[c] * 0.8;
      }
      return [e[0] / LIGHT_RANGE, e[1] / LIGHT_RANGE, e[2] / LIGHT_RANGE];
    };
    yield;
    const { rows, cols } = face.rect;
    const some = Math.max(1, Math.floor(TEXELS / cols / (sources.length + 2)));
    for (let j = 0; j < rows; j += some) { face.rect.fill(lightAt, j, j + some); yield; }
    texture.needsUpdate = true;
  }
  const paintReveals = (r) => {
    const e = [0, 0, 0];
    for (const src of r.panes) {
      src.rect.fill((way, d) => {
        e.fill(r.mean * 0.6);
        reveal(src, Math.round(way), d, e);
        adapt(e, r);
        return e.map(v => Math.min(1.7, v) / LIGHT_RANGE);
      });
    }
  };
  function* work() {
    for (const r of rooms) yield* settle(r, r.sources.filter(src => !src.passage));
    // Once more, now that it is known how much light comes from the next room.
    for (const r of rooms) {
      const passages = r.sources.filter(src => src.passage);
      if (!passages.length) continue;
      for (const src of passages) src.glow = beyond(r, src).glow;
      yield* settle(r, r.sources);
    }
    for (const r of rooms) { paintReveals(r); yield; }
    for (const r of rooms) for (const face of r.faces) yield* paint(r, face);
  }
  return { texture, work, dispose() { texture.dispose(); } };
}
