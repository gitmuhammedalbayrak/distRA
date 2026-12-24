// One search for everything in the city: people, rooms and houses, desks and cabinets, my documents and the books of
// the library. What is in the picture is known here; the server looks into the documents.
import { deskName, describeEntry } from "./documents3d.js";
import { docName, fold, glyph } from "./glyphs.js";
import { metres } from "./guide.js";
import { el, pretty } from "./hud.js";
import { findBooks } from "./library3d.js";
import { personName } from "./names.js";

/** What can be found, in the order in which equally good results are shown: name of the group, most results of it. */
const GROUPS = { person: ["Kişiler", 5], place: ["Yerler", 6], thing: ["Masalar, dolaplar, panolar", 5], doc: ["Belgeler", 8], book: ["Kitaplar", 5] };
const HOUSES = { saray: "palace", kafe: "cup", kutuphane: "book" };
const THINGS = { masa: "desk", dolap: "cabinet", gorev_panosu: "board" };
const PAUSE = 130;              // ms without a key before the server is asked

// ---------------------------------------------------------------------------------------------- pure helpers

/**
 * How well a thing fits what was typed: 0 is the very name, higher is worse, null not at all. One word at least has to be
 * in its name; the others may be in `note`, what one says about it.
 */
export function fitOf(query, name, note = "") {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const title = fold(name);
  const about = fold(note);
  const inTitle = words.filter(w => title.includes(w));
  if (!inTitle.length || !words.every(w => title.includes(w) || about.includes(w))) return null;
  if (title === words.join(" ")) return 0;
  if (title.startsWith(words.join(" "))) return 1;
  if (inTitle.length < words.length) return 4;
  return words.every(w => title.split(/[\s.\-_]+/).some(t => t.startsWith(w))) ? 2 : 3;
}

/**
 * The results as they are shown: [{name, hits}], the group with the best one first; in a group the best first and near
 * ones before far ones. hits: [{kind, name, note, fit, away}, ...]; fit null: does not fit, away: metres from me.
 */
export function inGroups(hits) {
  return Object.entries(GROUPS).map(([kind, [name, most]]) => ({
    name, hits: hits.filter(h => h.kind === kind && h.fit !== null)
      .sort((a, b) => a.fit - b.fit || (a.away || 0) - (b.away || 0) || a.name.localeCompare(b.name, "tr", { numeric: true })).slice(0, most),
  })).filter(g => g.hits.length).sort((a, b) => a.hits[0].fit - b.hits[0].fit);
}

/**
 * Results for the documents, folders and files that the server has found. Books of the library are left out, they have a
 * group of their own; so is what fits only because it belongs to me, for that is nearly everything.
 */
export function docHits(query, results, { me, books = [] }) {
  const lent = new Set(books.map(b => b.id));
  const why = { owner: r => `Sahibi ${personName(r.owner)}`, content: () => "Metninde geçiyor" };
  return results.filter(r => !lent.has(r.id) && r.place.length > 1 && !(r.match_type === "owner" && r.owner === me)).map((r) => {
    const [room, ...way] = r.place;
    const name = docName(r.name);
    const lies = [...way.map(n => (n.node_type === "masa" ? deskName(n.name) : pretty(n.name))).reverse(), pretty(room.name)];
    const doc = { id: r.id, name: r.name, type: r.node_type || "evrak", kind: r.doc_kind, parentId: way.at(-1).id };
    return {
      kind: "doc", id: r.id, name, place: r.place, doc,
      note: [doc.type !== "evrak" && describeEntry(doc).text, why[r.match_type]?.(r), ...lies].filter(Boolean).join(" · "),
      fit: { owner: 4, content: 5 }[r.match_type] ?? fitOf(query, name) ?? 3,
    };
  });
}

/** What lies on the desks, told as the server tells what it has found: in another city I can search only this. */
export function papersInSight(items, rooms) {
  return [...items.values()].filter(i => i.kind === "evrak" && items.has(i.supportId)).map(({ id, name, roomId, supportId }) => ({
    id, name, match_type: "name", place: [rooms[roomId], { id: supportId, name: items.get(supportId).name, node_type: "masa" }],
  }));
}

/**
 * guide: knows the way and brings me there (guide.js); outdoors(): places in the open air [{id, name, icon, x, z, yaw}];
 * done(): something was chosen. Returns {el, type(field), key(event), refresh()}; the field belongs to the window around it.
 * A result: {kind, id, name, note, icon (name), fit, at: where it is, goal(): where one goes, and room | target | doc | book}.
 */
export function createSearch(world, { guide, outdoors, done }) {
  const { player, plan } = world;
  const list = el("div", { class: "w3-hits", id: "twin3d-hits", role: "listbox", "aria-label": "Sonuçlar" });
  const said = el("p", { class: "w3-muted", role: "status" });
  const root = el("div", { class: "w3-found", hidden: true }, list, said);

  let field = null;
  let query = "";
  let asked = 0;
  let shown = 0;                  // the question to which the results on show belong
  let clock = null;
  let ready = Promise.resolve();  // resolves when everything has been found
  let hits = [];                  // on show, from top to bottom
  let on = 0;                     // the chosen one
  let books = null;               // promise of all books that one can read here

  const roomNote = (r) => [r.name, plan.buildings.find(b => b.id === r.buildingId).name].map(pretty).join(" · ");
  const beside = (item) => { const at = guide.thingGoal(item); return { at, goal: () => at }; };

  /** Everything that the page knows itself: people, houses and their rooms, desks, cabinets and boards, places in the open air. */
  function known() {
    const people = (world.people?.list() || []).map(e => ({
      kind: "person", id: e.key, name: personName(e.actor), icon: e.kind === "agent" ? "bot" : "person",
      note: plan.rooms[e.roomId] ? roomNote(plan.rooms[e.roomId]) : "Dışarıda", at: e, goal: () => guide.personGoal(e),
    }));
    const inRoom = (r, id, name, note, icon) => ({ kind: "place", id, name: pretty(name), note, icon, room: r.id, at: r, goal: () => guide.roomGoal(r.id) });
    const places = plan.buildings.flatMap((b) => {
      const toDoor = (r) => Math.hypot(r.x - b.door.x, r.z - b.door.z);
      const [hall] = b.rooms.filter(r => r.floorIndex === 0).sort((p, q) => toDoor(p) - toDoor(q));
      return [
        ...(hall ? [inRoom(hall, b.id, b.name, "Bina", HOUSES[b.style] || "building")] : []),
        ...b.rooms.map(r => inRoom(r, r.id, r.name, b.floors.length > 1 ? `${pretty(b.name)} · Kat ${r.floorIndex + 1}` : pretty(b.name), "door")),
      ];
    });
    const things = [...world.items.byId.values()].filter(i => THINGS[i.kind] && !(world.remote && i.kind === "gorev_panosu")).map(i => ({
      kind: "thing", id: i.id, name: deskName(i.name), note: roomNote(plan.rooms[i.roomId]), icon: THINGS[i.kind], target: i.group.userData.target, ...beside(i),
    }));
    const open = outdoors().map((p) => {
      const at = { ...p, y: world.terrain(p.x, p.z), roomId: null };
      return { kind: "place", id: p.id, name: p.name, note: "Açık hava", icon: p.icon, at, goal: () => at };
    });
    return [...people, ...places, ...things, ...open].map(h => ({ ...h, fit: fitOf(query, h.name, h.note) })).filter(h => h.fit !== null);
  }

  /** The shelf nearest to me in the library of this book. */
  function shelfOf(book) {
    const [shelf] = [...world.items.byId.values()].filter(i => world.library.shelfIn(i.group.userData.target)?.id === book.building_id)
      .map(beside).sort((a, b) => metres(player.position, a.at) - metres(player.position, b.at));
    return shelf;
  }
  /** Looks everywhere. If the server takes its time, what the page knows is shown first. */
  async function find(mine) {
    const here = known();
    const slow = setTimeout(() => { if (mine === asked) show(here, "Belgeler aranıyor…"); }, 300);
    try {
      books ||= world.library.all().catch(() => []);
      const [lent, { results }] = await Promise.all([books,
        world.remote ? { results: papersInSight(world.items.byId, plan.rooms) } : world.api(`/api/gui/search?q=${encodeURIComponent(query)}`)]);
      if (mine !== asked) return;
      show([...here,
        ...docHits(query, results, { me: world.me, books: lent }).map((h) => {
          const item = world.items.byId.get(h.place[1].id);
          return { ...h, icon: describeEntry(h.doc).icon, ...(item && beside(item)), ...(world.remote && { fit: fitOf(query, h.name, h.note) }) };
        }),
        ...findBooks(lent, query).map(b => ({
          kind: "book", id: b.id, name: b.title, note: [b.author, pretty(b.building_name)].join(" · "), icon: "book",
          fit: fitOf(query, b.title, `${b.author} ${b.subject}`) ?? 3, book: b, ...shelfOf(b),
        }))]);
    } catch (error) {
      if (mine === asked) show(here, error.message, true);
    } finally {
      clearTimeout(slow);
    }
  }

  // --- the list --------------------------------------------------------------------------------------------------
  /** What Enter does with a result. */
  function plansTo({ kind, room, target, at }) {
    if (room && room === player.roomId) return "Buradasınız";
    const far = at && guide.far(at);
    if (kind === "doc" || kind === "book") return far ? "Götür ve aç" : "Aç";
    if (far) return room || at.roomId ? "Kapısına götür" : kind === "person" ? "Yanına götür" : "Oraya götür";
    return target ? (target.kind === "masa" ? "Otur" : "Aç") : "Yürü";
  }
  function show(found, text = "", problem = false) {
    const kept = shown === asked && on ? hits[on].id : null;       // chosen before the documents were there
    for (const h of found) h.away = h.at ? metres(player.position, h.at) : 0;
    const groups = inGroups(found);
    hits = groups.flatMap(g => g.hits);
    shown = asked;
    said.textContent = text || (hits.length ? "" : `“${query}” için bir sonuç yok.`);
    said.className = problem ? "w3-problem" : "w3-muted";
    list.replaceChildren(...groups.map(g => el("section", { role: "group", "aria-label": g.name }, el("h4", { "aria-hidden": "true" }, g.name), ...g.hits.map((h) => {
      const at = hits.indexOf(h);
      return el("div", { class: "w3-hit", role: "option", id: `twin3d-hit-${at}`, onclick: () => choose(at), onpointermove: () => mark(at) },
        h.kind === "person" ? el("i", { icon: h.icon }) : glyph(h.icon), el("span", {}, el("b", {}, h.name), el("small", {}, h.note)), el("em", {}, plansTo(h)));
    }))));
    mark(Math.max(0, hits.findIndex(h => h.id === kept)));
  }
  function mark(at) {
    on = at;
    for (const row of list.querySelectorAll(".w3-hit")) row.setAttribute("aria-selected", String(row.id === `twin3d-hit-${at}`));
    if (hits[at]) field?.setAttribute("aria-activedescendant", `twin3d-hit-${at}`); else field?.removeAttribute("aria-activedescendant");
  }
  function step(by) {
    if (!hits.length) return;
    mark((on + by + hits.length) % hits.length);
    const row = list.querySelector("[aria-selected='true']");
    (on === 0 ? list.querySelector("h4") : row).scrollIntoView({ block: "nearest" });
  }

  /** Goes there and opens what was meant. Whoever changes their mind on the way finds nothing opened. */
  async function choose(at) {
    const hit = hits[at];
    if (!hit) return;
    done();
    if (hit.room && hit.room === player.roomId) return;
    if (hit.goal && !(await guide.go(hit.goal()))) return;
    if (hit.target) world.interact.use(hit.target);
    if (hit.book) world.library.read(hit.book);
    if (hit.doc) openDocument(hit);
  }
  function openDocument({ doc, place: [room, holder, ...inner] }) {
    const desk = holder.node_type === "masa" ? { id: holder.id, label: holder.name, roomId: room.id } : null;
    if (desk && !inner.length) world.desk.open(desk, doc);
    else world.archive.follow((desk ? inner : [holder, ...inner]).map(n => ({ id: n.id, name: n.name, type: n.node_type })), doc, desk);
  }

  return {
    el: root,
    /** What was typed in the field of the window. */
    type(input) {
      field = input;
      query = input.value.trim();
      const mine = ++asked;
      clearTimeout(clock);
      root.hidden = !query;
      if (query) ready = new Promise((resolve) => { clock = setTimeout(() => find(mine).then(resolve), PAUSE); });
      else { hits = []; said.textContent = ""; list.replaceChildren(); mark(0); }
    },
    /** Arrow keys and Enter in the field. */
    async key(e) {
      const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (by) { e.preventDefault(); step(by); }
      if (e.key !== "Enter" || !query) return;
      e.preventDefault();
      const mine = asked;
      if (shown !== mine) await ready;                   // Enter came right after the last letter
      if (shown === mine) choose(on);
    },
    /** Books have come or gone. */
    refresh() { books = null; },
  };
}
