// Where one starts in a city and what a new state of the server changes (world3d/city.js).
import test from "node:test";
import assert from "node:assert/strict";
import { planWorld, roomAt } from "../../distra/web/js/world3d/layout.js";
import { changedRooms, cityOf, doing, done, mover, news, sameOpenings, sameStructure, startPlace, travelled, whereabouts } from "../../distra/web/js/world3d/city.js";
import { arrivalSpot } from "../../distra/web/js/world3d/player.js";

const room = (id, name, extra = {}) => ({
  id, name, main_masa_id: null, masas: [], dolaps: [], evraks: [], decor: [], agents: [],
  bounds: { width: 6, depth: 6, min_x: -3, max_x: 3, min_z: -3, max_z: 3 }, ...extra,   // two of them fill the house
});
const state = (rooms, extra = {}) => ({
  viewer_actor: "ayla", terrain: { river_z: -60, front_z: 20 },
  world_map: [{ id: "b1", name: "saray", node_type: "saray", site: { x: 0, z: 0 }, floorplan: null, floors: [{ id: "k1", name: "kat1", rooms }] }],
  ...extra,
});
const planOf = (s) => planWorld(s.world_map, s.terrain);
const where = (plan, p) => roomAt(plan, p.x, p.y, p.z)?.id ?? null;

test("starts in the room where the city knows me, else at the entrance", () => {
  const known = state([room("r1", "giris"), room("r2", "ofis", { agents: [{ actor: "ayla", actor_kind: "human", masa_id: null }] })]);
  assert.equal(where(planOf(known), startPlace(known, planOf(known))), "r2");
  const fresh = state([room("r1", "ofis"), room("r2", "giris", { agents: [{ actor: "ayla", actor_kind: "agent", masa_id: null }] })]);
  assert.equal(where(planOf(fresh), startPlace(fresh, planOf(fresh))), "r2");
});

test("one appears inside the room, beside the others, and no open door leaf stands before the camera", () => {
  const plan = planOf(state([room("r1", "giris"), room("r2", "ofis")]));
  const { door } = plan.buildings[0];
  for (const r of Object.values(plan.rooms)) {
    const first = arrivalSpot(plan, r);
    const second = arrivalSpot(plan, r, [first]);
    assert.ok(Math.hypot(first.x - second.x, first.z - second.z) >= 0.9);
    for (const p of [first, second]) {
      assert.equal(where(plan, p), r.id);
      const eye = { x: p.x + Math.sin(p.yaw) * 2.9 + Math.cos(p.yaw) * 0.42, z: p.z + Math.cos(p.yaw) * 2.9 - Math.sin(p.yaw) * 0.42 };   // over the right shoulder
      assert.ok(Math.hypot(eye.x - door.x, eye.z - r.maxZ) > 1.5, `${r.id}: ${JSON.stringify([p, eye])}`);
    }
  }
});

test("one arrives at a door that opens, not at one that is locked", () => {
  const at = (minX, door) => ({ bounds: { width: 6, center_x: minX + 3, center_z: 0 }, door });
  const s = state([room("r1", "ofis", at(-3, 1.6)), room("r2", "giris", at(3, -1.6))]);
  Object.assign(s.world_map[0], { floorplan: { min_x: -9, max_x: 9, min_z: -4.4, max_z: 4.4, width: 18, depth: 8.8 }, street_door: { x: 6 } });
  s.world_map[0].floors[0].closed = [[-9, -3]];                        // the room on the left is closed to me
  const plan = planOf(s);
  const [locked, open] = plan.buildings[0].walls.filter(w => w.kind === "inner").map(w => ({ x: w.at, z: w.openings[0].at, locked: !!w.openings[0].locked }));
  assert.deepEqual([locked.locked, open.locked], [true, false]);
  const p = arrivalSpot(plan, plan.rooms.r1);
  const far = (door) => Math.hypot(door.x - p.x, door.z - p.z);
  assert.ok(far(open) < far(locked), JSON.stringify([p, open, locked]));
});

test("goes back to the place it left, unless the city moved me meanwhile", () => {
  const s = state([room("r1", "giris"), room("r2", "ofis")]);
  const plan = planOf(s);
  const r2 = plan.rooms.r2;
  const before = { city: "home", roomId: "r2", x: r2.x + 1, y: r2.y, z: r2.z, yaw: 2 };
  assert.equal(startPlace(s, plan, before), before);
  assert.equal(where(plan, startPlace(s, plan, { ...before, roomId: "gone" })), "r1");
  plan.rooms.r1.data.agents.push({ actor: "ayla", actor_kind: "human", masa_id: null });
  assert.equal(where(plan, startPlace(s, plan, before)), "r1");
});

test("a visit starts in the room the host gave me, not at my place at home", () => {
  const s = state([room("r1", "giris"), room("r2", "salon")], { remote_visit: { active: true, endpoint: "http://x", remote_oda: { id: "r2" } } });
  const plan = planOf(s);
  assert.equal(where(plan, startPlace(s, plan, { city: "home", roomId: "r1", x: 0, y: 0, z: 0, yaw: 0 })), "r2");
});

test("a visit that begins, ends or leads elsewhere is a journey; a city that does not answer for a while is none", () => {
  const home = { viewer_actor: "ayla", remote_visit: null };
  const visit = (arrived_at, active, endpoint = "http://yalova") => ({ viewer_actor: "ayla", remote_visit: { active, endpoint, arrived_at } });
  const [there, missed, next] = [visit("1", true), visit("1", false), visit("2", false)];      // next: another one, seen from home
  for (const [was, is] of [[home, there], [home, missed], [there, home], [missed, there], [missed, next], [there, visit("2", true, "http://izmir")]]) assert.equal(travelled(was, is), true);
  for (const [was, is] of [[home, home], [there, there], [there, missed], [missed, missed], [missed, home]]) assert.equal(travelled(was, is), false);
  assert.equal(cityOf(missed), cityOf(home));
});

test("moved furniture changes one room; a new wall changes the structure", () => {
  const a = state([room("r1", "giris"), room("r2", "ofis", { decor: [{ id: "d", x: 0 }] })]);
  const plan = planOf(a);
  const b = structuredClone(a);
  b.world_map[0].floors[0].rooms[1].decor[0].x = 1;
  b.world_map[0].floors[0].rooms[0].agents.push({ actor: "bora", actor_kind: "human" });
  assert.ok(sameStructure(a, b));
  assert.deepEqual(changedRooms(plan, b).map(r => r.id), ["r2"]);
  assert.deepEqual(changedRooms(plan, b), []);
  assert.equal(plan.rooms.r1.data.agents.length, 1);
  b.world_map[0].floors[0].rooms[0].bounds.width = 9;
  assert.ok(!sameStructure(a, b));
});

test("furniture that opens or closes a window is told apart from furniture that does not", () => {
  const thing = (id, x, more) => ({ id, model_id: id, kind: "decor", surface: "floor", x, z: -2.7, rot_y: 0, width: 1.2, depth: 0.5, ...more });
  const withThings = (...decor) => planOf(state([room("r1", "giris", { decor })]));
  const windows = (plan) => plan.buildings[0].walls.flatMap(w => w.openings.filter(o => o.type === "window")).length;
  const bare = withThings();
  const at = bare.buildings[0].walls.find(w => w.axis === "x" && w.outward < 0).openings[0].at;      // a window at the back
  const [low, high] = [withThings(thing("koltuk", at, { height: 0.8 })), withThings(thing("gardrop", at, { height: 2 }))];
  assert.ok(sameOpenings(bare, low), "one looks out over a sofa");
  assert.ok(!sameOpenings(bare, high), "nobody looks out through a wardrobe");
  assert.equal(windows(high), windows(bare) - 1);
  assert.ok(sameOpenings(high, withThings(thing("gardrop", at + 0.1, { height: 2 }))), "a small step changes nothing");
  assert.ok(!sameOpenings(high, withThings(thing("gardrop", at + 1.6, { height: 2, z: 0 }))), "it is open again");
});

/** A house {id, x: middle, floors: [[[id, name, width, extra], ...], ...]}; the rooms fill it from the left. */
const house = (id, x, floors, extra = {}) => {
  const width = floors[0].reduce((sum, [,, w]) => sum + w, 0);
  return {
    id, name: id, node_type: "bina", land_index: 0, site: { x, z: 0 }, floorplan: { min_x: -width / 2, max_x: width / 2, min_z: -4.4, max_z: 4.4, width, depth: 8.8 },
    floors: floors.map((row, i) => {
      let left = -width / 2;
      return {
        id: `${id}-k${i}`, name: `kat-${i + 1}`,
        rooms: row.map(([roomId, name, w, more]) => { left += w; return room(roomId, name, { bounds: { width: w, center_x: left - w / 2, center_z: 0 }, ...more }); }),
      };
    }),
    ...extra,
  };
};

test("news: what is new, gone or has another name, without what is inside of it", () => {
  const before = [house("ev", 0, [[["a", "giris", 6], ["b", "depo", 6]]]), house("eski", 40, [[["x", "oda", 12]]])];
  const after = [
    house("ev", 0, [[["a", "giris", 6], ["b", "Arşiv", 6], ["c", "toplanti-odasi", 6]], [["u", "ust-oda", 18]]]),
    house("Sahil", 80, [[["s", "salon", 9]]]),
  ];
  const list = news({ world_map: before }, { world_map: after });
  assert.deepEqual(list.map(p => [p.change, p.kind, p.name]), [
    ["new", "oda", "toplanti-odasi"], ["new", "kat", "ust-oda"], ["new", "bina", "Sahil"], ["gone", "bina", "eski"], ["name", "oda", "Arşiv"],
  ]);
  assert.equal(whereabouts(list[0]), "Ev, Kat 1");
  assert.equal(whereabouts(list[1]), "Ev, Kat 2");
  assert.deepEqual([whereabouts(list[2]), list[2].roomId], ["", "s"]);
  assert.equal(doing(list), "“Toplantı odası”, “Üst oda” ve “Sahil” kuruluyor");
  assert.equal(done(list.slice(3)), "“Eski” kaldırıldı.");
  assert.equal(done(list.slice(4)), "“Depo” artık “Arşiv”.");
  assert.deepEqual(news({ world_map: before }, { world_map: before }), []);
  assert.equal(done([]), null);
  assert.deepEqual(news({}, { world_map: [house("ilk", 0, [[["a", "ana-oda", 12]]])] }).map(p => p.name), ["ilk"]);
});

test("news in few words: many places, and walls that move", () => {
  const row = (n) => Array.from({ length: n }, (_, i) => [`r${i}`, `Oda ${i}`, 4]);
  const told = (before, after) => news({ world_map: [house("ev", 0, [before])] }, { world_map: [house("ev", 0, [after])] });
  assert.equal(done(told(row(1), row(6))), "“Oda 1”, “Oda 2” ve 3 yer daha kuruldu.");
  assert.equal(whereabouts(told(row(1), row(2))[0]), "Ev");
  const list = told(row(2), [["r0", "Oda 0", 6], ["r1", "Oda 1", 6]]);
  assert.deepEqual(list.map(p => [p.change, p.id]), [["walls", "ev"]]);
  assert.equal(doing(list), "“Ev” yeni boyutunu alıyor");
  assert.equal(done(list), null, "one sees it");
});

test("news: what is closed to me from now on is still there, and what opens was there before", () => {
  const rooms = [["a", "giris", 6], ["b", "salon", 6]];
  const open = { terrain: {}, world_map: [house("ev", 0, [[["e", "oda", 9]]]), house("kose-kafe", 40, [rooms], { look: 7 })] };
  const shut = { terrain: { closed: [{ index: 1, look: 7 }] }, world_map: open.world_map.slice(0, 1) };
  const gone = { terrain: { closed: [{ index: 1, look: 8 }] }, world_map: shut.world_map };
  const told = (before, after) => news(before, after).map(p => [p.change, p.kind, p.name]);
  assert.deepEqual(told(open, shut), [["shut", "bina", "kose-kafe"]]);
  assert.deepEqual(told(shut, open), [["open", "bina", "kose-kafe"]]);
  assert.deepEqual(told(open, gone), [["gone", "bina", "kose-kafe"]]);
  assert.equal(done(news(open, shut)), "“Köşe kafe” artık size kapalı.");
  assert.equal(done(news(shut, open)), "“Köşe kafe” artık size açık.");
  const less = structuredClone(open);
  Object.assign(less.world_map[1].floors[0], { rooms: less.world_map[1].floors[0].rooms.slice(0, 1), closed: [[0, 6]] });
  assert.deepEqual(told(open, less), [["shut", "oda", "salon"]]);
  less.world_map[1].floors[0].closed = [];
  assert.deepEqual(told(open, less), [["gone", "oda", "salon"]]);
});

test("people keep their place beside the same walls", () => {
  const plan = (...floors) => planWorld([house("ev", 0, floors)]);
  const before = plan([["a", "ofis", 12]], [["u", "ust", 12]]);
  const after = plan([["a", "ofis", 12], ["n", "yeni", 6]], [["u", "ust", 18]]);
  const move = mover(before, after);
  assert.deepEqual(move({ x: 1, y: 0.16, z: 2 }, "a"), { x: -2, y: 0.16, z: 2 }, "the house grows to both sides of its plot");
  assert.deepEqual(move({ x: 5, y: 3.96, z: 2 }, "u"), { x: 2, y: 3.96, z: 2 }, "a wider room keeps its left wall");
  assert.deepEqual(move({ x: 5, y: 0, z: 9 }, null), { x: 5, y: 0, z: 9 }, "outdoors");
  const { stairs } = before.buildings[0];
  assert.deepEqual(move({ x: stairs.minX + 1, y: 2, z: 0 }, "a"), { x: after.buildings[0].stairs.minX + 1, y: 2, z: 0 }, "on the stairs");
  const back = mover(after, before);
  assert.equal(back({ x: 6, y: 0.16, z: 0 }, "n"), null, "the room is gone");
  const oneFloor = mover(before, plan([["a", "ofis", 12]]));
  assert.equal(oneFloor({ x: stairs.minX + 1, y: 0.16, z: 0 }, "a"), null, "the stairs are gone");
});

test("in a room that gets wider, everybody stays beside the things that were around them", () => {
  const thing = (id, x, surface = "floor") => ({ id, x, z: 0, width: 1, depth: 1, height: 1, surface });
  const plan = (wide, desk, sofa) => planWorld([house("ev", 0, [[["a", "ofis", wide,
    { masas: [thing("d", desk)], decor: [thing("s", sofa), thing("p", wide / 2, "wall")] }]]])]);
  const at = (move, x) => move({ x, y: 0.16, z: 1 }, "a").x;
  const move = mover(plan(12, -2, 5), plan(18, -5, 8));      // the desk stays beside the left wall, the sofa goes with the right one
  assert.deepEqual([-1, 1.4, 3.8, 5.6].map(x => +at(move, x).toFixed(3)), [-4, -1.6, 6.8, 8.6]);
  const byHand = mover(plan(12, -2, 5), plan(18, -5, -8));   // somebody has carried the sofa away at the same time
  assert.equal(at(byHand, 5), 2);
});

test("the furniture tells which wall of a room has moved", () => {
  const plan = (rooms) => planWorld([house("ev", 0, [rooms])]);
  const desk = (x) => ({ masas: [{ id: "d", x, z: 0, width: 1, depth: 1, height: 1, explicit_placement: true }] });
  const before = plan([["a", "ofis", 6], ["b", "arka", 6, desk(1)]]);
  // The first room is gone and its neighbour reaches to the left end of the house.
  const after = plan([["b", "arka", 12, desk(4)]]);
  assert.deepEqual(mover(before, after)({ x: 2, y: 0.16, z: 0 }, "b"), { x: 2, y: 0.16, z: 0 });
  const bare = mover(plan([["a", "ofis", 6], ["b", "arka", 6]]), plan([["b", "arka", 12]]));
  assert.deepEqual(bare({ x: 2, y: 0.16, z: 0 }, "b"), { x: 2, y: 0.16, z: 0 });
});
