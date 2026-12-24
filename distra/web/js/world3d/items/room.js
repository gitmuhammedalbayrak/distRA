// What the plan of the building says about one room, in the room's own coordinates (x and z from its middle), and which
// places in it are free. Pure logic without three.js.
import { RISE } from "../buildings/shapes.js";
import { describe } from "../buildings/style.js";
import { inside, touch } from "./plane.js";

/**
 * {faces: inner faces of the walls {minX, maxX, minZ, maxZ}, height, style, kind, doors, windows}; kind: "office",
 * "hall", "bed", "archive", "library", "cafe", "council" or "guest".
 * Doors and windows are places on a wall that look into the room: {x, z, rot, into: {x, z}, width, sill, top}.
 */
export function roomFrame(plan, room) {
  const { walls, style, rooms } = describe(plan.buildings.find(b => b.id === room.buildingId));
  const faces = { minX: -room.width / 2, maxX: room.width / 2, minZ: -room.depth / 2, maxZ: room.depth / 2 };
  const doors = [];
  const windows = [];
  for (const w of walls.filter(q => q.floorIndex === room.floorIndex && q.rooms.includes(room.id))) {
    const across = w.axis === "x";                       // runs from left to right
    const at = w.at - (across ? room.z : room.x);
    const key = (at < 0 ? "min" : "max") + (across ? "Z" : "X");
    // Outer walls grow outwards from the edge of the room; walls between rooms stand on the edge.
    if (w.kind === "inner") faces[key] = at + (at < 0 ? w.thickness / 2 : -w.thickness / 2);
    const sign = at < 0 ? 1 : -1;
    const into = across ? { x: 0, z: sign } : { x: sign, z: 0 };
    for (const o of w.openings) {
      const along = o.at - (across ? room.x : room.z);
      const half = (across ? room.width : room.depth) / 2;
      if (Math.abs(along) > half || o.blind) continue;   // in the next room, or closed behind furniture
      const place = {
        x: across ? along : faces[key], z: across ? faces[key] : along, rot: Math.atan2(into.x, into.z), into, width: o.width,
        sill: o.sill, top: o.sill + o.height + RISE[o.head](o.width),
      };
      if (o.type === "window") windows.push(place);
      else if (o.type === "door" || o.type === "arch") doors.push(place);
    }
  }
  return { faces, height: room.height, style, kind: rooms.find(r => r.room.id === room.id).kind, doors, windows };
}

export const onFloor = (t) => t.stands === "floor";
/** The floor in front of a door, `deep` metres into the room. */
export const doorway = (door, deep) => ({ x: door.x + (door.into.x * deep) / 2, z: door.z + (door.into.z * deep) / 2, rot: door.rot, w: door.width, d: deep });

/** Is this rect inside the room, out of the doorways and clear of what stands on the floor? */
export function isFree(rect, { frame, things }, { except = [], gap = 0, door = 0.6 } = {}) {
  return inside(rect, frame.faces, 0.02)
    && !(door && frame.doors.some(d => touch(rect, doorway(d, door))))
    && !things.some(t => onFloor(t) && !t.passable && !except.includes(t) && touch(rect, t, gap));
}

/** The walls of a room: the direction in which they look, and how far a thing is from them. */
const wallsAt = (p, faces) => [
  { off: p.z - faces.minZ, rot: 0 }, { off: faces.maxZ - p.z, rot: Math.PI }, { off: p.x - faces.minX, rot: Math.PI / 2 }, { off: faces.maxX - p.x, rot: -Math.PI / 2 },
];
const turned = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

/** Pictures and boards hang flat on the nearest wall and look into the room, whatever small gap the data has. */
export function hang(t, { faces }) {
  // In a corner the direction of the picture tells which of the two walls is meant.
  const cost = (w) => w.off + (turned(t.rot, w.rot) > 0.8 ? 0.6 : 0);
  const { rot } = wallsAt(t, faces).reduce((a, b) => (cost(b) < cost(a) ? b : a));
  const along = (v, min, max) => Math.min(max - t.w / 2 - 0.04, Math.max(min + t.w / 2 + 0.04, v));
  const deep = t.d / 2 + 0.005;
  if (Math.abs(Math.sin(rot)) < 0.5) return { ...t, rot, x: along(t.x, faces.minX, faces.maxX), z: rot === 0 ? faces.minZ + deep : faces.maxZ - deep };
  return { ...t, rot, z: along(t.z, faces.minZ, faces.maxZ), x: rot > 0 ? faces.minX + deep : faces.maxX - deep };
}
