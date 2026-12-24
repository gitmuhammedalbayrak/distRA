// Where everything stands: turns the server's world_map into plots, floors, rooms, walls with their
// openings, stairs and walkable surfaces. Pure geometry in metres (no three.js), so host, visitors and tests
// all get the same world from the same data.

export const FLOOR_H = 3.8;      // floor to floor
export const PLINTH = 0.16;      // ground floor above the street
export const OUTER_T = 0.3;      // outer walls grow outwards from the room bounds
export const INNER_T = 0.16;     // walls between rooms, centred on the boundary
export const STEP = 0.5;         // highest step a person takes without jumping
const STAIR = { width: 2.5, flight: 1.15, entry: 1.25, run: 3.08, landing: 1.2 };
const STAIR_LEN = STAIR.entry + STAIR.run + STAIR.landing;
const STAIR_SPACE = STAIR.width + 2 * OUTER_T;

const planOf = (b) => {
  if (b.floorplan) return b.floorplan;
  const w = Math.max(12, 4.8 * Math.max(1, ...(b.floors || []).map(f => (f.rooms || []).length)));
  return { min_x: -w / 2, max_x: w / 2, min_z: -4.4, max_z: 4.4, width: w, depth: 8.8, wall_height: 3.6 };
};

/** Plots along the streets, for hosts that do not send `site` (same rules as build_world_map). */
function fallbackSites(worldMap) {
  const rows = new Map();
  for (const b of worldMap) rows.set(b.land_index || 0, [...(rows.get(b.land_index || 0) || []), b]);
  const sites = new Map();
  const reach = (list, f) => 5 * Math.ceil(Math.max(4.4, ...list.map(b => f(planOf(b)))) / 5);
  const back0 = reach(rows.get(0) || [], fp => -fp.min_z);
  const riverZ = -Math.max(15, 5 * Math.ceil((back0 + 8) / 5));
  let z = 0;
  let previousBack = 0;
  [...rows.keys()].sort((a, b) => a - b).forEach((li) => {
    const list = rows.get(li);
    const front = reach(list, fp => fp.max_z);
    if (li > 0) z = Math.min(riverZ - 3.25 - 12 - front, z - previousBack - 14 - front);
    previousBack = reach(list, fp => -fp.min_z);
    const cursor = [-4, 4];
    list.forEach((b, i) => {
      const width = planOf(b).width + ((b.floors || []).length > 1 ? STAIR_SPACE : 0);
      const plot = 12 * Math.ceil((width + 6) / 12);
      const side = i % 2;
      sites.set(b.id, { x: cursor[side] + (side ? plot / 2 : -plot / 2), z });
      cursor[side] += side ? plot : -plot;
    });
  });
  return { sites, riverZ };
}

/** Footprint of an item in room coordinates, grown by `pad`. */
export function itemBox(it, pad = 0) {
  const a = ((it.rot_y || 0) * Math.PI) / 180;
  const c = Math.abs(Math.cos(a));
  const s = Math.abs(Math.sin(a));
  const hx = (it.width * c + it.depth * s) / 2 + pad;
  const hz = (it.width * s + it.depth * c) / 2 + pad;
  return { minX: it.x - hx, maxX: it.x + hx, minZ: it.z - hz, maxZ: it.z + hz };
}
const roomItems = (r) => [...(r.masas || []), ...(r.dolaps || []), ...(r.decor || [])];
const hits = (b, minX, maxX, minZ, maxZ) => b.minX < maxX && b.maxX > minX && b.minZ < maxZ && b.maxZ > minZ;

/** Things that would stand in front of a window: wall pictures and tall furniture, but not a thin lamp. */
const tall = (r) => roomItems(r).filter(it => it.surface === "wall" || (it.height > 1.15 && !/^lamba/.test(it.model_id)));

const DOOR = 1.25;               // width of the doors between rooms
const WAY = 0.7;                 // through a gap that is narrower nobody finds a way
const HOUSE_WINDOW = { width: 1.15, height: 1.75, sill: 0.85, pitch: 2.4 };
const SHOP_WINDOW = { width: 2.6, height: 2.1, sill: 0.5, pitch: 3.6 };

/** Windows in an even rhythm on each free stretch of a wall; `blinds` are the ones that furniture would cover. */
function windowsAlong(spans, covered, { width, height, sill, pitch } = HOUSE_WINDOW) {
  const out = { openings: [], blinds: [] };
  for (const [from, to] of spans) {
    const n = Math.max(1, Math.round((to - from) / pitch));
    const step = (to - from) / n;
    const w = Math.min(width, step - 0.6);
    if (w < 0.8) continue;
    for (let i = 0; i < n; i += 1) {
      const at = from + step * (i + 0.5);
      (covered(at - w / 2 - 0.15, at + w / 2 + 0.15) ? out.blinds : out.openings).push({ type: "window", at, width: w, height, sill });
    }
  }
  return out;
}
/** What is left of a stretch of wall without the part between a and c. */
const without = ([from, to], a, c) => [[from, Math.min(to, a)], [Math.max(from, c), to]].filter(([p, q]) => q > p);

/** What a building looks like. Older cities do not say it: like what it is for, or else like what its name says or its rooms. */
function styleOf({ node_type: type, name, venue, style }, roomNames) {
  if (style) return style;
  if (type === "saray") return "saray";
  if (venue === "cafe" || venue === "library") return venue === "cafe" ? "kafe" : "kutuphane";
  const [title, ...all] = [name, ...roomNames].map(s => String(s).toLocaleLowerCase("tr"));
  const rooms = venue === undefined ? all : [];
  if (/k[uü]t[uü]phane/.test(title) || rooms.some(r => /k[uü]t[uü]phane|okuma[- ]salonu/.test(r))) return "kutuphane";
  const cafeRooms = rooms.some(r => /^salon/.test(r)) && rooms.some(r => /^giri[sş]/.test(r));
  return /kafe|cafe|kahve/.test(title) || cafeRooms ? "kafe" : "bina";
}

/** Middle of the street door: where the city says, else in the entrance hall if there is one, else in the middle of the front. */
function doorOf(b, x, ground, middle) {
  if (b.street_door?.x !== undefined) return x + b.street_door.x;
  const hall = ground.find(r => /^(giri[sş]|hol|lobi|antre)/i.test(r.name)) || (ground.length % 2 ? ground[(ground.length - 1) / 2] : null);
  return hall ? hall.x : middle;
}

/**
 * What opens to me of the street door ([from, to]) before rooms of which some are closed to me, or null. Each of its two leaves
 * stays shut that has a closed room behind it; if the wall beside that room ends behind the other leaf, they meet at the wall.
 */
function wayIn({ x, width }, parts) {
  let [from, to] = [x - width / 2, x + width / 2];
  for (const p of parts.filter(q => q.closed && q.maxX + INNER_T / 2 > x - width / 2 && q.minX - INNER_T / 2 < x + width / 2)) {
    if (p.minX + p.maxX < 2 * x) from = Math.max(x, p.maxX + INNER_T / 2);
    else to = Math.min(x, p.minX - INNER_T / 2);
  }
  return to - from < WAY ? null : [from, to];
}

/** What one can go through of an opening that is not locked: [from, to] along its wall. `way`: the part of the street door that opens. */
export const wayThrough = ({ at, width, way }) => way || [at - width / 2, at + width / 2];

/**
 * Middle of the door in the wall at `x` between two rooms: where the city says. Older ones do not say it: then toward the street
 * side, moved back if furniture stands in it.
 */
function doorBetween([left, right], x) {
  if (right.data.door !== undefined) return right.maxZ - right.data.door;
  const boxes = [left, right].flatMap(r => roomItems(r.data).filter(it => it.surface !== "wall").map((it) => {
    const bx = itemBox(it);
    return { minX: bx.minX + r.x, maxX: bx.maxX + r.x, minZ: bx.minZ + r.z, maxZ: bx.maxZ + r.z };
  }));
  const spots = [];
  for (let z = left.maxZ - 1.3; z > left.minZ + 1.2; z -= 0.4) spots.push(z);
  const free = spots.find(z => !boxes.some(bx => hits(bx, x - 0.8, x + 0.8, z - DOOR / 2, z + DOOR / 2)));
  return free ?? spots[0] ?? (left.minZ + left.maxZ) / 2;
}

/**
 * b.closed: nobody but its people may go in; see planWorld(). What has only been begun is shut, too: a house without floors
 * gets a ground floor, and a floor without rooms is one closed part (`empty`).
 */
function planBuilding(b, site) {
  const fp = planOf(b);
  const floors = b.floors?.length ? b.floors : [{}];
  const out = {
    id: b.id, name: b.name, type: b.node_type || "bina", landIndex: b.land_index || 0, landName: b.arazi_name || "",
    beylikName: b.beylik_name || "", data: b, x: site.x, z: site.z,
    minX: site.x + fp.min_x, maxX: site.x + fp.max_x, minZ: site.z + fp.min_z, maxZ: site.z + fp.max_z,
    wallHeight: FLOOR_H - 0.2, floors: [], rooms: [], walls: [], stairs: null, door: null,
    height: PLINTH + FLOOR_H * floors.length, closed: !!b.closed,
  };
  out.style = styleOf({ ...b, node_type: out.type }, floors.flatMap(f => (f.rooms || []).map(r => r.name)));

  floors.forEach((f, fi) => {
    const y = PLINTH + fi * FLOOR_H;
    const rooms = (f.rooms || []).map((r, i, all) => {
      const w = r.bounds?.width ?? fp.width / all.length;
      const x = site.x + (r.bounds?.center_x ?? fp.min_x + w * (i + 0.5));
      const z = site.z + (r.bounds?.center_z ?? (fp.min_z + fp.max_z) / 2);
      return {
        id: r.id, name: r.name, label: `${b.name} / ${r.name}`, buildingId: b.id, floorIndex: fi, x, y, z,
        width: w, depth: fp.depth, height: out.wallHeight, minX: x - w / 2, maxX: x + w / 2, minZ: out.minZ, maxZ: out.maxZ,
        mainMasaId: r.main_masa_id || null, data: r,
      };
    });
    const part = (from, to, more) => ({ closed: true, minX: site.x + from, maxX: site.x + to, minZ: out.minZ, maxZ: out.maxZ, ...more });
    const closed = (f.closed || []).map(([from, to, door]) => part(from, to, { data: { door } }));
    if (!rooms.length && !closed.length) closed.push(part(fp.min_x, fp.max_x, { empty: !b.closed }));
    out.floors.push({ id: f.id, name: f.name, index: fi, y, rooms: rooms.map(r => r.id), closed });
    out.rooms.push(...rooms);
  });

  const width = Math.min(1.9, (out.maxX - out.minX) * 0.35);
  const doorX = doorOf(b, site.x, out.rooms.filter(r => r.floorIndex === 0), (out.minX + out.maxX) / 2);
  out.door = { x: doorX, z: out.maxZ + OUTER_T / 2, width, height: 2.45 };
  out.step = { minX: doorX - width / 2 - 0.35, maxX: doorX + width / 2 + 0.35, minZ: out.maxZ + OUTER_T, maxZ: out.maxZ + OUTER_T + 0.38 };

  if (floors.length > 1) {
    const x0 = out.maxX + OUTER_T;
    const z1 = out.maxZ - 0.3;
    out.stairs = {
      minX: x0, maxX: x0 + STAIR.width, minZ: z1 - STAIR_LEN, maxZ: z1, floors: floors.length,
      flight: STAIR.flight, entryZ: z1 - STAIR.entry, landingZ: z1 - STAIR_LEN + STAIR.landing, doorZ: z1 - STAIR.entry / 2,
    };
  }

  out.floors.forEach((f) => {
    const rooms = out.rooms.filter(r => r.floorIndex === f.index);
    const parts = [...rooms, ...f.closed].sort((p, q) => p.minX - q.minX);    // from the left to the right
    const wall = (kind, axis, at, from, to, outward, sides, { openings, blinds = [] }) => out.walls.push({
      buildingId: b.id, floorIndex: f.index, kind, axis, at, from, to, y: f.y, height: out.wallHeight,
      thickness: kind === "inner" ? INNER_T : OUTER_T, outward, rooms: sides, openings, blinds,
    });
    // Shutters hide a closed room as long as one can go into the other rooms of the house.
    const covered = (part, near, over) => {
      if (part.closed) return () => !b.closed;
      const blocks = tall(part.data).map(it => itemBox(it)).filter(near);
      return (p, q) => blocks.some(bx => over(bx, p, q));
    };
    const alongX = (outward) => {
      const list = { openings: [], blinds: [] };
      for (const r of parts) {
        const edge = (outward * fp.depth) / 2;
        const span = [r.minX, r.maxX];
        const free = outward > 0 && f.index === 0 ? without(span, out.door.x - width / 2 - 0.4, out.door.x + width / 2 + 0.4) : [span];
        const shop = out.style === "kafe" && outward > 0 && f.index === 0;
        const made = windowsAlong(free, covered(r, bx => (outward > 0 ? bx.maxZ > edge - 0.7 : bx.minZ < edge + 0.7),
          (bx, p, q) => bx.minX + r.x < q && bx.maxX + r.x > p), shop ? SHOP_WINDOW : HOUSE_WINDOW);
        list.openings.push(...made.openings);
        list.blinds.push(...made.blinds);
      }
      return list;
    };
    const front = alongX(1);
    if (f.index === 0) {
      const way = wayIn(out.door, parts);
      front.openings.push({ type: "door", at: out.door.x, width, height: out.door.height, sill: 0, street: true, locked: !way, way, empty: parts[0].empty });
    }
    const ids = rooms.map(r => r.id);
    wall("outer", "x", out.maxZ + OUTER_T / 2, out.minX - OUTER_T, out.maxX + OUTER_T, 1, ids, front);
    wall("outer", "x", out.minZ - OUTER_T / 2, out.minX - OUTER_T, out.maxX + OUTER_T, -1, ids, alongX(-1));
    const side = (r, outward) => {
      const edge = (outward * r.width) / 2;
      const st = outward > 0 ? out.stairs : null;
      const free = st ? without([r.minZ, r.maxZ], st.minZ - OUTER_T, st.maxZ + OUTER_T) : [[r.minZ, r.maxZ]];
      return windowsAlong(free, covered(r, bx => (outward > 0 ? bx.maxX > edge - 0.7 : bx.minX < edge + 0.7),
        (bx, p, q) => bx.minZ + r.z < q && bx.maxZ + r.z > p));
    };
    const [first, last] = [parts[0], parts[parts.length - 1]];
    wall("outer", "z", out.minX - OUTER_T / 2, out.minZ, out.maxZ, -1, [first.id ?? null], side(first, -1));
    const right = side(last, 1);
    if (out.stairs) right.openings.push({ type: "door", at: out.stairs.doorZ, width: 1.05, height: 2.2, sill: 0, locked: !!last.closed, empty: last.empty });
    wall("outer", "z", out.maxX + OUTER_T / 2, out.minZ, out.maxZ, 1, [last.id ?? null], right);

    for (let i = 0; i + 1 < parts.length; i += 1) {
      const pair = [parts[i], parts[i + 1]];
      if (pair.every(p => p.closed)) continue;
      const x = parts[i].maxX;
      const locked = pair.some(p => p.closed);
      const hall = f.index === 0 && Math.abs(x - out.door.x) < width / 2 + 0.6;      // one hall, up to the street door
      const at = hall ? out.maxZ - 1.6 : doorBetween(pair, x);
      const opening = hall && !locked ? { type: "arch", at, width: 3.2, height: 2.6, sill: 0 } : { type: "door", at, width: DOOR, height: 2.25, sill: 0, locked };
      wall("inner", "z", x, out.minZ, out.maxZ, 0, pair.map(p => p.id ?? null), { openings: [opening] });
    }
    if (out.stairs) {
      const s = out.stairs;
      const t = OUTER_T / 2;
      wall("stair", "x", s.maxZ + t, s.minX, s.maxX + OUTER_T, 1, [null], { openings: [] });
      wall("stair", "x", s.minZ - t, s.minX, s.maxX + OUTER_T, -1, [null], { openings: [] });
      wall("stair", "z", s.maxX + t, s.minZ, s.maxZ, 1, [null], { openings: [{ type: "window", at: (s.minZ + s.maxZ) / 2, width: 0.9, height: 1.5, sill: 1.1 }] });
    }
  });
  return out;
}

/**
 * worldMap: `world_map` of /api/gui/state; terrain: its `terrain` ({river_z, front_z, closed}) when the host sends it.
 * Returns {buildings, houses, rooms: {id: room}, bounds, river, bridge, road, spawn, busStop}. `houses` are the buildings and
 * those that are closed to me ({closed: true}, without rooms): I walk around them like everybody else.
 */
export function planWorld(worldMap, terrain = null) {
  const list = worldMap || [];
  const fallback = fallbackSites(list);
  const buildings = list.map(b => planBuilding(b, b.site || fallback.sites.get(b.id)));
  const houses = [...buildings];
  for (const c of terrain?.closed || []) {
    const name = c.node_type === "saray" ? "Saray" : c.venue ? "Kapalı" : "Özel";  // stands at the door
    houses.splice(c.index, 0, planBuilding({ ...c, closed: true, id: `closed-${c.index}`, name }, c.site));
  }
  const rooms = {};
  buildings.forEach(b => b.rooms.forEach(r => { rooms[r.id] = r; }));
  const riverZ = terrain?.river_z ?? fallback.riverZ;
  const frontZ = terrain?.front_z ?? Math.max(4.4, ...buildings.filter(b => b.landIndex === 0).map(b => b.maxZ));
  const spawn = { x: 0, y: 0, z: frontZ + 13.6, yaw: 0 };
  const edge = (f, start) => houses.reduce((m, b) => f(m, b), start);
  const bounds = {
    minX: edge((m, b) => Math.min(m, b.minX), -14) - 34, maxX: edge((m, b) => Math.max(m, (b.stairs || b).maxX), 14) + 34,
    minZ: edge((m, b) => Math.min(m, b.minZ), riverZ) - 34, maxZ: spawn.z + 26,
  };
  return {
    buildings, houses, rooms, bounds, spawn, frontZ,
    river: { z: riverZ, width: 6.5 },
    bridge: { x: 0, z: riverZ, width: 6.2, length: 9.4, deck: 0.7 },
    road: { x: 0, width: 5.8, minZ: Math.min(...houses.map(b => b.maxZ), riverZ) - 2, maxZ: spawn.z + 6 },
    busStop: { x: -10, z: frontZ + 9.6 },
  };
}

/** House (or its stairs) around a point, ignoring height; also one that is closed to me. */
export function buildingAt(plan, x, z, pad = 0) {
  return plan.houses.find(b => (x > b.minX - pad && x < b.maxX + pad && z > b.minZ - pad && z < b.maxZ + pad)
    || (b.stairs && x > b.stairs.minX - pad && x < b.stairs.maxX + pad && z > b.stairs.minZ - pad && z < b.stairs.maxZ + pad)) || null;
}

/** Room that a person with feet at (x, y, z) is in. The stairs belong to the room they open into. */
export function roomAt(plan, x, y, z, pad = 0) {
  const b = buildingAt(plan, x, z, pad);
  if (!b) return null;
  const fi = Math.round((y - PLINTH) / FLOOR_H);
  const rooms = b.rooms.filter(r => r.floorIndex === Math.max(0, Math.min(b.floors.length - 1, fi)));
  if (!rooms.length || y > b.height || y < -1) return null;
  return rooms.find(r => x >= r.minX - pad && x < r.maxX + pad) || (x < rooms[0].minX ? rooms[0] : rooms[rooms.length - 1]);
}

function stairHeights(b, x, z, out) {
  const s = b.stairs;
  if (!s || x < s.minX - OUTER_T || x > s.maxX || z < s.minZ || z > s.maxZ) return;
  const half = FLOOR_H / 2;
  for (let k = 0; k < s.floors; k += 1) {
    const y = PLINTH + k * FLOOR_H;
    if (z >= s.entryZ) { out.push(y); continue; }
    if (k === s.floors - 1) continue;
    const up = Math.min(1, (s.entryZ - z) / (s.entryZ - s.landingZ)) * half;
    if (z <= s.landingZ) out.push(y + half);
    else if (x < s.minX + s.flight) out.push(y + up);
    else if (x > s.maxX - s.flight) out.push(y + FLOOR_H - up);
  }
}

/** Height of the surface under feet at (x, y, z). terrain(x, z) gives the ground outdoors. */
export function floorAt(plan, x, y, z, terrain = () => 0) {
  const at = [];
  for (const b of plan.houses) {
    if (x > b.minX - OUTER_T && x < b.maxX + OUTER_T && z > b.minZ - OUTER_T && z < b.maxZ + OUTER_T) {
      b.floors.forEach(f => at.push(f.y));
    } else if (x > b.step.minX && x < b.step.maxX && z >= b.step.minZ && z < b.step.maxZ) at.push(PLINTH / 2);
    stairHeights(b, x, z, at);
  }
  const br = plan.bridge;
  if (Math.abs(x - br.x) < br.width / 2 && Math.abs(z - br.z) < br.length / 2) at.push(bridgeHeight(br, z));
  let best = at.length ? -Infinity : terrain(x, z);
  for (const h of at) if (h <= y + STEP && h > best) best = h;
  return best === -Infinity ? Math.min(...at) : best;
}

/** The deck is a gentle arch that meets the road at both ends. */
export function bridgeHeight(bridge, z) {
  const t = Math.min(1, Math.abs(z - bridge.z) / (bridge.length / 2));
  return bridge.deck * Math.cos((t * Math.PI) / 2) + 0.05;
}

/** Boxes that people cannot walk through: walls without what opens of their doorways, stair parts, bridge rails. */
export function planColliders(plan) {
  const boxes = [];
  const add = (minX, maxX, minZ, maxZ, y0, y1) => boxes.push({ minX, maxX, minZ, maxZ, yMin: y0, yMax: y1 });
  for (const b of plan.houses) {
    for (const w of b.walls) {
      const gaps = w.openings.filter(o => o.type !== "window" && !o.locked).map(wayThrough).sort((p, q) => p[0] - q[0]);
      let from = w.from;
      for (const [a, c] of [...gaps, [w.to, w.to]]) {
        if (a - from > 0.02) {
          const t = w.thickness / 2;
          if (w.axis === "x") add(from, a, w.at - t, w.at + t, w.y, w.y + w.height);
          else add(w.at - t, w.at + t, from, a, w.y, w.y + w.height);
        }
        from = c;
      }
    }
    const s = b.stairs;
    if (s) {
      const top = PLINTH + (s.floors - 1) * FLOOR_H;
      add(s.minX + s.flight, s.maxX - s.flight, s.landingZ, s.entryZ, 0, top + 1);
      add(s.maxX - s.flight, s.maxX, s.entryZ - 0.1, s.entryZ, 0, PLINTH + 1.4);  // cupboard under the stairs
      add(s.minX, s.minX + s.flight, s.entryZ - 0.08, s.entryZ, top, top + 1.1);  // railing at the top
    }
  }
  const br = plan.bridge;
  for (const side of [-1, 1]) {
    const x = br.x + side * (br.width / 2 - 0.12);
    add(x - 0.12, x + 0.12, br.z - br.length / 2, br.z + br.length / 2, 0, 1.6);
  }
  return boxes;
}

/** Places in a room (room coordinates) where a person can stand without touching furniture. */
export function freeSpots(room, pad = 0.42) {
  const boxes = roomItems(room.data).filter(it => it.surface !== "wall").map(it => itemBox(it, pad));
  const spots = [];
  const hw = room.width / 2 - 0.55;
  const hd = room.depth / 2 - 0.6;
  for (let z = hd; z >= -hd; z -= 0.55) {
    for (let x = -hw; x <= hw + 0.01; x += 0.55) {
      if (!boxes.some(b => x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ)) spots.push({ x: +x.toFixed(2), z: +z.toFixed(2) });
    }
  }
  return spots;
}
