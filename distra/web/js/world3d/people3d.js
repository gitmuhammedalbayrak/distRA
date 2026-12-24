// Everybody else in the city. Live people (they have the 3D view open) are shown exactly where they are. Whose position
// has got lost stays where they were, and whoever is still on the way here is not shown: nobody stands at an invented
// place. Only AI staff and people who have been in a room for long without a position (they use the 2D pages or a program)
// follow a daily routine; it depends on nothing but their name and the server's clock, so that all viewers see the same
// thing at the same moment.
import { createBody, unmoved, yawTo } from "./body.js";
import { createTrack } from "./interp.js";
import { OUTER_T, floorAt, freeSpots, roomAt } from "./layout.js";
import { monotonic } from "./worldsync.js";

const SPAWN_AT = 60;       // metres: nearer people get a body, farther ones only exist in the list
const DROP_AT = 80;
const READS = 20000;       // ms: so long somebody reads after they said so

export function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  return (h ^ (h >>> 13)) >>> 0;
}
const chance = (...parts) => hash(parts.join("|")) / 4294967296;

/**
 * What somebody with a desk does at server time `now` (ms): mostly sits and works, now and then walks to one of
 * `count` places in the room and stands there for a while. Returns {sit: true} or {sit: false, spot: index}.
 */
export function routine(actor, now, count) {
  const h = hash(actor);
  const period = 95 + (h % 80);
  const t = now / 1000 + ((h >>> 9) % period);
  const cycle = Math.floor(t / period);
  const away = 16 + chance(actor, cycle, "away") * 16;
  if (!count || t - cycle * period < period - away) return { sit: true };
  return { sit: false, spot: Math.floor(chance(actor, cycle, "spot") * count) };
}

/**
 * Who is where: live positions and room lists merged into one entry per person. Somebody without a position is only in it
 * if they are AI staff, if they can stay where they were seen last (`lost`; stays(actor, roomId) tells that), or if the
 * city says that they have been in the room for long (`placeless`). Anybody else is on the way here, or their page is
 * still loading.
 */
export function mergePeople(presence, poses, me, rooms, stays = () => false) {
  const out = new Map();
  for (const [actor, pose] of poses) {
    if (actor === me || (pose.room_id && !rooms[pose.room_id])) continue;
    out.set(actor, { key: actor, actor, kind: pose.kind || "human", roomId: pose.room_id ?? null, masaId: null, working: false, live: true, lost: false });
  }
  for (const [roomId, people] of presence) {
    if (!rooms[roomId]) continue;
    for (const p of people) {
      if (p.actor === me) continue;
      const kind = p.actor_kind || "agent";
      const key = kind === "agent" ? `${roomId}|${p.actor}` : p.actor;
      const masaId = p.masa_id || null;
      const known = out.get(key);
      if (known?.live) known.masaId = masaId;
      if (known?.live || known?.lost) continue;
      const lost = kind !== "agent" && stays(p.actor, roomId);
      if (kind === "agent" || lost || p.placeless) out.set(key, { key, actor: p.actor, kind, roomId, masaId, working: !!p.working, live: false, lost });
    }
  }
  return out;
}

/**
 * Where somebody stands who is about to come into a room: before the front door, for the floors above on the landing of
 * the stairs. terrain(x, z): height of the ground.
 */
export function entranceTo(plan, room, terrain) {
  const { door, stairs, maxX, maxZ } = plan.buildings.find(b => b.id === room.buildingId);
  const at = room.floorIndex && stairs ? { x: maxX + 1.2, z: stairs.doorZ, yaw: Math.PI / 2 } : { x: door.x, z: maxZ + OUTER_T + 0.9, yaw: 0 };
  return { ...at, y: floorAt(plan, at.x, room.y, at.z, terrain) };
}

/**
 * Nobody should meet his double. people: [[key, look he would like]], in the order they came; looks: all there are.
 * Who comes first gets what he likes, the others the next look that is still free, if possible one that begins with the
 * same letter: "m04" is a man, "f04" a woman. taken: looks that others around them wear. Returns Map(key -> look).
 */
export function noDoubles(people, looks, taken = []) {
  const worn = new Set(taken);
  return new Map(people.map(([key, liked]) => {
    const from = Math.max(0, looks.indexOf(liked));
    const inTurn = [...looks.slice(from), ...looks.slice(0, from)];
    const free = inTurn.filter(l => !worn.has(l));
    const look = free.find(l => l[0] === inTurn[0][0]) || free[0] || inTurn[0];
    worn.add(look);
    return [key, look];
  }));
}

/**
 * Seats for the people of one room who do not steer their body themselves: first at their own desk, then
 * anywhere but in bed. taken: seat ids that others occupy. Returns Map(person key -> seat).
 */
export function assignSeats(people, seats, taken) {
  const out = new Map();
  const used = new Set(taken);
  const order = [...people].sort((a, b) => (a.key < b.key ? -1 : 1));
  const give = (p, list) => {
    const seat = list.find(s => !used.has(s.id));
    if (!seat || out.has(p.key)) return;
    used.add(seat.id);
    out.set(p.key, seat);
  };
  for (const p of order) give(p, seats.filter(s => p.masaId && s.deskId === p.masaId).sort((a, b) => b.desk - a.desk));
  for (const p of order) give(p, seats.filter(s => s.kind !== "bed" && !s.desk));
  return out;
}

/**
 * Where a position from the network is in the city on my screen. For a moment after somebody has built, two people see walls
 * at different places; pose.w tells how wide the room is for the other one. last: {before, move} from the bus, for the last
 * time that walls have moved here.
 */
export function placeOf(pose, plan, last = null) {
  const room = plan.rooms[pose.room_id];
  if (!room) return { x: pose.x, y: pose.y, z: pose.z };
  const inside = (r) => ({ x: r.x + pose.x, y: r.y + pose.y, z: r.z + pose.z });
  const more = (r) => (pose.w ? pose.w - (r.maxX - r.minX) : 0);
  const at = inside(room);
  if (Math.abs(more(room)) < 0.01) return at;
  const old = last?.before.rooms[pose.room_id];
  if (old && Math.abs(more(old)) < 0.01) return last.move(inside(old), pose.room_id) || at;
  return { ...at, x: Math.min(room.maxX - 0.4, at.x + more(room) / 2) };    // walls that I do not know yet; the left one is the same for both
}

export function createPeople(world) {
  const { plan, bus, sync, nav } = world;
  const entries = new Map();
  const leaving = new Set();     // staff who are no longer on the list, but still on their way out
  const offs = [];
  let dirty = true;
  let seatsDirty = true;

  // --- places in rooms -----------------------------------------------------------------------------------------
  const spotCache = new Map();
  /** A few places in a room where one stands naturally, spread out, the same for every viewer. */
  function spotsOf(roomId) {
    if (!spotCache.has(roomId)) {
      const room = plan.rooms[roomId];
      const out = [];
      for (const s of freeSpots(room, 0.5).sort((a, b) => chance(roomId, a.x, a.z) - chance(roomId, b.x, b.z))) {
        // items.js also sets chairs that are not in the data of the room.
        if (out.every(o => Math.hypot(o.x - s.x, o.z - s.z) > 1.4) && world.items.isFree(roomId, room.x + s.x, room.z + s.z)) out.push(s);
        if (out.length >= 9) break;
      }
      spotCache.set(roomId, out.map(s => ({ x: room.x + s.x, y: room.y, z: room.z + s.z, yaw: yawTo(-s.x || 0.01, -s.z) })));
    }
    return spotCache.get(roomId);
  }

  // --- live people ---------------------------------------------------------------------------------------------
  let walls = null;              // {before, move} of the last time that they moved
  const toWorld = (pose) => ({
    ...placeOf(pose, plan, walls), yaw: pose.yaw, ct: pose.ct,
    state: { mode: pose.mode || "stand", seat: pose.seat || null, roomId: pose.room_id ?? null },
  });
  function pushPose(entry, pose, arrived) {
    entry.track = entry.track || createTrack();
    entry.track.push(toWorld(pose), arrived);
    if (pose.look && pose.look !== entry.look) {
      entry.look = pose.look;
      entry.human?.setLook(pose.look);
    }
  }

  // --- looks ---------------------------------------------------------------------------------------------------
  const allLooks = () => world.humans.looks().map(l => l.id);
  /**
   * AI staff do not choose their look. The city lists them in the order they came, so all viewers see the same. Somebody
   * new does not look like me or another live person; whoever has a look keeps it when such a person comes.
   */
  function dressStaff() {
    const looks = allLooks();
    if (!looks.length) return;                    // not loaded yet
    const live = [world.player?.look, ...[...entries.values()].filter(e => e.track).map(e => e.look)];
    const rooms = new Map();
    for (const e of entries.values()) if (e.kind === "agent") rooms.set(e.roomId, [...(rooms.get(e.roomId) || []), e]);
    for (const staff of rooms.values()) {
      const taken = live.filter(look => !staff.some(e => e.look === look));
      const own = noDoubles(staff.map(e => [e, e.look || world.humans.defaultLook(e.actor)]), looks, taken);
      for (const [e, look] of own) {
        if (e.look === look) continue;
        e.look = look;
        e.human?.setLook(look);
      }
    }
  }

  // --- list ----------------------------------------------------------------------------------------------------
  /** Whose position has got lost stays as long as they are still in that room and nobody else has taken their chair. */
  function stays(actor, roomId) {
    const entry = entries.get(actor);
    if (!entry?.track || entry.roomId !== roomId) return false;
    const holder = sync.seats.get(entry.track.last.state.seat);
    return !holder || holder === actor;
  }
  /**
   * arrivedOf: given when the city tells for the first time who is there. Whoever turns up later comes in through the
   * door, and staff who are no longer needed go out through it. Staff with a new desk in another room walk over.
   */
  function refresh(arrivedOf) {
    dirty = false;
    const wanted = mergePeople(sync.presence, sync.poses, sync.you, plan.rooms, stays);
    for (const [key, entry] of entries) {
      if (wanted.has(key)) continue;
      entries.delete(key);
      const staff = entry.kind === "agent" && !arrivedOf && entry.dressed;
      const there = staff && [...wanted.values()].find(w => w.kind === "agent" && w.actor === entry.actor && !entries.has(w.key));
      if (there) {
        entries.set(there.key, entry);
        Object.assign(entry, { placedRoom: there.roomId, comes: true, walker: null, arrived: false });
      } else if (staff && plan.rooms[entry.roomId]) {
        entry.leaves = entranceTo(plan, plan.rooms[entry.roomId], world.terrain);
        leaving.add(entry);
      } else dropBody(entry);
    }
    for (const [key, w] of wanted) {
      let entry = entries.get(key);
      if (!entry) {
        entry = { ...w, x: 0, y: 0, z: 0, yaw: 0, human: null, label: null, distance: Infinity, seat: null, track: null, look: null, placed: false };
        entries.set(key, entry);
        if (!arrivedOf && !w.live) comeIn(entry);
      }
      // Positions after a pause or a new greeting of the city have a new clock.
      if (!w.lost && (arrivedOf || !w.live || !entry.live)) entry.track = null;
      const news = entry.human && entry.working !== w.working;
      Object.assign(entry, w);
      if (news) showWork(entry);
      const pose = w.live && sync.poses.get(w.actor);
      if (pose && !entry.track) pushPose(entry, pose, arrivedOf ? arrivedOf(pose) : monotonic());
    }
    dressStaff();
    seatsDirty = true;
    bus.emit("people", null);
  }

  function giveBody(entry) {
    const human = world.humans.spawn({ actor: entry.actor, kind: entry.kind, look: entry.look || undefined });
    entry.human = human;
    entry.sitting = null;
    human.hit.userData.target = { kind: entry.kind === "agent" ? "agent" : "person", label: entry.actor, get id() { return entry.key; }, get roomId() { return entry.roomId; } };
    entry.label = world.labels?.attach(entry, { own: false }) || null;
    entry.dressed = false;
    Promise.resolve(human.ready).then(() => { if (entry.human === human) entry.dressed = true; });
    showWork(entry);
  }
  function dropBody(entry) {
    entry.label?.dispose();
    entry.human?.dispose();
    entry.human = entry.label = entry.sitting = null;
    entry.dressed = false;
    leaving.delete(entry);
  }

  /** Everybody sees who of the staff works on a task: a sign at the name, and hands that type. And who reads a book. */
  function showWork(entry) {
    entry.label?.setState({ working: entry.working });
    entry.human?.work(entry.readsUntil ? "read" : !entry.sitting?.desk ? null : entry.working || hash(entry.actor) % 3 ? "type" : "read");
  }
  /** until: 0 when the book is closed. */
  function readBook(entry, until) {
    entry.readsUntil = until;
    showWork(entry);
  }

  // --- people without live position ----------------------------------------------------------------------------
  /** Whoever has just come stands at the door of the house and walks to their place from there. */
  function comeIn(entry) {
    const from = nav.standing(entranceTo(plan, plan.rooms[entry.roomId], world.terrain), 0.9);
    if (from) Object.assign(entry, from, { placed: true, placedRoom: entry.roomId, arrived: false, comes: true });
  }

  const seatPlan = new Map();                     // entry key -> seat
  let mySeat = null;                              // the chair that was mine then: I keep it until I am on my feet
  function planSeats() {
    seatsDirty = false;
    mySeat = world.player?.seat || null;
    seatPlan.clear();
    const rooms = new Map();
    const taken = [...sync.seats].filter(([, actor]) => entries.get(actor)?.live || actor === sync.you).map(([id]) => id);
    if (mySeat) taken.push(mySeat.id);
    for (const e of entries.values()) {
      if (e.lost) taken.push(e.track.last.state.seat);      // the city has given it free already
      if (!e.track) rooms.set(e.roomId, [...(rooms.get(e.roomId) || []), e]);
    }
    for (const [roomId, people] of rooms) {
      const seats = [...world.items.seats.values()].filter(s => s.roomId === roomId);
      for (const [key, seat] of assignSeats(people, seats, taken)) seatPlan.set(key, seat);
    }
  }

  function moveRoutine(entry, dt, serverNow) {
    const seat = seatPlan.get(entry.key) || null;
    const spots = spotsOf(entry.roomId);
    let plan2 = routine(entry.actor, serverNow, entry.kind === "agent" ? spots.length : 0);
    // Whoever works or has just come stays at the desk until the next walk.
    if (entry.working || entry.comes) entry.stays = true;
    else if (plan2.sit) entry.stays = false;
    if (entry.stays) plan2 = { sit: true };
    if (!seat && plan2.sit) plan2 = { sit: false, spot: spots.length ? hash(entry.key) % spots.length : -1 };
    if (entry.leaves) plan2 = { sit: false, spot: "out" };
    const goal = entry.leaves || (plan2.sit ? seat : spots[plan2.spot] || { x: plan.rooms[entry.roomId].x, y: plan.rooms[entry.roomId].y, z: plan.rooms[entry.roomId].z, yaw: 0 });
    const goalId = plan2.sit ? seat.id : `spot${plan2.spot}`;
    const { human } = entry;

    if (!entry.placed || entry.placedRoom !== entry.roomId) {  // just arrived in the list: no walking in from nowhere
      entry.placed = true;
      entry.placedRoom = entry.roomId;
      entry.goalId = goalId;
      entry.walker = null;
      sitDown(entry, null, true);
      Object.assign(entry, { x: goal.x, y: goal.y, z: goal.z, yaw: goal.yaw });
      if (plan2.sit) sitDown(entry, seat, true);
      else entry.arrived = true;
    }
    if (entry.goalId !== goalId) {
      entry.goalId = goalId;
      entry.arrived = false;
      entry.walker = null;
      if (entry.sitting) {
        const from = entry.sitting;
        entry.rising = from;
        Promise.resolve(sitDown(entry, null)).then(() => {
          entry.rising = null;
          const { approach, y, yaw } = world.items.seats.get(from.id) || from;
          Object.assign(entry, { x: approach.x, y, z: approach.z, yaw });
        });
      }
    }
    if (entry.comes && human && !entry.dressed) { human.place(entry); return; }    // still invisible
    if (entry.rising) return;
    if (!entry.arrived && !entry.sitting) {
      if (!entry.walker) {
        entry.walker = createBody({ plan, solids: world.solids, terrain: world.terrain });
        entry.walker.place(entry);
        const to = plan2.sit ? { x: seat.approach.x, y: seat.y, z: seat.approach.z } : goal;
        const way = nav.path(entry, to, { reach: 0.8 });
        const walker = entry.walker;
        (way ? walker.follow(way) : Promise.resolve(false)).then((ok) => {
          if (entry.walker !== walker) return;
          if (entry.leaves) { dropBody(entry); return; }
          entry.walker = null;
          entry.arrived = true;
          entry.comes = false;
          if (!ok) Object.assign(entry, { x: to.x, y: to.y, z: to.z });
          if (plan2.sit) sitDown(entry, seat);
        });
      }
      const w = entry.walker;
      if (w) {
        w.step(dt);
        Object.assign(entry, { x: w.x, y: w.y, z: w.z, yaw: w.yaw });
        human?.place(entry);
        human?.move({ speed: w.speed, mode: w.mode });
        return;
      }
    }
    if (entry.sitting) return;
    if (!plan2.sit) entry.yaw += Math.atan2(Math.sin(goal.yaw - entry.yaw), Math.cos(goal.yaw - entry.yaw)) * (1 - Math.exp(-4 * dt));
    human?.place(entry);
    human?.move({ speed: 0, mode: "stand" });
  }

  /** The chair with this id as long as it is in that room: nobody sits in the air or in the room next door. */
  function chairIn(roomId, id) {
    const seat = world.items.seats.get(id);
    return seat && (seat.roomId ?? null) === (roomId ?? null) ? seat : null;
  }
  /** The chair on which somebody says they sit. Who sat there before my page knew the furniture is on one where they are. */
  function chairOf(entry, { x, y, z, yaw, state: { seat: id, roomId } }, first) {
    if (!id || world.items.seats.has(id)) return chairIn(roomId, id);
    if (first) return { id, roomId, x, y, z, yaw, height: 0.46, approach: { x, z }, guessed: true };
    return entry.sitting?.guessed && entry.sitting.id === id ? entry.sitting : null;
  }
  function sitDown(entry, seat, instant = false) {
    if (entry.sitting === seat) return null;
    entry.sitting = seat;
    entry.seat = seat;
    if (seat) Object.assign(entry, { x: seat.x, y: seat.y, z: seat.z, yaw: seat.yaw });
    if (!entry.human) return null;
    const done = entry.human.sit(seat, { instant });
    showWork(entry);
    return done;
  }

  function moveLive(entry, now) {
    const s = entry.track?.sample(now);
    if (!s) return;
    entry.placed = entry.comes = false;
    const first = !entry.seen;
    entry.seen = true;
    const seat = chairOf(entry, s, first);
    if (entry.sitting?.id !== seat?.id) {
      const from = entry.sitting;
      const done = sitDown(entry, seat, first);
      if (!seat && done) {
        entry.rising = from;
        Promise.resolve(done).then(() => { entry.rising = null; });
      }
    }
    if (entry.sitting || entry.rising) return;
    if (entry.readsUntil && s.speed > 0.4) readBook(entry, 0);
    Object.assign(entry, { x: s.x, y: s.y, z: s.z, yaw: s.yaw });
    entry.human?.place(entry);
    entry.human?.move({ speed: s.speed, mode: s.state.mode === "jump" || s.state.mode === "fish" ? s.state.mode : s.speed > 3.6 ? "run" : s.speed > 0.12 ? "walk" : "stand" });
  }

  // --- furniture or walls have moved ---------------------------------------------------------------------------
  /** Whoever sits goes along with the chair, and notices another table in front of it; without the chair they stand. */
  function keepSeat(entry) {
    if (!entry.sitting) return;
    const seat = chairIn(entry.sitting.roomId, entry.sitting.id);
    sitDown(entry, seat, !seat || entry.sitting.guessed || !unmoved(seat, entry.sitting));
  }
  /** Everybody stays beside the same walls. Whose way was planned between the old ones looks for a new one. */
  function carry({ before, move }) {
    walls = { before, move };
    spotCache.clear();
    dirty = seatsDirty = true;
    for (const entry of leaving) if (!plan.rooms[entry.roomId]) dropBody(entry);
    for (const entry of [...entries.values(), ...leaving]) {
      entry.track?.carry(move);
      Object.assign(entry, move(entry, entry.walker ? undefined : entry.roomId) || {});
      Object.assign(entry, { walker: null, arrived: false });
      if (entry.leaves) entry.leaves = entranceTo(plan, plan.rooms[entry.roomId], world.terrain);
      keepSeat(entry);
      if (entry.sitting || !entry.human) continue;
      entry.human.sit(null, { instant: true });       // whoever is just getting up stands
      entry.human.place(entry, { carried: true });
    }
  }

  // --- glances: people notice somebody who comes close ---------------------------------------------------------
  const eyes = new THREE.Vector3();
  function glance(entry, now) {
    if (!entry.human || entry.busyUntil > now) return;
    if (entry.glancing) {
      entry.glancing = false;
      entry.human.lookAt(null);
      entry.busyUntil = now + 6000 + chance(entry.key, Math.floor(now / 1000)) * 9000;
      return;
    }
    const me = world.player;
    const dx = me.position.x - entry.x;
    const dz = me.position.z - entry.z;
    const d = Math.hypot(dx, dz);
    const turn = Math.atan2(Math.sin(yawTo(dx, dz) - entry.yaw), Math.cos(yawTo(dx, dz) - entry.yaw));
    if (d > 3 || d < 0.3 || Math.abs(turn) > 1.7 || Math.abs(me.position.y - entry.y) > 1) return;
    entry.glancing = true;
    entry.busyUntil = now + 2600;
    me.entry?.human?.head(eyes);
    entry.human.lookAt(eyes.clone().setY(eyes.y - 0.12));
  }

  world.humans.ready.then(() => { dirty = true; });   // now it is known what looks there are
  offs.push(
    bus.on("hello", (e) => {
      const at = monotonic();
      refresh(pose => at - Math.max(0, (e.now || 0) - (pose.t || e.now || 0)));
    }),
    bus.on("presence", () => { dirty = true; }),
    bus.on("plan", carry),
    bus.on("pose", (e) => {
      const entry = entries.get(e.actor);
      if (!entry?.live || entry.roomId !== (e.room_id ?? null)) dirty = true;
      if (entry?.live) pushPose(entry, e, monotonic());
    }),
    bus.on("pose_gone", () => { dirty = true; }),
    bus.on("seat", () => { dirty = true; }),
    bus.on("act", ({ actor, act }) => {
      const entry = actor === sync.you ? null : people.find(actor);
      if (entry && act === "read") readBook(entry, performance.now() + READS);
      else entry?.human?.act(act);
    }),
  );

  const people = {
    list: () => [...entries.values()],
    /** All bodies up to so many metres away, also of those who are just leaving: doors open for them. */
    near: (metres) => [...entries.values(), ...leaving].filter(e => e.distance < metres),
    find: (actor) => entries.get(actor) || [...entries.values()].find(e => e.actor === actor) || null,
    /** Is anybody still on this chair, or only just getting up from it? */
    sitsOn: (seatId) => [...entries.values(), ...leaving].some(e => e.human && (e.sitting || e.rising)?.id === seatId),
    /** Who is on the list of a room but nowhere to be seen yet: on the way here, or just come in on the 2D pages. */
    coming: () => [...sync.presence].flatMap(([roomId, them]) => (!plan.rooms[roomId] ? [] : them
      .filter(p => p.actor !== sync.you && (p.actor_kind || "agent") !== "agent" && !entries.has(p.actor))
      .map(p => ({ key: p.actor, actor: p.actor, kind: p.actor_kind, roomId, x: plan.rooms[roomId].x, z: plan.rooms[roomId].z, distance: Infinity, coming: true })))),
    /** A look for somebody who has not chosen one: nobody else who is here has it, as far as there are enough. */
    freeLook(actor) {
      const looks = allLooks();
      const liked = world.humans.defaultLook(actor);
      const all = [...entries.values()];
      const around = all.filter(e => e.live || e.roomId === world.player.roomId);
      // Best one that nobody in the whole city has; with many people in it, at least nobody around me.
      const taken = [all, around].map(list => [world.player.look, ...list.map(e => e.look)])
        .find(worn => looks.some(l => l[0] === liked?.[0] && !worn.includes(l)));
      return noDoubles([[actor, liked]], looks, taken).get(actor);
    },
    /** Furniture moved: standing places and seats are chosen again, and whoever is not on theirs looks for a new way. */
    roomChanged(roomId) {
      spotCache.delete(roomId);
      seatsDirty = true;
      for (const e of entries.values()) {
        if (e.roomId !== roomId) continue;
        Object.assign(e, { walker: null, arrived: false });
        keepSeat(e);
      }
    },
    update(dt, now) {
      if (dirty) refresh();
      if (seatsDirty || mySeat !== world.player.seat) planSeats();
      const at = monotonic();
      const serverNow = sync.now();
      const { position, camMode, top } = world.player;
      const focus = camMode === "topdown" ? top : position;     // the middle of the picture
      const home = plan.rooms[world.player.roomId]?.buildingId;
      for (const entry of [...entries.values(), ...leaving]) {
        const near = plan.rooms[entry.roomId]?.buildingId;
        entry.distance = Math.hypot(entry.x - position.x, entry.z - position.z);
        const d = Math.min(entry.distance, Math.hypot(entry.x - focus.x, entry.z - focus.z));
        if (!entry.human && (d < SPAWN_AT || (home && near === home))) {
          giveBody(entry);
          entry.seen = false;
          entry.placed = !!entry.comes;
        } else if (entry.human && d > DROP_AT && near !== home) dropBody(entry);
        if (entry.leaves && !entry.human) continue;
        if (entry.track) moveLive(entry, at);
        else moveRoutine(entry, dt, serverNow);
        const chair = entry.sitting && world.items.seats.get(entry.sitting.id);
        if (chair && chair !== entry.sitting) keepSeat(entry);        // somebody carries it around
        if (entry.readsUntil && entry.readsUntil < now) readBook(entry, 0);
        if (!entry.human) continue;
        entry.human.setIndoor(entry.walker ? !!roomAt(plan, entry.x, entry.y, entry.z) : entry.roomId !== null);
        const furnished = !entry.sitting || entry.roomId === null || world.items.shows(entry.roomId);   // nobody sits in the air
        entry.human.setVisible((d < 45 || near === home) && furnished && (world.topview?.shows(entry.roomId) ?? true));
        glance(entry, now);
      }
    },
    dispose() {
      offs.forEach(off => off());
      [...entries.values(), ...leaving].forEach(dropBody);
      entries.clear();
    },
  };
  return people;
}
