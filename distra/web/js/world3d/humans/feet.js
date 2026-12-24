// Feet that stay where they were put down. The clips say when a foot carries; from then on it is held at its
// place in the world until it is lifted again. Somebody who stands takes a small step when a foot has got too
// far from where it belongs: after stopping, when turning on the spot, when shuffling in front of a chair.
//
// Everything here is in world coordinates. A foot is shown at its place in the clip plus an offset (x, z) and
// turned by `turn` about the vertical axis. It stands on `floor`, tilted by `tilt` where that slopes. On stairs, which
// all lead along z, it comes down in the middle of a step: `tread` = z of the one it aims at, `aim` = the way there.
import { clamp, ease, lerp, norm, smooth, turn } from "./math.js";

export const STEP_TIME = 0.3;
const STEP_HEIGHT = 0.06;
const FAR_OFF = 0.1;           // metres; a turn counts as TURN_ARM metres per radian
const TURN_ARM = 0.18;
const LONGEST = 0.42;          // a foot is dragged along that is further from where it belongs ...
const REACH = 0.5;             // ... and further from the body
const TOES = 0.45;             // from the ball of the foot to the tips of the toes, compared to heel to ball
export const MIDDLE = (1 + TOES) / 2;   // of the sole, from the heel, compared to heel to ball
const LEDGE = 0.07;            // metres; a larger difference between heel and toes is a step, not a slope

const makeFoot = () => ({
  x: 0, z: 0, turn: 0, lift: 0, step: -1, height: 0, fromX: 0, fromZ: 0, fromTurn: 0, toX: 0, toZ: 0, toTurn: 0,
  atX: 0, atZ: 0, goalX: 0, goalZ: 0, off: 0, heelX: 0, heelZ: 0, ballX: 0, ballZ: 0, yaw: 0, fresh: true,
  floor: 0, tilt: 0, high: 0, tread: null, aim: 0, way: -1, since: 0, fromFloor: 0, nextFloor: 0, point: 0,
});

/**
 * Feet of one person, the left one first. x, y, z, yaw = place of the body, next = how it will have moved when a foot
 * that steps now has carried for a moment (x, z, turn), rest = seconds without movement, walks = a gait moves them.
 */
export const makeFeet = () => ({
  both: [makeFoot(), makeFoot()], rest: 0, walks: false, x: 0, y: 0, z: 0, yaw: 0, next: { x: 0, z: 0, yaw: 0, turn: 0 },
});

/** Forgets the places, for somebody who was moved or not shown. */
export function liftFeet(feet) {
  for (const f of feet.both) {
    f.x = f.z = f.turn = f.lift = f.aim = 0;
    f.step = -1;
    f.tread = null;
    f.way = -1;
    f.fresh = true;
  }
}

/** Where a foot belongs moves by (dx, dz) at once; the foot itself stays for the moment, also in the middle of a step. */
export function leaveBehind(f, dx, dz) {
  if (f.fresh) return;
  f.x -= dx; f.fromX -= dx; f.toX -= dx;
  f.z -= dz; f.fromZ -= dz; f.toZ -= dz;
}

/** Has a foot of somebody who walks come down since the last picture? */
export const lands = (feet, side, swing) => feet.walks && swing < 0 && feet.both[side].way >= 0;

/** How far something is from where it belongs, in metres. */
const strain = (x, z, angle) => norm(x, z) + Math.abs(angle) * TURN_ARM;

/** Where a foot belongs when the body has moved on, and how far off it is. */
function judge(feet, f) {
  const { next } = feet;
  const c = Math.cos(next.turn), s = Math.sin(next.turn);
  f.goalX = next.x + f.atX * c + f.atZ * s - f.atX;
  f.goalZ = next.z - f.atX * s + f.atZ * c - f.atZ + f.aim;
  f.off = strain(f.x - f.goalX, f.z - f.goalZ, f.turn - next.turn);
}

/**
 * Moves steps on and decides about new ones of somebody who stands or shuffles. `walking` = a gait moves the feet,
 * `patience` = how far a foot may be off, compared to somebody who stands: who sits does not tap about.
 */
export function planSteps(feet, dt, walking, patience) {
  for (const f of feet.both) {
    judge(feet, f);
    if (f.step < 0) continue;
    f.step += dt / STEP_TIME;
    if (f.step >= 1) { f.x = f.toX; f.z = f.toZ; f.turn = f.toTurn; f.step = -1; f.lift = 0; }
  }
  feet.walks = walking;
  const { next } = feet;
  const moving = strain(next.x, next.z, next.turn);
  if (walking) { feet.rest = 0; return; }
  feet.rest = moving > 0.015 ? 0 : feet.rest + dt;
  const [l, r] = feet.both;
  // the second foot may leave the floor when the first one is about to land
  if ((l.step >= 0 && l.step < 0.8) || (r.step >= 0 && r.step < 0.8)) return;
  // the foot on the side of the movement goes first, the other one follows
  const aside = clamp((-Math.cos(feet.yaw) * next.x + Math.sin(feet.yaw) * next.z) * 0.2, -0.03, 0.03);
  const left = l.step >= 0 ? 0 : l.off + aside;
  const right = r.step >= 0 ? 0 : r.off - aside;
  // whoever has come to rest corrects small faults too
  const accepted = FAR_OFF * patience * lerp(1, 0.4, smooth(0.4, 1.1, feet.rest));
  if (Math.max(left, right) > accepted) startStep(left > right ? l : r, next.turn);
}

function startStep(f, turned) {
  f.step = 0;
  f.fromX = f.x;
  f.fromZ = f.z;
  f.fromTurn = f.turn;
  f.toX = f.goalX;
  f.toZ = f.goalZ;
  f.toTurn = turned;
  f.height = STEP_HEIGHT * clamp(0.25 + f.off * 3, 0, 1);
}

/**
 * Moves one foot on. `at` = place of the foot in the clip: ankle x, z and the points heel and ball on the floor
 * (relative to the ankle, before the extra turn), at.share = 0 when the heel carries, 1 when the ball does, at.soft =
 * metres by which it may be held back while it comes down, at.fastest = metres per second that it goes at most in the air;
 * `hold` = how firmly it stands, `swing` = how much of its way through the air is behind it (0..1, or -1 while it
 * carries), `yaw` = where the body looks.
 */
export function moveFoot(feet, side, at, hold, swing, yaw, dt) {
  const f = feet.both[side];
  f.atX = at.x - feet.x;
  f.atZ = at.z - feet.z;
  if (f.fresh) {
    f.yaw = yaw;
    f.fresh = false;
    keep(f, at);
    return;
  }
  const down = lands(feet, side, swing);
  if (swing < 0) f.way = -1;
  else {
    if (f.way < 0) {
      f.since = swing;
      f.fromFloor = f.floor;
      if (f.step < 0) { f.fromX = f.x; f.fromZ = f.z; }
    }
    f.way = clamp((swing - f.since) / (1.001 - f.since), 0, 1);
  }
  const spin = turn(f.yaw, yaw);
  f.yaw = yaw;
  if (f.step >= 0) {
    const k = ease(12, dt);
    f.toX += (f.goalX - f.toX) * k;
    f.toZ += (f.goalZ - f.toZ) * k;
    f.toTurn += (feet.next.turn - f.toTurn) * k;
    const t = smooth(0.05, 0.95, f.step);
    f.x = lerp(f.fromX, f.toX, t);
    f.z = lerp(f.fromZ, f.toZ, t);
    f.turn = lerp(f.fromTurn, f.toTurn, t);
    f.lift = Math.sin(Math.PI * f.step) * f.height;
    follow(f, at, dt);
    keep(f, at);
    return;
  }
  f.lift *= Math.exp(-dt * 18);
  const fade = Math.exp(-dt * 11 * (1 - hold));
  f.turn = clamp((f.turn - spin * hold) * fade, -1.3, 1.3);
  // the point of the sole that carries must not move
  const c = Math.cos(f.turn), s = Math.sin(f.turn);
  const heelX = at.x + at.heelX * c + at.heelZ * s, heelZ = at.z - at.heelX * s + at.heelZ * c;
  const ballX = at.x + at.ballX * c + at.ballZ * s, ballZ = at.z - at.ballX * s + at.ballZ * c;
  const flies = down || f.way >= 0;
  const go = down ? 1 : smooth(0, 0.9, f.way);
  const x = flies ? lerp(f.fromX, 0, go) : f.x * fade;
  const z = flies ? lerp(f.fromZ, f.aim, go) : f.z * fade;
  const backX = lerp(f.heelX - heelX, f.ballX - ballX, at.share) - x;
  const backZ = lerp(f.heelZ - heelZ, f.ballZ - ballZ, at.share) - z;
  // a foot that comes down is not held far behind where its way ends: between two pictures it may have come a long way
  const late = (down || (feet.walks && f.way > 0.5)) && backX * feet.next.x + backZ * feet.next.z < 0;
  const kept = late ? (hold * at.soft) / Math.max(at.soft, norm(backX, backZ)) : hold;
  f.x = x + backX * kept;
  f.z = z + backZ * kept;
  if (flies) follow(f, at, dt);
  const far = norm(f.x, f.z);
  const over = Math.min(far - LONGEST, norm(f.atX + f.x, f.atZ + f.z) - REACH);
  if (over > 0) {
    f.x *= 1 - over / far;
    f.z *= 1 - over / far;
  }
  keep(f, at);
}

/** Where a foot belongs can be somewhere else at once, when somebody turns back. In the air it goes there as fast as a leg can. */
function follow(f, at, dt) {
  const { heelX, heelZ, ballX, ballZ } = f;
  keep(f, at);
  const x = lerp(f.heelX - heelX, f.ballX - ballX, at.share), z = lerp(f.heelZ - heelZ, f.ballZ - ballZ, at.share);
  const far = norm(x, z), over = far - at.fastest * dt;
  if (over <= 0) return;
  f.x -= (x * over) / far;
  f.z -= (z * over) / far;
}

/** Remembers where heel and ball are shown. */
function keep(f, at) {
  const c = Math.cos(f.turn), s = Math.sin(f.turn);
  f.heelX = at.x + at.heelX * c + at.heelZ * s + f.x;
  f.heelZ = at.z - at.heelX * s + at.heelZ * c + f.z;
  f.ballX = at.x + at.ballX * c + at.ballZ * s + f.x;
  f.ballZ = at.z - at.ballX * s + at.ballZ * c + f.z;
}

/**
 * Chooses where a foot comes down whose sole would have its middle at (x, z) then: on stairs in the middle of a step.
 * Returns the height of the floor there. y = height of the body, ground = ground.js.
 */
export function aimFoot(f, ground, x, y, z) {
  const depth = ground.tread(x, z);
  if (!depth) f.tread = null;
  // a step that was chosen is kept as long as another one is not much closer, and always when the foot is almost there
  else if (f.tread === null || (f.way < 0.5 && Math.abs(z - f.tread) > depth * 0.7)) f.tread = ground.middle(x, z);
  f.aim = depth ? f.tread - z : 0;
  return ground.height(x, y, z + f.aim);
}

/**
 * Finds the floor under a foot. y = height of the body (it was at feet.y before), `next` = height of the floor where the
 * foot comes down. Without a ground the floor is as high as the body.
 */
export function findFloor(feet, side, ground, y, next, dt) {
  const f = feet.both[side];
  if (!ground) {
    const keep = Math.exp(-dt * 12);
    f.floor = y + (f.floor - feet.y) * keep;
    f.tilt *= keep;
    return;
  }
  const longX = f.ballX - f.heelX, longZ = f.ballZ - f.heelZ;
  let slope = 0;
  if (f.way < 0) {
    const toeX = f.ballX + longX * TOES, toeZ = f.ballZ + longZ * TOES;
    const heel = ground.height(f.heelX, y, f.heelZ), toes = ground.height(toeX, y, toeZ);
    const flat = Math.abs(toes - heel) < LEDGE;
    if (flat) slope = toes - heel;
    const floor = flat ? heel + slope * 0.3 : ground.height((f.heelX + toeX) / 2, y, (f.heelZ + toeZ) / 2);
    f.floor += (floor - f.floor) * ease(24, dt);
    f.nextFloor = floor;
  } else {
    if (f.way === 0) f.nextFloor = next;
    f.nextFloor += (next - f.nextFloor) * ease(30, dt);
    // upwards a foot rises before it goes ahead, downwards it goes ahead first: so it clears the steps
    const up = f.nextFloor > f.fromFloor;
    f.floor = lerp(f.fromFloor, f.nextFloor, up ? Math.sin(Math.min(1, f.way / 0.7) * Math.PI / 2) : smooth(0.3, 1, f.way));
  }
  f.tilt += (Math.atan2(slope, norm(longX, longZ) * (1 + TOES)) - f.tilt) * ease(12, dt);
}
