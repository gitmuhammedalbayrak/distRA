// What lies on tables: the documents of the city at their places, and the things of daily work around them (computer,
// tea, pens). Chosen by the id of the table, so everybody sees the same desk. Pure logic without three.js.
import { between, chance, inside, inward, outward, touch } from "./plane.js";

const TILT = 0.1;               // papers lie a little crooked

const sizeOf = (info, model, t) => info(model)?.size || [t.w, t.d, t.h];

/** Documents lie on their table with the text toward the reader; what overlaps lies on top of each other. */
export function layPapers(room, info) {
  const done = [];
  for (const p of room.things.filter(t => t.kind === "evrak").sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const table = room.things.find(t => t.id === p.on);
    if (!p.data.explicit_placement) {
      const away = table?.use === "desk" && table.side < 0 ? Math.PI : 0;
      p.rot = (table ? table.rot : 0) + away + between(-TILT, TILT, p.id, "tilt");
    }
    const [w, d, h] = sizeOf(info, p.model, p);
    Object.assign(p, { w, d, h });
    p.y = done.filter(o => touch(p, o, -0.02)).reduce((top, o) => Math.max(top, o.y + o.h), table ? table.y + table.h : p.y);
    done.push(p);
  }
}

/**
 * Puts things on a table. Places are given from the side where one sits: u to the right, v away from the edge, both in
 * metres, turn against the sitter's view. The first free place of a list is taken; without one the thing is left out.
 */
function hands(table, room, info) {
  const taken = room.things.filter(t => t.stands === "tabletop" && t.on === table.id).map(t => ({ ...t }));
  const top = { minX: -table.w / 2, maxX: table.w / 2, minZ: -table.d / 2, maxZ: table.d / 2 };
  let n = 0;
  return (model, side, places, { finish = "antrasit", foot = null, gap = 0.012 } = {}) => {
    const facts = info(model);
    if (!facts) return null;
    const [w, d, h] = facts.size;
    for (const [u, v, turn = 0] of places) {
      const local = { x: side * u, z: side * (table.d / 2 - v), rot: (side > 0 ? 0 : Math.PI) + turn, w: foot?.[0] ?? w, d: foot?.[1] ?? d };
      if (!inside(local, top, 0.008)) continue;
      const rect = { ...outward(table, local.x, local.z), rot: table.rot + local.rot, w: local.w, d: local.d };
      if (taken.some(t => touch(rect, t, gap))) continue;
      taken.push(rect);
      n += 1;
      const thing = { id: `${table.id}/${model}${n}`, kind: "prop", model, finish, x: rect.x, y: table.y + table.h, z: rect.z, rot: rect.rot, w, d, h, stands: "tabletop", on: table.id, with: table.id };
      room.things.push(thing);
      return thing;
    }
    return null;
  };
}

function desk(t, put, main) {
  const side = t.side || -1;
  const [half, deep] = [t.w / 2, t.d];
  const m = chance(t.id, "hand") < 0.5 ? 1 : -1;         // which end of the desk gets the lamp
  const wide = t.w > 1.5;
  const jitter = (name, range) => between(-range, range, t.id, name);
  if (t.side) {
    const laptop = chance(t.id, "computer") < (main ? 0.25 : 0.4)
      && put("ek-laptop", side, [[0, 0.24, jitter("laptop", 0.08)], [m * 0.42, 0.26, m * 0.3], [-m * 0.42, 0.26, -m * 0.3]]);
    if (!laptop) {
      const back = deep - 0.115;
      const screen = put("ek-monitor", side, [[jitter("screen", 0.03), Math.min(back, 0.64), jitter("angle", 0.05)], [0, back], [m * 0.46, back - 0.04, m * 0.32], [-m * 0.46, back - 0.04, -m * 0.32]], { foot: [0.28, 0.2], gap: 0 });
      if (screen) put("ek-klavye", side, [[jitter("keys", 0.02), 0.115, jitter("keyturn", 0.03)]]);
    }
    put("ek-fare", side, [[laptop ? 0.25 : 0.32, 0.13, jitter("mouse", 0.2)], [0.36, 0.13], [0.42, 0.14]]);
  }
  if (main || wide) put("lamba-masa", side, [[m * (half - 0.17), deep - 0.18, m * 0.5], [-m * (half - 0.17), deep - 0.18, -m * 0.5]], { finish: "altin" });
  if (wide) put("ek-telefon", side, [[-m * (half - 0.2), 0.42, -m * 0.35], [m * (half - 0.2), 0.36, m * 0.35]]);
  put("ek-kalemlik", side, [[m * (half - 0.36), deep - 0.15], [-m * (half - 0.3), deep - 0.15], [m * (half - 0.12), 0.3], [-m * (half - 0.12), 0.3]]);
  const tea = chance(t.id, "drink") < 0.65 ? "ek-kupa" : "ek-kupa-buyuk";
  put(tea, side, [[-m * 0.43, 0.3, jitter("cup", 1)], [m * 0.46, 0.28, jitter("cup", 1)], [-m * (half - 0.14), 0.16], [m * (half - 0.14), 0.16], [-m * 0.3, 0.42]]);
  if (wide && chance(t.id, "books") < 0.6) put("ek-kitaplar", side, [[-m * (half - 0.2), deep - 0.17, jitter("books", 0.3)], [m * (half - 0.5), deep - 0.2, 0.2]], { finish: "bordo" });
}

/** A cup for some of the people who sit around a table. */
function drinks(t, put, share, model, near = 0.2) {
  t.chairs.forEach((c, i) => {
    if (chance(t.id, "cup", i) > share) return;
    const at = inward(t, c);
    const across = Math.abs(at.z) / t.d > Math.abs(at.x) / t.w;
    // Head ends have no long side of their own; their cup stands near the end.
    const side = across ? Math.sign(at.z) || 1 : 1;
    const u = across ? side * at.x + 0.2 : Math.sign(at.x) * (t.w / 2 - near);
    put(model, side, [[u, across ? near : t.d / 2 - 0.15, between(-1, 1, t.id, "cupturn", i)], [u - 0.34, near]]);
  });
}

/** Sets a table for what it is used for. */
export function setTable(t, room, info) {
  const put = hands(t, room, info);
  if (t.use === "desk") desk(t, put, t.id === room.mainId);
  if (t.use === "social") {
    drinks(t, put, 0.75, "ek-kupa");
    if (chance(t.id, "book") < 0.3) put("ek-kitaplar", 1, [[0.36, t.d / 2, 0.3], [-0.36, t.d / 2, 0.2]], { finish: "lacivert" });
  }
  if (t.use === "coffee") {
    put("ek-kitaplar", 1, [[-0.3, t.d / 2, 0.25], [0.3, t.d / 2, -0.2]], { finish: "zumrut" });
    put("ek-kupa", 1, [[0.22, 0.2, 0.4]]);
    put("ek-kupa", 1, [[0.36, t.d - 0.2, 2]]);
  }
  if (t.use === "meeting") {
    drinks({ ...t, chairs: room.things.filter(c => c.with === t.id && c.kind === "chair").concat(t.chairs) }, put, 0.5, "ek-kupa", 0.24);
    put("ek-laptop", -1, [[between(-0.5, 0.5, t.id, "laptop") * (t.w - 1), 0.25]]);
    put("ek-kalemlik", 1, [[0.34, t.d / 2], [-0.34, t.d / 2]]);   // beside the flap for the cables
  }
}
