// The clips of the 3D world: which Rocketbox animation becomes which clip.
//   source  animation without the prefix of the set ("m_", "f_")
//   cut     [from, to] in seconds; the ends then ease into the pose in which the animation starts
//   ease    how long that takes, in seconds (0: not at all)
//   loop    repeats without a jump
//   walk    steady travel: the clip walks on the spot, the manifest has the speed
//   path    the way over the ground goes into the manifest
//   layer   "face": the clip moves nothing but the face
//   face    keeps the expression of the actor (true) or takes that of another animation (its name)
//   arms    arm movement from gestures.mjs, laid over the recording
//   table   the table that belongs to the clip, for the manifest
import { DESK, heart, pointing, reading, typing } from "./gestures.mjs";

const walk = (source) => ({ source, walk: true, loop: true });
const path = (source, more) => ({ source, path: true, ...more });
const loop = (source, more) => ({ source, loop: true, ...more });
const act = (source, more) => ({ source, ...more });

const both = {
  idle_1: loop("idle_neutral_01"),
  idle_2: loop("idle_neutral_02"),
  idle_3: loop("idle_breathe_02"),
  idle_look_1: act("idle_look_around_01"),
  idle_look_2: act("idle_look_around_02"),
  walk_slow: walk("walk_slow_01"),
  walk_neutral: walk("walk_neutral"),
  walk_fast: walk("walk_fast_02"),
  run_slow: walk("run_slow_01"),
  run_neutral: walk("run_neutral"),
  run_fast: walk("run_fast_01"),
  turn_left_90: path("turn_left_90"),
  turn_right_90: path("turn_right_90"),
  turn_left_180: path("turn_left_180"),
  turn_right_180: path("turn_right_180"),
  stand_up_chair: path("sit_stand_up_chair_01"),
  sit_idle_1: loop("sit_chair_breathe_01"),
  sit_idle_2: loop("sit_chair_idle_neutral_01", { cut: [0, 14] }),
  sit_idle_3: loop("sit_chair_idle_look_around"),
  sit_think: act("sit_chair_gestic_thoughtful"),
  phone: loop("cell_phone_textmessage", { cut: [3, 15] }),
  read: loop("idle_breathe_02", { arms: reading }),
  talk_1: loop("gestic_talk_neutral_01", { cut: [0, 14] }),
  talk_2: loop("gestic_talk_neutral_02", { cut: [0, 14] }),
  talk_3: loop("gestic_talk_relaxed_01", { cut: [0, 16] }),
  talk_4: loop("gestic_talk_relaxed_02", { cut: [0, 14] }),
  talk_excited: loop("gestic_talk_excited_01", { cut: [0, 12] }),
  listen: loop("gestic_listen_neutral_01", { cut: [0, 14] }),
  shrug: act("gestic_shrug_02", { face: true }),
  think: act("gestic_thoughtful_01", { face: true }),
  laugh: act("gestic_laugh_loud", { cut: [0, 7], face: true }),
  greet: act("idle_neutral_01", { cut: [0, 2.8], arms: heart, face: "wave_01" }),
  point: act("idle_neutral_01", { cut: [0, 2.8], arms: pointing }),
};

// skeleton  avatar whose bones all looks of the set share
// bends     poses [animation, seconds] in which the simplified meshes must keep their shape
// smile     [animation, seconds, share]: so much of this expression goes into the resting faces, which look stern without it
export const SETS = {
  m: {
    skeleton: "Professions/Business_Male_02",
    smile: ["wave_01", 1.6, 0.4],
    bends: [["sit_chair_breathe_01", 0], ["walk_fast_01", 0.25], ["cheer_04", 2]],
    clips: {
      ...both,
      idle_wait: act("idle_waiting_01", { cut: [7, 25] }),
      sit_down_chair: path("sit_down_chair_01"),
      type: loop("sit_table_breathe_01", { arms: typing, table: DESK }),
      drink: act("drink_drinking", { cut: [0, 10] }),
      wave: act("wave_01", { face: true }),
      clap: act("claphands_01", { face: true }),
      cheer: act("cheer_04", { face: true }),
      dance: loop("dancing_cool", { cut: [2, 18], face: true }),
      face_talk: loop("gestic_talk_neutral_01", { cut: [2, 10], layer: "face" }),
      face_blink: act("idle_neutral_01", { cut: [3.6, 4], ease: 0, layer: "face" }),
    },
  },
  f: {
    skeleton: "Professions/Business_Female_01",
    smile: ["wave_01", 1.8, 0.4],
    bends: [["sit_chair_breathe_01", 0], ["walk_fast_01", 0.25], ["wave_02", 2]],
    clips: {
      ...both,
      idle_wait: act("idle_neutral_09"),
      sit_down_chair: path("sit_down_chair_01", { cut: [0.8, 4.9] }),
      // she leans back in the recording
      type: loop("sit_table_breathe_01", { arms: length => typing(length, 14), table: DESK }),
      drink: act("drink_drinking"),
      wave: act("wave_01", { cut: [0, 3.4], face: true }),
      clap: act("claphands_01", { cut: [0, 5.6], ease: 0.9, face: true }),
      cheer: act("cheer_05", { face: true }),
      dance: loop("dancing_cool", { cut: [2, 18], face: true }),
      face_talk: loop("gestic_talk_neutral_01", { cut: [2, 10], layer: "face" }),
      face_blink: act("idle_neutral_01", { cut: [2.3, 2.7], ease: 0, layer: "face" }),
    },
  },
};
