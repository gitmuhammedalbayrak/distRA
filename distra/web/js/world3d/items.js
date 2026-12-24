// The contents of the rooms: everything the city knows about (desks, cabinets, papers, decoration, task boards), the
// chairs and small things that belong to them, and what follows from it: places to sit, things to click on, things one
// cannot walk through, lamps. items/arrange.js decides where everything stands, items/batch.js joins it into few
// meshes; this file keeps the rooms in step with the city and draws only those that can be seen.
import { arrange, LISTS, thingOf, thingsOf } from "./items/arrange.js";
import { createBatcher } from "./items/batch.js";
import { inward, outward } from "./items/plane.js";
import { roomFrame } from "./items/room.js";
import { roomsInSight } from "./items/sight.js";
import { FLOOR_H } from "./layout.js";

export { deskSide } from "./items/arrange.js";

const NEAR = 5;                 // metres up to which the furniture of a room is drawn with all details
const PLAIN = 13;               // from here on only its shapes and colours
const REACH = { low: 15, medium: 25, high: 34 };  // rooms are open to the street up to this distance (buildings/views.js)
const AHEAD = 8;                // rooms get their furniture this much earlier
const CLOSE = 12;               // and all its details from here on
const PATIENCE = 3000;          // milliseconds after which nobody waits for the picture of a room any longer

const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);

/** Distance in the plane from a point to a room or a building with its stairs. */
const distanceTo = (r, p) => Math.hypot(Math.max(r.minX - p.x, 0, p.x - (r.stairs || r).maxX), Math.max(r.minZ - p.z, 0, p.z - r.maxZ));
/** All that one sees of the things in a room; a new picture is needed only when this text changes. */
const looksOf = things => JSON.stringify(things, (key, v) => (key === "data" ? v && [v.pano, v.zarf_yuzu] : key === "chairs" ? undefined : v));

export function createItems(world) {
  const { plan, furniture } = world;
  const reach = REACH[world.quality.settings.name];
  const root = new THREE.Group();
  root.name = "items";
  world.scene.add(root);
  const batcher = createBatcher(world);
  const unseen = new THREE.MeshBasicMaterial();
  const byId = new Map();
  const seats = new Map();
  const views = new Map();       // room id -> what is known and drawn of a room
  let facts = () => null;        // of the models; known once the furniture is ready
  let colliders = [];
  let lamps = [];
  let boards = [];
  let hits = [];
  let topFloor = null;           // floor that the view from above shows
  let above = false;
  let cut = false;               // and are the walls cut there?
  let gone = false;
  let busy = false;              // rooms nearby are being drawn
  let stocked = false;           // the models of all rooms are loaded or on their way
  let started = null;
  const ready = new Promise((resolve) => { started = resolve; });

  // --- what a room holds ------------------------------------------------------------------------------------------------
  function hitBox(parent, t, target, grow = 0) {
    const mesh = new THREE.Mesh(box, unseen);
    mesh.visible = false;        // rays still find it
    mesh.scale.set(Math.max(0.12, t.w + grow), Math.max(0.05, t.h + grow), Math.max(0.12, t.d + grow));
    mesh.position.y = t.stands === "wall" ? -t.h / 2 : -grow / 2;
    if (target) mesh.userData.target = target;
    parent.add(mesh);
    return mesh;
  }

  function place(object, room, t) {
    object.position.set(room.x + t.x, room.y + t.y, room.z + t.z);
    object.rotation.y = t.rot;
  }

  /** The entry of an item in byId; it stays the same object as long as the item exists. */
  function itemFor(view, t) {
    const { room } = view;
    const old = byId.get(t.id);
    const item = old || { id: t.id, group: new THREE.Group() };
    const d = t.data;
    Object.assign(item, {
      kind: t.kind, name: d.name, roomId: room.id, floorIndex: room.floorIndex, modelId: t.model, material: t.finish, surface: t.stands, supportId: t.on,
      x: d.x, y: d.y || 0, z: d.z, rotY: d.rot_y || 0, width: d.width, depth: d.depth, height: d.height, data: d,
    });
    if (!old) {
      item.group.name = `${t.kind} ${t.id}`;
      byId.set(t.id, item);
    }
    root.add(item.group);
    place(item.group, room, t);
    const own = view.layout.seats.filter(s => s.itemId === t.id).map(s => s.id);
    item.group.userData.target = {
      kind: t.kind === "decor" && own.length ? "koltuk" : t.kind, id: t.id, label: d.name || "", roomId: room.id, seats: own,
    };
    item.group.userData.loaded = view.loaded;
    item.box?.removeFromParent();
    item.box = hitBox(item.group, t, null, t.kind === "evrak" ? 0.05 : 0);
    return item;
  }

  /** Works out a room anew from its data. The picture follows in draw(). */
  function lay(view) {
    const { room } = view;
    const old = view.items;
    const layout = view.layout = arrange(view.frame, view.data, facts);
    const looks = looksOf(layout.things);
    if (looks !== view.looks) {
      view.looks = looks;
      view.stale = true;
      if (!view.finish) {
        view.loaded = new Promise((resolve) => {
          const late = setTimeout(resolve, PATIENCE);
          view.finish = () => { clearTimeout(late); resolve(); };
        });
      }
    }
    /** Where keys or mouse of a desk lie, for the hands of whoever sits there; null if it has none. */
    const tool = ({ deskId }, model) => {
      const t = layout.things.find(k => k.on === deskId && model.test(k.model));
      return t ? { x: room.x + t.x, z: room.z + t.z } : null;
    };
    for (const { id } of view.seats) if (seats.get(id)?.roomId === room.id) seats.delete(id);     // its desk may be in the next room by now
    view.seats = layout.seats.map(s => ({
      ...s, roomId: room.id, x: room.x + s.x, y: room.y, z: room.z + s.z, approach: { x: room.x + s.approach.x, z: room.z + s.approach.z },
      ...(s.desk && { keys: tool(s, /^ek-(klavye|laptop)$/), mouse: tool(s, /^ek-fare$/) }),
    }));
    view.seats.forEach(s => seats.set(s.id, s));
    view.items = layout.things.filter(t => t.data).map(t => itemFor(view, t));
    for (const item of old) {
      if (view.items.includes(item) || item.roomId !== room.id) continue;
      item.group.removeFromParent();
      byId.delete(item.id);
    }
    view.extra.clear();
    for (const t of layout.things) {
      const own = layout.seats.find(s => s.id === `${t.with}:${t.first}`);
      if (t.data || t.kind !== "chair" || !own) continue;
      place(hitBox(view.extra, t, { kind: "koltuk", id: t.with, label: own.label, roomId: room.id, seats: [own.id] }), room, t);
    }
    view.boxes = [...view.items.map(item => item.box), ...view.extra.children];
    root.updateMatrixWorld(true);
    view.solids = layout.solids.map(b => ({ minX: b.minX + room.x, maxX: b.maxX + room.x, minZ: b.minZ + room.z, maxZ: b.maxZ + room.z, yMin: room.y, yMax: room.y + b.h, roomId: room.id }));
    view.lamps = layout.things.filter(t => facts(t.model)?.light).map((t) => {
      const l = facts(t.model).light;
      const p = outward(t, l.x || 0, l.z || 0);
      return { x: room.x + p.x, y: room.y + t.y + l.y, z: room.z + p.z, color: l.color, intensity: l.intensity, distance: l.distance };
    });
  }

  function gather() {
    const all = [...views.values()];
    colliders = all.flatMap(v => v.solids);
    lamps = all.flatMap(v => v.lamps);
    boards = [...byId.values()].filter(i => i.kind === "gorev_panosu").map(i => ({ id: i.id, room: i.roomId, group: i.group }));
    hits = all.filter(v => v.shown).flatMap(v => v.boxes);
  }

  /**
   * New data of a room. The server tells one room after the other, but a thing is in one room only: what these data hold is
   * gone from all other rooms at once.
   */
  function renew(view, data) {
    view.data = data;
    const ids = new Set(thingsOf(data).map(t => t.id));
    const others = [...views.values()].filter(v => v !== view && v.items.some(i => ids.has(i.id)));
    lay(view);
    for (const other of others) {
      const left = Object.keys(LISTS).map(list => [list, (other.data[list] || []).filter(d => !ids.has(d.id))]);
      other.data = { ...other.data, ...Object.fromEntries(left) };
      lay(other);
    }
    gather();
  }

  /**
   * Puts a thing to another place before the server has confirmed it; what lies on it comes along. Like after
   * rebuildRoom(), `group.userData.loaded` of the item tells when the picture shows it.
   */
  function moveVisual(id, { x, y, z, rotY, roomId, supportId }) {
    const item = byId.get(id);
    if (!item) return;
    const from = views.get(item.roomId);
    const to = views.get(roomId) || from;
    const next = { ...item.data, x: x ?? item.x, y: y ?? item.y, z: z ?? item.z, rot_y: rotY ?? item.rotY };
    if (supportId !== undefined) next.support_id = supportId;
    const [was, is] = [thingOf(item.data), thingOf(next)];
    const carried = (d) => {
      const p = inward(was, d);
      return { ...d, ...outward(is, p.x, p.z), y: d.y + is.y - was.y, rot_y: (d.rot_y || 0) + next.rot_y - (item.data.rot_y || 0) };
    };
    const data = { ...to.data };
    for (const list of Object.keys(LISTS)) {
      const going = (from.data[list] || []).filter(d => d.id === id || d.support_id === id);
      data[list] = [...(data[list] || []).filter(d => !going.includes(d)), ...going.map(d => (d.id === id ? next : carried(d)))];
    }
    renew(to, data);
  }

  // --- what is drawn ------------------------------------------------------------------------------------------------------
  /** A picture stays in memory as long as somebody carries a part of it around. */
  function release(form) {
    form.users -= 1;
    if (!form.users) form.dispose();
  }
  function drop(view) {
    if (!view.form) return;
    view.form.group.removeFromParent();
    release(view.form);
    view.form = null;
  }

  /** Joins the furniture of a room and puts it in place of the old picture once it is complete. */
  async function draw(view) {
    view.stale = false;
    const { looks, room, seats: places, layout: { things } } = view;
    const detailed = view.distance < CLOSE;
    const form = await batcher.draw(things, { detailed, urgent: () => !world.unseen && view.shown && !(view.form && !view.finish) });
    form.detailed = detailed;
    form.group = new THREE.Group();
    form.group.position.set(room.x, room.y, room.z);
    form.group.add(form.near, form.far, ...(form.shade ? [form.shade] : []));
    form.things = things;
    form.seats = places;
    form.hidden = new Set();
    form.users = 1;
    if (!gone) await world.core.compile(form.group);   // the page would stand still at the first picture of a new surface
    if (gone) { form.dispose(); return; }
    drop(view);
    view.form = form;
    detail(view);
    mask(view);
    root.add(form.group);
    form.group.updateMatrixWorld(true);
    if (looks === view.looks) { view.finish?.(); view.finish = null; }
  }
  async function attempt(view) {
    view.busy = true;
    await draw(view).catch(err => console.warn("items", view.room.label, err));
    view.busy = false;
  }

  /** Draws the rooms that need a new picture: all that are seen at once, then those nearby one after the other. */
  async function work() {
    const all = [...views.values()];
    const waiting = () => all.filter(v => v.stale && !v.busy && (v.shown || v.distance < reach + AHEAD)).sort((a, b) => a.distance - b.distance);
    await Promise.all(waiting().filter(v => v.shown).map(attempt));
    if (all.some(v => v.shown && v.busy)) return;          // an earlier call is still at it and goes on from here
    started();
    if (busy) return;
    busy = true;
    for (let [next] = waiting(); next && !gone; [next] = waiting()) await attempt(next);
    busy = false;
    if (!stocked) stock();
  }

  /** One can jump into any room: when all rooms nearby are done, the models of the others are loaded too. */
  async function stock() {
    stocked = true;
    const kinds = new Map([...views.values()].flatMap(v => v.layout.things).map(t => [`${t.model} ${t.finish}`, t]));
    for (const t of kinds.values()) if (!gone) await batcher.fetch(t);
  }

  /** Shows the near or the far version. */
  function detail(view) {
    const { form } = view;
    if (!form) return;
    form.group.visible = view.shown;
    form.near.visible = form.detailed && !above && view.away < NEAR + (form.near.visible ? 0.8 : 0);
    form.far.visible = !form.near.visible;
    const plain = !above && view.away > PLAIN;
    form.far.children.forEach((m) => { m.visible = !(plain && m.userData.picture); });
    if (form.shade) form.shade.visible = !plain;
    if (form.near.visible) batcher.setClock(form);
  }

  /** Takes a thing out of the joined meshes or puts it back. */
  function hide(form, id, on) {
    form.hidden[on ? "add" : "delete"](id);
    for (const mesh of [...form.near.children, ...form.far.children, form.shade]) {
      const index = mesh?.geometry.index;
      for (const span of mesh?.userData.spans || []) {
        if (span.id !== id) continue;
        span.kept ||= index.array.slice(span.start, span.start + span.count);
        if (on) index.array.fill(0, span.start, span.start + span.count);
        else index.array.set(span.kept, span.start);
        index.needsUpdate = true;
      }
    }
  }

  /**
   * Leaves out what is no longer in the room and what somebody carries around (the edit mode hides its group), with all
   * that belongs to it. On cut walls nothing hangs but what one uses in the view from above: task boards, and in edit mode
   * the pictures.
   */
  function mask({ form, room }) {
    if (!form) return;
    const inAir = t => cut && (t.hung || (t.stands === "wall" && t.kind !== "gorev_panosu" && !world.edit?.active));
    const away = new Set();
    for (const t of form.things) {
      const item = t.data && byId.get(t.id);
      if (t.data && !(item?.roomId === room.id && item.group.visible)) away.add(t.id);
    }
    if (!away.size && !form.hidden.size && !cut) return;
    for (const t of form.things) {
      const off = away.has(t.id) || away.has(t.on) || away.has(t.with) || Boolean(inAir(t));
      if (off !== form.hidden.has(t.id)) hide(form, t.id, off);
    }
  }

  /**
   * A copy of a thing with all that belongs to it, to carry around: what stands on it and the chairs at it keep their places,
   * and whoever sits on one goes along. `group` stands where the thing stands. The copy is cut out of the picture of the
   * room, so it is there at once; only if that does not show all of it yet, `loaded` waits for the next one.
   */
  function copyOf(id) {
    const item = byId.get(id);
    const group = new THREE.LOD();
    group.position.copy(item.group.position);
    group.rotation.copy(item.group.rotation);
    const hidden = new Set();
    const belongs = t => t.id === id || t.on === id || t.with === id;
    const all = views.get(item.roomId).layout.things.filter(belongs).map(t => t.id);
    let form = null;             // the picture from which it is cut
    let part = null;
    let home = null;             // where it stands there,
    let chairs = [];             // and its seats
    let place = "";              // to which they were brought last,
    let first = null;            // and what the first of them is there
    let ended = false;

    /** What has just been moved to another room is still in the picture of the old one. */
    const pictureWith = ids => [views.get(item.roomId), ...views.values()].map(v => v.form)
      .find(f => f && ids.every(i => f.things.some(t => t.id === i)));
    function take(from) {
      if (!from || ended) return;
      form = from;
      form.users += 1;
      const things = form.things.filter(t => belongs(t) && !hidden.has(t.id));
      part = Object.assign(batcher.cut(form, new Set(things.map(t => t.id))), { hidden });
      const own = things.find(t => t.id === id);
      const middle = inward(own, { x: 0, z: 0 });            // of the room, seen from the thing
      for (const o of [part.near, part.far, part.shade]) {
        o?.position.set(middle.x, -own.y, middle.z);
        o?.rotation.set(0, -own.rot, 0);
        o?.updateMatrix();
      }
      if (part.near.children.length) group.addLevel(part.near, 0);
      group.addLevel(part.far, group.levels.length && CLOSE);
      if (part.shade) group.add(part.shade);
      const { x, y, z } = form.group.position;
      home = { x: x + own.x, y: y + own.y, z: z + own.z, rot: own.rot };
      chairs = form.seats.filter(s => s.itemId === id);
    }

    const now = pictureWith(all);
    take(now);
    return {
      group,
      loaded: now ? Promise.resolve() : item.group.userData.loaded.then(() => take(pictureWith(all) || pictureWith([id]))),
      /** Brings the seats to where the group is now. The room may have been laid out anew since the last time. */
      carry() {
        if (ended || !chairs.length || byId.get(id) !== item) return;
        const { position: { x, y, z }, rotation: { y: rot } } = group;
        const here = [x, y, z, rot].join();
        if (here === place && seats.get(first.id) === first) return;
        const along = (p) => {
          const own = inward(home, p);
          return outward({ x, z, rot }, own.x, own.z);
        };
        for (const s of chairs) {
          seats.set(s.id, {
            ...s, ...along(s), roomId: item.roomId, y: s.y + y - home.y, yaw: s.yaw + rot - home.rot, approach: along(s.approach),
            keys: s.keys && along(s.keys), mouse: s.mouse && along(s.mouse),
          });
        }
        item.group.position.set(x, y, z);
        item.group.rotation.y = rot;
        place = here;
        first = seats.get(chairs[0].id);
      },
      /** These things are taken off it. */
      leaveOut(ids) { ids.forEach(i => (part ? hide(part, i, true) : hidden.add(i))); },
      /** More than once does no harm. */
      dispose() {
        if (ended) return;
        ended = true;
        if (!part) return;
        part.dispose();
        release(form);
        const view = views.get(item.roomId);
        if (chairs.length && byId.get(id) === item) renew(view, view.data);      // the seats go back to their room
      },
    };
  }

  // --- which rooms are seen ---------------------------------------------------------------------------------------------------
  /** Metres that each visible room is away: {room id: metres}. */
  function sight(eye) {
    const { buildings } = plan;
    if (above) return Object.fromEntries(buildings.flatMap(b => b.rooms.filter(r => r.floorIndex === Math.min(topFloor, b.floors.length - 1)).map(r => [r.id, 0])));
    const here = buildings.find(b => b.rooms.length && distanceTo(b, eye) < 0.3 && eye.y < b.height + 1);   // one that has just been begun has none
    if (!here) {
      const open = buildings.filter(b => distanceTo(b, eye) < reach + 1);
      return Object.fromEntries(open.flatMap(b => b.rooms.map(r => [r.id, Math.hypot(distanceTo(r, eye), Math.max(0, r.y - eye.y))])));
    }
    // On the stairs one sees two storeys, else only the one on which one stands.
    const onStairs = here.stairs && eye.x > here.maxX + 0.2;
    const mine = Math.max(0, Math.min(here.floors.length - 1, Math.floor((eye.y - here.floors[0].y + 0.1) / FLOOR_H)));
    const storeys = here.floors.filter(f => (onStairs ? Math.abs(f.y + 1.6 - eye.y) < FLOOR_H + 0.4 : f.index === mine));
    return Object.assign({}, ...storeys.map(f => roomsInSight(here, f.index, eye)));
  }

  function look(eye) {
    const seen = sight(eye);
    let changed = false;
    for (const view of views.values()) {
      const shown = view.room.id in seen;
      changed ||= shown !== view.shown;
      Object.assign(view, { shown, away: seen[view.room.id], distance: distanceTo(view.room, eye) + Math.abs(eye.y - view.room.y - 1.7) });
      detail(view);
      if (view.form && !view.form.detailed && !view.busy && view.distance < CLOSE) view.stale = true;
      if (!view.form || shown || view.distance < reach + 2 * AHEAD) continue;
      drop(view);
      view.stale = true;
    }
    if (changed) gather();
    work();
  }

  for (const building of plan.buildings) {
    for (const room of building.rooms) {
      const view = {
        room, frame: roomFrame(plan, room), data: room.data, looks: "", layout: null, items: [], seats: [], boxes: [], solids: [], lamps: [], extra: new THREE.Group(),
        form: null, stale: false, busy: false, finish: null, loaded: null, shown: false, away: Infinity, distance: Infinity,
      };
      views.set(room.id, view);
      root.add(view.extra);
      lay(view);
    }
  }
  gather();
  let known = false;
  let nextLook = 0;
  const seenFrom = new THREE.Vector3();
  furniture.ready.then(() => {
    if (gone) return;
    facts = furniture.info;
    known = true;
    views.forEach(lay);          // now the chairs, seats and lamps are known too
    gather();
    world.furnitureChanged?.();
    views.forEach(v => world.people?.roomChanged(v.room.id));
  }).catch(() => started());

  return {
    byId, seats, ready,
    get hitTargets() { return hits; },
    get colliders() { return colliders; },
    get lamps() { return lamps; },
    get boards() { return boards; },
    /** Is this place (world coordinates) of a room free to stand on? */
    isFree(roomId, x, z) {
      const view = views.get(roomId);
      return !!view && view.layout.ways.toDoor(x - view.room.x, z - view.room.z) < Infinity;
    },
    /** Is the furniture of this room in the picture? Whoever sits there waits for it. */
    shows: (roomId) => views.get(roomId)?.form?.group.visible ?? !known,
    /** New data of a room from the server. */
    rebuildRoom(roomId, data) {
      if (views.has(roomId)) renew(views.get(roomId), data);
    },
    moveVisual,
    copyOf,
    /** What a room holds as one sees it: the lists of the server with the moves that it has not confirmed yet. */
    dataOf: (roomId) => views.get(roomId)?.data || {},
    /** View from above: {floor} shows this floor of every building, {floor: null} ends it; cutaway: are the walls cut there? */
    setView({ floor = null, cutaway = true } = {}) {
      above = floor !== null;
      cut = above && cutaway;
      topFloor = floor;
      nextLook = 0;
    },
    update(dt, now, eye) {
      if (known && (now >= nextLook || eye.distanceTo(seenFrom) > 2)) {   // after a jump nobody waits
        nextLook = now + 150;
        look(seenFrom.copy(eye));
      }
      for (const view of views.values()) if (view.shown) mask(view);
    },
    dispose() {
      gone = true;
      views.forEach((view) => { drop(view); view.finish?.(); });
      batcher.dispose();
      unseen.dispose();
      root.removeFromParent();
    },
  };
}
