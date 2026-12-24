// What the E key and a click do: finds the thing one looks at (or stands next to), shows what can be done with it,
// walks there if it is out of reach, and walks to a clicked spot on the floor.
import { yawTo } from "./body.js";
import { finePointer } from "./glyphs.js";

const REACH = 2.3;           // metres from the body to the edge of a thing
const EVERY = 90;            // ms between two looks

/** Picks what somebody at `me` {x, z, yaw} most likely means among things {x, z, radius} without aiming. */
export function nearestThing(me, things) {
  let best = null;
  let score = Infinity;
  for (const t of things) {
    const dx = t.x - me.x;
    const dz = t.z - me.z;
    const gap = Math.max(0, Math.hypot(dx, dz) - t.radius);
    if (gap > 1.15) continue;
    const off = Math.abs(Math.atan2(Math.sin(yawTo(dx, dz) - me.yaw), Math.cos(yawTo(dx, dz) - me.yaw)));
    if (off > 1.15 && gap > 0.25) continue;
    const s = gap + off * 0.7;
    if (s < score) { score = s; best = t; }
  }
  return best;
}

/** Middles of the doors around a point that are locked for me; empty: there is no room behind them yet. */
export function lockedDoors(plan, { x, z }) {
  const around = plan.houses.filter(b => x > b.minX - 3 && x < b.maxX + 3 && z > b.minZ - 3 && z < b.maxZ + 3);
  return around.flatMap(b => b.walls).flatMap(w => w.openings.filter(o => o.locked)
    .map(o => ({ ...(w.axis === "x" ? { x: o.at, z: w.at } : { x: w.at, z: o.at }), y: w.y, empty: !!o.empty })));
}

export function createInteract(world) {
  const { camera, dom, bus, input, plan } = world;
  const handlers = new Map();
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const mouse = { x: 0, y: 0, inside: false };
  const offs = [];
  let current = null;         // {target, handler, entry, x, y, z, radius}
  let nextLook = 0;

  const targetOf = (object) => {
    for (let o = object; o; o = o.parent) if (o.userData.target) return o.userData.target;
    return null;
  };
  function objects() {
    const list = [...(world.items?.hitTargets || []), ...(world.buildings?.hitTargets || []), ...(world.nature?.hitTargets || []), ...(world.companion?.hitTargets || [])];
    if (world.nature?.busStop?.hit) list.push(world.nature.busStop.hit);
    for (const e of world.people?.list() || []) if (e.human && e.distance < 30) list.push(e.human.hit);
    return list;
  }

  /** Everything the prompt needs to know about a target; null if nothing can be done with it. */
  function describe(target, point) {
    const handler = handlers.get(target?.kind);
    if (!handler) return null;
    const entry = target.kind === "person" || target.kind === "agent" ? world.people.list().find(e => e.key === target.id) || null : null;
    const item = world.items?.byId.get(target.id);
    const at = entry || (item ? worldPlace(item) : point) || point;
    if (!at) return null;
    const size = item ? Math.max(item.width, item.depth) / 2 : target.kind === "transit_stop" ? 1.6 : 0.3;
    return { target, handler, entry, x: at.x, y: at.y ?? 0, z: at.z, radius: size };
  }
  function worldPlace(item) {
    const r = plan.rooms[item.roomId];
    return { x: r.x + item.x, y: r.y, z: r.z + item.z };
  }
  const gapTo = (thing) => {
    const p = world.player.position;
    return Math.max(0, Math.hypot(thing.x - p.x, thing.z - p.z) - thing.radius);
  };
  const sameFloor = (thing) => Math.abs(thing.y - world.player.position.y) < 1.7;

  function aim(e) {
    if (e) {
      const box = dom.getBoundingClientRect();
      ndc.set(((e.clientX - box.left) / box.width) * 2 - 1, 1 - ((e.clientY - box.top) / box.height) * 2);
    } else ndc.set(0, 0);
    ray.setFromCamera(ndc, camera);
  }
  function pick() {
    const above = world.player.camMode === "topdown";
    for (const hit of ray.intersectObjects(objects(), true)) {
      const target = targetOf(hit.object);
      if (!target) continue;
      // Walls hide what is in other rooms.
      if (!above && (target.roomId ?? null) !== world.player.roomId && target.kind !== "transit_stop") continue;
      const thing = describe(target, hit.point);
      if (thing?.handler.label(thing.target, thing.entry)) return { thing, point: hit.point };    // a vase hides no desk
    }
    return null;
  }

  function look() {
    const { player } = world;
    if (world.hud.panelOpen || world.edit?.active || player.camMode === "topdown" || player.walking) return null;
    const free = document.pointerLockElement !== dom && player.camMode === "tps";
    let thing = null;
    if (!free || mouse.inside) {
      aim(free ? { clientX: mouse.x, clientY: mouse.y } : null);
      thing = pick()?.thing || null;
      if (thing && (gapTo(thing) > REACH || !sameFloor(thing))) thing = null;
    }
    if (thing) return thing;
    if (player.seat) {
      // From a chair one reaches the desk it belongs to; everything else has to be looked at.
      const desk = world.items.byId.get(player.seat.deskId);
      const mine = desk && describe(desk.group.userData.target);
      return mine && mine.handler.label(mine.target) ? mine : null;
    }
    const around = [];
    const add = (target, point) => {
      const t = describe(target, point);
      if (t && sameFloor(t) && t.handler.label(t.target, t.entry)) around.push(t);
    };
    for (const item of world.items?.byId.values() || []) {
      if (item.roomId === player.roomId && item.group?.userData.target) add(item.group.userData.target);
    }
    for (const e of world.people.list()) if (e.roomId === player.roomId && e.human) add(e.human.hit.userData.target);
    for (const door of lockedDoors(plan, player.position)) add({ kind: "locked_door", empty: door.empty }, door);
    if (!player.roomId && world.nature) {
      const { busStop, hitTargets } = world.nature;
      if (busStop) add(busStop.hit.userData.target, busStop.object.position);
      hitTargets.forEach(bench => add(bench.userData.target, bench.position));
    }
    return nearestThing({ x: player.position.x, z: player.position.z, yaw: player.camMode === "fps" ? player.yaw : player.body.yaw }, around);
  }

  /** What the hint names: the thing in front of me, or getting up. */
  function use() {
    if (current) run(current);
    else if (world.player.seat) world.player.stand();
  }
  function show() {
    const { hud, player } = world;
    const label = current?.handler.label(current.target, current.entry);
    hud.crosshair.classList.toggle("on", !!label);
    const list = label ? [["E", label, use]] : [];
    if (player.seat) list.push([label ? "Boşluk" : "E", "Kalk", () => player.stand()]);
    hud.prompt(hud.panelOpen ? [] : finePointer() ? list.map(([key, text]) => [key, text]) : list);
  }

  async function run(thing) {
    const { player } = world;
    if (gapTo(thing) > REACH * 0.75 || !sameFloor(thing)) {
      // Too far away: go there first, as close as one can stand.
      if (!thing.handler.goes) {
        await player.walkTo(thing, { reach: thing.radius + 1.2 });
        if (gapTo(thing) > REACH) return;
        player.body.yaw = yawTo(thing.x - player.position.x, thing.z - player.position.z);
      }
    }
    thing.handler.run(thing.target, thing.entry);
  }

  // --- a spot on the floor -------------------------------------------------------------------------------------
  const marker = new THREE.Mesh(
    new THREE.RingGeometry(0.17, 0.23, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffe2ab, transparent: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }),
  );
  marker.visible = false;
  world.scene.add(marker);

  function floorPoint() {
    const { player } = world;
    const { origin, direction } = ray.ray;
    const room = plan.rooms[player.roomId];
    const y = room ? room.y : world.terrain(player.position.x, player.position.z);
    if (direction.y > -0.03) return null;
    const t = (y - origin.y) / direction.y;
    if (t > 90 || t < 0) return null;
    if (player.camMode !== "topdown" && world.walls.ray(origin, direction, t, 0.02) < t - 0.25) return null;
    return { x: origin.x + direction.x * t, y, z: origin.z + direction.z * t };
  }
  async function goTo(point) {
    marker.position.set(point.x, point.y + 0.03, point.z);
    marker.visible = true;
    marker.material.opacity = 0.9;
    await world.player.walkTo(point, { reach: 0.9 });
    if (marker.position.x === point.x && marker.position.z === point.z) marker.visible = false;
  }

  const onMouse = (e) => { mouse.x = e.clientX; mouse.y = e.clientY; mouse.inside = e.pointerType === "mouse" && !e.buttons; };
  const onLeave = () => { mouse.inside = false; };
  dom.addEventListener("pointermove", onMouse);
  dom.addEventListener("pointerleave", onLeave);

  const interact = {
    get current() { return current; },
    /**
     * handler: {label(target, entry) -> text or null (nothing to do now), run(target, entry), goes}
     * goes: true if run() itself brings the person there (sitting down).
     */
    on(kind, handler) { handlers.set(kind, handler); return () => handlers.delete(kind); },
    /** Runs the action of an object as if one had clicked on it. */
    use(target) {
      const thing = describe(target, world.player.position);
      if (thing) run(thing);
      return !!thing;
    },
    /** A click; e: pointer event, or null while the mouse is locked. */
    click(e) {
      if (world.edit?.active || (world.hud.panelOpen && !e)) return;
      aim(e);
      const hit = pick();
      const floor = e ? floorPoint() : null;
      if (hit) run(hit.thing);
      else if (floor) goTo(floor);
    },
    update(dt, now) {
      if (marker.visible) marker.material.opacity = 0.55 + Math.sin(now / 160) * 0.3;
      if (now < nextLook) return;
      nextLook = now + EVERY;
      current = look();
      dom.style.cursor = current && mouse.inside ? "pointer" : "";
      show();
    },
    dispose() {
      offs.forEach(off => off());
      dom.removeEventListener("pointermove", onMouse);
      dom.removeEventListener("pointerleave", onLeave);
      world.scene.remove(marker);
      marker.geometry.dispose();
      marker.material.dispose();
    },
  };

  interact.on("locked_door", {
    label: ({ empty }) => (empty ? "Burada henüz oda yok" : "Kapı kilitli"),
    run: ({ empty }) => world.toast(empty ? "Burada henüz oda yok. Size aitse X ile düzenlemeyi açıp “Yapı” bölümünden ekleyebilirsiniz."
      : "Bu kapı size kapalı. İçeri yalnızca ev sahibinin izin verdikleri girebilir."),
  });

  // --- chairs --------------------------------------------------------------------------------------------------
  /** Free seat of a thing that is nearest to me. */
  function freeSeat(target) {
    const p = world.player.position;
    return (target.seats || []).map(id => world.items.seats.get(id)).filter(s => s && (!world.sync.seats.has(s.id) || world.sync.seats.get(s.id) === world.sync.you))
      .sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0] || null;
  }
  interact.on("koltuk", {
    goes: true,
    label: (t) => (freeSeat(t) ? (freeSeat(t).kind === "bed" ? "Yatağın kenarına otur" : "Otur") : "Burası dolu"),
    run: (t) => {
      const seat = freeSeat(t);
      if (seat) world.player.sit(seat.id);
      else world.toast("Burası dolu.");
    },
  });
  offs.push(input.bind("KeyE", use, { label: "Kullan, otur, konuş" }));
  offs.push(bus.on("ui:panel", () => { nextLook = 0; }));
  return interact;
}
