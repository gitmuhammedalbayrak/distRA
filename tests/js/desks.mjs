// A small city with a made-up server, for tests of what one does at its desks: a palace with a desk and a cabinet, and a library.
import { createRequire } from "node:module";

import { fold } from "../../distra/web/js/world3d/glyphs.js";
import { planWorld } from "../../distra/web/js/world3d/layout.js";
import { openPage, press, stopClock, write } from "./page.mjs";

globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");
const load = name => import(`../../distra/web/js/world3d/${name}.js`);
const clock = stopClock();

const room = (id, name, more) => ({ id, name, masas: [], dolaps: [], decor: [], ...more });
const house = (id, name, venue, rooms) => ({ id, name, venue, node_type: "bina", land_index: 0, floors: [{ id: `${id}-kat`, name: "kat-1", rooms }] });
export const node = (id, node_type, parent_id, name, doc_kind = null) => ({ id, node_type, parent_id, name, metadata: { doc_kind } });

/**
 * The windows are the real ones, people and server are made up; one is at once where one wants to go. remote: a visit, the
 * desks belong to somebody else; its address if one is in more than one city. writable: whether one may write there,
 * null for a city that is too old to say it. missed: the line of a visit whose city does not answer, one is at home meanwhile.
 * html: the papers are drawn by the classic scripts.
 */
export async function city(t, { remote = false, writable = false, missed = "", html = false } = {}) {
  const page = openPage({ html });
  const made = await Promise.all(["world", "windows3d", "library3d", "desk3d", "archive3d", "places"].map(load));
  const [{ createWorld }, { createWindows }, { createLibrary }, { createDesk }, { createArchive }, { createPlaces }] = made;
  const nodes = [
    node("masa", "masa", "oda", "main"), node("dolap", "dolap", "oda", "ana-dolap"), node("dosya", "dosya", "dolap", "2026-faturalar"),
    node("liste", "evrak", "masa", "alisveris.txt"), node("tutanak", "evrak", "masa", "toplanti-tutanagi.paper", "minutes"),
    node("fatura", "evrak", "dosya", "ocak-elektrik.txt"),
  ];
  const texts = { liste: "Süt, ekmek", fatura: "1.240 TL" };
  const papers = {};
  const books = [{ id: remote ? "uzak-kitap" : "kitap", title: "Rüzgârın şarkısı", author: "Deniz Yalın", subject: "Roman", building_id: "kitaplik", building_name: "sehir-kutuphanesi" }];
  const asked = [];
  let refuse = "";

  const find = id => nodes.find(n => n.id === id);
  const pathOf = id => (find(id) ? [...pathOf(find(id).parent_id), find(id)] : []);
  const answers = {
    node: ({ node_id: id }) => {
      if (!find(id)) throw new Error(`Düğüm bulunamadı: ${id}`);
      return { current: { ...find(id) }, children: nodes.filter(n => n.parent_id === id), evrak_content: texts[id] ?? "", paper_doc: structuredClone(papers[id]) ?? null };
    },
    evrak({ parent_id: parent, name, content, new: fresh }) {
      const old = nodes.find(n => n.parent_id === parent && n.name === name);
      if (old && fresh) throw new Error("Burada bu adda bir belge var.");
      const at = old || nodes[nodes.push(node(`yeni-${nodes.length}`, "evrak", parent, name)) - 1];
      texts[at.id] = content;
      return at;
    },
    rename: ({ node_id: id, new_name: name }) => Object.assign(find(id), { name }),
    delete: ({ node_id: id }) => ({ deleted: nodes.splice(nodes.indexOf(find(id)), 1).length }),
    search: ({ q }) => ({
      results: nodes.filter(n => fold(n.name).includes(fold(q))).map(n => ({
        id: n.id, name: n.name, owner: "deniz", match_type: "name", node_type: n.node_type, doc_kind: n.metadata.doc_kind,
        place: [{ id: "oda", node_type: "oda", name: "ana-oda" }, ...pathOf(n.parent_id)],
      })),
    }),
    "library/books": () => ({ books: [...books] }),
    "library/book": () => ({ content: "", paper: { doc_kind: "book", pages: [{ chapter: "Liman", body: "Sabah boştu." }, { chapter: "Fırtına", body: "Rüzgâr döndü." }] } }),
    terminal({ node_id: parent, cmd, name, new: fresh }) {
      const [word, first, ...rest] = cmd.split(" ");
      const output = { pwd: () => "/ana-oda/main", read: () => texts[nodes.find(n => n.name === cmd.slice(5)).id] }[word]?.();
      if (word !== "write") return { mode: "restricted", output: output ?? "Kısıtlı" };
      try {
        return { output: `Kaydedildi: ${answers.evrak({ parent_id: parent, name: name || first, content: rest.join(" "), new: fresh }).name}` };
      } catch ({ message }) {
        return { blocked: true, output: message };
      }
    },
    "travel/remote-ls": () => ({ items: nodes.filter(n => n.parent_id === "masa"), writable: writable ?? undefined }),
  };

  const dom = document.createElement("canvas");
  dom.setAttribute("tabindex", "0");
  page.append(dom);
  const world = createWorld({
    core: { quality: { settings: {} }, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), renderer: { domElement: dom }, size: { x: 1280, y: 720 } },
    materials: {}, container: page,
    state: {
      viewer_actor: "deniz", local_actor: "deniz", layout_rev: 1, ...(remote && { remote_visit: { active: true, route_name: "Ege", endpoint: remote }, sovereignty: { arazi: remote } }),
      ...(missed && { remote_visit: { active: false, route_name: missed, endpoint: "http://there" } }),
    },
  });
  world.api = async (url, body) => {
    const { pathname, searchParams } = new URL(url, "http://here");
    const [route, given] = [pathname.replace("/api/gui/", ""), body || Object.fromEntries(searchParams)];
    asked.push([route, given]);
    if (refuse) throw new Error(refuse);
    await answers.wait?.[route];
    return answers[route](given);
  };
  world.plan = planWorld([
    house("saray", "saray", null, [room("oda", "ana-oda", { masas: [{ id: "masa", name: "main" }] })]),
    house("kitaplik", "sehir-kutuphanesi", "library", [room("salon", "okuma-salonu")]),
  ]);
  world.terrain = () => 0;
  const place = (id) => { const { x, y, z } = world.plan.rooms[id]; return new THREE.Vector3(x, y, z); };
  const hands = [];
  const player = {
    roomId: "oda", position: place("oda"), yaw: 0, body: { yaw: 0, speed: 0 }, seat: null, top: {}, entry: { human: { work: what => hands.push(what) } },
    sit(id) { player.seat = { id, deskId: id === "sandalye" ? "masa" : null }; world.bus.emit("player:seat", { seat: player.seat }); },
    async stand({ lost = false } = {}) { player.seat = null; world.bus.emit("player:seat", { seat: null, lost }); },
    async walkTo({ roomId }) { player.roomId = roomId; player.position.copy(place(roomId)); return true; },
    teleport({ roomId }) { if (roomId) player.walkTo({ roomId }); },
  };
  const thing = (id, kind, roomId, name, more) => [id, { id, kind, roomId, name, x: 0, z: 0, width: 1, depth: 1, group: { userData: { target: { id, kind, roomId, label: name } } }, ...more }];
  const verbs = {};
  Object.assign(world, {
    player, nav: { path: () => [], standing: at => at, free: () => true }, people: { list: () => [], find: () => null },
    items: {
      byId: new Map([
        thing("masa", "masa", "oda", "main"), thing("dolap", "dolap", "oda", "ana-dolap", { x: 2 }), thing("raflar", "dolap", "salon", "yayin-raflari"),
        ...nodes.filter(n => n.parent_id === "masa").map(n => thing(n.id, "evrak", "oda", n.name, { supportId: "masa" })),
      ]),
      seats: new Map([["sandalye", { id: "sandalye", deskId: "masa", desk: true, roomId: "oda", ...place("oda") }], ["koltuk", { id: "koltuk", roomId: "salon", ...place("salon") }]]),
    },
    sync: { seats: new Map(), you: "deniz", act() {} }, crew: { atDesk() {} },
    interact: { on: (kind, does) => { verbs[kind] = does; return () => {}; }, use: target => verbs[target.kind].run(target) },
  });
  world.hud.curtain = async () => {};
  window.load = async () => {};
  for (const [part, create] of [["windows", createWindows], ["library", createLibrary], ["desk", createDesk], ["archive", createArchive], ["places", createPlaces]]) world[part] = create(world);
  t.after(() => { for (const part of ["places", "archive", "desk", "library", "windows"]) world[part].dispose?.(); });

  const panel = id => page.querySelector(`#twin3d-${id}-modal`);
  return {
    world, page, player, hands, asked, answers, nodes, texts, papers, panel, pass: ms => clock.pass(ms),
    desk: panel("desk"), cabinet: panel("archive"), shelf: panel("library"), finder: panel("teleport"),
    refuse: (text) => { refuse = text; },
    /** The button with this name in a window. */
    button: (box, name) => box.querySelectorAll("button").find(b => b.textContent === name || b.title === name),
    async search(words) { press("KeyF"); write(panel("teleport").querySelector("input"), words); await clock.pass(400); },
    hits: () => panel("teleport").querySelectorAll(".w3-hit").map(h => [h.querySelector("b").textContent, h.querySelector("em").textContent].join(": ")),
  };
}
