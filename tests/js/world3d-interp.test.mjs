import assert from "node:assert/strict";
import test from "node:test";
import { createTrack } from "../../distra/web/js/world3d/interp.js";

/** Small deterministic random generator. */
function random(seed) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

/**
 * A person moves along path(t) (their clock starts at 50 000); positions leave every 100 ms while moving, once
 * when they stop and every 2 s while still; they travel latency() ms and may be lost. Returns what the viewer
 * sees at 60 fps.
 */
function play(path, { until, latency = () => 20, lost = () => false, track = createTrack(), seat = () => null }) {
  const mail = [];
  let sent = null;
  let sentAt = -Infinity;
  for (let t = 0; t <= until; t += 100) {
    const p = path(t);
    const before = path(t - 100);
    const mode = seat(t) ? "sit" : Math.hypot(p.x - before.x, p.z - before.z) > 0.01 ? "walk" : "stand";
    if (sent && mode === sent.mode && mode !== "walk" && t - sentAt < 2000) continue;
    sent = { ...p, mode };
    sentAt = t;
    if (!lost(t)) mail.push({ at: t + latency(t), p: { y: 0, yaw: 0, ...p, ct: 50000 + t, state: { mode, seat: seat(t) } } });
  }
  mail.sort((a, b) => a.at - b.at);
  const seen = [];
  for (let now = 0; now <= until + 1500; now += 1000 / 60) {
    while (mail.length && mail[0].at <= now) { const m = mail.shift(); track.push(m.p, m.at); }
    const s = track.sample(now);
    if (s) seen.push({ now, ...s });
  }
  return seen;
}
const walk = (t) => ({ x: (Math.min(Math.max(t - 1000, 0), 4000) / 1000) * 1.4, z: 0 });
const biggestStep = (seen) => Math.max(...seen.slice(1).map((s, i) => Math.hypot(s.x - seen[i].x, s.z - seen[i].z)));
const near = (a, b, tolerance = 1e-3) => assert.ok(Math.abs(a - b) < tolerance, `${a} is not ${b}`);

test("walking looks even and ends exactly where the person stopped", () => {
  const seen = play(walk, { until: 6000 });
  near(seen.at(-1).x, 5.6);
  assert.ok(biggestStep(seen) < 0.033, `step ${biggestStep(seen)}`);
  assert.ok(seen.every(s => s.x < 5.605), "stops where the person stopped, not beyond");
  const middle = seen.filter(s => s.now > 2500 && s.now < 4500);
  assert.ok(middle.every(s => Math.abs(s.speed - 1.4) < 0.06), "speed is steady");
  assert.ok(middle.every(s => Math.abs(walk(s.now - 20 - s.delay).x - s.x) < 0.02), "position matches the past");
  assert.ok(middle[0].delay < 140, `delay ${middle[0].delay}`);
});

test("nobody creeps while the sender only sends signs of life", () => {
  const seen = play(walk, { until: 6000 });
  assert.ok(seen.filter(s => s.now < 1000).every(s => s.x === 0 && s.speed === 0));
});

test("jitter, loss and overtaking are hidden", () => {
  const rnd = random(7);
  const late = new Map();
  const latency = (t) => { if (!late.has(t)) late.set(t, 60 + rnd() * 130); return late.get(t); };
  const seen = play(walk, { until: 6000, latency, lost: t => t % 700 === 0 && t > 0 && t < 5000 });
  near(seen.at(-1).x, 5.6);
  assert.ok(biggestStep(seen) < 0.055, `step ${biggestStep(seen)}`);
  let back = 0;
  for (let i = 1; i < seen.length; i += 1) back = Math.max(back, seen[i - 1].x - seen[i].x);
  assert.ok(back < 0.02, `moved backwards by ${back}`);
});

test("the last position wins even if the network stalls for a second", () => {
  const seen = play(walk, { until: 6000, latency: t => (t > 3000 && t < 4000 ? 4000 - t + 40 : 40) });
  near(seen.at(-1).x, 5.6);
  assert.ok(seen.every(s => s.x < 5.61 && s.x > -0.01), "never beyond the path");
  assert.ok(biggestStep(seen) < 0.1, `step ${biggestStep(seen)}`);
});

test("a few seconds after a long stall the picture is as close behind as before", () => {
  const stall = (t) => (t > 3000 && t < 6000 ? 6040 - t : 40);
  const seen = play(t => ({ x: t * 0.0014, z: 0 }), { until: 12000, latency: stall });
  const { delay } = seen.find(s => s.now > 9500);
  assert.ok(delay < 350, `${delay} ms behind`);
});

test("a stop that got lost does not leave the person running on the spot or beyond a wall", () => {
  const seen = play(walk, { until: 9000, lost: t => t >= 5000 && t < 7000 });
  assert.ok(seen.every(s => s.x < 5.6 + 0.16), `${Math.max(...seen.map(s => s.x))}`);
  assert.equal(seen.find(s => s.now > 5600).speed, 0);
  near(seen.at(-1).x, 5.6);
});

test("somebody who walks when I arrive is shown without a long delay", () => {
  // The greeting of the server holds a position that is 1.6 s old; its real age is known.
  const track = createTrack();
  track.push({ ...walk(1000), y: 0, yaw: 0, ct: 1000, state: { mode: "walk" } }, 1020);
  for (let t = 2600, now = 2600; now < 4000; now += 16) {
    while (t + 20 <= now) { track.push({ ...walk(t), y: 0, yaw: 0, ct: t, state: { mode: "walk" } }, t + 20); t += 100; }
    const s = track.sample(now);
    if (now > 3400) near(s.x, walk(now - 20 - s.delay).x, 0.05);
  }
});

test("nobody walks back when the page of a walking person hangs or draws only three pictures a second", () => {
  for (const every of [300, 700]) {
    const track = createTrack();
    let x = 0;
    let back = 0;
    for (let now = 0, next = 0; now < 8000; now += 1000 / 60) {
      for (; next + 40 <= now; next += every) {
        const mode = walk(next).x > walk(next - every).x ? "walk" : "stand";
        track.push({ ...walk(next), y: 0, yaw: 0, ct: next, state: { mode } }, next + 40);
      }
      const s = track.sample(now);
      if (!s) continue;
      back += Math.max(0, x - s.x);
      x = s.x;
    }
    assert.ok(back < 0.3, `one position in ${every} ms: walked back ${back.toFixed(2)} m in all`);
    near(x, 5.6);
  }
});

test("somebody whose page draws only four pictures a second still walks evenly on mine", () => {
  const rnd = random(3);
  const track = createTrack();
  const mail = [];
  for (let t = 0; t < 8000; t += 160 + rnd() * 180) mail.push({ at: t + 40, p: { ...walk(t), y: 0, yaw: 0, ct: t, state: { mode: "walk" } } });
  const speeds = [];
  let x = 0;
  for (let now = 0; now < 4800; now += 1000 / 60) {
    while (mail[0].at <= now) { const m = mail.shift(); track.push(m.p, m.at); }
    const s = track.sample(now);
    if (now > 2500) speeds.push((s.x - x) * 60);
    x = s?.x ?? 0;
  }
  assert.ok(Math.min(...speeds) > 1.1 && Math.max(...speeds) < 1.8, `between ${Math.min(...speeds)} and ${Math.max(...speeds)} m/s`);
});

test("teleporting jumps instead of flying", () => {
  const seen = play(t => (t < 2000 ? { x: 0, z: 0 } : { x: 30, z: -12 }), { until: 4000 });
  assert.ok(seen.every(s => Math.hypot(s.x, s.z) < 1e-9 || Math.hypot(s.x - 30, s.z + 12) < 1e-9));
  assert.ok(seen.every(s => s.speed === 0));
});

test("turning takes the short way round", () => {
  const track = createTrack();
  for (let i = 0; i <= 10; i += 1) track.push({ x: 0, y: 0, z: 0, yaw: i < 5 ? 3.1 : -3.1, ct: i * 100 }, i * 100 + 10);
  let far = 0;
  for (let now = 300; now < 1200; now += 16) far = Math.max(far, Math.abs(Math.PI - Math.abs(track.sample(now).yaw)));
  assert.ok(far < 0.06, `${far}`);
});

test("a reloaded page starts a new clock without freezing the person", () => {
  const track = createTrack();
  play(walk, { until: 3000, track });
  for (let t = 0; t <= 600; t += 100) track.push({ x: 9, y: 0, z: 9, yaw: 0, ct: t }, 20000 + t);
  assert.equal(track.sample(20900).x, 9);
});

test("state comes with the position it was sent with", () => {
  const seen = play(walk, { until: 6000, seat: t => (t >= 5000 ? "masa:0" : null) });
  const sits = seen.find(s => s.state.mode === "sit");
  assert.ok(sits.now > 5000 && sits.now < 5200, `${sits.now}`);
  near(sits.x, 5.6, 0.02);
  assert.equal(sits.state.seat, "masa:0");
});

test("when the walls move, somebody who walks goes along without a jump", () => {
  const track = createTrack();
  let shown = null;
  for (let t = 0, now = 0; now < 3000; now += 16) {
    while (t + 20 <= now) { track.push({ ...walk(t), y: 0, yaw: 0, ct: t, state: { mode: "walk", roomId: "a" } }, t + 20); t += 100; }
    const { x, speed } = track.sample(now) || {};
    if (now > 1500) assert.ok(Math.abs(x - shown) < 0.05 && speed < 1.8, `${shown} -> ${x}`);
    shown = x;
  }
  track.carry((p, roomId) => (roomId === "a" ? { x: p.x - 3, y: p.y, z: p.z } : null));
  const s = track.sample(3010);
  near(s.x, shown - 3, 0.05);
  assert.ok(s.speed > 1 && s.speed < 1.8, "still walking");
});
