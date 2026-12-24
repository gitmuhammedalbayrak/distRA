// Plays another person's movement smoothly although their positions arrive about ten times a second and with
// uneven delay. Every position carries the sender's own clock; we replay on that clock, a little in the past.
// Pure logic: times in milliseconds, positions in world metres.

const HOLD_GAP = 250;       // longer silence after standing: they set off just before the next position
const STEP_MS = 100;        // normal spacing of positions while moving
const TOP_SPEED = 0.008;    // metres per millisecond; nobody runs faster
const SLOWEST = 450;        // their page draws two pictures a second or hangs: nobody waits for that
const MIN_DELAY = 115;
const MAX_DELAY = 700;
const RUN_ON = 220;         // how long a walking person continues when the next position is late
const WINDOW = 5000;        // the fastest delivery is searched over the last one to two windows
const SETTLE = 110;         // time constant with which corrections fade in
const CATCH_UP = 4.5;       // m/s at most on top of the real movement while a correction fades in
const TELEPORT = 2.5;       // metres; larger corrections are shown at once

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const moving = (s) => s.state?.mode === "walk" || s.state?.mode === "run" || s.state?.mode === "jump";

/** Slope of a curve through a point that never overshoots (monotone cubic). d0, d1: slopes on both sides. */
const slope = (d0, d1) => (d0 * d1 <= 0 ? 0 : (2 * d0 * d1) / (d0 + d1));

function hermite(p0, p1, m0, m1, t, span) {
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * span * m0 + (3 * t2 - 2 * t3) * p1 + (t3 - t2) * span * m1;
}

export function createTrack() {
  const buf = [];           // positions ordered by the sender's clock
  let fastest = [Infinity, Infinity];  // smallest (arrival - ct) of the previous and the current window
  let windowStart = 0;
  let late = 0;             // how much later than the fastest recent positions arrived (decaying peak)
  let every = STEP_MS;      // time between two positions of the person while they move (decaying peak)
  let clock = null;         // playback position on the sender's clock
  let lastNow = 0;
  let speed = 0;            // of the picture, so that the legs match what one sees
  const base = () => Math.min(fastest[0], fastest[1]);
  const off = { x: 0, y: 0, z: 0, yaw: 0 };  // correction that is still fading
  const raw = { x: 0, y: 0, z: 0, yaw: 0, at: null };
  const out = { x: 0, y: 0, z: 0, yaw: 0, speed: 0, delay: 0, state: null };
  let shown = null;         // the recorded position the picture was at last

  function reset() {
    buf.length = 0;
    fastest = [Infinity, Infinity];
    windowStart = 0;
    late = 0;
    every = STEP_MS;
    clock = null;
    shown = null;
    off.x = off.y = off.z = off.yaw = 0;
  }

  /** The recorded movement at time c of the sender's clock, written to `r`. */
  function read(c, r) {
    let i = buf.length - 1;
    while (i > 0 && buf[i].ct > c) i -= 1;
    const a = buf[i];
    const b = buf[i + 1];
    r.x = a.x;
    r.y = a.y;
    r.z = a.z;
    r.yaw = a.yaw;
    r.at = a;
    if (c <= a.ct) return r;
    if (b) {
      if (b.jump) return r;
      const span = b.ct - a.ct;
      const t = (c - a.ct) / span;
      const p = i > 0 && !a.jump ? buf[i - 1] : null;
      const n = buf[i + 2] && !buf[i + 2].jump ? buf[i + 2] : null;
      const axis = (k) => {
        const d = (b[k] - a[k]) / span;
        const m0 = p ? slope((a[k] - p[k]) / (a.ct - p.ct), d) : d;
        const m1 = n ? slope(d, (n[k] - b[k]) / (n.ct - b.ct)) : d;
        return hermite(a[k], b[k], m0, m1, t, span);
      };
      r.x = axis("x");
      r.y = a.y + (b.y - a.y) * t;
      r.z = axis("z");
      r.yaw = a.yaw + wrap(b.yaw - a.yaw) * t;
      return r;
    }
    const before = buf[i - 1];
    if (!before || a.jump || !moving(a)) return r;
    // The next position is late: run on for a moment, slowing down to a stop.
    const span = a.ct - before.ct;
    const over = Math.min(RUN_ON, c - a.ct);
    const k = over * (1 - over / (2 * RUN_ON));
    r.x += ((a.x - before.x) / span) * k;
    r.z += ((a.z - before.z) / span) * k;
    return r;
  }

  function insert(p, ct) {
    const last = buf[buf.length - 1];
    const sample = { ct, x: p.x, y: p.y, z: p.z, yaw: p.yaw, state: p.state, jump: false };
    if (last && ct <= last.ct) {
      const i = buf.findIndex(s => s.ct >= ct);
      if (buf[i].ct !== ct && i > 0) buf.splice(i, 0, sample);  // overtaken on the way
      return;
    }
    if (last) {
      const gap = ct - last.ct;
      const far = Math.hypot(sample.x - last.x, (sample.y - last.y) * 0.5, sample.z - last.z);
      sample.jump = far > Math.max(TELEPORT, 0.0115 * Math.min(gap, 1000));
      // Silence of a person who walks means that their page hangs: they walked all the time.
      const start = ct - Math.max(STEP_MS, far / TOP_SPEED);
      if (gap > HOLD_GAP && !moving(last) && start > last.ct) buf.push({ ...last, ct: start, jump: false });
      if (moving(last) && moving(sample) && gap < SLOWEST) every = Math.max(STEP_MS, gap, every + (gap - every) * 0.08);
    }
    buf.push(sample);
    if (buf.length > 80) buf.splice(0, buf.length - 80);
  }

  return {
    get size() { return buf.length; },
    get last() { return buf[buf.length - 1] || null; },
    reset,
    /** The walls have moved: all positions go along with their rooms. move: see mover() in city.js; what has no place any more stays. */
    carry(move) {
      for (const s of buf) Object.assign(s, move(s, s.state?.roomId) || {});
      Object.assign(out, move(out, out.state?.roomId) || {});
    },
    /** p: {x, y, z, yaw, ct, state}; state ({mode, seat, room, ...}) is handed through with its position. */
    push(p, now) {
      const ct = Number.isFinite(p.ct) ? p.ct : now;
      if (buf.length && ct < buf[buf.length - 1].ct - 3000) reset();  // their page was reloaded: a new clock
      const travel = now - ct;
      if (now - windowStart > WINDOW) {
        fastest = [fastest[1], Infinity];
        windowStart = now;
      }
      fastest[1] = Math.min(fastest[1], travel);
      late = Math.max(Math.min(travel - base(), MAX_DELAY), late * 0.96);
      if (clock === null) {
        insert(p, ct);
        return;
      }
      // Whatever the new position changes about the present moment fades in instead of jumping.
      const { x, y, z, yaw } = read(clock, raw);
      insert(p, ct);
      read(clock, raw);
      if (Math.hypot(x - raw.x, z - raw.z) > TELEPORT) return;
      off.x += x - raw.x;
      off.y += y - raw.y;
      off.z += z - raw.z;
      off.yaw = wrap(off.yaw + yaw - raw.yaw);
    },
    /** Where the person is on screen at local time `now`; null before the first position. */
    sample(now) {
      if (!buf.length) return null;
      const delay = clamp(every + 18 + late * 1.1, MIN_DELAY, MAX_DELAY);
      const goal = now - base() - delay;
      const dt = Math.max(0, now - lastNow);
      const end = buf[buf.length - 1].ct;
      lastNow = now;
      if (clock === null) clock = goal;
      else {
        const behind = goal - (clock + dt);
        if (behind > 1200 || behind < -MAX_DELAY - 500) clock = goal;             // the page was asleep
        else if (clock >= end && speed < 0.05) clock = Math.max(end, goal);       // nobody can see this correction
        else clock += dt * (1 + clamp(behind / 450, -0.15, 0.6));                 // play a little slower or faster
      }
      while (buf.length > 2 && buf[1].ct <= clock && buf[2].ct <= clock) buf.shift();

      read(clock, raw);
      const teleported = !shown || (raw.at.jump && raw.at !== shown);
      const fade = Math.exp(-dt / SETTLE);
      const size = Math.hypot(off.x, off.z);
      const keep = teleported ? 0 : Math.max(fade, size > 0 ? 1 - (CATCH_UP * dt) / 1000 / size : 0);
      off.x *= keep;
      off.y *= keep;
      off.z *= keep;
      off.yaw *= teleported ? 0 : fade;
      const x = raw.x + off.x;
      const z = raw.z + off.z;
      if (dt > 0) speed += ((teleported ? 0 : (Math.hypot(x - out.x, z - out.z) / dt) * 1000) - speed) * (1 - Math.exp(-dt / 60));
      shown = raw.at;
      out.x = x;
      out.y = raw.y + off.y;
      out.z = z;
      out.yaw = raw.yaw + off.yaw;
      out.speed = speed < 0.05 ? 0 : speed;
      out.delay = delay;
      out.state = raw.at.state;
      return out;
    },
  };
}
