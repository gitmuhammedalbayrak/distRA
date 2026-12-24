// The search of the 3D view: what fits, in which order it is shown, how documents are told, when a way is far.
import assert from "node:assert/strict";
import test from "node:test";

import { isFar, metres } from "../../distra/web/js/world3d/guide.js";
import { docHits, fitOf, inGroups, papersInSight } from "../../distra/web/js/world3d/search3d.js";

test("Turkish letters and capitals need not be typed", () => {
  assert.equal(fitOf("calisma odasi", "Çalışma odası"), 0);
  assert.equal(fitOf("CALIS", "Çalışma odası"), 1);
  assert.equal(fitOf("ışık", "Isik salonu"), 1);
  assert.equal(fitOf("  sahil   kafe ", "Sahil kafe"), 0);
});

test("the nearer a name comes to what was typed, the better it fits", () => {
  const fits = ["Oda", "Oda planı", "Ana oda", "Modanın tarihi"].map(name => fitOf("oda", name));
  assert.deepEqual(fits, [0, 1, 2, 3]);
  assert.equal(fitOf("ana saray", "Ana oda", "Saray"), 4, "one word in the name, the other one in what is said about it");
  assert.equal(fitOf("saray", "Ana oda", "Saray"), null, "not every room of the palace");
  assert.equal(fitOf("ana kafe", "Ana oda", "Saray"), null);
  assert.equal(fitOf("", "Ana oda"), null);
});

test("groups with the best result come first, near ones before far ones, and no group is endless", () => {
  const hit = (kind, name, fit, away = 0) => ({ kind, id: name, name, fit, away });
  const groups = inGroups([
    hit("doc", "Ayşe için not", 1), hit("person", "Ayşe", 0, 90), hit("person", "Ayşegül", 1, 5), hit("person", "Ayşen", 1, 2),
    hit("place", "Atölye", null), ...Array.from({ length: 20 }, (_, i) => hit("doc", `Ayşe ${i + 1}`, 2)),
  ]);
  assert.deepEqual(groups.map(g => g.name), ["Kişiler", "Belgeler"]);
  assert.deepEqual(groups[0].hits.map(h => h.name), ["Ayşe", "Ayşen", "Ayşegül"]);
  assert.deepEqual(groups[1].hits.map(h => h.name).slice(0, 4), ["Ayşe için not", "Ayşe 1", "Ayşe 2", "Ayşe 3"]);
  assert.equal(groups[1].hits.length, 8);
  assert.deepEqual(inGroups([hit("doc", "Plan", 1), hit("person", "Ayşe", 2)]).map(g => g.name), ["Belgeler", "Kişiler"]);
  assert.deepEqual(inGroups([]), []);
});

test("a document says where it lies and why it was found", () => {
  const room = { id: "r", node_type: "oda", name: "ana-oda" };
  const desk = { id: "d", node_type: "masa", name: "main" };
  const cabinet = [{ id: "c", node_type: "dolap", name: "arsiv-dolabi" }, { id: "f", node_type: "dosya", name: "kararlar" }];
  const found = (id, name, match_type, place, owner = "ben") => ({ id, name, owner, match_type, doc_kind: null, place });
  const hits = docHits("karar", [
    found("1", "karar.txt", "name", [room, desk]),
    found("2", "tutanak.paper", "content", [room, ...cabinet]),
    found("3", "butce.txt", "owner", [room, desk]),
    found("4", "plan.txt", "owner", [room, desk], "karar"),
    found("5", "karar-kopya.txt", "name", [room, ...cabinet]),
  ], { me: "ben", books: [{ id: "5" }] });
  assert.deepEqual(hits.map(h => h.id), ["1", "2", "4"], "no copy from the shelf, not everything that is mine");
  assert.deepEqual(hits.map(h => h.name), ["Karar", "Tutanak", "Plan"]);
  assert.deepEqual(hits.map(h => h.fit), [0, 5, 4]);
  assert.equal(hits[1].note, "Metninde geçiyor · Kararlar · Arşiv dolabı · Ana oda");
  assert.equal(hits[2].note.split(" · ")[0], "Sahibi Karar");
  assert.equal(hits[1].doc.parentId, "f");
  const [folder] = docHits("karar", [{ ...found("f", "kararlar", "name", [room, cabinet[0]]), node_type: "dosya" }], { me: "ben" });
  assert.deepEqual([folder.name, folder.note, folder.doc.type], ["Kararlar", "Dosya · Arşiv dolabı · Ana oda", "dosya"]);
});

test("in another city what lies on the desks is found by its name", () => {
  const items = new Map([
    { id: "d", kind: "masa", name: "kafe-masasi", roomId: "r" },
    { id: "m", kind: "evrak", name: "menu.txt", roomId: "r", supportId: "d" },
    { id: "x", kind: "evrak", name: "yitik.txt", roomId: "r", supportId: "gone" },
    { id: "p", kind: "decor", name: "bitki", roomId: "r" },
  ].map(i => [i.id, i]));
  const [hit, ...rest] = docHits("menu", papersInSight(items, { r: { id: "r", name: "salon" } }), { me: "ben" });
  assert.deepEqual(rest, []);
  assert.deepEqual([hit.name, hit.fit, hit.note], ["Menü", 0, "Kafe masası · Salon"]);
  assert.deepEqual([hit.doc.parentId, hit.doc.name], ["d", "menu.txt"], "as the terminal of this desk wants it");
});

test("another floor makes a way longer", () => {
  const me = { x: 0, y: 0, z: 0 };
  assert.equal(metres(me, { x: 3, y: 0, z: 4 }), 5);
  assert.ok(!isFar(me, { x: 20, y: 0, z: 0 }));
  assert.ok(isFar(me, { x: 20, y: 3.8, z: 0 }));
});
