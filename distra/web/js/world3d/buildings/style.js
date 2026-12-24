// What a building looks like: colours and finishes are picked by a number that the city tells (`look`; older cities: a
// stable hash of its id), so that every visitor sees the same house. describe() also fits the openings of the layout to the
// style: arched heads for the library and the palace, and windows without a view where the layout left one out.
import { FLOOR_H, OUTER_T } from "../layout.js";
import { RISE } from "./shapes.js";

export function hashOf(text) {
  let h = 2166136261;
  for (const ch of String(text)) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return (h ^ (h >>> 15)) >>> 0;
}
const pick = (list, seed) => list[seed % list.length];

/** Houses: wall, mouldings, window frames, shutters, street door, eaves; wood: "boards" all over, a dark "frame", or none. */
const HOUSES = [
  { wall: 0xd9bd86, trim: 0xf0e9da, frame: 0xf1ede2, shutter: 0x4c5f4a, door: 0x5a3d28, eave: 0xe6dcc8 },
  { wall: 0xebe4d4, trim: 0x4a3526, frame: 0x4a3526, shutter: 0x5a412e, door: 0x4a3322, eave: 0x553d2b, wood: "frame" },
  { wall: 0xc98f78, trim: 0xefe6d8, frame: 0xf0eadf, shutter: 0x6a4a36, door: 0x4d3425, eave: 0xe3d8c6, wood: "boards" },
  { wall: 0xa3b08e, trim: 0xf0ebdd, frame: 0xf2eee4, shutter: 0x4f6150, door: 0x553a27, eave: 0xe5dfce, wood: "boards" },
  { wall: 0xb3bdc0, trim: 0xf1ede3, frame: 0xf3f0e8, shutter: 0x44566a, door: 0x4b3424, eave: 0xe4e0d5 },
];
const CAFES = [
  { wall: 0xe8dcc4, trim: 0x21453b, frame: 0x21453b, shutter: 0x21453b, door: 0x21453b, eave: 0xe2d6bf, awning: [0x7b2230, 0xeee3cc] },
  { wall: 0xd8c3a0, trim: 0x5d1f26, frame: 0x5d1f26, shutter: 0x5d1f26, door: 0x5d1f26, eave: 0xe2d6bf, awning: [0x2f5144, 0xeee3cc] },
];

/** Wall colours of rooms, from warm white to muted Ottoman tones. */
const ROOM_TINTS = [0xefe9dd, 0xe4ddd0, 0xccd3c2, 0xc6d0d6, 0xdfbfa9, 0xe9dcc0, 0xd9d6d0];
const PALACE_TINTS = [0xdcc997, 0xb2c3ae, 0xafc4d0, 0xd9b8a0, 0xdfcda3];
const KINDS = [
  ["hall", /^(giri[sş]|hol|lobi|antre|koridor|sofa\b)/],
  ["bed", /yatak|uyku/],
  ["archive", /ar[sş]iv|depo|kiler/],
  ["library", /k[uü]t[uü]phane|okuma/],
  ["cafe", /salon|kafe|cafe|yemek|mutfak/],
  ["council", /divan|toplant|meclis/],
  ["guest", /misafir|oturma/],
];
const FLOORS = {
  hall: ["floor.marble", "floor.checker"], bed: ["floor.planks", "floor.walnut"], archive: ["floor.stone", "floor.planks"],
  library: ["floor.walnut"], cafe: ["floor.checker", "floor.planks"], council: ["floor.parquet"], guest: ["floor.walnut", "floor.parquet"],
  office: ["floor.parquet", "floor.walnut", "floor.planks"],
};

/** What covers the walls up to the window sills (panels.js), by kind of room. */
const DADOS = {
  bina: { other: "" },
  kafe: { office: "", other: "boards" },
  kutuphane: { other: "wood" },
  saray: { council: "tiles", bed: "painted", guest: "painted", archive: "", other: "wood" },
};

function roomFinish(room, style) {
  const seed = hashOf(room.id);
  const kind = (KINDS.find(([, re]) => re.test(room.name.toLocaleLowerCase("tr"))) || ["office"])[0];
  const palace = style === "saray";
  return {
    room, kind, seed,
    floor: palace && kind === "council" ? "floor.checker" : pick(FLOORS[kind], seed >>> 3),
    tint: kind === "archive" ? 0xe4e0d6 : pick(palace ? PALACE_TINTS : ROOM_TINTS, seed),
    dado: DADOS[style][kind] ?? DADOS[style].other,
    art: palace && (kind === "council" || kind === "office"),
    rose: kind !== "archive" && (palace || style === "bina"),
    radiators: style === "bina" || (style === "kafe" && kind === "office"),
  };
}

const WINDOW_HEAD = { bina: "flat", kafe: "flat", kutuphane: "round", saray: "flat" };

function fitOpenings(walls, style) {
  return walls.map((w) => {
    const fit = (o) => {
      const made = { ...o, head: "flat" };
      if (o.type === "window") {
        made.head = style === "saray" && w.floorIndex > 0 ? "pointed" : WINDOW_HEAD[style];
        // An arch must end below the ceiling mouldings.
        const top = w.height - 0.32;
        if (made.head !== "flat") made.height = Math.min(made.height, top - made.sill - RISE[made.head](made.width));
      } else if (o.type === "arch") {
        made.head = style === "saray" || style === "kutuphane" ? "bursa" : "flat";
      }
      return made;
    };
    // Where furniture covers a window from inside or the room is closed to me, the façade shows one that nobody can look
    // through: a house and a café shut its shutters, the arches of the others have curtains.
    return { ...w, openings: [...w.openings.map(fit), ...w.blinds.map(o => ({ ...fit(o), blind: true }))] };
  });
}

/** Everything the other modules need to know to draw building `b` of the plan. */
export function describe(b) {
  const seed = b.data.look ?? hashOf(b.id);
  const style = b.style;
  const colours = pick(style === "kafe" ? CAFES : HOUSES, seed);
  const t = OUTER_T;
  return {
    b, style, seed, colours,
    outer: { x0: b.minX - t, x1: b.maxX + t, z0: b.minZ - t, z1: b.maxZ + t },
    tower: b.stairs && { x0: b.maxX + t, x1: b.stairs.maxX + t, z0: b.stairs.minZ - t, z1: b.stairs.maxZ + t },
    top: b.height,
    eaves: { saray: 0.95, kutuphane: 0.45, kafe: 0.55, bina: 0.6 }[style],
    walls: fitOpenings(b.walls, style),
    rooms: b.rooms.map(r => roomFinish(r, style)),
    storeys: b.floors.map(f => ({ index: f.index, y: f.y, ceiling: f.y + b.wallHeight, next: f.y + FLOOR_H, closed: f.closed })),
  };
}
