// How a body moves: speeding up and slowing down, sliding along walls, steps, jumping, following a path.
// Pure logic; player.js feeds it with key presses and shows the result.
import { floorAt } from "./layout.js";
import { BODY_R } from "./physics.js";

export const WALK = 2.1;     // m/s
export const RUN = 5.2;
const RESPONSE = 9;          // 1/s, how quickly the body follows the wish
const ASIDE = 15;            // 1/s, the same while it steps aside for somebody
const GRAVITY = 13;
const JUMP = 4.1;
const PERSONAL_SPACE = 0.55;
const PASSING = 0.62;        // m between the middles of two people who pass each other
const AHEAD = 1.1;           // s, so early one steps aside
const TURNS = Array.from({ length: 21 }, (_, i) => (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.12);   // rad to the right: straight on, a little right, left, more ...
const STEP = 0.1;            // s, longest movement in one go: walls, corners and stairs need small steps
const ON_STAIRS = 0.58;      // of the usual speed: one takes every step

/** The same angle between -PI and PI. */
export const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
/** Yaw at which a person looks along (dx, dz). */
export const yawTo = (dx, dz) => Math.atan2(-dx, -dz);
export function turnTo(from, to, rate, dt) {
  return wrap(from + wrap(to - from) * (1 - Math.exp(-rate * dt)));
}

/** Does a chair stand where it was, with the same free side? Else whoever sits on it goes along. */
export const unmoved = (a, b) => ["x", "y", "z", "yaw"].every(k => a[k] === b[k]) && a.approach.x === b.approach.x && a.approach.z === b.approach.z;

export function createBody({ plan, solids, terrain = () => 0 }) {
  let way = null;            // remaining corners of the path being followed
  let arrive = null;
  let running = false;
  let stuck = 0;
  let through = 0;           // s for which I walk straight on because stepping aside has led nowhere
  let leg = null;            // the last corner of my way
  let astray = false;        // somebody has led me off the straight line since then
  const seen = new WeakMap();        // person near me -> where they were and how fast they walk

  const body = {
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
    yaw: 0,                  // where the body faces
    speed: 0,
    airborne: false,
    get following() { return way !== null; },
    place(p) {
      body.stop();
      body.x = p.x;
      body.y = p.y;
      body.z = p.z;
      if (Number.isFinite(p.yaw)) body.yaw = p.yaw;
      body.vx = body.vy = body.vz = body.speed = 0;
    },
    /**
     * The walls have moved: goes on beside the same things. move: see mover() in city.js; route(from, to): a new way for one
     * who is walking. False if this place is gone.
     */
    carry(move, route) {
      const here = move(body);
      if (!here) return false;
      Object.assign(body, here);
      if (way) {
        const goal = move(way[way.length - 1]);
        const rest = goal && route(here, goal);
        if (rest?.length) take(rest, here); else body.stop();
      }
      return true;
    },
    /** Walks along the corners of a path. Resolves true on arrival, false if interrupted. */
    follow(corners, { run = false } = {}) {
      body.stop();
      if (!corners?.length) return Promise.resolve(false);
      take(corners.slice(), body);
      running = run;
      return new Promise((resolve) => { arrive = resolve; });
    },
    stop() {
      const done = arrive;
      way = arrive = null;
      stuck = 0;
      done?.(false);
    },
    /**
     * Moves the body by dt seconds, however long that is: a computer that draws two pictures a second must not make its
     * user walk slowly. wish: {x, z} direction in the world (length up to 1), run, jump; face: yaw to keep, or null to
     * look where one walks; others: [{x, y, z, actor, kind}] people to get past and to keep a little distance from; me: my name.
     */
    step(dt, wish) {
      watch(dt, wish?.others || []);
      const count = Math.max(1, Math.ceil(dt / STEP - 1e-6));
      for (let i = 0; i < count; i += 1) move(dt / count, wish);
      return body;
    },
    get mode() {
      if (body.airborne) return "jump";
      if (body.speed > (WALK + RUN) / 2) return "run";
      return body.speed > 0.12 ? "walk" : "stand";
    },
  };

  /** Do stairs begin or go on right ahead? The bridge and hills are less steep, the step at a street door is lower. */
  function climbs(tx, tz) {
    const far = 0.3 / (Math.hypot(tx, tz) || 1);
    return Math.abs(floorAt(plan, body.x + tx * far, body.y, body.z + tz * far, terrain) - floorAt(plan, body.x, body.y, body.z, terrain)) > 0.1;
  }

  function take(corners, { x, z }) {
    way = corners;
    leg = { x, z };
    astray = false;
  }

  /** Who has stepped aside passes a corner of the way at some distance. */
  const reached = (c) => Math.hypot(c.x - body.x, c.z - body.z) < 0.3 || (c.x - body.x) * (c.x - leg.x) + (c.z - body.z) * (c.z - leg.z) < 0;

  /** Notes how fast the people near me walk. */
  function watch(dt, others) {
    const k = 1 - Math.exp(-20 * dt);
    for (const o of others) {
      const was = seen.get(o);
      if (was && !dt) continue;
      const known = was && Math.hypot(o.x - was.x, o.z - was.z) < 1;      // else they have come out of nowhere
      const speed = (now, then, v) => (known ? v + ((now - then) / dt - v) * k : 0);
      seen.set(o, { x: o.x, z: o.z, vx: speed(o.x, was?.x, was?.vx), vz: speed(o.z, was?.z, was?.vz) });
    }
  }

  /** If I walk at (vx, vz): in how many seconds p is nearest to me, and how far to my right they are then. */
  function meeting(p, vx, vz) {
    const wx = vx - p.vx;
    const wz = vz - p.vz;
    const w = Math.hypot(wx, wz);
    return w < 0.3 ? null : { t: (p.dx * wx + p.dz * wz) / (w * w), right: (p.dz * wx - p.dx * wz) / w };
  }

  /** Where to walk now: to the next corner or, if I have been led behind the end of a wall, back to the line from corner to corner. */
  function aim() {
    const [c] = way;
    if (!astray || clear(body.x, body.z, c.x, c.z)) return c;
    const lx = c.x - leg.x;
    const lz = c.z - leg.z;
    const long = Math.hypot(lx, lz) || 1;
    const on = Math.min(1, Math.max(0, ((body.x - leg.x) * lx + (body.z - leg.z) * lz) / long + 0.4) / long);
    return { x: leg.x + lx * on, z: leg.z + lz * on };
  }

  /** Is the straight way from (ax, az) to (bx, bz) free? */
  function clear(ax, az, bx, bz) {
    const n = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.22);
    for (let i = 0; i <= n; i += 1) {
      if (solids.blocked(ax + ((bx - ax) * i) / (n || 1), az + ((bz - az) * i) / (n || 1), body.y, BODY_R - 0.005)) return false;
    }
    return true;
  }

  /**
   * I want to walk at (vx, vz): the velocity that leads me past the people who are on my way.
   * far: metres to the next corner of my way; last: that is my goal, and whoever stands there stays my goal.
   */
  function evade(others, vx, vz, far, last) {
    const pace = Math.hypot(vx, vz);
    const them = [];
    let soon = Infinity;
    for (const o of others) {
      if (Math.abs(body.y - o.y) > 1.7) continue;
      const { vx: ox, vz: oz } = seen.get(o);
      const p = { dx: o.x - body.x, dz: o.z - body.z, vx: ox, vz: oz, side: 0 };
      const m = meeting(p, vx, vz);
      if (!m || m.t < 0 || m.t > AHEAD || (last && m.t * pace > far - 0.25) || solids.apart(body, o)) continue;
      // Who comes towards me steps aside as well: each to their own right. Staff and who stands leave it to me.
      const comes = o.kind !== "agent" && -(p.dx * ox + p.dz * oz) > 0.4 * Math.hypot(p.dx, p.dz);
      if (comes) p.side = m.right > 0.12 ? -1 : 1;
      if (Math.abs(m.right) < PASSING) soon = Math.min(soon, m.t);
      them.push(p);
    }
    if (soon === Infinity) return [vx, vz];
    const reach = Math.min(far, pace * soon + 0.25);          // metres until I am beside them
    const on = Math.min(far, reach + 0.7) / pace;
    let best = [vx, vz];
    let least = Infinity;
    for (const turn of TURNS) {
      const x = vx * Math.cos(turn) - vz * Math.sin(turn);
      const z = vz * Math.cos(turn) + vx * Math.sin(turn);
      let price = Math.abs(turn) * 0.12;
      for (const p of them) {
        const m = meeting(p, x, z);
        if (m?.t >= 0) price += Math.max(0, PASSING - (p.side ? -p.side * m.right : Math.abs(m.right)));
      }
      if (price >= least - 1e-6) continue;
      const beside = [body.x + (x / pace) * reach, body.z + (z / pace) * reach];
      // Not into a corner from which there is no way on.
      if (turn && !(clear(body.x, body.z, ...beside) && clear(...beside, body.x + vx * on, body.z + vz * on))) continue;
      least = price;
      best = [x, z];
    }
    return least > 0.3 ? best.map(v => v * 0.5) : best;       // too narrow: slowly
  }

  function move(dt, { x = 0, z = 0, run = false, jump = false, face = null, others = [], me = "" } = {}) {
    let tx = x * (run ? RUN : WALK);
    let tz = z * (run ? RUN : WALK);
    if (x || z) body.stop();
    if (way) {
      while (way.length > 1 && reached(way[0])) take(way.slice(1), way[0]);
      const d = Math.hypot(way[0].x - body.x, way[0].z - body.z);
      if (way.length === 1 && d < 0.06) {
        const done = arrive;
        way = arrive = null;
        done(true);
      } else {
        const pace = running && (way.length > 1 || d > 2.5) ? RUN : WALK;
        const v = way.length > 1 ? pace : Math.min(pace, 0.35 + d * 3.2);
        const to = aim();
        const long = Math.hypot(to.x - body.x, to.z - body.z) || 1;
        tx = ((to.x - body.x) / long) * v;
        tz = ((to.z - body.z) / long) * v;
      }
    }
    if ((tx || tz) && climbs(tx, tz)) { tx *= ON_STAIRS; tz *= ON_STAIRS; }
    const far = way ? Math.hypot(way[0].x - body.x, way[0].z - body.z) : Infinity;
    let response = RESPONSE;
    through = way && stuck > 0.3 ? 0.8 : through - dt;
    if (Math.hypot(tx, tz) > 0.3 && through <= 0) {
      const [ax, az] = evade(others, tx, tz, far, way?.length === 1);
      if (ax !== tx || az !== tz) { tx = ax; tz = az; response = ASIDE; astray = true; }
    }
    const k = 1 - Math.exp(-response * dt);
    body.vx += (tx - body.vx) * k;
    body.vz += (tz - body.vz) * k;
    let mx = body.vx * dt;
    let mz = body.vz * dt;
    if (!way || (through <= 0 && (way.length > 1 || far > 0.8))) {
      let px = 0;
      let pz = 0;
      for (const o of others) {
        const dx = body.x - o.x;
        const dz = body.z - o.z;
        const d = Math.hypot(dx, dz);
        if (d >= PERSONAL_SPACE || Math.abs(body.y - o.y) > 1.2) continue;
        const push = (1 - d / PERSONAL_SPACE) * 1.6 * dt;
        // Two people on the same spot see each other where they were a moment ago. Their names tell who goes to which side, or both would slide the same way without end.
        px += (d > 0.01 ? dx / d : o.actor > me ? -1 : 1) * push;
        pz += d > 0.01 ? (dz / d) * push : 0;
      }
      // The next corner of my way must stay straight ahead of me.
      if ((px || pz) && (!way || clear(body.x + mx + px, body.z + mz + pz, way[0].x, way[0].z))) { mx += px; mz += pz; astray = true; }
    }
    const from = { x: body.x, z: body.z };
    const ground = floorAt(plan, body.x, body.y, body.z, terrain);
    const at = solids.slide({ x: body.x, y: Math.min(ground, body.y), z: body.z }, mx, mz);
    const b = plan.bounds;
    body.x = Math.min(b.maxX, Math.max(b.minX, at.x));
    body.z = Math.min(b.maxZ, Math.max(b.minZ, at.z));
    const moved = dt > 0 ? Math.hypot(body.x - from.x, body.z - from.z) / dt : 0;
    // What a wall stopped must not push on when the wall ends.
    const asked = Math.hypot(body.vx, body.vz);
    if (asked > 0.2 && moved < asked * 0.6) { body.vx *= 0.8; body.vz *= 0.8; }
    if (way) {
      stuck = moved < 0.25 ? stuck + dt : 0;
      if (stuck > 1) body.stop();
    }

    const floor = floorAt(plan, body.x, body.y, body.z, terrain);
    if (jump && !body.airborne) { body.vy = JUMP; body.airborne = true; }
    if (body.airborne || body.y > floor + 0.35) {
      body.airborne = true;
      body.vy -= GRAVITY * dt;
      body.y += body.vy * dt;
      if (body.y <= floor) { body.y = floor; body.vy = 0; body.airborne = false; }
    } else {
      body.y += (floor - body.y) * (1 - Math.exp(-18 * dt));  // steps are taken smoothly
      if (Math.abs(floor - body.y) < 0.002) body.y = floor;
    }
    body.speed += (moved - body.speed) * (1 - Math.exp(-14 * dt));
    if (body.speed < 0.04) body.speed = 0;

    if (face !== null) body.yaw = turnTo(body.yaw, face, 14, dt);
    else if (Math.hypot(tx, tz) > 0.1) body.yaw = turnTo(body.yaw, yawTo(tx, tz), 9, dt);
  }

  return body;
}
