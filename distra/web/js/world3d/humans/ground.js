// The floor under the feet as one sees it. The plan of the city knows stairs only as a slope, on which bodies glide
// smoothly; feet belong on the steps.
import { FLOOR_H, PLINTH, buildingAt, floorAt } from "../layout.js";

const STEPS = 11;                    // of a flight (buildings/stairs.js)
const RISE = FLOOR_H / 2 / STEPS;
const FAR_OFF = 0.6;                 // metres; no foot goes that far up or down from the body

/**
 * The ground of the city of `world` for somebody whose body is at height y:
 * way(x, y, z) = its height as bodies feel it, height(x, y, z) = the surface under a foot,
 * tread(x, z) = depth of the steps at that place, 0 where there are no stairs; all flights lead along z.
 * middle(x, z) = z of the middle of the step there.
 */
export function makeGround(world) {
  const steps = (x, z) => world.steps?.(x, z);      // they are there for a moment only (journey/drive.js: stepsAt)
  const flight = (x, z) => {
    const s = world.plan && buildingAt(world.plan, x, z)?.stairs;
    return s && x > s.minX && z < s.entryZ && z > s.landingZ ? s : null;
  };
  const way = (x, y, z) => {
    const floor = world.plan ? floorAt(world.plan, x, y, z, world.terrain) : y;
    return Math.abs(floor - y) < FAR_OFF ? floor : y;
  };
  const depth = (s) => (s ? (s.entryZ - s.landingZ) / STEPS : 0);
  return {
    way,
    height(x, y, z) {
      const step = steps(x, z);
      if (step) return Math.abs(step.top - y) < FAR_OFF ? step.top : y;
      const floor = way(x, y, z);
      return flight(x, z) ? PLINTH + Math.round((floor - PLINTH) / RISE) * RISE : floor;
    },
    tread: (x, z) => steps(x, z)?.depth ?? depth(flight(x, z)),
    middle(x, z) {
      const step = steps(x, z);
      if (step) return step.middle;
      const s = flight(x, z);
      const go = depth(s);
      return go ? s.entryZ - Math.round((s.entryZ - z) / go) * go : z;
    },
  };
}
