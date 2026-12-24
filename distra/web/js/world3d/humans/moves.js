// Which clips belong to which behaviour, and what the runtime measures in them once after loading.
import { packClip, sample } from "./clips.js";
import { studySmile } from "./face.js";
import { MIDDLE } from "./feet.js";
import { studyGaits } from "./gait.js";
import { studyFingers } from "./hands.js";
import { clamp } from "./math.js";
import { makePose, rise, solve } from "./rig.js";
import { studySit } from "./seat.js";
import { bendWave } from "./wave.js";

/**
 * Actions by name: clip, clip for somebody who sits, seconds (the whole clip if missing), thing in the hand;
 * glad = with a smile; alone = not meant for others; sign = the head answers yes or no while the body goes on with what it
 * does.
 */
export const ACTS = {
  wave: { clip: "wave", glad: true },
  clap: { clip: "clap", seconds: 3.6, glad: true },
  cheer: { clip: "cheer", seconds: 5.2, glad: true },
  laugh: { clip: "laugh", seconds: 5 },
  shrug: { clip: "shrug" },
  nod: { sign: "yes" },
  shake: { sign: "no" },
  point: { clip: "point" },
  dance: { clip: "dance", seconds: 15, glad: true },
  drink: { clip: "drink", seconds: 8, thing: "cup", alone: true },
  greet: { clip: "greet", glad: true },
  think: { clip: "think", seated: "sit_think", seconds: 8, alone: true },
};
const IDLE = ["idle_1", "idle_2", "idle_3"];
const IDLE_EXTRA = ["idle_look_1", "idle_look_2", "idle_wait"];
const SEATED = ["sit_idle_1", "sit_idle_2"];
const GLANCES = ["sit_idle_3"];       // looks over both shoulders
const TALK = ["talk_1", "talk_2", "talk_3", "talk_4", "talk_excited"];

const DOWN_TIME = 1.8;    // seconds for sitting down and getting up
const UP_TIME = 1.35;
const STEP = 0.1;        // seconds between two looks at a clip when searching for gestures
const SHOULDERS = 0.04;  // metres in front of the hips when the hands lie on a table

/** The part of an action in which hands or head leave the pose in which its clip starts: `from`, `to`. */
function studyAct(rig, clip) {
  const points = [rig.bone.handL, rig.bone.handR, rig.bone.head].map(b => b * 3);
  const start = new Float32Array(9);
  let first = clip.duration, last = 0;
  watch(rig, clip, ({ wp }, time) => points.forEach((p, i) => {
    if (!time) start.set(wp.subarray(p, p + 3), i * 3);
    else if (Math.hypot(wp[p] - start[i * 3], wp[p + 1] - start[i * 3 + 1], wp[p + 2] - start[i * 3 + 2]) > 0.06) {
      first = Math.min(first, time);
      last = time;
    }
  }));
  clip.from = Math.max(0, Math.min(first, clip.duration - 0.5) - 0.25);
  clip.to = Math.min(clip.duration, Math.max(last + 0.3, clip.from + 0.5));
}

/** Single gestures of a talking clip: [{clip, time: start, long: seconds}]; between them the arms hang. */
function studySpeech(rig, clip, hanging) {
  const { handL, handR } = rig.bone;
  const list = [];
  let last = null;
  watch(rig, clip, (pose, time) => {
    if (Math.max(rise(pose, handL) - hanging[0], rise(pose, handR) - hanging[1]) < 0.06) return;
    const start = Math.max(0, time - 0.3);
    if (!last || start > last.time + last.long) list.push(last = { clip, time: start, long: 0 });
    last.long = Math.min(clip.duration, time + 0.35) - last.time;
  });
  return list.filter(g => g.long > 1);
}

/** Shows the poses of a clip one after the other to `look(pose, time)`. */
function watch(rig, clip, look) {
  const pose = makePose(rig);
  for (let time = 0; time <= clip.duration; time += STEP) {
    sample(clip, time, pose, 0, rig.body);
    solve(rig, pose, 0, rig.body);
    look(pose, time);
  }
}

/**
 * Everything about the movements of one sex: skeleton, packed clips, gaits, the two sitting clips.
 * animations = THREE.AnimationClips, facts = manifest.clips[id], info = manifest.sets[id].
 */
export function makeSet(rig, animations, facts, info, bones) {
  const clips = new Map();
  for (const a of animations) {
    const clip = packClip(a, rig, facts[a.name]);
    if (clip.groups.length) clips.set(a.name, clip);
  }
  if (clips.has("wave")) clips.set("wave", bendWave(rig, clips.get("wave")));
  const pick = (names) => names.filter(n => clips.has(n)).map(n => clips.get(n));
  pick(Object.values(ACTS).flatMap(a => [a.clip, a.seated])).forEach(clip => studyAct(rig, clip));
  const down = clips.get("sit_down_chair"), up = clips.get("stand_up_chair");
  const rest = makePose(rig);
  sample(clips.get("idle_1") || clips.values().next().value, 0, rest, 0, rig.body);
  solve(rig, rest);
  const hanging = [rise(rest, rig.bone.handL), rise(rest, rig.bone.handR)];
  const bind = makePose(rig);
  solve(rig, bind);
  return {
    rig, clips, info, gaits: studyGaits(rig, clips), soles: studySoles(rig, bind), curl: studyFingers(rig, bind), hanging,
    idle: pick(IDLE), extra: pick(IDLE_EXTRA), seated: pick(SEATED), glances: pick(GLANCES), gestures: pick(TALK).flatMap(c => studySpeech(rig, c, hanging)),
    down: down && studySit(rig, down, DOWN_TIME), up: up && studySit(rig, up, UP_TIME),
    spineFix: Float32Array.from(info.spineFix), masks: studyMasks(rig, bones), face: studyFace(rig, bind), smile: studySmile(rig),
    ...studySeated(rig, clips.get("sit_idle_1")),
  };
}

/**
 * How somebody sits in a clip: upright = angle in radians by which he has to bend forward until the arms reach a
 * table, front = the foot that lies in front of the other one if the ankles are crossed (0 left, 1 right), or null.
 */
function studySeated(rig, clip) {
  if (!clip) return { upright: 0, front: null };
  const pose = makePose(rig);
  sample(clip, 0, pose, 0, rig.body);
  solve(rig, pose, 0, rig.body);
  const { wp } = pose;
  const { armL, armR, spine, footL, footR } = rig.bone;
  const back = (wp[armL * 3 + 2] + wp[armR * 3 + 2]) / 2 - wp[spine * 3 + 2];
  return {
    upright: clamp((SHOULDERS - back) / (wp[armL * 3 + 1] - wp[spine * 3 + 1]), 0, 0.35),
    front: wp[footL * 3] < wp[footR * 3] + 0.05 ? +(wp[footR * 3 + 2] > wp[footL * 3 + 2]) : null,
  };
}

/** Where a face looks, in the frame of the head bone: x up, y ahead. The bone itself is tilted a little. */
function studyFace(rig, { wq }) {
  const { head, eyeL } = rig.bone;
  if (eyeL < 0) return [0, 1];
  const ahead = turned(wq.subarray(eyeL * 4, eyeL * 4 + 4), [1, 0, 0]);
  const [x, y] = turned(inverse(wq, head), ahead);
  return [x, y];
}

/**
 * Points of the soles, [left, right] of [heel xyz, ball xyz, middle xz]: heel and ball in the frame of the foot bone,
 * the middle of a sole that lies flat from its heel, in the frame of the model.
 */
function studySoles(rig, { wp, wq }) {
  const { footL, footR, toeL, toeR } = rig.bone;
  return [[footL, toeL], [footR, toeR]].map(([foot, toe]) => {
    const f = foot * 3, t = toe * 3;
    const dx = wp[t] - wp[f], dz = wp[t + 2] - wp[f + 2];
    const n = Math.hypot(dx, dz);
    const heel = [(-dx / n) * 0.045, -wp[f + 1], (-dz / n) * 0.045];
    const ball = [dx, -wp[f + 1], dz];
    const back = inverse(wq, foot);
    return Float32Array.from([...turned(back, heel), ...turned(back, ball), (ball[0] - heel[0]) * MIDDLE, (ball[2] - heel[2]) * MIDDLE]);
  });
}

const inverse = (wq, bone) => [-wq[bone * 4], -wq[bone * 4 + 1], -wq[bone * 4 + 2], wq[bone * 4 + 3]];

function turned([x, y, z, w], [a, b, c]) {
  const tx = 2 * (y * c - z * b), ty = 2 * (z * a - x * c), tz = 2 * (x * b - y * a);
  return [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx];
}

/** Which layer moves which bone: 0 none, 1 spine, 2 head, 3 left arm, 4 right arm. */
function studyMasks(rig, bones) {
  const kind = new Uint8Array(rig.body);
  const mark = (names, value) => names.forEach((n) => { if (rig.at.get(n) < rig.body) kind[rig.at.get(n)] = value; });
  mark(bones.upper, 1);
  mark(bones.head, 2);
  mark(bones.armL, 3);
  mark(bones.armR, 4);
  return kind;
}
