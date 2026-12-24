// Sitting down and getting up: the way to the chair, the part of the clips that is worth seeing and where the
// hips have to land. World coordinates; a person with yaw 0 looks along -z.
import { rayTo } from "../items/plane.js";
import { clamp, lerp, smooth, turn } from "./math.js";
import { makePose, solve } from "./rig.js";
import { sample, travel } from "./clips.js";

/** How far a body sinks into a seat, in metres. */
const SINK = { sofa: 0.045, armchair: 0.045, bed: 0.04, chair: 0.015, stool: 0.005 };
const BELLY = 0.13;       // from the middle of a standing body to its front
export const CLOSE = 0.3; // from the hips to a table at which one sits comfortably
const ASIDE = 0.2, AWAY = 0.35;    // nobody types on keys that are further to the side or further from the edge

/** A desk as it usually is, for furniture that does not tell more. u: to the left, v: from the edge, h: above the table. */
export const USUAL = { keys: { u: 0, v: 0.115 }, mouse: { u: -0.32, v: 0.13 }, screen: { v: 0.6, h: 0.3 } };

const spot = [0, 0, 0];

/**
 * What the runtime needs to know about a clip that changes between standing and sitting:
 * {clip, from, to, rate, long, low}: the part in which the body moves, how fast to play it so that it takes
 * about `seconds`, length of its way and `low(t)` = 0 standing .. 1 sitting.
 */
export function studySit(rig, clip, seconds) {
  const pose = makePose(rig);
  const head = rig.bone.head * 3;
  const rows = [];
  for (let t = 0; t < clip.duration + 0.04; t += 1 / 15) {
    const time = Math.min(t, clip.duration);
    sample(clip, time, pose, 0, rig.body);
    solve(rig, pose, 0, rig.bone.head + 1);
    travel(clip.path, time, spot);
    rows.push({ time, hips: pose.wp[1], head: [pose.wp[head], pose.wp[head + 1], pose.wp[head + 2] + spot[1]] });
  }
  const away = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const first = rows[0], last = rows.at(-1);
  const from = Math.max(0, rows.find(r => away(r.head, first.head) > 0.035).time - 0.12);
  const to = Math.min(clip.duration, rows.findLast(r => away(r.head, last.head) > 0.03).time + 0.12);
  const stand = Math.max(first.hips, last.hips), sit = Math.min(first.hips, last.hips);
  travel(clip.path, clip.duration, spot);
  return {
    clip, from, to, rate: clamp((to - from) / seconds, 1, 1.75), long: Math.hypot(spot[0], spot[1]),
    low: Float32Array.from(rows, r => clamp((stand - r.hips) / (stand - sit), 0, 1)),
  };
}

export function lowAt(study, time) {
  const at = clamp(time * 15, 0, study.low.length - 1);
  const k = Math.floor(at);
  return lerp(study.low[k], study.low[Math.min(k + 1, study.low.length - 1)], at - k);
}

/** Time in the clip at which the body is as low as `low`; for somebody who changes his mind half way. */
export function timeAtLow(study, low) {
  for (let t = study.from; t < study.to; t += 1 / 15) if (lowAt(study, t) <= low) return t;
  return study.to;
}

/**
 * The table that somebody on a seat works at, or null: {edge: metres from the hips, surface: height, keys, mouse, screen:
 * where they are, see USUAL; null without a computer}. items = world.items. The furniture can say where keys and mouse
 * really are: seat.keys, seat.mouse = {x, z} in the world, null if there are none. A seat can also bring its `table` along,
 * ready like the result; `apart`: hands on it are never folded.
 */
export function tableAt(seat, items) {
  if (seat?.table) return seat.table;
  const table = seat?.desk ? items?.byId.get(seat.deskId) : null;
  if (!table) return null;
  const { position: { x, z }, rotation } = table.group;
  const look = { x: -Math.sin(seat.yaw), z: -Math.cos(seat.yaw) };
  const edge = rayTo(seat, look, { x, z, rot: rotation.y, w: table.width, d: table.depth });
  const place = (p, usual) => {
    if (!p) return p === null ? null : usual;
    const dx = p.x - seat.x, dz = p.z - seat.z;
    return { u: dx * look.z - dz * look.x, v: dx * look.x + dz * look.z - edge };
  };
  // a table with places for several people has no computer
  const others = [...items.seats.values()].some(s => s.desk && s.deskId === seat.deskId && s.id !== seat.id);
  const keys = place(seat.keys, others || /toplanti/.test(table.modelId) ? null : USUAL.keys);
  if (!keys || Math.abs(keys.u) > ASIDE || keys.v > AWAY) return { edge, surface: table.height, keys: null, mouse: null, screen: null };
  // keys that are not near the edge belong to a laptop; its screen stands right behind them
  const screen = keys.v > 0.18 ? { v: keys.v + 0.11, h: 0.1 } : USUAL.screen;
  return { edge, surface: table.height, keys, mouse: place(seat.mouse, USUAL.mouse), screen };
}

/**
 * Where to stand, where the hips come to rest (x, z) and how high. table = the one in front (see tableAt) or null, desk =
 * the same as seen from the hips: whoever works at a table that is not close sits on the front part of the chair, as
 * nobody can pull the chair up. A person at a table has little room to stand, so the way back onto the chair gets shorter.
 */
export function planSeat(seat, scale, seatedHeight, long, table) {
  const fx = -Math.sin(seat.yaw), fz = -Math.cos(seat.yaw);
  const front = table ? clamp(table.edge - BELLY, 0.24, long * scale) : long * scale;
  const forward = table ? clamp(table.edge - CLOSE, 0, 0.1) : 0;
  return {
    seat, fx, fz, standX: seat.x + fx * front, standZ: seat.z + fz * front, x: seat.x + fx * forward, z: seat.z + fz * forward,
    table, desk: table && { ...table, edge: table.edge - forward },
    // how far one can walk ahead from the seat
    room: seat.approach ? (seat.approach.x - seat.x) * fx + (seat.approach.z - seat.z) * fz : 0,
    raise: (seat.height - (SINK[seat.kind] ?? SINK.chair)) / scale - seatedHeight,
  };
}

const SHUFFLE = 0.72;      // metres per second with small steps
const WALK = 1.05;
const SHORT = 1.1;         // longer ways are walked
const AROUND = 0.4;        // distance from the middle of a chair at which one gets past it

/**
 * A short way from one place to another ({x, z, yaw}); it bends around the chair (x, z) if there is one. Short ways
 * are shuffled while turning, on longer ones the person looks where he goes: `heading`.
 */
export function makeWay(from, to, chair) {
  const dx = to.x - from.x, dz = to.z - from.z;
  let long = Math.hypot(dx, dz);
  let bend = null;
  if (chair && long > 0.3) {
    const t = clamp(((chair.x - from.x) * dx + (chair.z - from.z) * dz) / (long * long), 0, 1);
    const gap = Math.hypot(from.x + dx * t - chair.x, from.z + dz * t - chair.z);
    // half way it passes the chair on the side between both ends
    const a = Math.atan2(from.x - chair.x, from.z - chair.z);
    const middle = a + turn(a, Math.atan2(to.x - chair.x, to.z - chair.z)) / 2;
    if (gap < AROUND - 0.06 && t > 0 && t < 1) {
      const vx = chair.x + Math.sin(middle) * AROUND, vz = chair.z + Math.cos(middle) * AROUND;
      bend = { x: 2 * vx - (from.x + to.x) / 2, z: 2 * vz - (from.z + to.z) / 2 };
      long = (long + Math.hypot(vx - from.x, vz - from.z) + Math.hypot(to.x - vx, to.z - vz)) / 2;
    }
  }
  const heading = long > SHORT ? Math.atan2(-dx, -dz) : null;
  const turned = heading === null ? Math.abs(turn(from.yaw, to.yaw)) : Math.abs(turn(from.yaw, heading)) + Math.abs(turn(heading, to.yaw));
  return { from, to, bend, heading, time: Math.max(long / (heading === null ? SHUFFLE : WALK), turned / 2.8) + 0.12 };
}

/** Share of the way after the share `u` of the time: an even pace with a soft start and end. */
function pace(u) {
  const a = 0.25, b = 0.3;
  const k = 1 / (1 - (a + b) / 2);
  if (u < a) return (k * u * u) / (2 * a);
  return u < 1 - b ? k * (u - a / 2) : 1 - (k * (1 - u) * (1 - u)) / (2 * b);
}

/** Place on the way after `t` seconds: out = {x, z, yaw}. True when it is over. */
export function alongWay(way, t, out) {
  const { from, to, bend, heading } = way;
  const u = clamp(t / way.time, 0, 1);
  const s = pace(u);
  if (bend) {
    const a = (1 - s) * (1 - s), b = 2 * s * (1 - s), c = s * s;
    out.x = from.x * a + bend.x * b + to.x * c;
    out.z = from.z * a + bend.z * b + to.z * c;
  } else {
    out.x = lerp(from.x, to.x, s);
    out.z = lerp(from.z, to.z, s);
  }
  if (heading === null) out.yaw = from.yaw + turn(from.yaw, to.yaw) * smooth(0, 0.95, u);
  else {
    const mid = from.yaw + turn(from.yaw, heading);
    out.yaw = u < 0.5 ? lerp(from.yaw, mid, smooth(0, 0.4, u)) : mid + turn(mid, to.yaw) * smooth(0.5, 0.95, u);
  }
  return u >= 1;
}
