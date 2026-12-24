// Door leaves of a storey. They are modelled shut and merged into one mesh per material; a leaf that swings gets its
// vertices turned around its hinge, so that any number of doors costs one draw call and nothing while they rest.
import { INNER_T, OUTER_T, wayThrough } from "../layout.js";
import { frameOf, wallFrame } from "./mesher.js";
import { paint, shaded } from "./finishes.js";
import { along, board } from "./rooms.js";

const NEAR = 2.2;             // people open doors from this distance
const THICK = 0.044;
const OPEN = 1.66;            // radians
const SECONDS = 0.8;
const SLIM = 0.1;             // metres that the camera keeps from a leaf
const DAY = 3;                // how much brighter than the light of the room the sun makes the street side of a door

/**
 * Doors of storey `index`: {f, width, height, leaves: [{hinge, dir, size, shut}], kind, glazed, x, y, z}. The frame lies in the
 * wall face of the room (or tower) that the door opens into; a = 0 is the middle of the door, b = 0 the floor. shut: never opens
 * to me.
 */
export function doorsOf(d, index) {
  const out = [];
  for (const w of d.walls) {
    if (w.floorIndex !== index || w.kind === "stair") continue;
    for (const o of w.openings) {
      if (o.type !== "door") continue;
      const kind = o.street ? "street" : w.kind === "inner" ? "room" : "stair";
      // The street door opens into the hall, the door of the stairs into the tower, others into the room farther away, or
      // into the one that is not closed to me.
      const farther = d.b.door.x > w.at ? -1 : 1;
      const facing = kind === "street" ? -1 : kind === "stair" ? 1 : o.locked ? (w.rooms[0] ? -1 : 1) : farther;
      const at = w.at + facing * (kind === "room" ? INNER_T : OUTER_T) / 2;
      const f = wallFrame(w.axis, facing, at, o.at - 0.5, o.at + 0.5, w.y);
      f.o = f.o.map((v, i) => v + f.u[i] * 0.5);
      out.push({
        f, wall: w, opening: o, kind, glazed: kind === "street" && d.style === "kafe", width: o.width, height: o.height, leaves: leavesOf(f, o, kind),
        x: axisX(w, o), y: w.y, z: axisZ(w, o),
      });
    }
  }
  return out;
}
const axisX = (w, o) => (w.axis === "x" ? o.at : w.at);
const axisZ = (w, o) => (w.axis === "x" ? w.at : o.at);

/** dir: which way a leaf reaches from its hinge. */
function leavesOf(f, o, kind) {
  const half = o.width / 2;
  // The leaf of the stair door rests at the front wall.
  if (kind === "stair") return [{ hinge: f.u[2] > 0 ? half : -half, dir: f.u[2] > 0 ? -1 : 1, size: o.width, shut: o.locked }];
  // Two leaves meet in the middle, or where the part that opens begins if one of them stays shut.
  const [from, to] = o.locked ? [0, 0] : wayThrough(o).map(v => f.along(v) - 0.5).sort((p, q) => p - q);
  const [left, right] = [from > 0.01 - half, to < half - 0.01];
  const joint = left ? from : right ? to : 0;
  return [{ hinge: -half, dir: 1, size: half + joint, shut: left }, { hinge: half, dir: -1, size: half - joint, shut: right }];
}

const relief = (n) => 1 + 0.12 * Math.max(0, n[1]) + 0.42 * Math.min(0, n[1]) - 0.2 * Math.abs(n[0]);

/** Models all leaves shut. light(door) -> function (a, b) that gives their place in the light picture. k.sunny: the sun has to be painted. */
export function drawDoors(k, doors, light) {
  for (const door of doors) {
    const place = light(door);
    for (const leaf of door.leaves) {
      const f = { ...door.f, light: (a, b) => place(a, b), shade: relief };
      const [p, q] = [leaf.hinge, leaf.hinge + leaf.dir * leaf.size];
      drawLeaf(k, f, Math.min(p, q) + 0.003, Math.max(p, q) - 0.002, door, leaf);
    }
  }
}

/** The same plane seen from behind; `c` is its distance behind the frame. */
function behind(f, c) {
  const g = frameOf(f.o.map((v, i) => v - f.n[i] * c), f.u.map(v => -v), f.v);
  g.light = (a, b) => f.light(-a, b);
  g.shade = relief;
  return g;
}

function drawLeaf(k, f, a0, a1, door, { hinge, dir, size, shut }) {
  const { m, skins, detail } = k;
  const skin = door.kind === "street" ? skins.streetDoor : skins.door;
  const [b0, b1] = [0.012, door.height - 0.004];
  const w = a1 - a0;
  const c = -0.006;                                 // front face a little behind the wall face
  const { glazed } = door;
  const stile = Math.min(0.12, w * 0.17);
  const rows = glazed ? [[0.24, 0.72], [0.86, b1 - 0.13]] : door.kind === "street" ? [[0.2, 0.66], [0.8, 1.72], [1.86, b1 - 0.13]] : [[0.19, 0.78], [0.92, b1 - 0.13]];
  const holes = rows.map(([y0, y1]) => [a0 + stile, a1 - stile, y0, y1]);
  const levels = rows.flat();
  const wood = (nr) => board(skin, Math.round(door.x * 7 + door.z * 31 + door.y) * 20 + dir * 10 + nr);
  const front = f;
  const back = behind(f, THICK + 2 * 0.006);
  if (k.sunny && door.kind === "street") back.shade = (n) => relief(n) * DAY;
  for (const [g, flip] of [[front, false], [back, true]]) {
    const rect = ([l, r, y0, y1]) => (flip ? [-r, -l, y0, y1] : [l, r, y0, y1]);
    const [l, r] = flip ? [-a1, -a0] : [a0, a1];
    // Upright stiles, level rails between them, and panels that are boards of their own.
    const [s0, s1] = [l + stile, r - stile];
    m.face(g, wood(0), [[l, b0], [s0, b0], ...levels.map(y => [s0, y]), [s0, b1], [l, b1]], [], c);
    m.face(g, wood(1), [[r, b1], [s1, b1], ...levels.map(y => [s1, y]).reverse(), [s1, b0], [r, b0]], [], c);
    [b0, ...levels, b1].forEach((y, i, all) => {
      if (i % 2 === 0) m.poly(g, along(wood(2 + i)), [[s0, y, c], [s1, y, c], [s1, all[i + 1], c], [s0, all[i + 1], c]]);
    });
    holes.map(rect).forEach(([x0, x1, y0, y1], i) => {
      if (glazed && i === 1) {
        m.sweep(g, along(skin), [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], [[0, c], [-0.014, c - 0.012], [-0.014, c - THICK / 2]], { closed: true });
        return;
      }
      const deep = 0.014;
      m.sweep(g, along(skin), [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], detail ? [[0, c], [-0.008, c - 0.003], [-0.02, c - deep]] : [[0, c], [-0.02, c - deep]], { closed: true });
      const e = 0.02;
      const raised = detail ? 0.035 : 0;
      const panel = wood(3 + i * 2);
      if (raised && x1 - x0 > 0.16) {
        m.face(g, panel, [[x0 + e, y0 + e], [x1 - e, y0 + e], [x1 - e, y1 - e], [x0 + e, y1 - e]], [[[x0 + e + raised, y0 + e + raised], [x0 + e + raised, y1 - e - raised], [x1 - e - raised, y1 - e - raised], [x1 - e - raised, y0 + e + raised]]], c - deep);
        // Its slopes begin in the sunk face itself: the smallest gap there shows as a row of dark dots.
        m.box(g, panel, x0 + e + raised, x1 - e - raised, y0 + e + raised, y1 - e - raised, c - deep, c - 0.004, { faces: "F", bevel: deep });
      } else m.poly(g, panel, [[x0 + e, y0 + e, c - deep], [x1 - e, y0 + e, c - deep], [x1 - e, y1 - e, c - deep], [x0 + e, y1 - e, c - deep]]);
    });
    handle(k, g, flip ? -(dir > 0 ? a1 - stile / 2 : a0 + stile / 2) : dir > 0 ? a1 - stile / 2 : a0 + stile / 2, (dir > 0) !== flip ? -1 : 1, c, door.kind);
  }
  // Edges of the leaf.
  m.box(f, skin, a0, a1, b0, b1, c - THICK, c, { faces: "LRT" });
  // Two leaves meet in a rebate, so that no light comes through between them.
  const joint = hinge + dir * size;
  if (door.leaves.length > 1) m.box(f, shaded(skin, 0.3), dir > 0 ? a1 : joint, dir > 0 ? joint : a0, b0, b1, c - THICK + 0.006, c - 0.006, { faces: "FK" });
  // Dark face for the cut view: it ends below the surface, sunk panels included, and behind glass it would be seen.
  const cut = { bucket: skin.bucket, color: [0.017, 0.02, 0.024], rough: 0.9 };
  const parts = [[a0 + 0.002, a0 + stile, 0.002], [a1 - stile, a1 - 0.002, 0.002], ...(glazed ? [] : [[a0 + stile, a1 - stile, 0.016]])];
  m.inBin(0, () => parts.forEach(([p, q, sunk]) => m.poly(f, cut, [[p, 1.0995, c - sunk], [q, 1.0995, c - sunk], [q, 1.0995, c - THICK + sunk], [p, 1.0995, c - THICK + sunk]])));
  if (!glazed) return;
  const [l, r, y0, y1] = holes[1];
  const z = c - THICK / 2;
  const pane = (look, g, x0, x1, y) => m.poly(g, look, [[x0, y0, y], [x1, y0, y], [x1, y1, y], [x0, y1, y]]);
  const panes = (look, deep) => { pane(look, f, l, r, z - deep); pane(look, behind(f, 0), -r, -l, -z - deep); };
  if (shut) panes(paint(detail ? 0x14171a : 0x4a5661, 0.9), 0.006);      // nothing is drawn behind the walls of a closed room
  if (!detail) return;                              // on the low tier the glass would be one more draw call
  panes({ bucket: "glass" }, 0);
  for (const t of [1 / 3, 2 / 3]) m.box(f, skin, l, r, y0 + (y1 - y0) * t - 0.011, y0 + (y1 - y0) * t + 0.011, z - 0.012, z + 0.012, { faces: "FKTB" });
}

const BRASS = paint(0xb08a48, 0.3, 1);
/** Lever handle on a plate (rooms) or a drop ring and a long pull (street). side: where the lever points. */
function handle({ m, detail }, f, a, side, c, kind) {
  if (kind === "street") {
    m.box(f, BRASS, a - 0.022, a + 0.022, 0.96, 1.24, c, c + 0.004, { bevel: 0.002 });
    m.tube(f, BRASS, [[a, 0.99, c + 0.004], [a, 1.0, c + 0.045], [a, 1.1, c + 0.055], [a, 1.2, c + 0.045], [a, 1.21, c + 0.004]], 0.0085, { sides: detail ? 6 : 4 });
    return;
  }
  m.box(f, BRASS, a - 0.017, a + 0.017, 0.94, 1.14, c, c + 0.004, { bevel: 0.002 });
  m.tube(f, BRASS, [[a, 1.06, c], [a, 1.06, c + 0.04], [a + side * 0.02, 1.06, c + 0.05], [a + side * 0.1, 1.056, c + 0.047]], 0.007, { sides: detail ? 6 : 4, caps: true });
}

/** Moves the leaves of `doors` that are not shut for ever in the finished geometries. */
export function createSwing(doors, geometries) {
  const states = doors.map(door => ({ door, open: 0, leaves: door.leaves.filter(leaf => !leaf.shut).map(leaf => leafOf(door, leaf, geometries)) }))
    .filter(({ leaves }) => leaves.length);

  function turn(state) {
    const t = state.open * state.open * (3 - 2 * state.open);
    for (const leaf of state.leaves) {
      const angle = OPEN * t * leaf.dir;
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      for (const part of leaf.parts) {
        const { ids, from, pos, nor } = part;
        for (let i = 0; i < ids.length; i += 1) {
          const [x, z, nx, nz] = [from[i * 4], from[i * 4 + 1], from[i * 4 + 2], from[i * 4 + 3]];
          pos.setX(ids[i], leaf.x + x * cos - z * sin);
          pos.setZ(ids[i], leaf.z + x * sin + z * cos);
          nor.setX(ids[i], nx * cos - nz * sin);
          nor.setZ(ids[i], nx * sin + nz * cos);
        }
        pos.needsUpdate = true;
        nor.needsUpdate = true;
      }
    }
  }
  const close = (door, x, y, z, range = NEAR) => Math.abs(y - door.y) < 1.6 && (x - door.x) ** 2 + (z - door.z) ** 2 < range * range;

  return {
    /** eye: camera; others: feet of people. Returns true while something moves. */
    update(dt, eye, others) {
      let moved = false;
      for (const state of states) {
        const { door } = state;
        // The camera opens no door, but none closes on it.
        let wanted = state.open > 0 && close(door, eye.x, eye.y - 1.6, eye.z, door.width / door.leaves.length + 0.35);
        for (let i = 0; !wanted && i < others.length; i += 1) wanted = close(door, others[i].x, others[i].y, others[i].z);
        if (state.open === (wanted ? 1 : 0)) continue;
        state.open = Math.min(1, Math.max(0, state.open + (wanted ? dt : -dt) / SECONDS));
        turn(state);
        moved = true;
      }
      return moved;
    },
    /** Free distance from a along d (unit vector) before a leaf, at most max. glass: false for a look, which goes through it. */
    ray(a, d, max, glass = true) {
      let best = max;
      for (const { door, open, leaves } of states) {
        const { u } = door.f;
        if ((door.glazed && !glass) || Math.hypot(door.x - a.x, door.z - a.z) > max + door.width) continue;
        const t = open * open * (3 - 2 * open);
        for (const { x, z, dir, size } of leaves) {
          const [cos, sin] = [Math.cos(OPEN * t * dir) * dir, Math.sin(OPEN * t * dir) * dir];
          const [ex, ez] = [u[0] * cos - u[2] * sin, u[0] * sin + u[2] * cos];     // along the leaf
          const [hx, hz] = [x - a.x, z - a.z];
          const det = d.x * ez - d.z * ex;
          if (Math.abs(det) < 1e-6) continue;
          const [far, at] = [(hx * ez - hz * ex) / det, (hx * d.z - hz * d.x) / det];   // on the ray, on the leaf
          const y = a.y + d.y * far - door.y;
          if (far > 0 && at > -SLIM && at < size + SLIM && y > 0 && y < door.height + SLIM) best = Math.min(best, Math.max(0, far - SLIM));
        }
      }
      return best;
    },
  };
}

/** Vertices of a leaf in each geometry, relative to its hinge: x, z and the horizontal part of the normal. */
function leafOf(door, leaf, geometries) {
  const { f } = door;
  const [hx, hz] = [f.o[0] + f.u[0] * leaf.hinge, f.o[2] + f.u[2] * leaf.hinge];
  const parts = geometries.map((g) => {
    const { position: pos, normal: nor } = g.attributes;
    const index = g.index.array;
    // Whole triangles: two shut leaves touch, and a point on their common line does not tell to which of them it belongs.
    const mine = new Set();
    for (let t = 0; t < index.length; t += 3) {
      let [x, y, z] = [-hx, -door.y, -hz];
      for (let i = t; i < t + 3; i += 1) {
        x += pos.getX(index[i]) / 3;
        y += pos.getY(index[i]) / 3;
        z += pos.getZ(index[i]) / 3;
      }
      const a = (x * f.u[0] + z * f.u[2]) * leaf.dir;
      const c = x * f.n[0] + z * f.n[2];
      if (a > -0.01 && a < leaf.size && Math.abs(c) < 0.2 && y > -0.05 && y < door.height + 0.05) mine.add(index[t]).add(index[t + 1]).add(index[t + 2]);
    }
    const ids = Uint32Array.from(mine);
    const from = Float32Array.from([...ids].flatMap(i => [pos.getX(i) - hx, pos.getZ(i) - hz, nor.getX(i), nor.getZ(i)]));
    return { ids, from, pos, nor };
  }).filter(part => part.ids.length);
  return { x: hx, z: hz, dir: leaf.dir, size: leaf.size, parts };
}
