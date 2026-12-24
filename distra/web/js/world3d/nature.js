// Everything outdoors: the land with its streets, the river and the bridge, trees and plants, and what stands in the
// streets. nature/site.js decides where things are; the other files in nature/ draw them.
import { createBackdrop } from "./nature/backdrop.js";
import { createBenches } from "./nature/benches.js";
import { createBirds } from "./nature/birds.js";
import { createBridge } from "./nature/bridge.js";
import { createContact } from "./nature/contact.js";
import { createFountain } from "./nature/fountain.js";
import { createGround } from "./nature/ground.js";
import { createPigeons } from "./nature/pigeons.js";
import { createPlants } from "./nature/plants.js";
import { createProps } from "./nature/props.js";
import { createRings } from "./nature/rings.js";
import { createShared } from "./nature/shade.js";
import { createSite, siteColliders } from "./nature/site.js";
import { createStreet } from "./nature/street.js";
import { createTrees } from "./nature/trees.js";
import { createWater } from "./nature/water.js";

/** Surfaces from the library that stand outdoors. Without them the first picture would show white trunks and benches. */
const SURFACES = ["ground.cobble", "ground.plaza", "floor.stone", "wall.ashlar", "wall.stucco", "wood.oak", "bark.pine", "bark.plane"];

export function createNature(world) {
  const { plan, scene, camera, quality } = world;
  const site = createSite(plan, quality.settings.pbr ? 3 : 7);
  const shared = createShared(world);
  const group = new THREE.Group();
  group.name = "nature";
  const make = (create, ...more) => {
    const part = create(world, site, shared, ...more);
    group.add(part.group);
    return part;
  };
  // The ground comes first: plants ask it where grass grows.
  const parts = [createGround, createBackdrop, createContact, createWater, createBridge, createRings, createTrees, createPlants, createFountain, createBirds].map(c => make(c));
  const street = make(createStreet);
  const benches = make(createBenches);
  const colliders = siteColliders(site);
  parts.push(street, benches, make(createProps, street.print), make(createPigeons, colliders));
  scene.add(group);
  const me = new THREE.Vector3();

  /** Opens the crowns that are between the camera and me: the wider, the further away I am. */
  function openCrowns() {
    if (!world.player) return;
    me.copy(world.player.position);
    me.y += 0.9;
    const { x, y, z } = me.applyMatrix4(camera.matrixWorldInverse).negate();
    const upTo = z - 0.6;
    shared.uOpen.value.set(upTo, 0.9 + z * 0.09, (x * upTo) / z, (y * upTo) / z);
  }

  return {
    group,
    /** Height of the ground at a place. */
    heightAt: site.heightAt,
    colliders,
    /** Shelter and the body that a click hits. */
    busStop: street.busStop,
    /** Places on the benches in the form of the furniture's seats, and what a click on a bench hits. */
    seats: benches.seats,
    hitTargets: benches.hitTargets,
    /** Settled when models and pictures have arrived. */
    ready: Promise.allSettled([world.materials.preload(SURFACES), ...parts.map(p => p.ready)]),
    update(dt, now, eye) {
      shared.uTime.value = now / 1000;
      shared.uEye.value.copy(eye);
      shared.view.update();
      openCrowns();
      parts.forEach(p => p.update?.(dt, now, eye));
    },
    dispose() {
      scene.remove(group);
      parts.forEach(p => p.dispose());
      shared.uNoise.value.dispose();
    },
  };
}
