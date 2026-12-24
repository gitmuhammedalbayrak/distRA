// Which rooms of a storey one can see from a place inside the house: the rooms stand side by side, so a line of sight has
// to pass the doorways between them. Pure logic without three.js.

/**
 * Metres that the contents of each visible room are away at least: {room id: metres}. `eye` {x, z} is somewhere in the
 * house or on its stairs.
 */
export function roomsInSight(building, floorIndex, eye) {
  // One sees nothing through a wall without a doorway, nor through a locked door.
  const doorways = building.walls.filter(w => w.floorIndex === floorIndex && w.axis === "z" && w.kind !== "stair").map((w) => {
    const o = w.openings.find(q => q.type !== "window" && !q.locked);
    return o ? { x: w.at, from: o.at - o.width / 2, to: o.at + o.width / 2 } : { x: w.at, shut: true };
  });
  const seen = {};
  for (const room of building.rooms.filter(r => r.floorIndex === floorIndex)) {
    let [low, high, away] = [-Infinity, Infinity, 0];        // slopes of the lines that pass all doorways up to here
    for (const d of doorways) {
      const dx = d.x - eye.x;
      if (dx * (room.x - d.x) <= 0) continue;                // not on the way
      if (d.shut) { high = -Infinity; break; }
      const slopes = [(d.from - eye.z) / dx, (d.to - eye.z) / dx];
      low = Math.max(low, Math.min(...slopes));
      high = Math.min(high, Math.max(...slopes));
      away = Math.max(away, Math.hypot(dx, d.from - eye.z > 0 ? d.from - eye.z : Math.max(0, eye.z - d.to)));
    }
    if (low < high) seen[room.id] = away;
  }
  return seen;
}
