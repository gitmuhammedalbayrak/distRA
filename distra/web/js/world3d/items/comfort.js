// Things that make a room pleasant and that nobody placed: carpets, curtains, a clock, waste bins. They only take places
// that the things of the city leave free, so they give way as soon as something is put there. Pure logic without three.js.
import { chance, inside, inward, oneOf, outward, touch } from "./plane.js";
import { doorway, isFree, onFloor } from "./room.js";

const USAK = "ek-hali";
const KONYA = "ek-hali-kucuk";
const SOFT = /^koltuk-/;
const LIGHT = /^(sandalye|masa)-/;
const BARE = ["archive", "cafe"];                  // rooms without carpets and curtains
const CLOSED = /^(koltuk|kahve|yedek)/;             // low, with a closed back: a curtain goes down behind them
const CLOCKS = ["office", "hall", "archive", "library", "cafe"];
const CLOCK_Y = 2.2;
const MARGINS = [0.1, 0.25, 0.4, 0.6, 0.8, 1.1];   // free wall on both sides of the clock

const isCarpet = (t) => t.model === USAK || t.model === KONYA;
const areaOf = ({ minX, maxX, minZ, maxZ }) => (maxX - minX) * (maxZ - minZ);

function add(room, model, finish, at) {
  const thing = { id: `${model}/${room.things.length}`, kind: "prop", model, finish, y: 0, stands: "floor", ...at };
  room.things.push(thing);
  return thing;
}

// --- carpets ----------------------------------------------------------------------------------------------------------

/**
 * Place of a carpet that belongs to thing `t`. x, z: where its middle lies seen from the thing; wide: its short side in
 * metres, the long one is half as long again; across: the long side runs from left to right.
 */
const at = (t, x, z, wide, across) => ({ wide, ...outward(t, x, z), rot: t.rot + (across ? Math.PI / 2 : 0) });

/**
 * Does a carpet leave a thing its place? Sofas and the desk that it belongs to may stand on its edge, other tables and
 * chairs only with all their legs on it, and everything else stands beside it.
 */
function sharesFloor(carpet, t, owner) {
  if (isCarpet(t)) return !touch(carpet, t, 0.5);
  if (!onFloor(t) || t === owner || SOFT.test(t.model) || !touch(carpet, t, 0.08)) return true;
  const box = { minX: -carpet.w / 2, maxX: carpet.w / 2, minZ: -carpet.d / 2, maxZ: carpet.d / 2 };
  return LIGHT.test(t.model) && inside({ ...inward(carpet, t), rot: t.rot - carpet.rot, w: t.w, d: t.d }, box, -0.06);
}

/** Under a table with chairs around it, wide enough that they stay on it when somebody sits down. */
const underMeeting = (t) => [3.2, 2.9, 2.6].filter(wide => 1.5 * wide > t.w + 0.9 && wide > t.d + 0.9).map(wide => at(t, 0, 0, wide, true));

/** Under a low table between sofas: the more of them stand on it the better. */
function underCoffee(t, room) {
  const seats = (c) => room.things.filter(s => SOFT.test(s.model) && touch({ ...c, w: c.wide, d: 1.5 * c.wide }, s)).length;
  return [2.6, 2.3, 2, 1.5].flatMap(wide => [true, false].map(across => at(t, 0, 0, wide, across))).sort((a, b) => seats(b) - seats(a) || b.wide - a.wide);
}

/**
 * In front of a sofa and of all seats that look the same way beside it. It begins under the sofa, or further in front of it
 * if a lamp or a plant stands at its side.
 */
function underSofas(sofa, room) {
  const row = room.things.filter(t => SOFT.test(t.model) && Math.cos(t.rot - sofa.rot) > 0.9).map(t => inward(sofa, t)).filter(p => Math.abs(p.x) < 3.2 && Math.abs(p.z) < 1);
  const x = row.reduce((sum, p) => sum + p.x, 0) / row.length;
  const front = sofa.d / 2;
  return [2.6, 2.3, 2].flatMap(wide => [0.3, 0.12, -0.05].map(under => at(sofa, x, front - under + wide / 2, wide, true)))
    .concat([at(sofa, x, front + 1.2, 2, false), at(sofa, x, front + 0.45, 1.5, true)]);
}

/** Between an armchair and one that looks at it, moved aside if a plant stands there. */
function underTalk(chair, room) {
  const other = room.things.filter(t => SOFT.test(t.model) && Math.cos(t.rot - chair.rot) < -0.9).map(t => inward(chair, t)).find(p => Math.abs(p.x) < 0.6 && p.z > 1 && p.z < 3.2);
  return other ? [2, 1.5].flatMap(wide => [0, 0.4, -0.4].map(aside => at(chair, other.x / 2 + aside, other.z / 2, wide, false))) : [];
}

/** The visitors of a desk sit on it; without visitors it lies in front of the desk. */
function atDesk(t, room, wide) {
  const guests = room.things.some(c => c.with === t.id && c.first > 0);
  const [front, side] = [t.d / 2, -(t.side || -1)];
  if (guests) return [wide, 2.8, 2.2, 2].map(w => at(t, 0, side * (front - 0.45 + w / 2), w, true));
  return [at(t, 0, side * (front + 1.9), 2, false), at(t, 0, side * (front + 0.7), 2, true), at(t, 0, side * (front + 1.45), 1.5, false), at(t, 0, side * (front + 1.05), 1.5, true)];
}

function carpets(room, info) {
  const { frame, things, tables } = room;
  const { faces, kind, style } = frame;
  if (!info(USAK) || !info(KONYA) || BARE.includes(kind)) return;
  if (style === "bina" && kind === "office" && chance(room.id, "carpet") > 0.85) return;
  const design = chance(room.id, "design") < 0.6 ? USAK : KONYA;
  let laid = 0;
  /** Lays a carpet that belongs to `owner` at the first of these places that is free. */
  function lay(places, owner) {
    for (const { wide, ...place } of places) {
      const model = wide < 1.7 ? KONYA : wide > 2.7 ? USAK : design;
      const [w, d, h] = info(model).size;
      const rect = { ...place, w: wide, d: (d * wide) / w };
      if (!inside(rect, faces, 0.25) || frame.doors.some(door => touch(rect, doorway(door, 0.7)))) continue;
      if (!things.every(t => sharesFloor(rect, t, owner))) continue;
      add(room, model, room.colours.carpet, { ...rect, h, passable: true });
      laid += 1;
      return;
    }
  }
  const wide = Math.min(4, Math.max(2, 0.4 * (faces.maxX - faces.minX)));
  const desks = tables.filter(t => t.use === "desk");
  const groups = [
    ...tables.filter(t => t.use === "meeting").map(t => [underMeeting(t), t]),
    ...tables.filter(t => t.use === "coffee").map(t => [underCoffee(t, room), t]),
    ...things.filter(t => /ikili|kose/.test(t.model)).map(t => [underSofas(t, room), t]),
    ...(desks.length === 1 ? desks.map(t => [atDesk(t, room, wide), t]) : []),
    ...things.filter(t => /tekli/.test(t.model)).map(t => [underTalk(t, room), t]),
  ];
  for (const [places, owner] of groups) if (laid < areaOf(faces) / 55) lay(places, owner);
  if (!laid) lay([wide, 2.8, 2].flatMap(w => [0.9, 0.3, 1.5, 2.2, -0.6].flatMap(z => [false, true].map(across => at({ x: 0, z: 0, rot: 0 }, 0, z, w, across)))));
  // Bare feet want one beside the bed.
  for (const bed of things.filter(t => t.model === "yatak-cift")) {
    lay([[1.4, 0.15], [1.2, 0.7]].flatMap(([w, z]) => [1, -1].map(side => at(bed, side * (bed.w / 2 + 0.15 + w / 2), z, w, false))));
  }
}

// --- walls ------------------------------------------------------------------------------------------------------------

/**
 * Curtains at the windows; beside a cabinet or in a corner they are narrower. Where beds and tables stand below the
 * windows they end at the sills, and then all in the room do.
 */
function curtains(room, info) {
  const { frame, things } = room;
  const facts = info("ek-perde");
  if (!facts || BARE.includes(frame.kind) || (frame.style === "kafe" && frame.kind !== "office")) return;
  const d = facts.size[1] * 1.15;                          // the cloth clears the sill board
  const near = things.filter(t => t.stands !== "tabletop" && !isCarpet(t) && !CLOSED.test(t.model));
  const free = rect => inside({ ...rect, w: rect.w + 0.06 }, frame.faces) && !frame.doors.some(q => touch({ ...rect, w: rect.w + 0.3 }, doorway(q, 0.3)))
    && !near.some(t => t.y + t.h > rect.y && touch(rect, t, 0.03));
  const top = window => window.top + 0.24;                 // the rod hangs above the frame
  const windows = frame.windows.filter(w => top(w) <= frame.height - 0.6);       // tall arched windows stay bare
  const placesFor = end => windows.reduce((places, w) => {
    const y = end(w);
    const place = [0.75, 0.5, 0.28].map(more => ({ ...outward(w, 0, d / 2), rot: w.rot, w: w.width + more, d, y, h: top(w) - y }))
      .find(rect => free(rect) && !places.some(p => touch(rect, p, 0.03)));
    return place ? [...places, place] : places;
  }, []);
  const long = placesFor(() => 0);
  const short = placesFor(w => w.sill - 0.07);
  for (const place of short.length - long.length >= windows.length / 4 ? short : long) add(room, "ek-perde", room.colours.curtain, { ...place, hung: true, passable: true });
}

/** The clock hangs where the wall has most room for it, first of all across from where one comes in. */
function clock(room, info) {
  const { frame, things } = room;
  const facts = info("ek-saat");
  if (!facts || !CLOCKS.includes(frame.kind)) return;
  const [w, d, h] = facts.size;
  const { minX, maxX, minZ, maxZ } = frame.faces;
  const walls = [[{ x: minX, z: minZ, rot: 0 }, maxX - minX, 0], [{ x: minX, z: maxZ, rot: Math.PI / 2 }, maxZ - minZ, 0.15], [{ x: maxX, z: minZ, rot: -Math.PI / 2 }, maxZ - minZ, 0.15], [{ x: maxX, z: maxZ, rot: Math.PI }, maxX - minX, 0.5]];
  const taken = [
    ...[...frame.windows, ...frame.doors].map(o => ({ x: o.x, z: o.z, rot: o.rot, w: o.width + 0.25, d: 0.4 })),
    ...things.filter(t => t.stands === "wall" || t.model === "ek-perde" || (onFloor(t) && t.h > CLOCK_Y - h / 2 - 0.1)),
  ];
  let best = null;
  for (const [corner, length, worse] of walls) {
    for (let a = 0.4; a <= length - 0.4; a += 0.1) {
      const rect = { ...outward(corner, a, d / 2 + 0.003), rot: corner.rot, w, d };
      const tight = MARGINS.findIndex(gap => a <= gap + w / 2 || a >= length - gap - w / 2 || taken.some(t => touch({ ...rect, w: w + 2 * gap }, t)));
      const space = (tight < 0 ? MARGINS.length : tight) / MARGINS.length;
      const good = space - worse - Math.abs(a - length / 2) * 0.001;
      if (space && (!best || good > best.good + 1e-6)) best = { good, rect };
    }
  }
  if (best) add(room, "ek-saat", oneOf(["ceviz", "altin", "ceviz"], room.id, "clock"), { ...best.rect, y: CLOCK_Y, h, hung: true, stands: "wall" });
}

/** A waste bin beside each desk. */
function bins(room, info) {
  const facts = info("ek-cop");
  if (!facts) return;
  const [w, d, h] = facts.size;
  for (const t of room.tables.filter(q => q.use === "desk" && q.side)) {
    const m = chance(t.id, "bin") < 0.5 ? 1 : -1;
    const places = [m, -m].map(s => ({ ...outward(t, s * (t.w / 2 + 0.22), t.side * (t.d / 2 - 0.16)), rot: 0, w, d }));
    const place = places.find(p => isFree(p, room, { gap: 0.03, door: 1 }));
    if (place) add(room, "ek-cop", "antrasit", { ...place, h, with: t.id });
  }
}

/** room: {id, frame, things, tables, colours}; puts its things into room.things. */
export function comfort(room, info) {
  carpets(room, info);
  curtains(room, info);
  clock(room, info);
  bins(room, info);
}
