// One person as the animation sees it: where the body is, what it does and for how long. No picture, no THREE.
//
// stage: "stand" (others move the body: place, move), then for sitting down "go" (the last steps to the chair),
// "down", "seated", and for getting up "up" and "leave" (back to the place in front of the chair). In all stages
// but the first one the body moves by itself, so everybody sees the same way onto the chair.
import { clamp, dice, ease, hash, lerp, norm, relax, smooth, turn, wrap } from "./math.js";
import { chooseGait, isRunning, stepSize } from "./gait.js";
import { liftFeet, makeFeet, STEP_TIME } from "./feet.js";
import { inReach } from "./hands.js";
import { ACTS } from "./moves.js";
import { alongWay, lowAt, makeWay, planSeat, timeAtLow } from "./seat.js";
import { travel } from "./clips.js";

const TELEPORT = 3;              // metres; further jumps are not walked
const FASTEST = 8;               // metres per second; whoever moves faster has jumped,
const START = 2.2;               // and so has somebody who stood still and moves faster than this
const CATCH_UP = 3;              // metres per second on top of walking
const HASTE = 12;                // metres per second more in every second of catching up
const TURN_STANDING = 3.4;       // radians per second
const TURN_WALKING = 7;
const CARRY = 0.12;              // seconds that a foot has carried when the body stands straight above it
const LOWER = 0.32;              // the head of somebody on a usual chair, compared to standing
const ON_STAIRS = 0.62;          // length of a step on stairs, compared to one on the flat
const AHEAD = 0.5;               // metres
const BREATH = 0.6;              // seconds of silence that belong to speaking
const CALMER = 1.5;             // m/s per second by which the clips of a quick gait give way to slower ones
const ROOM = 0.45;               // metres in front of a seat that a crossed leg needs
const TURN_BACK = 0.3;           // seconds in which somebody who changes his mind on the way down finds the way up

const spot = [0, 0, 0];

export function makePerson(actor) {
  const rand = dice(hash(actor));
  const gait = () => ({ a: null, b: null, mix: 0, stride: 1 });
  return {
    actor, rand, set: null, scale: 1, height: 1.8, ground: null,
    x: 0, y: 0, z: 0, yaw: 0, goal: null, slipX: 0, slipZ: 0, hurry: 0, wasX: 0, wasZ: 0, wasYaw: 0,
    vx: 0, vz: 0, speed: 0, pace: 0, climb: 0, stairs: 0, tread: 0, spin: 0, lean: 0, mode: "stand", floor: 0, air: 0, dip: [0, 0], fall: 0,
    phase: 0, long: 1, treads: 0, size: 0, running: false, run: 0, back: false, legs: 0, walk: gait(), jog: gait(),
    stage: "stand", time: 0, way: null, plan: null, next: null, low: 0, done: null, promise: null, from: { x: 0, z: 0, yaw: 0, time: 0 }, to: { x: 0, z: 0 },
    main: { clip: null, time: 0 }, over: { clip: null, time: 0 }, cut: 0,
    act: null, actLeft: 0, sign: { no: false, time: 9 }, work: null, talk: 0, spoken: 0, silent: 9, gesture: null, gestureLeft: 0, rod: 0, ownRod: false,
    looking: false, target: [0, 0, 0], friend: null, watching: 0,
    feet: makeFeet(), idleLeft: 0, whimIn: 15 + rand() * 60, stance: { left: 0, right: 0, apart: 0, lean: 0, over: null, fold: false }, restIn: 0,
  };
}

const jumped = (me) => {
  me.vx = me.vz = me.spin = me.climb = 0;
  me.wasX = me.x;
  me.wasZ = me.z;
  me.wasYaw = me.yaw;
  liftFeet(me.feet);
};

/** Where others see this person: smoothed feet and yaw. While sitting the chair decides. carried: the walls took them along. */
export function placePerson(me, { x, y, z, yaw }, carried = false) {
  const first = !me.goal;
  me.goal ||= { x, y, z, yaw };
  const { goal } = me;
  const far = Math.max(norm(x - goal.x, z - goal.z), 3 * Math.abs(y - goal.y));
  Object.assign(goal, { x, y, z, yaw });
  if (me.stage !== "stand" || (!first && !carried && far < TELEPORT)) return;
  me.slipX = me.slipZ = 0;
  Object.assign(me, { x, y, z, yaw });
  jumped(me);
}

function finish(me, ok) {
  const { done } = me;
  me.done = me.promise = null;
  done?.(ok);
}

const samePlace = (a, b) => a.id === b.id && Math.abs(a.x - b.x) + Math.abs(a.z - b.z) + Math.abs(a.y - b.y) < 0.01
  && Math.abs(turn(a.yaw, b.yaw)) < 0.02 && Math.abs(a.height - b.height) < 0.01;

const planFor = (me, seat, table) => planSeat(seat, me.scale, me.set?.info.seat.height ?? 0.45, me.set?.down?.long ?? 0.45, table);

/**
 * Gives somebody a body: `set` = its movements, scale and height = its size, `lap` = how the clothes lie (studyLap in
 * lap.js). Whoever sits already fits the seat again.
 */
export function embody(me, set, { scale = 1, height }, lap) {
  if (me.set !== set) me.main.clip = me.over.clip = null;
  Object.assign(me, { set, scale, height, lap });
  if (me.plan) me.plan = planFor(me, me.plan.seat, me.plan.table);
  if (me.next) me.next = planFor(me, me.next.seat, me.next.table);
}

/**
 * Sits down on a seat (contract in humans.js) or gets up (null). `desk` = the table in front (tableAt in seat.js) or
 * null. Resolves when the person sits or stands, also when something else came in between.
 */
export function sitPerson(me, seat, desk, instant) {
  const heading = me.stage === "go" || me.stage === "down" || me.stage === "seated";
  const chair = me.stage === "seated" ? me.plan.seat : null;
  if (seat && heading && samePlace(me.plan.seat, seat)) {
    me.plan = planFor(me, seat, desk);       // the table may be another one now, and the free side of the chair
    if (instant) settle(me, chair);
    return me.promise || Promise.resolve(true);
  }
  finish(me, false);
  if (!seat && me.stage === "stand") return Promise.resolve(true);
  const able = me.set?.down && me.set.up;
  if (!seat && (instant || !able)) {
    me.stage = "stand";
    me.plan = null;
    me.cut = 0.1;
    if (me.goal) Object.assign(me.goal, { x: me.x, y: me.y, z: me.z, yaw: me.yaw });
    return Promise.resolve(true);
  }
  if (seat) {
    const fresh = planFor(me, seat, desk);
    if (instant || !able || !me.goal) {
      me.plan = fresh;
      settle(me, chair);
      return Promise.resolve(true);
    }
    if (me.stage === "stand" || me.stage === "leave" || me.stage === "go") goTo(me, fresh);
    else {
      me.next = fresh;
      if (me.stage !== "up") getUp(me);
    }
  } else if (me.stage === "go") leave(me);
  else if (me.stage !== "up" && me.stage !== "leave") getUp(me);
  else me.next = null;
  me.promise = new Promise((resolve) => { me.done = resolve; });
  return me.promise;
}

/** Sits at once. Whoever sits already, on `chair`, is carried along with it just as he sits there. */
function settle(me, chair) {
  const { seat, x, z } = me.plan;
  if (chair) {
    const angle = turn(chair.yaw, seat.yaw), c = Math.cos(angle), s = Math.sin(angle);
    const dx = me.x - chair.x, dz = me.z - chair.z;
    if (!angle && ["x", "y", "z"].every(k => chair[k] === seat[k])) return;
    Object.assign(me, { x: seat.x + dx * c + dz * s, y: seat.y, z: seat.z + dz * c - dx * s, yaw: me.yaw + angle });
    jumped(me);
    return;
  }
  me.stage = "seated";
  me.next = me.way = null;
  me.low = 1;
  me.restIn = 0;
  me.slipX = me.slipZ = 0;
  me.goal ||= { x: 0, y: 0, z: 0, yaw: 0 };
  Object.assign(me, { x, y: seat.y, z, yaw: seat.yaw });
  me.cut = 0.1;
  jumped(me);
  finish(me, true);
}

function goTo(me, plan) {
  me.plan = plan;
  me.stage = "go";
  me.time = 0;
  me.next = null;
  me.slipX = me.slipZ = 0;       // the way begins where the body is
  me.y = plan.seat.y;
  me.way = makeWay({ x: me.x, z: me.z, yaw: me.yaw }, { x: plan.standX, z: plan.standZ, yaw: plan.seat.yaw }, plan.seat);
}

function sitDown(me) {
  me.stage = "down";
  me.stance.over = null;
  me.stance.fold = false;
  me.restIn = 1 + me.rand() * 6;
  me.time = me.set.down.from;
  me.from.x = me.x;
  me.from.z = me.z;
  me.from.yaw = turn(me.plan.seat.yaw, me.yaw);
  me.to.x = me.plan.x;       // also if the table is carried away meanwhile
  me.to.z = me.plan.z;
}

function getUp(me) {
  const { from, x, z, yaw, set: { up } } = me;
  me.time = me.stage === "down" ? timeAtLow(up, me.low) : up.from;
  me.stage = "up";
  // On the way down the body is at another place at this height than on the way up: `from` = how far off that is.
  rise(me);
  Object.assign(from, { x: x - me.x, z: z - me.z, yaw: turn(me.yaw, yaw), time: me.time });
  Object.assign(me, { x, z, yaw });
}

/** Puts the body where the clip for getting up has it now. Returns the share of the way to standing. */
function rise(me) {
  const { plan, set: { up } } = me;
  const k = covered(up, me.time);
  me.x = lerp(plan.x, plan.standX, k);
  me.z = lerp(plan.z, plan.standZ, k);
  me.yaw = plan.seat.yaw + spot[2];
  return k;
}

function leave(me) {
  const { seat } = me.plan;
  me.stage = "leave";
  me.time = 0;
  me.way = makeWay({ x: me.x, z: me.z, yaw: me.yaw }, { ...seat.approach, yaw: seat.yaw }, seat);
}

/** Share of the way that a sitting clip has covered at `time`. */
function covered(study, time) {
  travel(study.clip.path, study.from, spot);
  const from = spot[1];
  travel(study.clip.path, study.to, spot);
  const to = spot[1];
  travel(study.clip.path, time, spot);
  return clamp((spot[1] - from) / (to - from), 0, 1.05);
}

/** The body between chair and floor. */
function moveBySelf(me, dt) {
  const { plan, set } = me;
  const { seat } = plan;
  if (me.stage === "go") {
    me.time += dt;
    alongWay(me.way, me.time, me);
    if (me.time > me.way.time * 0.88) sitDown(me);
  } else if (me.stage === "down") {
    const { down } = set;
    me.time += dt * down.rate;
    const k = covered(down, me.time);
    me.x = lerp(me.from.x, me.to.x, k) + plan.fz * spot[0] * me.scale;
    me.z = lerp(me.from.z, me.to.z, k) - plan.fx * spot[0] * me.scale;
    me.yaw = seat.yaw + spot[2] + me.from.yaw * (1 - smooth(0, 0.6, k));
    me.low = lowAt(down, me.time);
    if (me.time >= down.to) {
      me.stage = "seated";
      me.way = null;
      me.low = 1;
      finish(me, true);
    }
  } else if (me.stage === "up") {
    const { up } = set;
    me.time += dt * up.rate;
    const k = rise(me);
    const off = smooth(me.from.time + TURN_BACK * up.rate, me.from.time, me.time);
    me.x += me.from.x * off;
    me.z += me.from.z * off;
    me.yaw += me.from.yaw * off;
    me.low = lowAt(up, me.time);
    if (me.time >= up.to || (me.low < 0.12 && k > 0.8)) {
      me.low = 0;
      if (me.next) goTo(me, me.next);
      else leave(me);
    }
  } else if (me.stage === "leave") {
    me.time += dt;
    if (alongWay(me.way, me.time, me)) {
      me.stage = "stand";
      me.plan = null;
      Object.assign(me.goal, { x: me.x, y: me.y, z: me.z, yaw: me.yaw });
      finish(me, true);
    }
  } else {
    // with another table in front one sits a little further ahead or back on the chair
    const k = norm(plan.x - me.x, plan.z - me.z) > 0.001 ? ease(8, dt) : 1;
    Object.assign(me, { x: lerp(me.x, plan.x, k), y: seat.y, z: lerp(me.z, plan.z, k) });
    me.yaw += turn(me.yaw, seat.yaw) * ease(8, dt);
  }
}

/** How the body will have moved in `dt` seconds: feet.next. */
function foresee(me, dt) {
  const { next } = me.feet;
  if (me.stage === "go" || me.stage === "leave") {
    alongWay(me.way, me.time + dt, next);
    next.x -= me.x;
    next.z -= me.z;
    next.turn = turn(me.yaw, next.yaw);
  } else {
    next.x = clamp(me.vx * dt, -0.2, 0.2);
    next.z = clamp(me.vz * dt, -0.2, 0.2);
    const most = me.stage === "stand" ? TURN_STANDING * dt : 0;
    next.turn = me.stage === "stand" ? clamp(turn(me.yaw, me.goal.yaw), -most, most) : clamp(me.spin * dt, -0.35, 0.35);
  }
}

/**
 * The body on its way to where others put it, there in `left` steps. It turns no faster than a person can, and what
 * nobody could have walked (a connection that hung, a chair left late) is made good in a hurry instead of a jump.
 */
function followGoal(me, dt, left) {
  const { goal } = me;
  const slip = norm(me.slipX, me.slipZ);
  me.hurry = slip > 0.001 ? Math.min(CATCH_UP, me.hurry + HASTE * dt) : 0;
  const keep = slip > 0.001 ? Math.max(Math.exp(-dt * 6), 1 - (me.hurry * dt) / slip) : 0;
  me.slipX *= keep;
  me.slipZ *= keep;
  let x = (goal.x + me.slipX - me.x) / left, z = (goal.z + me.slipZ - me.z) / left;
  const far = norm(x, z);
  const most = Math.min(FASTEST, START + me.speed * 1.5) * dt + 0.02;
  if (far > most) {
    const share = most / far;
    me.slipX -= x * left * (1 - share);
    me.slipZ -= z * left * (1 - share);
    x *= share;
    z *= share;
  }
  me.x += x;
  me.y += (goal.y - me.y) / left;
  me.z += z;
  const way = turn(me.yaw, goal.yaw);
  const [l, r] = me.feet.both;
  const behind = -Math.sign(way);      // a foot that is ahead of the body holds nobody back
  const strained = Math.max(l.turn * behind, r.turn * behind);
  const fastest = lerp(TURN_STANDING * smooth(1.1, 0.5, strained), TURN_WALKING, smooth(0.2, 0.9, me.speed));
  me.yaw += clamp(way * ease(12, dt), -fastest * dt, fastest * dt);
}

/** Speed and turning as seen, from the way that was really covered. */
function measure(me, dt) {
  const dx = me.x - me.wasX, dz = me.z - me.wasZ;
  const k = ease(14, dt);
  const before = me.vx * -Math.sin(me.yaw) + me.vz * -Math.cos(me.yaw);
  me.vx += (dx / dt - me.vx) * k;
  me.vz += (dz / dt - me.vz) * k;
  me.spin += (turn(me.wasYaw, me.yaw) / dt - me.spin) * k;
  me.speed = norm(me.vx, me.vz);
  const now = me.vx * -Math.sin(me.yaw) + me.vz * -Math.cos(me.yaw);
  me.lean += (clamp((now - before) / dt, -7, 7) - me.lean) * ease(5, dt);
  me.wasX = me.x;
  me.wasZ = me.z;
  me.wasYaw = me.yaw;
  return norm(dx, dz);
}

/** The way a step ahead: how steep it is (height per metre, above 0 upwards) and whether there are stairs. */
function lookDown(me, dt) {
  const { ground, speed } = me;
  let climb = 0, tread = 0;
  if (ground && speed > 0.3 && me.air < 0.1) {
    const x = me.x + (me.vx / speed) * AHEAD, z = me.z + (me.vz / speed) * AHEAD;
    climb = clamp((ground.way(x, me.y, z) - me.y) / AHEAD, -0.7, 0.7);
    tread = ground.tread(x, z) || ground.tread(me.x, me.z);
  }
  me.climb += (climb - me.climb) * ease(9, dt);
  me.stairs += ((tread ? 1 : 0) - me.stairs) * ease(9, dt);
  if (tread) me.tread = tread;
}

/** Steps: which gait, how large, and where in the step. */
function stride(me, way, dt) {
  const { walks, runs } = me.set.gaits;
  const v = me.speed / me.scale;
  const free = me.stage === "stand" || (me.way?.heading ?? null) !== null;
  const walking = free && me.air < 0.5 && v > 0.12;
  const large = stepSize(v, walks[0].speed);
  const shorter = lerp(1, ON_STAIRS, smooth(0.2, 0.55, Math.abs(me.climb)));
  const wanted = walking ? large * shorter * smooth(0.1, 0.5, v) : 0;
  const heading = Math.atan2(-me.vx, -me.vz);
  const side = turn(me.yaw, heading);
  if (wanted && me.size < 0.06) {
    // the first step starts from the moment when one foot carries and the other one swings past it
    me.phase = side > 0.3 ? 0.5 : side < -0.3 ? 0 : me.phase < 0.5 ? 0.5 : 0;
    me.back = Math.abs(side) > 1.9;
  }
  me.size += (wanted - me.size) * ease(wanted > me.size ? 11 : 9, dt);
  if (me.size < 0.01 && !wanted) { me.size = 0; me.legs = 0; me.run = 0; me.running = false; me.pace = 0; return; }
  me.running = runs.length > 0 && isRunning(v, me.running) && !me.back;
  me.run = clamp(me.run + (me.running ? dt : -dt) * 3.5, 0, 1);
  // clips hold the arms in different ways: if they changed as quickly as a body stops, the hands would jump
  me.pace = Math.max(v, me.pace - CALMER * dt);
  chooseGait(walks, me.pace, me.walk);
  if (runs.length) chooseGait(runs, me.pace, me.jog);
  if (wanted) {
    const back = Math.abs(side) > (me.back ? 1.65 : 2);
    const legs = clamp(back ? turn(Math.PI, side) : side, -1.15, 1.15);
    if (back !== me.back) turnRound(me, back, legs);
    me.legs += (legs - me.legs) * ease(10, dt);
  }
  const long = lerp(me.walk.stride, me.jog.stride || 1, smooth(0, 1, me.run)) * me.scale * large;
  me.long = long * shorter;
  if (me.stairs > 0.02) {
    // every foot goes on by one step or by two, so all of them come down in the middle of one
    const steps = (long * ON_STAIRS) / (me.tread * 2);
    if (Math.abs(steps - me.treads) > 0.7) me.treads = Math.max(1, Math.round(steps));
    me.long = lerp(me.long, me.treads * me.tread * 2, me.stairs);
  }
  me.phase = wrap(me.phase + (me.back ? -way : way) / me.long, 1);
}

/**
 * From now on the legs walk the other way round, towards `legs`. The hips need a moment to swing there, the feet go on from
 * where they are: the one that is ahead on the way of the body stays ahead, if need be with the step mirrored.
 */
function turnRound(me, back, legs) {
  const { feet } = me;
  const [l, r] = feet.both;
  const x = me.x - feet.x, z = me.z - feet.z;
  const ahead = ((l.heelX - r.heelX) * x + (l.heelZ - r.heelZ) * z) / Math.max(1e-6, norm(x, z));
  if ((me.phase < 0.5 === back ? ahead : -ahead) < -0.15) me.phase = wrap(-me.phase, 1);
  l.way = r.way = -1;
  me.back = back;
  me.legs = legs;
  me.cut = Math.max(me.cut, 0.1);
}

/** Jumping: a spring that gives way when the body comes down. */
function bounce(me, dt) {
  const flying = me.mode === "jump";
  me.air += ((flying ? 1 : 0) - me.air) * ease(flying ? 14 : 18, dt);
  if (flying) me.fall += dt;
  else {
    me.floor = me.y;
    if (me.fall) me.dip[1] = -Math.min(3.8, 0.8 + me.fall * 4.6);
    me.fall = 0;
  }
  relax(me.dip, 0, 10.5, dt);
}

function play(me, channel, clip, time = 0, half = 0.1) {
  if (channel.clip === clip) return;
  channel.clip = clip;
  channel.time = time;
  me.cut = Math.max(me.cut, half);
}

const oneOf = (me, list) => list[Math.floor(me.rand() * list.length)];

/** Speaks for some seconds. */
export function talkPerson(me, seconds) {
  if (!me.talk && !me.gesture) me.gestureLeft = 0;      // remarks are short: the first gesture comes at once
  me.talk = Math.max(me.talk, seconds);
}

/**
 * Gestures while talking, one after the other with short pauses. A voice is announced in pieces of half a second, so what
 * counts is also how long it goes on; people take breath in between.
 */
function gesticulate(me, dt) {
  me.talk = Math.max(0, me.talk - dt);
  me.silent = me.talk ? 0 : me.silent + dt;
  me.spoken = me.silent < BREATH ? me.spoken + dt : 0;
  me.gestureLeft -= dt;
  if (!me.spoken) me.gestureLeft = Math.min(me.gestureLeft, 0.4);
  if (me.gestureLeft > 0) return;
  if (me.gesture) {
    me.gesture = null;
    me.gestureLeft = 0.2 + me.rand() * 1.4;
  } else if (me.talk && Math.max(me.talk, me.spoken) > 0.9) {
    me.gesture = oneOf(me, me.set.gestures) || null;
    me.gestureLeft = me.gesture?.long ?? 1;
  }
}

// how far left and right foot stand ahead of where the clips have them, in metres
const FEET = [[0, 0], [-0.1, 0.1], [0.05, 0.13], [-0.06, 0], [0.11, 0.02], [0.1, 0.19]];
const SOFT = ["sofa", "armchair", "bed"];

/** Sits a little differently: another clip, feet moved, back leant against the chair or not. */
function sitAnew(me, busy) {
  const { stance, rand, set, main } = me;
  const soft = SOFT.includes(me.plan.seat.kind);
  // on a high seat a leg that is stretched out would cut through its edge
  const ahead = clamp((0.56 - me.plan.seat.height) / 0.08, 0, 1);
  const [left, right] = FEET[Math.floor(rand() * (soft ? FEET.length : FEET.length - 1))].map(z => (z > 0 ? z * ahead : z));
  stance.left = left;
  // feet that lie on each other move together
  stance.right = set.front === null ? right : left;
  stance.apart = set.front === null ? (rand() * 1.4 - 0.4) * 0.05 : 0;
  stance.lean = soft ? -0.03 - rand() * 0.09 : (rand() - 0.6) * 0.07;
  const settled = main.clip?.seated;
  // whoever has nothing to do looks around now and then
  const glance = settled && !busy && rand() < 0.3 ? oneOf(me, set.glances) : null;
  const next = glance || oneOf(me, set.seated);
  if (!next) return;
  me.idleLeft = next.duration * (glance ? 1 : 0.6 + rand());
  play(me, main, next, settled ? 0 : rand() * next.duration * 0.5);
}

/** What legs and hands do meanwhile: one leg over the other, hands folded in the lap, or both as in the clip. */
function restAnew(me, dt) {
  const { stance, rand, plan, set } = me;
  const free = plan.room > ROOM && !plan.desk;       // in front of the seat; the chair may have been carried to a table
  me.restIn -= dt;
  if (me.restIn > 0 && (free || stance.over === null)) return;
  me.restIn = 20 + rand() * 60;
  const crosses = free && !me.lap[5] && rand() < 0.5;
  // where the ankles are crossed already, the leg in front goes over the other one
  stance.over = crosses ? set.front ?? +(rand() < 0.65) : null;
  stance.fold = rand() < 0.55;
}

/** Whoever sits and works does something else now and then. */
function followWhim(me, dt) {
  if (me.stage !== "seated" || !me.work || me.work === "phone" || me.act || me.talk) return;
  me.whimIn -= dt;
  if (me.whimIn > 0) return;
  me.whimIn = 35 + me.rand() * 70;
  actPerson(me, me.rand() < 0.5 ? "drink" : "think");
}

/** Chooses the clips for what the person does now: `main` for the whole body, `over` for the upper body on top. */
function direct(me, dt) {
  const { set, main, over } = me;
  gesticulate(me, dt);
  followWhim(me, dt);
  if (me.act) {
    me.actLeft -= dt;
    if (me.actLeft <= 0) me.act = null;
  }
  if (me.friend) watchFriend(me);
  me.sign.time += dt;
  me.watching = me.looking ? me.watching + dt : 0;

  // what the hands do: an action, talking, or the thing in the hands
  let clip = null, time = 0;
  if (me.act) ({ clip, from: time } = me.act);
  else if (me.gesture) ({ clip, time } = me.gesture);
  else if (me.work === "phone" || me.work === "read") clip = set.clips.get(me.work) || null;

  if (me.stage === "seated" || me.stage === "down" || me.stage === "up") {
    if (me.stage === "seated") {
      restAnew(me, dt);
      const busy = me.looking || me.work || me.talk;
      if (!main.clip?.seated || me.idleLeft <= 0 || (busy && set.glances.includes(main.clip))) sitAnew(me, busy);
      if (clip && me.work === "read" && !me.act && !me.gesture && inReach(me.plan)) clip = null;   // the page lies on the table
      play(me, over, clip, time, 0.12);
    } else {
      const study = me.stage === "down" ? set.down : set.up;
      play(me, main, study.clip, me.time);
      main.time = me.time;
      play(me, over, null);
      return;
    }
  } else {
    const still = me.size < 0.25 && me.stage === "stand" && me.air < 0.3;
    if (still && clip && !me.gesture && !me.rod) {
      play(me, main, clip, over.clip === clip ? over.time : time, 0.11);
      play(me, over, null);
    } else {
      const listen = still && me.watching > 1.2 ? set.clips.get("listen") : null;
      if (listen) play(me, main, listen, 0, 0.2);
      else if (!set.idle.includes(main.clip) && !(set.extra.includes(main.clip) && me.idleLeft > 0)) nextIdle(me, me.rand());
      else if (me.idleLeft <= 0) nextIdle(me, 0);
      play(me, over, clip, main.clip === clip ? main.time : time, 0.11);
    }
  }
  me.idleLeft -= dt;
  advance(main, dt);
  advance(over, dt);
}

/** Another way of standing around; now and then a look around or a shift of the weight. */
function nextIdle(me, start) {
  const { set, main } = me;
  const settled = set.idle.includes(main.clip);
  const clip = settled && me.rand() < 0.4 && set.extra.length ? oneOf(me, set.extra) : oneOf(me, set.idle);
  if (!clip) return;
  me.idleLeft = clip.loop ? clip.duration * (0.8 + me.rand() * 0.8) : clip.duration - 0.2;
  play(me, main, clip, clip.loop ? start * clip.duration : 0, 0.16);
}

function advance(channel, dt) {
  const { clip } = channel;
  if (!clip) return;
  channel.time += dt;
  if (clip.loop) channel.time = wrap(channel.time, clip.duration);
  else channel.time = Math.min(channel.time, clip.duration);
}

/** Height of the crown above the floor. */
export const tallPerson = (me) => me.height - (me.plan ? (LOWER - me.plan.raise) * me.low * me.scale : 0);

/**
 * Looks at a point ({x, y, z} or null for nothing). If it is at the head of one of the `others`, the eyes follow him
 * wherever he goes.
 */
export function lookPerson(me, point, others) {
  me.looking = Boolean(point);
  me.friend = null;
  if (!point) return;
  me.target[0] = point.x;
  me.target[1] = point.y;
  me.target[2] = point.z;
  for (const o of others) {
    if (o !== me && norm(point.x - o.x, point.z - o.z) < 0.3 && Math.abs(point.y - o.y - tallPerson(o)) < 0.35) me.friend = o;
  }
}

/** Eyes on the eyes of the other one: 13 cm below the crown, a little in front of the body. */
function watchFriend({ friend, target }) {
  target[0] = friend.x - Math.sin(friend.yaw) * 0.07;
  target[1] = friend.y + tallPerson(friend) - 0.13;
  target[2] = friend.z - Math.cos(friend.yaw) * 0.07;
}

/** Does something once; unknown names are ignored. */
export function actPerson(me, name) {
  const act = ACTS[name];
  if (act?.sign) {
    me.sign.no = act.sign === "no";
    me.sign.time = 0;
    return;
  }
  const clip = act && me.set?.clips.get((me.stage === "seated" && act.seated) || act.clip);
  if (!clip) return;
  me.act = { clip, from: clip.from, thing: act.thing || null, glad: Boolean(act.glad), alone: Boolean(act.alone) };
  me.actLeft = Math.min(act.seconds ?? Infinity, clip.to - clip.from);
  for (const channel of [me.main, me.over]) {
    if (channel.clip !== clip) continue;       // it is running already: once more from the start
    channel.time = clip.from;
    me.cut = Math.max(me.cut, 0.1);
  }
}

/**
 * One step in time. Must run for everybody in every frame, also for people whom nobody sees. A long frame is worked out
 * in several steps, `left` of them with this one.
 */
export function tickPerson(me, dt, left = 1) {
  if (dt <= 0 || (!me.goal && me.stage === "stand")) return;
  if (me.stage === "stand") followGoal(me, dt, left);
  else moveBySelf(me, dt);
  const way = measure(me, dt);
  if (!me.set) return;
  const { both } = me.feet;
  const step = Math.max(both[0].step, both[1].step);
  foresee(me, (step < 0 ? 1 : 1 - step) * STEP_TIME + CARRY);
  lookDown(me, dt);
  stride(me, way, dt);
  bounce(me, dt);
  direct(me, dt);
}
