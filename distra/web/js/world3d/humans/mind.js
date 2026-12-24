// The small things that make a face alive: blinking, eyes that wander, a mouth that pauses between words.
import { clamp, ease, relax, smooth, TAU } from "./math.js";
import { inReach } from "./hands.js";

const BLINK = 0.26;      // seconds from open to open

export function makeMind(me) {
  return { blinkIn: me.rand() * 3, blink: 1, lookIn: 0, word: 0, pauseIn: 1, beatIn: 0, beat: new Float32Array(4), viewIn: 0, line: 0 };
}

/** Moves lids, eyes and mouth of a person on; only needed for people whose face can be seen. */
export function liven(me, dt) {
  const { mind, rand } = me;
  mind.blinkIn -= dt;
  mind.blink = Math.min(1, mind.blink + dt / BLINK);
  if (mind.blinkIn <= 0) {
    mind.blink = 0;
    mind.blinkIn = rand() < 0.14 ? 0.35 : 1.6 + rand() * 4.2;
  }
  me.lid = smooth(0, 0.3, mind.blink) * smooth(1, 0.45, mind.blink);

  mind.lookIn -= dt;
  if (mind.lookIn <= 0) {
    // eyes rest on something for a moment and jump on; with somebody in front of them they stay closer
    const wide = me.looking ? 0.09 : 0.32;
    const far = rand() < 0.55 ? 0.25 : 1;
    me.eyes.x = (rand() * 2 - 1) * wide * far;
    me.eyes.y = (rand() * 1.4 - 0.9) * wide * 0.5 * far;
    mind.lookIn = 0.4 + rand() * rand() * 3.6;
    if (Math.abs(me.eyes.x) > 0.2 && rand() < 0.4) mind.blinkIn = 0;
  }

  watchWork(me, dt);

  mind.pauseIn -= dt;
  if (mind.pauseIn <= 0) {
    mind.word = mind.word > 0 && rand() < 0.75 ? 0 : 0.75 + rand() * 0.35;
    mind.pauseIn = mind.word ? 0.7 + rand() * 1.7 : 0.18 + rand() * 0.5;
  }
  const loud = me.talk > 0 ? Math.max(mind.word, 0.05) * clamp(me.talk * 5, 0, 1) : 0;
  me.voice += (loud - me.voice) * ease(loud > me.voice ? 16 : 11, dt);
  // beat = a small nod of the head, its speed, a small turn, its speed: along with what one says, and now and then
  // while somebody else talks
  const { beat } = mind;
  mind.beatIn -= dt;
  if (mind.beatIn <= 0) {
    const hears = loud === 0 && me.friend?.talk > 0;
    if (loud > 0.3) {
      mind.beatIn = 0.35 + rand() * 0.9;
      beat[1] -= 0.4 + rand() * 1.5;
      beat[3] += (rand() - 0.5) * 2;
    } else if (hears) {
      mind.beatIn = rand() < 0.4 ? 0.4 : 1.5 + rand() * 3;
      beat[1] -= 2 + rand() * 1.5;
    }
  }
  relax(beat, 0, 9, dt);
  relax(beat, 2, 5, dt);
  me.faceTime += dt;
  // friendly with whom one meets, and glad to greet
  const glad = me.act?.glad ? 1 : me.friend ? 0.5 : 0.12;
  me.smile += (glad - me.smile) * ease(2.5, dt);
}

/** Yes, no and the rhythm of speech: how far the head swings out of its direction. out = {yaw, pitch}. */
export function answer({ sign: { no, time }, mind: { beat } }, out) {
  // a few times, less and less
  const yes = no || time > 1.58 ? 0 : -0.19 * Math.exp(-time) * (1 - Math.cos(time * TAU * 1.9));
  out.pitch = beat[0] + yes;
  out.yaw = beat[2] + (no ? 0.34 * smooth(0, 0.25, time) * smooth(1.9, 0.9, time) * Math.sin(time * TAU * 1.5) : 0);
}

/**
 * Somebody who works looks at the screen, at the keys, along the lines of a page, and now and then into the room. Whoever
 * speaks or does something that is meant for others looks up.
 * view: u to the left; at a table v from its edge, h above it; on a sheet in the hands v up from its middle.
 */
function watchWork(me, dt) {
  const { mind, view, rand } = me;
  const held = me.work === "read" && me.sheet.share > 0.5;
  const up = me.spoken > 0 || (me.act && !me.act.alone);
  const busy = !up && (held || (me.stage === "seated" && inReach(me.plan))) ? me.work : null;
  if (busy !== "type" && busy !== "read") { view.on = false; mind.viewIn = 0; return; }
  mind.viewIn -= dt;
  if (busy === "read") {
    // along a line, back, down to the next one
    mind.line = (mind.line + dt / 3.4) % 9;
    const across = mind.line % 1;
    const line = Math.floor(mind.line);
    view.u = 0.1 - 0.2 * (across < 0.88 ? across : smooth(1, 0.88, across) * 0.88);
    const screen = held ? null : me.plan.desk.screen;
    view.v = held ? 0.1 - line * 0.022 : screen ? screen.v : 0.26 - line * 0.016;
    view.h = screen ? screen.h + 0.08 - line * 0.02 : 0;
    if (mind.viewIn <= 0) { view.on = !view.on || rand() < 0.8; mind.viewIn = view.on ? 6 + rand() * 9 : 1 + rand() * 1.6; }
    return;
  }
  if (mind.viewIn > 0) return;
  const { keys, screen } = me.plan.desk;
  const what = rand();
  const high = screen !== null && what < 0.72;
  view.on = what < (keys ? 0.93 : 0.3);        // an empty table is not worth many looks
  view.u = (rand() - 0.5) * 0.3 + (keys?.u ?? 0);
  view.v = high ? screen.v : keys?.v ?? 0.2;
  view.h = high ? screen.h + (rand() - 0.5) * 0.16 : 0;
  mind.viewIn = high || !(view.on || keys) ? 1.6 + rand() * 4 : 0.5 + rand() * 0.9;
}
