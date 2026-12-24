// Draws the buildings of the plan (layout.js): the outside, the rooms, stairs, doors and ceiling lamps. The parts live in
// buildings/; colliders and walkable heights come from layout.js.
import { createExterior } from "./buildings/exterior.js";
import { createFinishes } from "./buildings/finishes.js";
import { createInterior } from "./buildings/interior.js";
import { describe } from "./buildings/style.js";
import { createViews } from "./buildings/views.js";

export function createBuildings(world) {
  const { plan, quality, materials } = world;
  const group = new THREE.Group();
  group.name = "buildings";
  const finishes = createFinishes(world);
  const ctx = { world, finishes, quality };
  const outsides = plan.houses.map((b) => {
    const d = describe(b);
    return { d, exterior: createExterior(d, ctx) };
  });
  // Of a house that is closed to me there is nothing but the outside: its door is shut and its windows show no room.
  const houses = outsides.filter(({ d }) => !d.b.closed).map(house => ({ ...house, interior: createInterior(house.d, ctx) }));
  for (const { exterior } of outsides) group.add(exterior.group);
  for (const { interior } of houses) group.add(interior.group);
  const views = createViews(houses, { quality, unseen: () => world.unseen });
  const textures = new Set(["wall.plaster", ...houses.flatMap(h => h.interior.textures)]);
  const parts = houses.flatMap(({ interior }) => [...interior.storeys, interior.tower].filter(Boolean));
  const nobody = [];
  world.scene.add(group);

  return {
    group,
    /** Lamps for core.setLamps(). */
    lamps: [...houses.flatMap(h => h.interior.lamps), ...outsides.flatMap(h => h.exterior.lamps)],
    hitTargets: outsides.flatMap(h => h.exterior.hitTargets),
    /** Resolves when the buildings around the first viewpoint are complete. */
    ready: Promise.all([finishes.ready, views.ready, materials.preload([...textures])]),
    /** mode "walk" or "top"; from above: the storey to look into, cutaway (walls cut at 1.1 m) and roof (leave it on). */
    setView(view) { views.set(view); },
    /** eye: camera position; others: feet of people, for whom doors open too. */
    update(dt, now, eye, others = nobody) {
      views.update(eye);
      for (const part of parts) if (part.bins > 0 && part.swing) part.swing.update(dt, eye, others);
    },
    /** Free distance from a along d (unit vector) before a door leaf, at most max. glass: false for a look, which goes through it. */
    ray: (a, d, max, glass = true) => parts.reduce((free, { swing }) => (swing ? swing.ray(a, d, free, glass) : free), max),
    dispose() {
      outsides.forEach(h => h.exterior.dispose());
      houses.forEach(h => h.interior.dispose());
      finishes.dispose();
      group.removeFromParent();
    },
  };
}
