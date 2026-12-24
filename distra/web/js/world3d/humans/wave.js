// Waving with a bent elbow. The clips do it with a stretched arm, and from the side that looks like a salute nobody
// wants to see. Back and head keep the movements of the clip, the right arm gets new ones.
import { axisQuat, mulQuat, setQuat, smooth } from "./math.js";
import { sample } from "./clips.js";
import { moveHand } from "./hands.js";
import { makePose, orient, solve } from "./rig.js";

const KEYS = 30;                                // per second
const UP = [0.15, 0.65], DOWN = [2, 2.55];      // seconds: the arm is raised, and lowered again
const PLACE = [-0.42, 0.22, 0.22];              // of the wrist, seen from the shoulder: right -x, up, ahead; 1 = the whole arm
const SWING = 0.46;                             // seconds for once there and back
const FOREARM = 0.36, HAND = 0.2, LATE = 0.07;  // radians to either side; the hand comes that many seconds later

const t = new Float32Array(8);

/** Turns a bone about the axis that points ahead. */
function swing(rig, pose, bone, angle) {
  axisQuat(t, 4, 0, 0, 1, angle);
  mulQuat(t, 4, t, 4, pose.wq, bone * 4);
  orient(rig, pose, bone, t, 4);
}

/** The clip `wave` with another right arm. */
export function bendWave(rig, clip) {
  const arm = rig.bone.armR, forearm = arm + 1, hand = arm + 2;
  const pose = makePose(rig);
  sample(clip, 0, pose, 0, rig.body);
  const hanging = pose.q.slice(arm * 4, hand * 4 + 4);
  const long = Math.hypot(...rig.p.subarray(forearm * 3, hand * 3)) + Math.hypot(...rig.p.subarray(hand * 3, hand * 3 + 3));
  const times = Float32Array.from({ length: Math.ceil(clip.duration * KEYS) + 1 }, (_, i) => i / KEYS);
  const turns = [arm, forearm, hand].map(bone => ({ bone, values: new Float32Array(times.length * 4) }));
  times.forEach((time, k) => {
    sample(clip, time, pose, 0, rig.body);
    pose.q.set(hanging, arm * 4);
    solve(rig, pose);
    setQuat(t, 0, 0.5, 0.5, 0.5, 0.5);          // fingers up, the palm ahead
    const [x, y, z] = PLACE.map((v, i) => pose.wp[arm * 3 + i] + v * long);
    moveHand(rig, pose, arm, t, x, y, z, smooth(...UP, time) * smooth(DOWN[1], DOWN[0], time));
    const size = smooth(UP[1] - 0.2, UP[1], time) * smooth(DOWN[0] + 0.2, DOWN[0], time);
    const there = (late) => Math.sin((time - UP[1] - late) / SWING * 2 * Math.PI) * size;
    swing(rig, pose, forearm, there(0) * FOREARM);
    swing(rig, pose, hand, there(LATE) * HAND);
    for (const { bone, values } of turns) values.set(pose.q.subarray(bone * 4, bone * 4 + 4), k * 4);
  });
  const others = clip.groups.map(g => ({ ...g, turns: g.turns.filter(({ bone }) => bone < arm || bone > hand) }));
  return { ...clip, groups: [...others, { times, turns, moves: [] }] };
}
