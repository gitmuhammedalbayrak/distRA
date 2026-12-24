// Brings me to people, places and things of this city: on foot when it is near, otherwise with a short fade to the
// door of the house, and on foot from there.
import { turnTo, yawTo } from "./body.js";
import { placesNextTo } from "./companion3d.js";
import { roomAt } from "./layout.js";
import { entranceTo } from "./people3d.js";
import { arrivalSpot } from "./player.js";

const FAR = 30;                 // metres that one walks, about
const ROUND = [0, 0.6, -0.6, 1.2, -1.2, 1.9, -1.9, Math.PI];      // where one can stand to talk to somebody: in front first

/** About how far one walks from `me` to a goal. Another floor means the stairs. */
export const metres = (me, goal) => Math.hypot(goal.x - me.x, goal.z - me.z) + Math.abs(goal.y - me.y) * 4;
/** Whether that is too far to go all the way on foot. */
export const isFar = (me, goal) => metres(me, goal) > FAR;

export function createGuide(world) {
  const { player, plan, hud, nav } = world;
  let turning = null;           // {yaw, left}: after the walk I turn to what I came for, for `left` more seconds
  let errand = 0;

  /** Whether it is too far to go there all the way on foot. The same for everything that is in one room. */
  const far = (goal) => isFar(player.position, plan.rooms[goal.roomId] || goal);

  /** To the door of the house with a fade if it is far, then on foot. Resolves false if I went elsewhere on the way. */
  async function travel(goal, reach, wanted) {
    if (far(goal)) {
      const door = goal.roomId ? entranceTo(plan, plan.rooms[goal.roomId], world.terrain) : goal;
      await hud.curtain(true);
      if (wanted()) player.teleport({ ...(nav.standing(door, 0.9) || door), yaw: door.yaw });
      hud.curtain(false);
    }
    if (player.seat) await player.stand();
    if (!wanted()) return false;
    if (nav.path(player.position, goal, { reach })) return (await player.walkTo(goal, { reach })) && wanted();
    // Furniture leaves no way there.
    await hud.curtain(true);
    if (wanted()) player.teleport(nav.standing(goal, 2.5) || (goal.roomId ? arrivalSpot(plan, plan.rooms[goal.roomId]) : goal));
    hud.curtain(false);
    return wanted();
  }

  /** goal: {x, y, z, roomId, reach, yaw or face {x, z}}. Resolves true when I am there, false if I went elsewhere on the way. */
  async function go(goal) {
    const { position: me } = player;
    const { reach = 0.9, face } = goal;
    const mine = ++errand;
    const wanted = () => mine === errand && (!goal.roomId || !!plan.rooms[goal.roomId]);       // somebody can take the room down meanwhile
    turning = null;
    player.top.follow = true;                                        // also from above one sees where one walks
    world.topview?.follow();
    const there = player.roomId === goal.roomId && Math.hypot(goal.x - me.x, goal.z - me.z) < reach;
    if (!there && !(await travel(goal, reach, wanted))) return false;
    const yaw = face ? yawTo(face.x - me.x, face.z - me.z) : goal.yaw;
    if (yaw !== undefined) turning = { yaw, left: 1.5 };
    return true;
  }

  return {
    go,
    far,
    /** Where one arrives in a room. */
    roomGoal: (id) => ({ ...arrivalSpot(plan, plan.rooms[id], world.people?.list() || []), roomId: id }),
    /** In front of somebody, at the distance of a talk. */
    personGoal(entry) {
      const spots = placesNextTo(entry, entry.yaw, 1.5, ROUND);
      const spot = spots.find(s => (roomAt(plan, s.x, s.y, s.z)?.id ?? null) === entry.roomId && nav.free(s.x, s.y, s.z)) || entry;
      return { x: spot.x, y: entry.y, z: spot.z, roomId: entry.roomId, reach: 1.6, face: { x: entry.x, z: entry.z } };
    },
    /** Next to a thing of the rooms (world.items). */
    thingGoal(item) {
      const room = plan.rooms[item.roomId];
      const at = { x: room.x + item.x, z: room.z + item.z };
      return { ...at, y: room.y, roomId: room.id, reach: Math.max(item.width, item.depth) / 2 + 1.2, face: at };
    },
    update(dt) {
      if (!turning) return;
      turning.left -= dt;
      if (turning.left < 0 || player.seat || player.body.speed > 0.2) { turning = null; return; }
      player.body.yaw = turnTo(player.body.yaw, turning.yaw, 6, dt);
      player.yaw = turnTo(player.yaw, turning.yaw, 4, dt);
    },
  };
}
