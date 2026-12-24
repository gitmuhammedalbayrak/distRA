// How the bus drives through the city: its lane, the bay of the bus stop, braking, waiting for people, the door.
// Pure logic; bus.js draws the bus and journey3d.js plays the scenes.

/** Size of the bus in metres, as built in tools/assets/journey/bus.py. Its middle lies `door` metres behind the front door. */
export const BUS = { front: 4, rear: 4, half: 1.2, door: 2.935, axles: [1.92, -2.22], wheel: 0.41 };
/** The street lies this far in front of the shelter; the city is planned so everywhere (nature/site.js: lane). */
const TO_LANE = 3.8;
const BAY = 0.6;                       // so much nearer to the kerb the bus stands
const BRAKE = 3.4;                     // m/s², softly
const HARD = 9;                        // when somebody steps in front of it
const SOFT = 0.9;                      // m/s: from here on it rolls out
const PULL = 1.5;                      // m/s² when it drives off
const MARGIN = 0.45;                   // room to both sides of the bus that has to be free of people
const DISTANCE = 1.6;                  // to somebody who stands in the way
export const FLOOR = 0.86;             // height of the floor in the bus
/**
 * What the feet climb behind the door: where each step begins, in metres inwards from where I stand before it, and its height
 * above the street. On the first and the last piece, the street and the floor of the bus, they come down anywhere.
 */
const STEPS = [[-0.3, 0], [-0.03, 0], [0.36, 0.4], [0.7, 0.63], [1.17, FLOOR], [1.6, FLOOR]];
/** The body starts to rise where I wait and is up here already. If it only rose with the steps, the knees would go to the ground. */
const UP = 0.6;

const smooth = (t) => { const k = Math.min(1, Math.max(0, t)); return k * k * (3 - 2 * k); };

/** The way of the bus along +x: where it stands (x) and how its middle runs (zAt). stop: {x, z} of the shelter. */
export function laneOf(stop) {
  const lane = stop.z - TO_LANE;
  const x = stop.x - BUS.door;
  return {
    x,
    zAt: (at) => lane + BAY * smooth((at - x + 15) / 12) * smooth((x + 17 - at) / 13),
    /** Where somebody waits, stands in front of the open door, and is inside. */
    wait: { x: stop.x, z: lane + 2.45 },
    step: { x: stop.x, z: lane + BAY + BUS.half + 0.35 },
    inside: { x: stop.x, z: lane + BAY },
    /** Where the camera stands that watches the bus come and me get on. */
    eye: { x: stop.x + 4.9, z: stop.z - 1.15 },
  };
}

/** Is somebody at p out of the way of the bus, and not right in front of the camera? */
export const isAside = (p, { wait, eye }) => p.z > wait.z && Math.hypot(p.x - eye.x, p.z - eye.z) > 2.6;

/** Does a bus whose middle is at x need the place p, because it stands there or will come along? */
export const inLane = (p, x, { zAt }) => p.x > x - BUS.rear - 1 && Math.abs(p.z - zAt(p.x)) < BUS.half + 0.6;

/** Speed after dt seconds with `gap` metres of free road ahead. */
export function pace(v, gap, dt, top = 10) {
  const allowed = Math.sqrt(2 * BRAKE * Math.max(0, gap) + SOFT * SOFT) - SOFT;
  return Math.max(0, v - HARD * dt, Math.min(v + PULL * dt, allowed, top));
}

/** Free metres in front of the bus, whose middle is at x; Infinity if nobody is on its way. people: [{x, z}]. */
export function freeAhead(people, x, zAt) {
  let free = Infinity;
  for (const p of people) {
    const ahead = p.x - (x + BUS.front);
    if (ahead > -0.5 && Math.abs(p.z - zAt(p.x - BUS.front)) < BUS.half + MARGIN) free = Math.min(free, Math.max(0, ahead - DISTANCE));
  }
  return free;
}

/** The leaf moves outwards first and then back along the side. open: 0..1. Returns its shift in metres. */
export const leafAt = (open) => ({ x: -0.79 * smooth((open - 0.18) / 0.82), z: 0.115 * smooth(open / 0.3) });

/**
 * The way up into the bus at (x, z), undefined beside it. Heights above the street: way = of the body, top = of the step under a
 * foot. depth, middle: size of that step and z of its middle; depth is 0 on even ground.
 */
export function stepsAt({ step }, x, z) {
  const inwards = step.z - z;
  const k = STEPS.findLastIndex(([from]) => inwards >= from);
  if (k < 0 || inwards > 2 || Math.abs(x - step.x) > 0.45) return undefined;
  const [from, top] = STEPS[k];
  const depth = k > 0 && k < STEPS.length - 1 ? STEPS[k + 1][0] - from : 0;
  const start = STEPS[0][0];
  return { way: FLOOR * Math.min(1, (inwards - start) / (UP - start)), top, depth, middle: depth ? step.z - from - depth / 2 : z };
}

/** Boxes that nobody walks through when the middle of the bus is at x. open: the doorway is free. */
export function solidsOf({ zAt }, x, open = false, floor = 0) {
  const z = zAt(x);
  const box = (from, to, depth = BUS.half) => ({ minX: x + from, maxX: x + to, minZ: z - BUS.half, maxZ: z + depth, yMin: floor, yMax: floor + 3.1 });
  if (!open) return [box(-BUS.rear, BUS.front)];
  return [box(-BUS.rear, BUS.door - 0.36), box(BUS.door - 0.36, BUS.door + 0.36, -0.4), box(BUS.door + 0.36, BUS.front)];
}
