// Which places of a room people can walk to from its doors. Uses the same steps as the walkers of physics.js, so that
// they really find the way to every place that is chosen here. Pure logic.
const STEP = 0.3;               // grid of the walkers, anchored at their goal
const BODY = 0.29;
const AT_DOOR = 0.45;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]].map(([x, z]) => ({ x, z }));
const SHUT = 1;                 // states of a place in the grid; 0 is free
const BEEN = 2;

/** Does somebody who stands at (x, z) touch the box? */
function touches(box, x, z) {
  const dx = Math.max(box.minX - x, 0, x - box.maxX);
  const dz = Math.max(box.minZ - z, 0, z - box.maxZ);
  return dx * dx + dz * dz < BODY * BODY;
}

/** `frame`: roomFrame() of room.js; `solids`: boxes {minX, maxX, minZ, maxZ}. */
export function createWays({ faces, doors }, solids) {
  const exits = doors.map(d => ({ x: d.x + d.into.x * 0.4, z: d.z + d.into.z * 0.4 }));
  const inside = (x, z) => x > faces.minX + BODY && x < faces.maxX - BODY && z > faces.minZ + BODY && z < faces.maxZ - BODY;
  const free = (x, z) => inside(x, z) && !solids.some(b => touches(b, x, z));

  /** Length of the way from (x, z) to the nearest door in metres; Infinity if there is none. */
  function toDoor(x, z) {
    if (!free(x, z)) return Infinity;
    if (!exits.length) return 0;
    // The grid goes from wall to wall, row after row; at the walls nothing is free, so nobody walks out of it.
    const left = Math.ceil((x - faces.minX) / STEP);
    const back = Math.ceil((z - faces.minZ) / STEP);
    const wide = left + Math.ceil((faces.maxX - x) / STEP) + 1;
    const deep = back + Math.ceil((faces.maxZ - z) / STEP) + 1;
    const placeX = i => x + (i - left) * STEP;
    const placeZ = k => z + (k - back) * STEP;
    const grid = new Uint8Array(wide * deep);
    for (let k = 0; k < deep; k += 1) for (let i = 0; i < wide; i += 1) if (!inside(placeX(i), placeZ(k))) grid[k * wide + i] = SHUT;
    for (const b of solids) {
      const lastX = Math.min(wide - 1, Math.ceil((b.maxX + BODY - x) / STEP) + left);
      const lastZ = Math.min(deep - 1, Math.ceil((b.maxZ + BODY - z) / STEP) + back);
      for (let k = Math.max(0, Math.floor((b.minZ - BODY - z) / STEP) + back); k <= lastZ; k += 1) {
        for (let i = Math.max(0, Math.floor((b.minX - BODY - x) / STEP) + left); i <= lastX; i += 1) {
          if (touches(b, placeX(i), placeZ(k))) grid[k * wide + i] = SHUT;
        }
      }
    }
    const line = [back * wide + left];
    grid[line[0]] = BEEN;
    for (let n = 0, next = 0; next < line.length; n += 1) {
      for (const end = line.length; next < end; next += 1) {
        const at = line[next];
        const i = at % wide;
        const px = placeX(i);
        const pz = placeZ((at - i) / wide);
        if (exits.some(e => (e.x - px) ** 2 + (e.z - pz) ** 2 < AT_DOOR * AT_DOOR)) return n * STEP;
        for (const side of SIDES) {
          const aside = at + side.x;
          const ahead = side.z * wide;
          // Nobody walks slantwise between two things that meet at a corner.
          if (grid[aside + ahead] || (side.x && side.z && (grid[aside] === SHUT || grid[at + ahead] === SHUT))) continue;
          grid[aside + ahead] = BEEN;
          line.push(aside + ahead);
        }
      }
    }
    return Infinity;
  }
  return { free, toDoor };
}
