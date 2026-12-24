import assert from "node:assert/strict";
import test from "node:test";
import { assignSeats, mergePeople, noDoubles, routine } from "../../distra/web/js/world3d/people3d.js";

const rooms = { giris: {}, ofis: {} };

test("a live position beats the room list, agents keep one entry per room", () => {
  const presence = new Map([
    ["giris", [{ actor: "ayla", actor_kind: "human", masa_id: "m1" }, { actor: "Asistan", actor_kind: "agent", masa_id: "m1" }, { actor: "me", actor_kind: "human" }]],
    ["ofis", [{ actor: "Asistan", actor_kind: "agent", masa_id: "m2" }]],
    ["closed", [{ actor: "x", actor_kind: "human" }]],
  ]);
  const poses = new Map([["ayla", { room_id: "ofis", kind: "human" }], ["bob", { room_id: null, kind: "visitor" }], ["y", { room_id: "closed" }], ["me", {}]]);
  const people = mergePeople(presence, poses, "me", rooms);
  assert.deepEqual([...people.keys()].sort(), ["ayla", "bob", "giris|Asistan", "ofis|Asistan"]);
  assert.equal(people.get("ayla").roomId, "ofis");
  assert.equal(people.get("ayla").live, true);
  assert.equal(people.get("bob").kind, "visitor");
  assert.equal(people.get("bob").roomId, null);
});

test("a person without a position is where they were last seen, anywhere in the room after a long time, or not there yet", () => {
  const human = (actor, extra) => ({ actor, actor_kind: "human", masa_id: null, ...extra });
  const presence = new Map([
    ["giris", [human("yolcu"), human("masada", { placeless: true }), human("kopan", { placeless: true })]],
    ["ofis", [human("kopan"), human("giden")]],
  ]);
  const seen = { kopan: "ofis", giden: "giris" };          // whoever was seen there may stay there
  const people = mergePeople(presence, new Map(), "me", rooms, (actor, roomId) => seen[actor] === roomId);
  assert.deepEqual([...people.values()].map(p => [p.actor, p.roomId, p.lost]), [["masada", "giris", false], ["kopan", "ofis", true]]);
  assert.ok([...people.values()].every(p => !p.live));
});

test("staff mostly sit at the desk, walk about now and then, and everybody computes the same", () => {
  let away = 0;
  let trips = 0;
  let before = true;
  const spots = new Set();
  for (let t = 1.7e12; t < 1.7e12 + 3600e3; t += 1000) {
    const r = routine("Analist", t, 5);
    assert.deepEqual(r, routine("Analist", t, 5));
    if (!r.sit) { away += 1; spots.add(r.spot); if (before) trips += 1; }
    before = r.sit;
  }
  assert.ok(away > 3600 * 0.08 && away < 3600 * 0.35, `${away} s away in an hour`);
  assert.ok(trips > 15 && trips < 40, `${trips} trips`);
  assert.ok(spots.size >= 3);
  assert.equal(routine("Analist", 1.7e12, 0).sit, true);
  const down = (name) => Array.from({ length: 60 }, (_, i) => routine(name, 1.7e12 + i * 7000, 5).sit).join();
  assert.notEqual(down("Analist"), down("Muhasebeci"), "not all at the same time");
});

test("everybody gets a seat of their own, first at their own desk; nobody is put to bed", () => {
  const seat = (id, extra = {}) => ({ id, kind: "chair", desk: false, deskId: null, ...extra });
  const seats = [seat("bed:0", { kind: "bed" }), seat("sofa:0"), seat("m1:1", { deskId: "m1" }), seat("m1:0", { deskId: "m1", desk: true }), seat("m2:0", { deskId: "m2", desk: true })];
  const people = [{ key: "c", masaId: "m1" }, { key: "a", masaId: "m1" }, { key: "b", masaId: null }, { key: "d", masaId: "m2" }, { key: "e", masaId: null }];
  const got = Object.fromEntries([...assignSeats(people, seats, [])].map(([k, s]) => [k, s.id]));
  assert.deepEqual(got, { a: "m1:0", b: "sofa:0", c: "m1:1", d: "m2:0" });
  const taken = Object.fromEntries([...assignSeats(people, seats, ["m2:0", "m1:0"])].map(([k, s]) => [k, s.id]));
  assert.equal(taken.a, "m1:1");
  assert.equal(taken.d, undefined, "their chair is taken: they stand");
});

test("nobody meets his double as long as there are enough looks", () => {
  const looks = ["a", "b", "c", "d"];
  const wear = (...liked) => [...noDoubles(liked.map((look, i) => [i, look]), looks).values()].join("");
  assert.equal(wear("c", "a"), "ca");
  assert.equal(wear("c", "c", "c"), "cda", "who came first keeps the look, the others take the next free one");
  assert.equal(wear("c", "d", "c"), "cda");
  assert.equal(wear("a", "a", "a", "a", "b"), "abcdb", "with more people than looks everybody wears what he likes");
  assert.equal(wear("gone", "a"), "ab", "a look that no longer exists");
  const two = noDoubles([[1, "f02"], [2, "f02"], [3, "m02"], [4, "m02"], [5, "m02"]], ["m01", "m02", "f01", "f02"]);
  assert.deepEqual([...two.values()], ["f02", "f01", "m02", "m01", "m02"], "a woman stays a woman, a man a man");
});
