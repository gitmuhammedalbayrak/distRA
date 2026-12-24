// Size of a building: one pulls its corners in the view from above. The corners are buttons, so that they are easy to
// hit with a finger and can be moved with the arrow keys. Furniture that would end up in a wall moves aside; the
// server decides whether everything fits.
import { createFootprint, onScreen } from "./edit-marks.js";
import { glyph } from "./glyphs.js";
import { el, pretty } from "./hud.js";
import { CORNERS, makeWay, metres, nameOf, narrowest, shares, stretched } from "./placement.js";

const NAMES = { nw: "Arka sol köşe", ne: "Arka sağ köşe", se: "Ön sağ köşe", sw: "Ön sol köşe" };
const LINE = 0.0055;             // thickness of the outline as a share of the distance of the camera

const plain = ({ min_x, max_x, min_z, max_z }) => ({ min_x, max_x, min_z, max_z });
export const samePlan = (a, b) => ["min_x", "max_x", "min_z", "max_z"].every(k => Math.abs(a[k] - b[k]) < 1e-3);
export const planSize = (p) => `${metres(p.max_x - p.min_x)} × ${metres(p.max_z - p.min_z)}`;
/** The draft after somebody else has pulled walls, too: the ones that I pull stay at my finger, the others are where they are now. */
const rebased = (draft, was, now) => Object.fromEntries(Object.keys(now).map(k => [k, Math.abs(draft[k] - was[k]) < 1e-3 ? now[k] : draft[k]]));
const OF_A_THING = /^(.+?) \/ (.+?): /;
/** Answer of the server for people: it names what no longer fits as "giris / Tekli Koltuk (Berjer): ...". */
export function plainReason(reason) {
  const [, room, thing] = OF_A_THING.exec(reason) || [];
  return thing ? `${pretty(room)}: ${pretty(thing)} için yer kalmıyor.` : reason;
}
/** What makeWay() says about furniture that has no place between the new walls; null if all of it has one. */
export function noPlace(moves) {
  const stuck = moves.filter(m => !m.to);
  if (stuck.length > 1) return `${stuck.length} eşya için yer kalmıyor.`;
  return stuck.length ? `${pretty(stuck[0].room.name)}: ${nameOf(stuck[0].it)} için yer kalmıyor.` : null;
}

/** onChange(): name, size or complaint are different now. save(building, before, after, moves) -> Promise */
export function createResizer(world, { onChange, save }) {
  const { scene, camera, hud, core } = world;
  let building = null;
  let saved = null;              // floor plan on the server
  let draft = null;              // the one on screen
  let problem = null;
  let moves = [];                // furniture that the draft pushes aside: {room, it, to}
  let busy = false;
  let pulling = null;            // corner under the finger
  let asked = 0;
  let timer = 0;
  const caster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const point = new THREE.Vector3();
  const place = new THREE.Vector3();

  const material = (opacity) => new THREE.MeshBasicMaterial({ transparent: true, opacity, depthTest: false, depthWrite: false, toneMapped: false });
  const quad = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const edge = material(0.95);
  const area = material(0.13);
  const strip = (look) => {
    const m = new THREE.Mesh(quad, look);
    m.renderOrder = 5;
    m.frustumCulled = false;
    outline.add(m);
    return m;
  };
  const outline = new THREE.Group();
  const floor = strip(area);
  const sides = Array.from({ length: 4 }, () => strip(edge));
  const inner = [];              // walls between the rooms
  outline.visible = false;
  scene.add(outline);
  const marks = [];

  const corners = Object.keys(CORNERS).map((id) => {
    const node = el("button", { type: "button", class: "w3-corner", hidden: true, title: NAMES[id], "aria-label": `${NAMES[id]}; ok tuşlarıyla da taşınır`, dataset: { corner: id } }, glyph("resize"));
    node.addEventListener("pointerdown", (e) => {
      if (busy || e.button) return;
      e.preventDefault();
      node.setPointerCapture(e.pointerId);
      node.focus({ preventScroll: true });
      pulling = id;
      clearTimeout(timer);
    });
    node.addEventListener("pointermove", (e) => { if (pulling === id) pull(id, e.clientX, e.clientY); });
    node.addEventListener("pointerup", () => { if (pulling === id) { pulling = null; settle(); } });
    node.addEventListener("pointercancel", () => { if (pulling === id) { pulling = null; reset(); } });
    node.addEventListener("keydown", (e) => {
      const d = { ArrowLeft: [-0.5, 0], ArrowRight: [0.5, 0], ArrowUp: [0, -0.5], ArrowDown: [0, 0.5] }[e.key];
      if (!d || busy) return;
      e.preventDefault();
      e.stopPropagation();
      const [sx, sz] = CORNERS[id];
      change(stretched(draft, id, (sx > 0 ? draft.max_x : draft.min_x) + d[0], (sz > 0 ? draft.max_z : draft.min_z) + d[1], narrowest(building)));
      clearTimeout(timer);
      timer = setTimeout(settle, 900);
    });
    hud.root.append(node);
    return { id, node };
  });

  const shownFloor = () => building.floors[world.topview.floor] || building.floors[0];
  const height = () => shownFloor()?.y ?? 0;

  function pull(id, clientX, clientY) {
    const box = world.dom.getBoundingClientRect();
    ndc.set(((clientX - box.left) / box.width) * 2 - 1, 1 - ((clientY - box.top) / box.height) * 2);
    caster.setFromCamera(ndc, camera);
    const { origin, direction } = caster.ray;
    if (direction.y > -0.02) return;
    const t = (height() - origin.y) / direction.y;
    change(stretched(draft, id, origin.x + direction.x * t - building.x, origin.z + direction.z * t - building.z, narrowest(building)));
  }
  function change(next) {
    if (samePlan(next, draft)) return;
    draft = next;
    tryOut();
  }
  function tryOut() {
    moves = makeWay(building, draft);
    problem = noPlace(moves);
    draw();
    onChange();
    ask();
  }
  let wait = 0;
  function ask() {
    clearTimeout(wait);
    const mine = ++asked;
    if (problem) return;
    wait = setTimeout(async () => {
      try {
        const answer = await world.api("/api/gui/layout/building/validate", { building_id: building.id, ...draft });
        if (mine !== asked || !building) return;
        // The server judges by where things stand now. If some move aside, only what it says about the house still holds.
        problem = answer.valid || (moves.length && OF_A_THING.test(answer.reason)) ? null : plainReason(answer.reason);
      } catch (error) {
        if (mine !== asked || !building) return;
        problem = error.message;
      }
      draw();
      onChange();
    }, 70);
  }
  function reset() {
    asked += 1;
    clearTimeout(wait);
    clearTimeout(timer);
    draft = { ...saved };
    moves = [];
    problem = null;
    draw();
    onChange();
  }
  /** The corner was let go: keep the new size, or go back if it does not work. */
  async function settle() {
    if (!building || samePlan(draft, saved)) return;
    const mine = building;
    const before = saved;
    const after = draft;
    clearTimeout(wait);
    asked += 1;
    busy = true;
    onChange();
    try {
      if (problem) throw new Error(problem);
      await save(mine, before, after, moves);
      if (building === mine) { saved = after; moves = []; }
    } catch (error) {
      world.toast(plainReason(error.message), "error", 6000);
      if (building === mine) reset();
    }
    busy = false;
    if (building) onChange();
  }

  function draw() {
    if (!building) return;
    const x0 = building.x + draft.min_x;
    const x1 = building.x + draft.max_x;
    const z0 = building.z + draft.min_z;
    const z1 = building.z + draft.max_z;
    const line = camera.position.distanceTo(point.set(building.x, 0, building.z)) * LINE;
    const y = height() + 0.02;
    const put = (mesh, x, z, w, d) => { mesh.position.set(x, y, z); mesh.scale.set(w, 1, d); };
    put(floor, (x0 + x1) / 2, (z0 + z1) / 2, x1 - x0, z1 - z0);
    put(sides[0], (x0 + x1) / 2, z0, x1 - x0 + line, line);
    put(sides[1], (x0 + x1) / 2, z1, x1 - x0 + line, line);
    put(sides[2], x0, (z0 + z1) / 2, line, z1 - z0);
    put(sides[3], x1, (z0 + z1) / 2, line, z1 - z0);
    const between = shares(building, shownFloor()?.index ?? 0).slice(1);
    while (inner.length < between.length) inner.push(strip(edge));
    inner.forEach((m, i) => {
      m.visible = i < between.length;
      if (m.visible) put(m, x0 + (x1 - x0) * between[i].from, (z0 + z1) / 2, line * 0.6, z1 - z0);
    });
    const seen = moves.filter(({ room }) => room.floorIndex === world.topview.floor);
    while (marks.length < seen.length) marks.push(createFootprint(scene));
    marks.forEach((mark, i) => {
      if (!seen[i]) { mark.hide(); return; }
      const { room, it, to } = seen[i];
      const at = to || it;
      point.set(room.x + at.x, room.y, room.z + at.z);
      mark.show(it, { position: point, rotation: { y: (at.rot_y * Math.PI) / 180 } }, to ? "ok" : "bad", camera.position.distanceTo(point));
    });
    [edge, area].forEach(m => m.color.setHex(problem ? 0xff6a58 : samePlan(draft, saved) ? 0xffd48a : 0x77e2ab));
  }

  return {
    get building() { return building; },
    get busy() { return busy; },
    get problem() { return problem; },
    get size() { return draft ? planSize(draft) : ""; },
    /** Number of things that move aside. */
    get moving() { return moves.length; },
    get name() { return building ? pretty(building.name) : ""; },
    /** Shows the corners of a building and moves the camera above it. */
    open(b) {
      const { player } = world;
      building = b;
      saved = plain(b.data.floorplan);
      draft = { ...saved };
      moves = [];
      problem = null;
      player.setCamMode("topdown");
      Object.assign(player.top, {
        x: b.x + (saved.min_x + saved.max_x) / 2, z: b.z + (saved.min_z + saved.max_z) / 2, follow: false,
        dist: Math.max(18, Math.min(60, Math.max((saved.max_x - saved.min_x) / Math.min(1.4, camera.aspect), saved.max_z - saved.min_z) * 1.5 + 6)),
      });
      outline.visible = true;
      draw();
      onChange();
    },
    /** The city has been drawn anew: the same building with its walls of now, or undefined if it is gone. */
    renew(b) {
      if (!b) { this.close(); return; }
      const was = saved;
      building = b;
      saved = plain(b.data.floorplan);
      if (pulling) {
        draft = rebased(draft, was, saved);
        tryOut();
        return;
      }
      draft = { ...saved };
      moves = [];
      problem = null;
      draw();
    },
    close() {
      building = null;
      pulling = null;
      asked += 1;
      clearTimeout(wait);
      clearTimeout(timer);
      outline.visible = false;
      marks.forEach(mark => mark.hide());
      corners.forEach(({ node }) => { node.hidden = true; });
    },
    update() {
      if (!building) return;
      draw();
      for (const { id, node } of corners) {
        const [sx, sz] = CORNERS[id];
        const at = onScreen(world, point.set(building.x + (sx > 0 ? draft.max_x : draft.min_x), height(), building.z + (sz > 0 ? draft.max_z : draft.min_z)), place);
        node.hidden = !at || world.player.camMode !== "topdown";
        if (node.hidden) continue;
        const x = Math.min(core.size.x - 22, Math.max(22, at.x));
        const y = Math.min(core.size.y - 22, Math.max(22, at.y));
        node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      }
    },
    dispose() {
      this.close();
      corners.forEach(({ node }) => node.remove());
      marks.forEach(mark => mark.dispose());
      scene.remove(outline);
      quad.dispose();
      edge.dispose();
      area.dispose();
    },
  };
}
