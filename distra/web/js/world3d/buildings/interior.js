// What is inside a building: one part per storey and one for the stair tower, each merged per material and lit by one
// baked picture (light.js). A part is built when somebody comes near, in small steps, so that no frame waits long.
import { createMesher } from "./mesher.js";
import { cloth, paint, tone } from "./finishes.js";
import { CUT, REVEAL, buildRoom, shapesOf, towerOf } from "./rooms.js";
import { dressRoom } from "./panels.js";
import { createRoomLight } from "./light.js";
import { hang, lampsOf } from "./lamps.js";
import { buildStairs } from "./stairs.js";
import { createSwing, doorsOf, drawDoors } from "./doors.js";

/**
 * Floors: average colour, for the light that they throw back, and `polish`, the factor on the roughness of the texture;
 * stain: a varnish that deepens the colour.
 */
const FLOORS = {
  "floor.parquet": { tone: [0.293, 0.163, 0.075], polish: 2.8 }, "floor.planks": { tone: [0.263, 0.153, 0.076], polish: 0.85, stain: 0xe6d9cb },
  "floor.walnut": { tone: [0.326, 0.168, 0.064], polish: 0.6 }, "floor.marble": { tone: [0.444, 0.337, 0.195], polish: 0.5 },
  "floor.checker": { tone: [0.204, 0.168, 0.155], polish: 0.4 }, "floor.stone": { tone: [0.076, 0.077, 0.077], polish: 0.6 },
};
/** Stand-ins on the low tier, so that a storey has two floors at most. */
const PLAIN_FLOORS = { "floor.parquet": "floor.planks", "floor.walnut": "floor.planks", "floor.stone": "floor.checker", "floor.marble": "floor.checker" };
const OAK = [0.358, 0.21, 0.097];  // average colour of the wood texture
const CEILING = 0xf5f3ed;
const SILL = 0.84;                 // what ends below this height cannot be seen through a window from below
const STAIR_WALL = 0xf0eadd;
const STAIR_FLOOR = [0.62, 0.6, 0.55];
/**
 * Walls and floors are drawn a pixel further back than they are. Otherwise renderers that are not exact at edges let them
 * through where one looks along thin mouldings, casings and skirting boards: rows of dots.
 */
const SET_BACK = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };

const hexOf = (rgb) => new THREE.Color(...rgb).getHex();

function skinsOf(d, detail) {
  /** Wood whose average colour is `hex`; nothing can be lighter than the texture itself. */
  const wood = (hex) => (detail ? { bucket: "wood", color: tone(hex).map((v, i) => v / OAK[i]), mean: tone(hex) } : paint(hex, 0.45));
  const plaster = (hex) => (detail ? cloth("wall", hex) : paint(hex, 0.9));
  const stone = detail ? cloth("stone.marble") : paint(0xdcd8ce, 0.4);
  const panel = d.style === "kutuphane" ? wood(0x966f48) : wood(0x79573a);
  const door = tone(d.colours.door);
  const cafe = d.style === "kafe";
  const noble = d.style === "saray" || d.style === "kutuphane";
  const brass = paint(0xb98d45, 0.3, 1);
  return {
    wall: plaster,
    stairWall: plaster(STAIR_WALL),
    ceiling: plaster(CEILING),
    floor: ({ finish: { floor } }) => (detail ? cloth(floor, FLOORS[floor].stain) : cloth(PLAIN_FLOORS[floor] || floor)),
    trim: paint(0xf1ede3, 0.45),
    frame: paint({ saray: 0x5c3b26, kutuphane: 0x4a3a2c }[d.style] ?? d.colours.frame, 0.5),  // as `frame` of exterior.js
    stucco: paint(0xf3f0e8, 0.8),
    sill: paint(0xece8de, 0.35),
    marble: paint(0xe6e1d6, 0.28),
    brass,
    plate: noble ? brass : paint(0xf4f2ec, 0.35),
    gold: paint(0xc89b45, 0.4, 1),
    radiator: paint(0xf4f2ec, 0.35),
    panel,
    stairPanel: noble ? panel : paint(0xb4b59f, 0.5),
    dado: cafe ? paint(hexOf(door.map(v => v + (1 - v) * 0.12)), 0.5) : paint(0xf3efe5, 0.45),
    door: noble ? panel : paint(0xefeadf, 0.42),
    // Lighter than the colour of the house, which is meant for the sun.
    streetDoor: cafe ? paint(d.colours.door, 0.4) : wood(hexOf(door.map(v => v * 2.4))),
    stone,
    tread: stone,
    riser: paint(0xf1ede3, 0.5),
    carpet: paint(0x6d2a2a, 0.95),
    stripe: paint(0xb99a62, 0.95),
    rail: paint(0x4a2a18, 0.35),
    baluster: paint(0xf1ede3, 0.45),
  };
}

/** Puts the triangles that end below height y at the beginning of the index and returns how much of it they take. */
function lowFirst({ geometry, ends }, y) {
  const heights = geometry.attributes.position;
  const list = geometry.index.array.subarray(0, ends[0]);
  const [low, rest] = [[], []];
  for (let i = 0; i < list.length; i += 3) {
    const under = heights.getY(list[i]) < y && heights.getY(list[i + 1]) < y && heights.getY(list[i + 2]) < y;
    (under ? low : rest).push(list[i], list[i + 1], list[i + 2]);
  }
  list.set(low);
  list.set(rest, low.length);
  return low.length;
}

/** The windows of a room, for the pictures of them in floors, wood and metal. */
function panesOf(s) {
  return s.sides.flatMap(({ f, openings }) => openings.filter(o => o.type === "window").map((o) => {
    const [x, , z] = f.o.map((v, i) => v + f.u[i] * o.a - f.n[i] * REVEAL);
    const alongX = f.n[0] === 0;
    return { along: alongX ? x : z, line: alongX ? z : x, alongX, y: s.y + o.sill + o.height / 2, w: o.width, h: o.height, from: s.minX, to: s.maxX };
  }));
}

/**
 * Place in the light picture for a point of a door. The street door may belong to two rooms, half to each; where one of them is
 * closed, the light of the other one goes on as in a mirror.
 */
function lightAt(door, shapes) {
  const same = (o) => o.wall === door.wall && o.at === door.opening.at;
  const sides = shapes.flatMap(s => s.sides).filter(q => q.f.n[0] === door.f.n[0] && q.f.n[2] === door.f.n[2] && q.openings.some(same));
  const places = sides.map(side => ({ side, at: side.openings.find(same) }));
  return (a, b) => {
    const { side, at } = places.find(p => p.at.a + a > 0 && p.at.a + a < p.side.w) || places[0];
    const x = at.a + a;
    return side.f.light(x < 0 ? -x : Math.min(x, 2 * side.w - x), at.sill + b);
  };
}

/** d: style.js describe(b); ctx: {finishes, quality}. */
export function createInterior(d, { finishes, quality }) {
  const low = quality.settings.name === "low";
  const detail = low ? 0 : 1;
  const skins = skinsOf(d, detail);
  const group = new THREE.Group();
  const light = {
    eaves: { over: d.eaves, y: d.top - 0.05 }, density: low ? 7 : 8, sunny: low,
    toneOf: (s) => (s.finish
      ? { wall: tone(s.finish.tint), floor: FLOORS[s.finish.floor].tone, ceiling: tone(CEILING) }
      : { wall: tone(STAIR_WALL), floor: STAIR_FLOOR, ceiling: tone(CEILING) }),
  };
  const materialOf = (name, key, picture, windows) => {
    if (name === "paint") return finishes.paint(key, "room", picture, windows);
    if (name === "glass") return finishes.glass;
    if (name === "caps") return finishes.caps;
    if (name === "wall") return Object.assign(finishes.indoor("wall.plaster", key, picture, { tint: 0xffffff }), SET_BACK);
    if (name === "wood") return finishes.indoor("wood.oak", key, picture, { windows });
    if (name === "ornament") return finishes.indoor(name, key, picture, { windows });
    return Object.assign(finishes.indoor(name, key, picture, { windows, roughness: FLOORS[name]?.polish }), SET_BACK);
  };

  /**
   * One part. Its generator `work` builds it, a few milliseconds up to each `yield`: first all that can be seen (then it is
   * `shaped`), then the light (`done`). shapes: its rooms; draw(k, shape): models one, a generator too; doors: the leaves
   * that hang in it. The part holds meshes with `ends`, the lengths of their index up to each cut height.
   */
  function partOf(key, y, cuts, shapes, doors, draw) {
    const part = { y, group: new THREE.Group(), meshes: [], swing: null, shaped: false, done: false, work: null, bins: 0, upper: false, dispose() {} };
    part.group.visible = false;
    group.add(part.group);
    const windows = finishes.windowList(shapes.flatMap(panesOf));
    const add = (made, name, picture, moving) => {
      const mesh = new THREE.Mesh(made.geometry, materialOf(name, key, picture, windows));
      mesh.name = `${moving ? "door" : "room"} ${name}`;
      mesh.matrixAutoUpdate = false;
      mesh.receiveShadow = name !== "glass" && name !== "caps";
      // The faces that look away from the sun stop it, so the walls of a room keep the sun of the next one out.
      mesh.castShadow = name === "wall" || (moving && name !== "glass");
      if (name === "glass") mesh.renderOrder = 1;
      if (moving) {
        // A leaf is so thin that its back faces alone would let the sun through; the sphere has room for open leaves.
        mesh.material.shadowSide = THREE.DoubleSide;
        made.geometry.computeBoundingSphere();
        made.geometry.boundingSphere.radius += 1.1;
      }
      part.group.add(mesh);
      part.meshes.push({ mesh, ends: made.ends, low: lowFirst(made, part.y + SILL), caps: name === "caps" });
      return made.geometry;
    };
    if (!shapes.length) return Object.assign(part, { done: true, show(n) { part.bins = n; } });   // all its rooms are closed to me
    function* build() {
      const baked = createRoomLight(shapes, { ...light, lampsOf: (s) => (s.lamps || []).map(l => ({ ...l, power: l.intensity * 0.02 })) });
      part.dispose = () => { baked.dispose(); part.meshes.forEach(q => q.mesh.geometry.dispose()); };
      yield;
      const m = createMesher({ cuts });
      for (const s of shapes) yield* draw({ m, d, detail, skins }, s);
      for (const name of m.names()) {
        const made = m.finish(name);
        yield;
        add(made, name, baked.texture, false);
      }
      if (doors.length) {
        const leaves = createMesher({ cuts });
        drawDoors({ m: leaves, d, detail, skins, sunny: low }, doors, door => lightAt(door, shapes));
        yield;
        const geometries = leaves.names().map(name => add(leaves.finish(name), name, baked.texture, true));
        part.swing = createSwing(doors, geometries);
      }
      part.shaped = true;
      part.show(part.bins, part.upper);
      yield;
      yield* baked.work();
      part.done = true;
    }
    part.work = build();
    /** Draws the storey bins 0..n-1 of the part, 0 hides it; upper: without what nobody below can see. */
    part.show = (n, upper = false) => {
      part.bins = n;
      part.upper = upper;
      part.group.visible = n > 0 && part.shaped;
      for (const { mesh, ends, low, caps } of part.meshes) {
        const all = n > cuts.length;
        const from = upper ? low : 0;
        const to = all ? mesh.geometry.index.count : ends[Math.max(0, n - 1)];
        mesh.geometry.setDrawRange(from, to - from);
        mesh.visible = to > from && !(caps && all);
      }
    };
    return part;
  }

  const lamps = [];
  const storeys = d.storeys.map((storey) => {
    const shapes = shapesOf(d, storey.index);
    for (const s of shapes) lamps.push(...(s.lamps = lampsOf(s, d.style)));
    const doors = doorsOf(d, storey.index).filter(door => door.kind === "room" || (door.kind === "street" && !door.opening.locked));  // else fittings.js draws it
    return partOf(`${d.b.id}|${storey.index}`, storey.y, [storey.y + CUT, storey.ceiling], shapes, doors, function* drawRoom(k, s) {
      yield* buildRoom(k, s);
      yield* dressRoom(k, s);
      k.m.inBin(2, () => s.lamps.forEach(l => hang(k, l, s.ceiling.light(l.x - s.x0, l.z - s.z0))));
      yield;
    });
  });
  let tower = null;
  if (d.tower) {
    const s = towerOf(d);
    const doors = d.storeys.flatMap(storey => doorsOf(d, storey.index).filter(door => door.kind === "stair"));
    tower = partOf(`${d.b.id}|stairs`, s.y, d.storeys.flatMap(q => [q.y + CUT, q.ceiling]), [s], doors, buildStairs);
  }
  const textures = [...(detail ? ["wood.oak"] : []), ...d.rooms.map(finish => skins.floor({ finish }).bucket)];
  return { group, storeys, tower, lamps, textures, dispose() { [...storeys, tower].forEach(part => part?.dispose()); } };
}
