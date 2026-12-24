// The outside of one building: collects the parts of its style in a mesher and turns them into a few meshes.
// Interface with the inside (buildings.js): createExterior(describe(b), {finishes, quality}).
import { createMesher } from "./mesher.js";
import { cloth, paint, shaded } from "./finishes.js";
import { shell, sidesOf } from "./facade.js";
import { createPrints } from "./signs.js";
import { weatherOf } from "./weather.js";
import * as cafe from "./cafe.js";
import * as houses from "./houses.js";
import * as stone from "./stone.js";

/**
 * A style has plan(d, sides) -> {plinth, extra: more faces for the weather, ...}, called before anything is drawn, and
 * dress(k), which draws everything but the bare walls.
 */
const STYLES = { bina: houses, kafe: cafe, kutuphane: stone, saray: stone };
const TEXTURES = {
  bina: { wall: "wall.stucco", base: "wall.stone", roof: "roof.tiles" },
  kafe: { wall: "wall.stucco", base: "wall.stone", roof: "roof.tiles" },
  kutuphane: { wall: "stone.almasik", base: "stone.kufeki", roof: "roof.lead" },
  saray: { wall: "stone.kufeki", base: "stone.kufeki", roof: "roof.lead" },
};
const isStone = (d) => d.style === "saray" || d.style === "kutuphane";

function skinsOf(d, low) {
  const c = d.colours;
  const masonry = isStone(d);
  const palace = d.style === "saray";
  const timber = palace ? 0x5c3b26 : 0x4a3a2c;
  const trim = paint(c.trim, 0.65);
  const ashlar = cloth(low ? "wall" : "base");
  // Plain walls look nearly the same with or without a texture of plaster: the low tier saves its draw call.
  const plaster = (hex) => (low && !masonry ? paint(hex, 0.9) : cloth("wall", hex));
  return {
    wall: plaster(masonry ? 0xffffff : c.wall),
    siding: paint(c.wall, 0.6),
    base: low && !masonry ? paint(0x9d8c75, 0.95) : ashlar,  // as in the picture plinthStones()
    portal: ashlar,
    step: paint(0xa9a08f, 0.82),
    trim,
    quoin: paint(0xcfc4ad, 0.85),
    wallTrim: paint(0xe9e0cd, 0.8),
    frame: paint(masonry ? timber : c.frame, 0.5),
    shutter: paint(c.shutter, 0.55),
    door: paint(c.door, 0.5),
    leaf: d.style === "kafe" ? paint(c.door, 0.4) : shaded(paint(c.door, 0.45), 2.4),  // as `streetDoor` of interior.js
    soffit: palace ? null : paint(masonry ? 0x6d5238 : c.eave, 0.7),
    fascia: palace ? paint(0x7c3b28, 0.6) : paint(masonry ? 0x6d5238 : c.eave, 0.6),
    roof: cloth("roof"),
    lead: paint(0x8d9399, 0.5, 0.35),
    marble: paint(0xd8d1c1, 0.55),
    stone: low ? paint(0xcdc3ad, 0.8) : cloth("base"),
    voussoir: low ? paint(0x94503f, 0.8) : cloth("base", palace ? 0xc48a7e : 0xcc8c74),
    pane: paint(0x20262a, 0.12),
    ornament: cloth("ornament"),
    brick: paint(0xa2604a, 0.9),
    mortar: paint(0xb3a48f, 0.95),
    gold: paint(0xc79a3a, 0.3, 1),
    iron: paint(0x1d1f22, 0.5, 0.6),
    zinc: paint(0x9a9c98, 0.45, 0.6),
    chimney: plaster(0xe8e2d5),
    planter: paint(0x9a5738, 0.85),
    lamp: paint(0xd9c7a0, 0.2, 0, 0.07),
    enamel: paint(0x1f2b28, 0.35),
    awning: (c.awning || [0x7b2230, 0xeee3cc]).map(hex => paint(hex, 0.92)),
    print: { bucket: "print", color: [1, 1, 1] },
  };
}

export function createExterior(d, { finishes, quality }) {
  const low = quality.settings.name === "low";
  const style = STYLES[d.style];
  d.towerTop = d.top + 0.9;
  const cuts = d.storeys.flatMap(s => [s.y + 1.1, s.ceiling]);
  const sides = sidesOf(d);
  const plan = style.plan(d, sides);
  for (const side of [...sides, ...plan.extra]) side.marks = marksOf(side);
  const weather = weatherOf(d, [...sides, ...plan.extra], { stone: isStone(d), low });
  const prints = createPrints(d, { anisotropy: quality.settings.anisotropy, low });
  const m = createMesher({ cuts, light0: weather.clean });
  const core = quality.settings.shadows ? createMesher({ cuts }) : null;
  const k = { m, core, d, sides, plan, prints, weather, detail: low ? 0 : 1, skins: skinsOf(d, low) };
  shell(k);
  style.dress(k);

  const { id } = d.b;
  const look = TEXTURES[low && isStone(d) ? "saray" : d.style];  // one stone for walls, plinth and gate saves a draw call
  const materialOf = {
    wall: () => finishes.outdoor(look.wall, id, weather.texture, look.wall === "wall.stucco" ? { tint: 0xffffff } : {}),
    base: () => finishes.outdoor(look.base, `${id}|base`, weather.texture),
    roof: () => finishes.outdoor(look.roof, id, weather.texture),
    paint: () => finishes.paint(id, "weather", weather.texture),
    print: () => finishes.print(id, prints.texture, weather.texture),
    ornament: () => finishes.outdoor("ornament", id, weather.texture),
    glass: () => finishes.glass,
    caps: () => finishes.caps,
  };
  const group = new THREE.Group();
  group.name = `exterior ${d.b.name}`;
  const parts = m.names().map((name) => {
    const { geometry, ends } = m.finish(name);
    const mesh = new THREE.Mesh(geometry, materialOf[name]());
    mesh.name = name;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
    return { name, mesh, ends };
  });
  if (core) group.add(shadowOnly(core.finish("core", { bare: true }), finishes.core));

  const storeys = cuts.length + 1;   // the last one is the roof
  let shown = storeys;
  let far = true;
  let inside = false;
  function show() {
    const all = shown >= storeys;
    for (const { name, mesh, ends } of parts) {
      let [from, to] = [0, ends[Math.min(shown, storeys) - 1]];
      if (name === "caps") [from, to] = all ? [0, 0] : [shown > 1 ? ends[shown - 2] : 0, ends[shown - 1]];
      // What comes after the last storey: curtains and shut doors, for as long as the rooms are not drawn.
      else if (all && far) to = ends[ends.length - 1];
      mesh.geometry.setDrawRange(from, to - from);
      // On the low tier glass does no more than to darken the rooms behind it: without them it saves a draw call.
      mesh.visible = to > from && !(low && far && name === "glass");
    }
  }
  show();
  return {
    group,
    lamps: [],        // those beside the door only glow: the few real lights are needed in the rooms
    hitTargets: [],
    /** Draws the storey bins 0..n-1 (per floor: up to 1.1 m, up to the ceiling; the last one is the roof) with dark cut faces. */
    showStoreys(n) { shown = n; show(); group.userData.storeys = n; },
    /** true: the rooms are not drawn, so dim pictures of them stand behind the panes and shut leaves in the doorway. */
    setFar(v) { if (v !== far) { far = v; show(); } },
    /**
     * I am in the house. Thin bars and edges on the front, seen exactly from the side, lie behind the wall of my room; a
     * renderer without a graphics card is not exact enough there and lets single dots of them through, so they give way.
     */
    setInside(v) {
      if (v === inside) return;
      inside = v;
      for (const { name, mesh: { material } } of parts) {
        if (name !== "glass" && name !== "caps") Object.assign(material, { polygonOffset: v, polygonOffsetFactor: 0.75, polygonOffsetUnits: 0 });
      }
    },
    dispose() {
      group.children.forEach(o => o.geometry.dispose());
      weather.texture.dispose();
      prints.texture.dispose();
    },
  };
}

/** What lies on a wall and darkens it around its edges: casings with their shutters, gates and shop fronts. */
const marksOf = (side) => side.openings.map((o) => {
  const w = o.foot || o.width / 2 + 0.11 + (o.leaf > 0.24 ? o.leaf + 0.01 : 0);
  return [o.a - w, o.a + w, o.foot ? 0 : o.b - 0.08, o.b + o.height + (o.foot ? 0.9 : 0.1)];
});

/** Mesh that only the shadow map sees: outside the shadow pass its draw range is empty. */
function shadowOnly({ geometry, ends }, material) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "shadow core";
  mesh.castShadow = true;
  mesh.matrixAutoUpdate = false;
  const none = () => geometry.setDrawRange(1, -1);
  none();
  mesh.onBeforeShadow = () => geometry.setDrawRange(0, ends[Math.min(mesh.parent.userData.storeys ?? Infinity, ends.length) - 1]);
  mesh.onAfterShadow = none;
  return mesh;
}
