// Where the things of a room stand and where one sits, from the room data alone. Pure logic without three.js: every
// browser gets the same places and the same seat ids. Coordinates are those of the room (x, z from its middle),
// angles are radians as in three.js; a thing looks along (sin rot, cos rot).
import { coloursOf } from "./colours.js";
import { comfort } from "./comfort.js";
import { layPapers, setTable } from "./desktop.js";
import { between, boxesOf, inward, outward, rayTo, touch } from "./plane.js";
import { hang, isFree, onFloor } from "./room.js";
import { createWays } from "./ways.js";

const CHAIR = /^sandalye-/;
const SOFT = /^koltuk-/;
const AT_WALL = /^(dolap|raf|yatak|kahve|koltuk)/;
const LABELS = { chair: "Sandalye", armchair: "Koltuk", sofa: "Kanepe", bed: "Yatak", stool: "Tabure" };

const KNEES = 0.36;             // from the hips of somebody at a table to its edge
const WORK_ROOM = 0.95;         // what a chair needs behind a desk
const WALKER = { w: 0.7, d: 0.7 };

const angle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const byId = (a, b) => (a.id < b.id ? -1 : 1);

/** An item of the server as a thing: {id, kind, model, finish, x, y, z, rot, w, d, h, stands, on, data}. */
export function thingOf(it, kind = "decor") {
  return {
    id: it.id, kind: it.model_id === "gorev-panosu" ? "gorev_panosu" : it.kind || kind, model: it.model_id || "", finish: it.material || "ceviz",
    x: it.x, y: it.y || 0, z: it.z, rot: angle(((it.rot_y || 0) * Math.PI) / 180), w: it.width, d: it.depth, h: it.height,
    stands: it.surface || "floor", on: it.support_id || null, data: it,
  };
}
/** Lists of a room of the server, with the kind of their items. */
export const LISTS = { masas: "masa", dolaps: "dolap", decor: "decor", evraks: "evrak" };
export const thingsOf = (data) => Object.entries(LISTS).flatMap(([list, kind]) => (data[list] || []).map(it => thingOf(it, kind)));

const isTable = (t) => onFloor(t) && (t.kind === "masa" || /^masa-/.test(t.model));

/** Rect in front of a thing, from its middle. */
const ahead = (t, w, d) => ({ ...outward(t, 0, d / 2), rot: t.rot, w, d });

/** Cabinets, shelves, beds and sofas that stand nearly at a wall are pushed up to it. */
function backToWall(t, room) {
  const back = { x: -Math.sin(t.rot), z: -Math.cos(t.rot) };
  const { faces } = room.frame;
  const [axis, face] = Math.abs(back.z) > 0.999 ? ["z", back.z < 0 ? faces.minZ : faces.maxZ] : Math.abs(back.x) > 0.999 ? ["x", back.x < 0 ? faces.minX : faces.maxX] : [];
  if (!axis) return t;
  const gap = Math.abs(face - t[axis]) - t.d / 2;
  const want = SOFT.test(t.model) ? 0.14 : 0.03;
  if (gap <= want || gap > 0.42) return t;
  const move = gap - want;
  const strip = { ...outward(t, 0, -(t.d + move) / 2), rot: t.rot, w: t.w - 0.02, d: move };
  if (room.things.some(o => o !== t && onFloor(o) && touch(strip, o))) return t;
  return { ...t, ...outward(t, 0, -move) };
}

// --- tables and chairs ------------------------------------------------------------------------------------------------

/** The table that somebody on this chair sits at. */
export function tableOf(chair, things) {
  const reach = ahead(chair, 0.3, 1.2);
  const near = things.filter(t => isTable(t) && touch(reach, t));
  return near.sort((a, b) => Math.hypot(a.x - chair.x, a.z - chair.z) - Math.hypot(b.x - chair.x, b.z - chair.z) || byId(a, b))[0] || null;
}

/** Moves a chair at a table along its line of sight until the knees fit under the table and the hands reach it. */
function drawUp(chair, room) {
  const table = tableOf(chair, room.things);
  if (!table) return chair;
  const gap = rayTo(chair, { x: Math.sin(chair.rot), z: Math.cos(chair.rot) }, table);
  const want = Math.min(0.46, Math.max(KNEES - 0.02, gap));
  if (gap === want || Math.abs(gap - want) > 0.45) return chair;
  const moved = { ...chair, ...outward(chair, 0, gap - want) };
  return isFree({ ...moved, w: 0.4, d: 0.4 }, room, { except: [chair, table], door: 0 }) ? moved : chair;
}

/** Where a thing of the city really stands: at the wall if it was put close to one, a chair drawn up to its table. */
function stand(t, room) {
  if (t.stands === "wall") return hang(t, room.frame);
  if (!onFloor(t)) return t;
  return CHAIR.test(t.model) ? drawUp(t, room) : AT_WALL.test(t.model) ? backToWall(t, room) : t;
}

/** What a table is used for: "desk", "meeting", "social" (chairs around it) or "coffee" (between sofas). */
function useOf(table, { things }) {
  const chairs = things.filter(t => CHAIR.test(t.model) && tableOf(t, things) === table).sort(byId);
  if (/toplanti/.test(table.model)) return { use: "meeting", chairs };
  if (chairs.length > 1) return { use: "social", chairs };
  const soft = things.filter(t => SOFT.test(t.model) && touch(ahead(t, t.w, t.d / 2 + 1.35), table));
  const lounge = soft.length > 1 || soft.some(t => t.w > 1.4);
  if (!chairs.length && lounge && table.w < 1.4) return { use: "coffee", chairs };
  return { use: "desk", chairs };
}

/** Side of a desk (-1: behind it, 1: in front, 0: neither) with room for a chair; behind it one looks into the room. */
function freeSide(desk, room) {
  return [-1, 1].find(side => isFree({ ...outward(desk, 0, side * (desk.d + WORK_ROOM) / 2), rot: desk.rot, w: WALKER.w, d: WORK_ROOM - 0.01 }, room, { except: [desk] })) || 0;
}
/** The same for an item and the room as the server sends them. */
export function deskSide(item, data) {
  const { min_x: minX, max_x: maxX, min_z: minZ, max_z: maxZ } = data.bounds;
  const things = thingsOf(data);
  return freeSide(things.find(t => t.id === item.id) || thingOf(item, "masa"), { frame: { faces: { minX, maxX, minZ, maxZ }, doors: [] }, things });
}

/** A chair that the room data does not have: it belongs to a table. `at`: its place seen from the table. */
function addedChair(table, n, model, finish, at, facts) {
  const { x, z } = outward(table, at.x, at.z);
  const [w, d, h] = facts.size;
  const turn = between(-0.07, 0.07, table.id, "turn", n);
  return {
    id: `${table.id}/s${n}`, kind: "chair", model, finish, x, y: 0, z, rot: angle(table.rot + at.rot), turn, w, d, h, stands: "floor", with: table.id, first: n,
  };
}

function chairsFor(table, room, info, desks) {
  const { frame, colours } = room;
  const work = info("sandalye-ofis");
  const guest = info("sandalye-ahsap");
  const out = [];
  const add = (model, facts, finish, at, need, others = []) => {
    const chair = addedChair(table, out.length, model, finish, at, facts);
    const place = { ...outward(chair, 0, -(need - chair.d) / 2), rot: chair.rot, w: chair.w, d: need };
    if (isFree(place, room, { except: [table, ...others] })) out.push(chair);
  };
  if (table.use === "desk" && !table.chairs.length && table.side && work) {
    out.push(addedChair(table, 0, "sandalye-ofis", colours.chair, {
      x: 0, z: table.side * (table.d / 2 + KNEES + work.seats[0].z), rot: table.side < 0 ? 0 : Math.PI,
    }, work));
    // Visitors sit across from the only desk of an office, on chairs of the same wood.
    if (guest && desks === 1 && table.side < 0 && table.w > 1.5 && frame.style !== "kafe" && frame.faces.maxX - frame.faces.minX > 5.5) {
      const wood = table.finish === "ceviz" ? "ceviz" : "mese";
      for (const side of [-1, 1]) add("sandalye-ahsap", guest, wood, { x: side * 0.48, z: table.d / 2 + 0.72, rot: Math.PI - side * 0.24 }, 1.3, out);
    }
  }
  if (table.use === "meeting" && !table.chairs.length && work) {
    const n = Math.max(1, Math.floor((table.w - 0.3) / 0.82));
    const hips = KNEES + work.seats[0].z;
    for (const side of [-1, 1]) {
      for (let i = 0; i < n; i += 1) {
        add("sandalye-ofis", work, colours.chair, { x: ((i + 0.5) / n - 0.5) * (table.w - 0.1), z: side * (table.d / 2 + hips), rot: side < 0 ? 0 : Math.PI }, 0.7);
      }
    }
    for (const side of [-1, 1]) add("sandalye-ofis", work, colours.chair, { x: side * (table.w / 2 + hips), z: 0, rot: (-side * Math.PI) / 2 }, 0.8);
  }
  return out;
}

// --- seats ------------------------------------------------------------------------------------------------------------

function seatsOf(t, info, things) {
  return (info(t.model)?.seats || []).map((s, i) => {
    const at = outward(t, s.x, s.z);
    const table = tableOf(t, things);
    const itemId = t.with || t.id;
    const upright = s.kind === "chair" || s.kind === "stool";
    const own = !t.with || !t.first || table?.use === "meeting";   // visitors of a desk do not work at it
    const look = t.rot + s.yaw;
    return {
      id: `${itemId}:${(t.first || 0) + i}`, itemId, x: at.x, z: at.z, look, yaw: angle(look + Math.PI), height: s.height, kind: s.kind,
      desk: Boolean(table) && upright && own, deskId: table?.id || null, label: LABELS[s.kind] || "Oturma yeri",
    };
  });
}

/** Directions in which one gets up from a seat, seen from the sitter (0: straight ahead), best first. */
const WAYS_OUT = {
  table: [1.75, 2.1, 2.5, Math.PI], chair: [0, 0.6, 1.2, 1.8, Math.PI], soft: [0, 0.4, 0.8, 1.3], bed: [0, 0.4, 0.8, 1.2],
  any: [0, 0.3, 0.6, 0.9, 1.2, 1.5, 2, 2.5, Math.PI],
};
const APART = 0.5;              // neighbours who get up do not stand in each other
/**
 * Where somebody stands who gets up from a seat, or null. `way(x, z)`: how far it is from there, Infinity if one cannot
 * stand there; `taken`: such places of other seats, from which this one keeps away as long as it is near the seat.
 */
function wayOut(seat, way, taken = []) {
  const list = seat.desk ? WAYS_OUT.table : seat.kind === "chair" || seat.kind === "stool" ? WAYS_OUT.chair : seat.kind === "bed" ? WAYS_OUT.bed : WAYS_OUT.soft;
  const place = (turn, far) => ({ x: seat.x + Math.sin(seat.look + turn) * far, z: seat.z + Math.cos(seat.look + turn) * far });
  const free = p => taken.every(q => Math.hypot(q.x - p.x, q.z - p.z) > APART);
  for (const far of [0.62, 0.74, 0.86, 1, ...(taken.length ? [] : [1.2, 1.4, 1.6])]) {
    for (const turn of far > 1 ? WAYS_OUT.any : list) {
      const [best] = [place(turn, far), place(-turn, far)].filter(free).map(p => ({ p, length: way(p.x, p.z) })).sort((a, b) => a.length - b.length);
      if (best?.length < Infinity) return best.p;
    }
  }
  return null;
}
/** Places to get up at: with a way to the door, or at least outside of the furniture. */
function giveWaysOut(seats, ways) {
  const taken = [];
  for (const s of seats) {
    s.approach = wayOut(s, ways.toDoor, taken) || wayOut(s, ways.toDoor) || wayOut(s, (x, z) => (ways.free(x, z) ? 0 : Infinity)) || { x: s.x, z: s.z };
    taken.push(s.approach);
  }
}

// --- what one cannot walk through ---------------------------------------------------------------------------------------

/**
 * What stands on the floor where the footprint is not full: [middle x, middle z, width, depth] in the space of the model.
 * A Map, because an object would also know names like "constructor", and the names of models come from other computers.
 */
const SHAPES = new Map([
  ["koltuk-kose", [[0, -0.4, 2.1, 0.8], [-0.68, 0.38, 0.8, 0.76]]], ["sandalye-ofis", [[0, 0, 0.42, 0.42]]], ["sandalye-ahsap", [[0, 0, 0.42, 0.42]]],
  ["bitki", [[0, 0, 0.34, 0.34]]], ["lamba", [[0, 0, 0.3, 0.3]]],
]);

export function solidsOf(t) {
  if (!onFloor(t) || t.passable || t.h < 0.35) return [];           // nobody is stopped by what is lower than his knees
  // One brushes past armrests and the corners of small tables.
  const slack = SOFT.test(t.model) ? 0.08 : t.use === "coffee" || t.use === "social" ? 0.2 : 0.03;
  return (SHAPES.get(t.model) || [[0, 0, t.w - slack, t.d - slack]])
    .flatMap(([x, z, w, d]) => boxesOf({ ...outward(t, x, z), rot: t.rot, w, d })).map(b => ({ ...b, h: t.h }));
}

/**
 * Everything in a room. `frame`: roomFrame() of room.js, `data`: the room as the server sent it, `info(model)`: facts of a
 * model or null while they are not known yet (then only the items of the server are placed).
 * Returns {things, seats, solids, tables}; things that are not items have no `data` and tell in `with` what they go with.
 */
export function arrange(frame, data, info) {
  const room = { id: data.id, frame, mainId: data.main_masa_id || null, things: thingsOf(data).sort(byId) };
  for (const chairs of [false, true]) room.things = room.things.map(t => (CHAIR.test(t.model) === chairs ? stand(t, room) : t));

  room.colours = coloursOf(room);

  const tables = room.tables = room.things.filter(isTable).sort(byId);
  for (const t of tables) Object.assign(t, useOf(t, room));
  const desks = tables.filter(t => t.use === "desk").length;
  for (const t of tables) {
    const own = t.chairs[0];
    t.side = t.use !== "desk" ? 0 : own ? Math.sign(inward(t, own).z) || -1 : freeSide(t, room);
    if (info("sandalye-ofis")) room.things.push(...chairsFor(t, room, info, desks));
  }

  comfort(room, info);
  layPapers(room, info);
  for (const t of tables) setTable(t, room, info);

  const solids = room.things.flatMap(solidsOf);
  const ways = createWays(frame, solids);
  const seats = room.things.flatMap(t => seatsOf(t, info, room.things));
  giveWaysOut(seats, ways);
  return { things: room.things, seats, solids, tables, ways };
}
