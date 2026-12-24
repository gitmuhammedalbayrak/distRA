// What a body bumps into and how to walk around it: boxes in a grid, sliding along walls, line of sight for the
// camera and paths over floors, through doors and up the stairs. Pure logic, no three.js.
import { OUTER_T, STEP, buildingAt, floorAt } from "./layout.js";

export const BODY_R = 0.26;
const BODY_H = 1.75;
const CELL = 2;
const TALL = 1.2;            // nobody gets over what is higher: walls, cupboards

const holds = (b, p) => p.x > b.minX && p.x < b.maxX && p.z > b.minZ && p.z < b.maxZ;

/** Does the straight way from p to q lead through box b? */
function crosses(b, p, q) {
  let from = 0;
  let to = 1;
  for (const [at, d, lo, hi] of [[p.x, q.x - p.x, b.minX, b.maxX], [p.z, q.z - p.z, b.minZ, b.maxZ]]) {
    if (Math.abs(d) < 1e-9) {
      if (at <= lo || at >= hi) return false;
    } else {
      from = Math.max(from, Math.min((lo - at) / d, (hi - at) / d));
      to = Math.min(to, Math.max((lo - at) / d, (hi - at) / d));
    }
  }
  return to - from > 1e-6;
}

/** Places around p up to so many metres away, the nearest first. */
function* around(p, reach) {
  for (let r = 0.15; r <= reach; r += 0.15) {
    for (let i = 0; i < 16; i += 1) yield { x: p.x + Math.cos((i * Math.PI) / 8) * r, z: p.z + Math.sin((i * Math.PI) / 8) * r };
  }
}
const first = (places, fits) => { for (const p of places) if (fits(p)) return p; return null; };

/** Boxes {minX, maxX, minZ, maxZ, yMin, yMax} in named groups, found by position. */
export function createSolids() {
  const groups = new Map();
  let grid = new Map();
  let dirty = false;
  const key = (i, k) => i * 73856093 + k;

  function rebuild() {
    grid = new Map();
    dirty = false;
    for (const boxes of groups.values()) {
      for (const b of boxes) {
        for (let i = Math.floor(b.minX / CELL); i <= Math.floor(b.maxX / CELL); i += 1) {
          for (let k = Math.floor(b.minZ / CELL); k <= Math.floor(b.maxZ / CELL); k += 1) {
            const id = key(i, k);
            if (!grid.has(id)) grid.set(id, []);
            grid.get(id).push(b);
          }
        }
      }
    }
  }
  const NONE = [];

  /** Box b is above the head of somebody with feet at height y, or so low that one steps over it. */
  const passes = (b, y) => y + BODY_H <= b.yMin || y + STEP >= b.yMax;
  /**
   * Puts the body p, whose centre is inside box b, beside it: to the side it came from, at `from`. If it was in there
   * already, somebody has put furniture onto it: to the nearest free place that is not behind a wall. False: there is none.
   */
  function leave(b, p, from, r) {
    const sides = [
      { x: b.minX - r, z: p.z, own: from.x <= b.minX }, { x: b.maxX + r, z: p.z, own: from.x >= b.maxX },
      { x: p.x, z: b.minZ - r, own: from.z <= b.minZ }, { x: p.x, z: b.maxZ + r, own: from.z >= b.maxZ },
    ].sort((s, t) => Math.hypot(s.x - p.x, s.z - p.z) - Math.hypot(t.x - p.x, t.z - p.z));
    const free = (s) => !solids.blocked(s.x, s.z, p.y, r - 1e-3) && !solids.apart(p, s);
    const place = sides.find(s => s.own) || first(sides, free) || first(around(p, 3), free);
    if (!place) return false;
    p.x = place.x;
    p.z = place.z;
    return true;
  }

  const solids = {
    version: 0,
    setGroup(name, boxes) {
      groups.set(name, boxes);
      dirty = true;
      solids.version += 1;
    },
    /** Calls fn(box) for boxes whose cells touch the square around (x, z); stops when fn returns true. */
    near(x, z, r, fn) {
      if (dirty) rebuild();
      for (let i = Math.floor((x - r) / CELL); i <= Math.floor((x + r) / CELL); i += 1) {
        for (let k = Math.floor((z - r) / CELL); k <= Math.floor((z + r) / CELL); k += 1) {
          for (const b of grid.get(key(i, k)) || NONE) if (fn(b) === true) return true;
        }
      }
      return false;
    },
    /** Does a body with feet at height y touch something at (x, z)? */
    blocked(x, z, y, r = BODY_R) {
      return solids.near(x, z, r, (b) => {
        if (passes(b, y)) return false;
        const dx = x - Math.min(b.maxX, Math.max(b.minX, x));
        const dz = z - Math.min(b.maxZ, Math.max(b.minZ, z));
        return dx * dx + dz * dz < r * r;
      });
    },
    /** Is there a wall or something else as tall between p and q? What p itself is in does not count. */
    apart(p, q) {
      const reach = Math.max(Math.abs(q.x - p.x), Math.abs(q.z - p.z)) / 2;
      return solids.near((p.x + q.x) / 2, (p.z + q.z) / 2, reach, b => !passes(b, p.y) && b.yMax > p.y + TALL && !holds(b, p) && crosses(b, p, q));
    },
    /** Moves a body from p {x, y, z} by (dx, dz), sliding along what is in the way. Changes and returns p. */
    slide(p, dx, dz, r = BODY_R) {
      const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (r * 0.6)));
      for (let i = 0; i < steps; i += 1) {
        const from = { x: p.x, z: p.z };
        p.x += dx / steps;
        p.z += dz / steps;
        let pushed = true;
        for (let round = 0; round < 3 && pushed; round += 1) {
          pushed = false;
          solids.near(p.x, p.z, r, (b) => {
            if (passes(b, p.y)) return;
            const ox = p.x - Math.min(b.maxX, Math.max(b.minX, p.x));
            const oz = p.z - Math.min(b.maxZ, Math.max(b.minZ, p.z));
            const d = Math.hypot(ox, oz);
            if (d >= r - 1e-6) return;
            if (d > 1e-6) {
              p.x += (ox / d) * (r - d);
              p.z += (oz / d) * (r - d);
            } else if (!leave(b, p, from, r)) return;
            pushed = true;
          });
        }
        // Squeezed between two things: at least nobody gets through a wall.
        if (pushed) solids.near(p.x, p.z, r, (b) => { if (!passes(b, p.y) && holds(b, p)) leave(b, p, from, 0); });
      }
      return p;
    },
    /** Free distance from point a in direction d (unit vector), at most max. pad: thickness of the ray. */
    ray(a, d, max, pad = 0.12) {
      let best = max;
      const seen = new Set();
      const steps = Math.ceil((max * Math.hypot(d.x, d.z)) / CELL) + 1;
      for (let s = 0; s <= steps; s += 1) {
        const t = (max * s) / steps;
        solids.near(a.x + d.x * t, a.z + d.z * t, CELL / 2, (b) => {
          if (seen.has(b)) return;
          seen.add(b);
          let t0 = 0;
          let t1 = best;
          const clip = (o, v, lo, hi) => {
            if (Math.abs(v) < 1e-9) return o >= lo && o <= hi;
            const p = (lo - o) / v;
            const q = (hi - o) / v;
            t0 = Math.max(t0, Math.min(p, q));
            t1 = Math.min(t1, Math.max(p, q));
            return t0 <= t1;
          };
          if (clip(a.x, d.x, b.minX - pad, b.maxX + pad) && clip(a.y, d.y, b.yMin - pad, b.yMax + pad)
            && clip(a.z, d.z, b.minZ - pad, b.maxZ + pad)) best = Math.min(best, t0);
        });
      }
      return best;
    },
  };
  return solids;
}

const SIDES = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];

/**
 * Finds ways for people. terrain(x, z): ground height outdoors.
 * path(from, to) -> [{x, y, z}, ...] ending at `to` (or next to it if something stands there), or null.
 * Long ways are searched in legs from door to door and over the bridge, which keeps every search small.
 */
export function createNav(plan, solids, terrain = () => 0) {
  const free = (x, y, z) => !solids.blocked(x, z, y, BODY_R + 0.03);
  const tight = (x, y, z) => !solids.blocked(x, z, y, BODY_R + 0.01);

  // A search asks for the ground again and again: one height for each metre, straight lines between them.
  const known = new Map();
  const corner = (i, k) => {
    const id = i * 65536 + k;
    let h = known.get(id);
    if (h === undefined) known.set(id, h = terrain(i, k));
    return h;
  };
  const ground = (x, z) => {
    const i = Math.floor(x);
    const k = Math.floor(z);
    const u = x - i;
    const v = z - k;
    return (corner(i, k) * (1 - u) + corner(i + 1, k) * u) * (1 - v) + (corner(i, k + 1) * (1 - u) + corner(i + 1, k + 1) * u) * v;
  };
  const height = (x, y, z) => floorAt(plan, x, y, z, ground);

  /** Can one walk straight from a to b? */
  function straight(a, b) {
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.ceil(d / 0.14));
    let y = a.y;
    for (let i = 1; i <= n; i += 1) {
      const x = a.x + ((b.x - a.x) * i) / n;
      const z = a.z + ((b.z - a.z) * i) / n;
      const h = height(x, y, z);
      if (Math.abs(h - y) > STEP || !free(x, h, z)) return false;
      y = h;
    }
    return Math.abs(y - b.y) < STEP;
  }

  /** Nearest free standing point around p on the same floor, not behind a wall. For somebody who jumps it is the floor below. */
  function standing(p, reach = 1.6) {
    const here = { x: p.x, y: height(p.x, p.y, p.z), z: p.z };
    if (free(here.x, here.y, here.z)) return here;
    return first(around(here, reach), (at) => {
      at.y = height(at.x, here.y, at.z);
      return Math.abs(at.y - here.y) < STEP && free(at.x, at.y, at.z) && !solids.apart(here, at);
    });
  }

  /**
   * Way from start to goal through cells that `inside(x, z)` allows, not longer than `farthest`; null if there is none,
   * undefined if the search was given up. fine: also finds the narrow gaps that the wide grid misses, for four times the work.
   */
  function leg(start, goal, inside, limit, farthest, fine) {
    if (straight(start, goal)) return [goal];
    const GRID = fine ? 0.15 : 0.3;
    const fits = fine ? tight : free;
    let cut = false;
    const ox = goal.x;  // the grid is anchored at the goal, so that the last cell is the goal itself
    const oz = goal.z;
    const id = (i, k, y) => (i * 65536 + k) * 32 + Math.floor((y + 0.6) / 1.9);
    const guess = (x, y, z) => Math.hypot(x - goal.x, z - goal.z) + Math.abs(y - goal.y) * 1.6;
    const nodes = new Map();
    const heap = [];
    const push = (n) => {
      let c = heap.push(n) - 1;
      while (c > 0) {
        const p = (c - 1) >> 1;
        if (heap[p].f <= heap[c].f) break;
        [heap[p], heap[c]] = [heap[c], heap[p]];
        c = p;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let c = 0;
        for (;;) {
          let s = 2 * c + 1;
          if (s >= heap.length) break;
          if (s + 1 < heap.length && heap[s + 1].f < heap[s].f) s += 1;
          if (heap[c].f <= heap[s].f) break;
          [heap[s], heap[c]] = [heap[c], heap[s]];
          c = s;
        }
      }
      return top;
    };
    const si = Math.round((start.x - ox) / GRID);
    const sk = Math.round((start.z - oz) / GRID);
    const first = { i: si, k: sk, x: ox + si * GRID, z: oz + sk * GRID, y: start.y, g: 0, f: 0, prev: null, done: false };
    first.f = guess(first.x, first.y, first.z);
    nodes.set(id(si, sk, start.y), first);
    push(first);
    let end = null;
    let count = 0;
    for (; heap.length && count < limit; count += 1) {
      const n = pop();
      if (n.done) continue;
      n.done = true;
      if (n.i === 0 && n.k === 0 && Math.abs(n.y - goal.y) < STEP) { end = n; break; }
      for (const [di, dk, cost] of SIDES) {
        const i = n.i + di;
        const k = n.k + dk;
        const x = ox + i * GRID;
        const z = oz + k * GRID;
        if (!inside(x, z)) continue;
        const y = height(x, n.y, z);
        if (Math.abs(y - n.y) > STEP) continue;
        const key = id(i, k, y);
        const known = nodes.get(key);
        const g = n.g + cost * GRID;
        if (known === null || (known && known.g <= g)) continue;
        if (!known && !fits(x, y, z)) { nodes.set(key, null); continue; }
        if (di && dk && !(fits(x, y, n.z) && fits(n.x, y, z))) continue;  // no cutting of corners
        const f = g + guess(x, y, z);
        if (f > farthest) { cut = true; continue; }
        const next = { i, k, x, z, y, g, f, prev: n, done: false };
        nodes.set(key, next);
        push(next);
      }
    }
    if (!end) return cut || count >= limit ? undefined : null;
    const cells = [];
    for (let n = end; n; n = n.prev) cells.push({ x: n.x, y: n.y, z: n.z });
    cells.reverse();
    cells[cells.length - 1] = goal;
    // Pull the string tight: keep only the corners.
    const way = [];
    let at = start;
    let i = 0;
    while (i < cells.length - 1) {
      let far = i + 1;
      let span = 1;
      while (far + span < cells.length && straight(at, cells[far + span])) { far += span; span = Math.min(span * 2, 12); }
      while (far + 1 < cells.length && straight(at, cells[far + 1])) far += 1;
      way.push(cells[far]);
      at = cells[far];
      i = far;
    }
    return way;
  }

  const outdoors = (x, z) => !buildingAt(plan, x, z, OUTER_T);
  const within = (b) => (x, z) => x > b.minX - OUTER_T && x < (b.stairs || b).maxX + OUTER_T
    && z > b.minZ - OUTER_T && z < b.maxZ + OUTER_T + 1.5;
  const porch = (b) => {
    const x = b.door.x;
    const z = b.maxZ + OUTER_T + 0.9;
    return { x, y: terrain(x, z), z };
  };

  /** One leg. Furniture may stand so close to a door that only the fine search gets past it. */
  function go(start, goal, inside, limit, farthest) {
    const way = leg(start, goal, inside, limit, farthest);
    return (way === null && inside !== outdoors ? leg(start, goal, inside, limit, farthest, true) : way) || null;
  }

  /** farthest: a way longer than this many metres is not wanted (it saves the search). */
  function path(from, to, { limit = 26000, reach = 1.6, farthest = Infinity } = {}) {
    if (Math.hypot(to.x - from.x, to.z - from.z) - reach > farthest) return null;
    const start = standing(from, 0.9);
    const goal = standing(to, reach);
    if (!start || !goal) return null;
    if (straight(start, goal)) return [goal];
    const a = buildingAt(plan, start.x, start.z, OUTER_T);
    const b = buildingAt(plan, goal.x, goal.z, OUTER_T);
    if (a && a === b) return go(start, goal, within(a), limit, farthest);
    const stops = [{ at: goal, inside: b ? within(b) : outdoors }];
    let here = start;
    let there = goal;
    if (b) { there = porch(b); stops.unshift({ at: there, inside: outdoors }); }
    if (a) here = porch(a);
    const { river, bridge } = plan;
    if ((here.z > river.z) !== (there.z > river.z)) {
      const ends = [1, -1].map(side => bridge.z + side * (bridge.length / 2 + 0.6)).map(z => ({ x: bridge.x, y: terrain(bridge.x, z), z }));
      if (here.z < river.z) ends.reverse();
      stops.unshift(...ends.map(at => ({ at, inside: outdoors })));
    }
    if (a) stops.unshift({ at: here, inside: within(a) });
    const way = [];
    let at = start;
    let left = farthest;
    for (const s of stops) {
      const part = go(at, s.at, s.inside, limit, left);
      left -= part ? pathLength(at, part) : 0;
      if (!part || left < 0) return null;
      way.push(...part);
      at = s.at;
    }
    return way;
  }

  return {
    path, straight, standing, free,
    /** The plan has changed, and with it the ground. */
    forget: () => known.clear(),
  };
}

/** Length of a path in metres, starting at `from`. */
export function pathLength(from, way) {
  let d = 0;
  let a = from;
  for (const b of way) { d += Math.hypot(b.x - a.x, b.z - a.z); a = b; }
  return d;
}
