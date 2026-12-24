// Walking and running: which clips at which speed, and where in the step they are.
//
// The step is driven by the way that was really covered, not by time: one full step pair moves a person by
// the length of its stride, so the feet stay where they are put down, however uneven the speed is.
// Phase 0 is the moment when the body passes over the left foot, 0.5 the same for the right one.
import { clamp, lerp, smooth, wrap } from "./math.js";
import { makePose, solve } from "./rig.js";
import { sample } from "./clips.js";

const SAMPLES = 48;
const WALKS = ["walk_slow", "walk_neutral", "walk_fast"];
const RUNS = ["run_slow", "run_neutral", "run_fast"];

/** Reads from the movement of the feet when they carry the body, and when it passes over them. */
function studyGait(rig, clip) {
  const pose = makePose(rig);
  const { footL, footR, toeL, toeR } = rig.bone;
  const feet = [[footL, toeL], [footR, toeR]];
  solve(rig, pose);
  const flat = feet.map(([foot, toe]) => [pose.wp[foot * 3 + 1], pose.wp[toe * 3 + 1]]);
  const track = feet.map(() => []);
  for (let i = 0; i < SAMPLES; i += 1) {
    sample(clip, (clip.duration * i) / SAMPLES, pose, 0, footR + 2);
    solve(rig, pose, 0, footR + 2);
    feet.forEach(([foot, toe], side) => {
      const heelUp = pose.wp[foot * 3 + 1] - flat[side][0];
      const toeUp = pose.wp[toe * 3 + 1] - flat[side][1];
      track[side].push({ z: pose.wp[foot * 3 + 2], toe: pose.wp[toe * 3 + 2], up: Math.min(heelUp, toeUp) });
    });
  }
  const step = clip.duration / SAMPLES;
  const down = track.map((rows) => {
    const back = (i) => (rows[i].toe - rows[(i + 1) % SAMPLES].toe) / step / clip.speed;
    return rows.map((r, i) => {
      const pace = (back(i) + back((i + SAMPLES - 1) % SAMPLES)) / 2;
      return smooth(0.045, 0.02, r.up) * smooth(0.3, 0.75, pace) * smooth(1.9, 1.4, pace);
    });
  });
  const middle = track.map((rows, side) => {
    // the ankle passes the hips on its way back while the foot carries
    let best = 0;
    let load = -1;
    for (let i = 0; i < SAMPLES; i += 1) {
      const next = rows[(i + 1) % SAMPLES];
      if (rows[i].z < 0 || next.z >= 0 || down[side][i] <= load) continue;
      load = down[side][i];
      best = i + rows[i].z / (rows[i].z - next.z);
    }
    return best * step;
  });
  const gait = { clip, speed: clip.speed, stride: clip.speed * clip.duration, middle };
  // share of the step that a foot carries before and after the body is above it
  gait.carries = down.map((list, side) => {
    const under = side * (SAMPLES / 2);
    const holds = (i) => {
      const at = gaitTime(gait, wrap(i / SAMPLES, 1)) / step;
      const k = Math.floor(at);
      return lerp(list[k % SAMPLES], list[(k + 1) % SAMPLES], at - k) >= 0.5;
    };
    let before = 0, after = 0;
    while (before < SAMPLES / 2 && holds(under - before - 1)) before += 1;
    while (after < SAMPLES / 2 && holds(under + after + 1)) after += 1;
    return [before / SAMPLES, after / SAMPLES];
  });
  return gait;
}

/** Time in the clip for a phase: both halves of the step run evenly from foot to foot. */
export function gaitTime(gait, phase) {
  const { duration } = gait.clip;
  const [left, right] = gait.middle;
  const half = phase < 0.5 ? 0 : 1;
  const from = half ? right : left;
  const span = wrap((half ? left : right) - from, duration);
  return wrap(from + span * (phase * 2 - half), duration);
}

/** Share of the step that a foot carries before (k = 0) or after (1) the body has passed over it. */
export const carriesFor = ({ a, b, mix }, side, k) => lerp(a.carries[side][k], b.carries[side][k], mix);

/** {walks, runs} of the clips of a set, slow to fast. */
export function studyGaits(rig, clips) {
  const pick = (names) => names.filter(n => clips.has(n)).map(n => studyGait(rig, clips.get(n))).sort((a, b) => a.speed - b.speed);
  return { walks: pick(WALKS), runs: pick(RUNS) };
}

/** Changes between walking and running with a margin, so that nobody flickers between both. */
export const isRunning = (speed, running) => speed > (running ? 2.35 : 2.75);

/**
 * Clips for a speed (at scale 1): out = {a, b, mix, stride}. Below the slowest and above the fastest clip the
 * step gets shorter or quicker.
 */
export function chooseGait(list, speed, out) {
  let k = 0;
  while (k < list.length - 2 && speed > list[k + 1].speed) k += 1;
  const a = list[k], b = list[Math.min(k + 1, list.length - 1)];
  out.a = a;
  out.b = b;
  out.mix = a === b ? 0 : clamp((speed - a.speed) / (b.speed - a.speed), 0, 1);
  out.stride = lerp(a.stride, b.stride, out.mix);
  return out;
}

/** Size of the steps, 0..1: slow walkers take shorter steps, not only slower ones. */
export const stepSize = (speed, slowest) => clamp(Math.sqrt(Math.max(0, speed) / slowest), 0.3, 1);
