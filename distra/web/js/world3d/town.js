// What follows from the plan of the city: the land outdoors, the houses and everything in them. When somebody has built,
// the new town is made ready behind the one on screen and takes its place between two pictures. So people, conversations
// and the line to the city go on while the walls move.
import { createBuildings } from "./buildings.js";
import { mover } from "./city.js";
import { createItems } from "./items.js";
import { planColliders } from "./layout.js";
import { createMaterials } from "./materials.js";
import { createNature } from "./nature.js";

const PATIENCE = 20000;          // ms until the new town is shown as far as it is there
const ASLEEP = 2000;             // ms after which nobody waits for the next picture: a hidden page draws none

/** All that one sees of a plan from outside, except for the houses themselves: while it stays the same, so does the land. */
const landscape = ({ houses, bounds, river, bridge, road, spawn, frontZ, busStop }) => JSON.stringify([
  bounds, river, bridge, road, spawn, frontZ, busStop,
  houses.map(({ landIndex, landName, type, style, minX, maxX, minZ, maxZ, door, step, stairs }) => [landIndex, landName, type, style, minX, maxX, minZ, maxZ, door, step, stairs]),
]);

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** Resolves when the next picture has been drawn. */
const picture = () => Promise.race([new Promise((resolve) => { requestAnimationFrame(() => setTimeout(resolve)); }), pause(ASLEEP)]);

export function createTown(world) {
  let land = null;               // {nature, looks, stage, materials}
  let houses = null;             // {buildings, items, world, stage, materials}
  let next = null;               // {houses, eye()} that are being made ready
  let gone = false;

  /** A part has a stage and materials of its own, so that nothing of it is left when it goes. */
  function apart(plan, more = {}) {
    const stage = new THREE.Group();
    const materials = createMaterials(world);
    return { stage, materials, world: Object.assign(Object.create(world), { plan, scene: stage, materials, ...more }) };
  }
  function makeLand(plan) {
    const part = apart(plan);
    return { ...part, looks: landscape(plan), nature: createNature(part.world) };
  }
  function makeHouses(plan, more) {
    const part = apart(plan, more);
    return { ...part, buildings: createBuildings(part.world), items: null };
  }
  function furnish(part, { nature }) {
    part.items = createItems(part.world);
    for (const seat of nature.seats) part.items.seats.set(seat.id, seat);      // benches in the street
  }
  function clear(part) {
    part.items?.dispose();
    part.buildings?.dispose();
    part.nature?.dispose();
    part.materials.dispose();
    part.stage.removeFromParent();
  }

  /** Puts land and houses on screen. Returns what was there before. */
  function show(plan, newLand, newHouses) {
    const old = [land !== newLand && land, houses].filter(Boolean);
    old.forEach(part => part.stage.removeFromParent());
    [land, houses] = [newLand, newHouses];
    houses.world.unseen = false;
    Object.assign(world, { nature: land.nature, buildings: houses.buildings, items: houses.items });
    world.walls.setGroup("plan", planColliders(plan));
    world.solids.setGroup("plan", planColliders(plan));
    world.solids.setGroup("nature", land.nature.colliders);
    world.scene.add(land.stage, houses.stage);
    api.furnitureChanged();
    return old;
  }

  const api = {
    /** All houses that are drawn or made ready: [{buildings, items}]. */
    get sets() { return [houses, next?.houses].filter(set => set?.items); },
    /** Furniture has moved. */
    furnitureChanged() {
      world.solids.setGroup("items", world.items.colliders);
      world.core.setLamps([...world.buildings.lamps, ...world.items.lamps]);
    },
    /**
     * Makes the town of a plan ready and shows it. Then the bus tells "plan": {before, move}, with the old plan and the mover
     * of city.js. Resolves false if this view has ended meanwhile.
     */
    async renew(plan) {
      const before = { ...world.plan };
      const move = mover(before, plan);
      const from = new THREE.Vector3();
      let newLand = land;
      let newHouses = null;
      const steps = [
        () => { if (land.looks !== landscape(plan)) newLand = makeLand(plan); },
        // What the furniture reports while it is made ready is not true yet.
        () => { newHouses = makeHouses(plan, { unseen: true, people: null, furnitureChanged: null }); },
        () => {
          furnish(newHouses, newLand);
          next = { houses: newHouses, eye: (eye) => from.copy(move(eye) || eye) };
          world.topview.apply();
        },
      ];
      try {
        await world.furniture.ready;
        for (const step of steps) {
          await picture();
          if (gone) return false;
          step();
        }
        const parts = newLand === land ? [newHouses] : [newLand, newHouses];
        const made = Promise.allSettled([newLand.nature, newHouses.buildings, newHouses.items].map(p => p.ready))
          .then(() => Promise.all(parts.map(part => world.core.compile(part.stage))));
        await Promise.race([made, pause(PATIENCE)]);
        if (gone) return false;
        Object.assign(world.plan, plan);
        next = null;
        const old = show(plan, newLand, newHouses);
        world.nav.forget();
        world.bus.emit("plan", { before, move });
        await picture();         // the materials of both towns share their shaders: the old ones go when the new ones are in use
        old.forEach(clear);
        return true;
      } finally {
        next = null;
        if (newHouses && newHouses !== houses) clear(newHouses);
        if (newLand !== land) clear(newLand);
      }
    },
    update(dt, now, eye, others) {
      land.nature.update(dt, now, eye);
      houses.buildings.update(dt, now, eye, others);
      houses.items.update(dt, now, eye);
      if (!next) return;
      const there = next.eye(eye);       // from where I shall see them
      next.houses.buildings.update(dt, now, there);
      next.houses.items.update(dt, now, there);
    },
    dispose() {
      gone = true;
      clear(houses);
      clear(land);
    },
  };

  land = makeLand(world.plan);
  houses = makeHouses(world.plan);
  furnish(houses, land);
  show(world.plan, land, houses);
  return api;
}
