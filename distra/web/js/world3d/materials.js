// Material library of the 3D world. Every surface asks for a material by meaning ("floor.parquet",
// "wall.stucco"); textures arrive in the background. Geometry that uses these materials has its UVs in
// metres, so a texture always shows at its real size. On the low tier the same names give cheap
// unlit-by-environment materials.
import { loadJSON, loadTexture } from "./assets.js";

/** Furniture finishes (same keys as MATERIAL_PALETTE in furniture_catalog.py). */
export const PALETTE = {
  mese: { hex: 0xb6895b, wood: "wood.oak" },
  ceviz: { hex: 0x6b4423, wood: "wood.walnut" },
  beyaz: { hex: 0xe8e6e1 },
  antrasit: { hex: 0x3a424d },
  lacivert: { hex: 0x1f3566 },
  zumrut: { hex: 0x0b5f48 },
  bordo: { hex: 0x6d1a2d },
  altin: { hex: 0xb98a3c, metal: true },
};

/** What only physically based materials know. */
const PHYSICAL = new Set(["roughness", "metalness", "roughnessMap", "metalnessMap", "normalMap", "normalScale", "aoMapIntensity"]);

/**
 * Soft shadows are black and see-through. The picture of "high" is mixed in linear light, the others in the colours of the
 * screen, where the same black looks much darker: this makes them alike. Call it after other changes of the shader.
 */
export function evenShade(mat) {
  const before = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey();
  mat.onBeforeCompile = (shader, renderer) => {
    before.call(mat, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", `
      if (linearToOutputTexel(vec4(0.5)).r < 0.6) diffuseColor.a = 1.0 - pow(1.0 - diffuseColor.a, 1.8);
      #include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => `even ${key}`;
  return mat;
}

export function createMaterials({ quality, core }) {
  const s = quality.settings;
  const made = new Map();
  let library = null;

  const ready = loadJSON("materials/manifest.json").then(m => { library = m; });

  function make(params) {
    const given = Object.fromEntries(Object.entries(params).filter(([key, value]) => value !== undefined && (s.pbr || !PHYSICAL.has(key))));
    if (s.pbr) return new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0, ...given });
    return new THREE.MeshLambertMaterial(given);   // has no mirror term: metals would look black, so they keep their colour
  }

  function cached(key, build) {
    if (!made.has(key)) made.set(key, build());
    return made.get(key);
  }

  function attach(mat, name, { indoor, tint, normalScale = 1, ao = true }) {
    ready.then(async () => {
      const def = library[name];
      if (!def) throw new Error(`unknown material ${name}`);
      const opt = { size: s.textureSize, anisotropy: s.anisotropy };
      const wanted = [loadTexture(`materials/${def.base}_c.webp`, { ...opt, srgb: true })];
      if (s.pbr) wanted.push(loadTexture(`materials/${def.base}_orm.webp`, opt));
      if (s.normalMaps) wanted.push(loadTexture(`materials/${def.base}_n.jpg`, opt));
      const [map, orm, normal] = await Promise.all(wanted);
      for (const t of [map, orm, normal]) if (t) t.repeat.set(1 / def.size, 1 / def.size);
      mat.map = map;
      // Neutral textures have a known mean; the tint then sets the average colour exactly.
      if (def.neutral) mat.color.multiplyScalar(1 / def.mean[0]);
      else if (tint === undefined) mat.color.set(0xffffff);
      if (orm) {
        mat.roughnessMap = orm;
        mat.roughness = mat.userData.roughness ?? 1;
        if (mat.metalness > 0) mat.metalnessMap = orm;
        if (ao && !mat.aoMap) mat.aoMap = orm;
      }
      if (normal) {
        mat.normalMap = normal;
        mat.normalScale.set(normalScale, normalScale);
      }
      mat.needsUpdate = true;
    }).catch(err => console.warn("material", name, err.message));
    core?.useEnvironment(mat, indoor ? "room" : "day");
  }

  const api = {
    ready,
    /**
     * Shared textured material. opts: indoor (lit by the room environment), tint (hex; for neutral
     * textures the resulting average colour), roughness (multiplier), normalScale, side, ao (false
     * when the caller brings its own aoMap), variant (any string: a separate instance to modify).
     */
    surface(name, opts = {}) {
      const { indoor = false, tint, roughness, side, variant = "" } = opts;
      return cached(`s|${name}|${indoor}|${tint}|${roughness}|${opts.normalScale}|${side}|${opts.ao}|${variant}`, () => {
        const mat = make({ color: tint ?? 0xb8b0a4, roughness: 0.85, ...(side === undefined ? {} : { side }) });
        mat.name = name;
        if (roughness !== undefined) mat.userData.roughness = roughness;
        attach(mat, name, { indoor, ...opts });
        return mat;
      });
    },
    /** Untextured material: painted metal, plastic, ceramic, paper, screens. */
    plain(params = {}) {
      const { indoor = false, variant = "", ...rest } = params;
      return cached(`p|${indoor}|${variant}|${JSON.stringify(rest)}`, () => {
        const mat = make(rest);
        core?.useEnvironment(mat, indoor ? "room" : "day");
        return mat;
      });
    },
    /** Window or screen glass. */
    glass({ indoor = false, tint = 0xdfeeee, opacity = 0.16 } = {}) {
      return cached(`g|${indoor}|${tint}|${opacity}`, () => {
        const mat = make({ color: tint, roughness: 0.04, metalness: 0, transparent: true, opacity, depthWrite: false });
        core?.useEnvironment(mat, indoor ? "room" : "day", 1.6);
        return mat;
      });
    },
    /**
     * Furniture finish. key: palette key; part: "wood" | "fabric" | "velvet" | "leather" | "metal" | "paint".
     */
    palette(key, part = "wood", opts = {}) {
      const p = PALETTE[key] || PALETTE.ceviz;
      const o = { indoor: true, ...opts };
      if (part === "fabric") return api.surface("fabric.wool", { ...o, tint: p.hex });
      if (part === "velvet") return api.surface("fabric.velvet", { ...o, tint: p.hex });
      if (part === "leather") return api.surface("fabric.leather", { ...o, tint: p.hex });
      if (part === "metal") {
        return p.metal
          ? api.plain({ indoor: o.indoor, color: p.hex, roughness: 0.28, metalness: 1 })
          : api.plain({ indoor: o.indoor, color: p.hex, roughness: 0.42, metalness: 0.55 });
      }
      if (part === "wood" && p.wood) return api.surface(p.wood, o);
      if (p.metal) return api.plain({ indoor: o.indoor, color: p.hex, roughness: 0.3, metalness: 0.95 });
      return api.plain({ indoor: o.indoor, color: p.hex, roughness: 0.38, metalness: 0.02 });
    },
    /** A private copy of a library material that the caller may change (e.g. its own aoMap). */
    copyOf(mat, change = {}) {
      const c = mat.clone();
      Object.assign(c, change);
      made.set(`c|${c.uuid}`, c);
      return c;
    },
    /** Resolves when the textures of these materials are in memory, or will not come: then their plain colour has to do. */
    preload(names) {
      const opt = { size: s.textureSize, anisotropy: s.anisotropy };
      return ready.then(() => Promise.all(names.filter(n => library[n]).flatMap(n => [
        loadTexture(`materials/${library[n].base}_c.webp`, { ...opt, srgb: true }),
        ...(s.pbr ? [loadTexture(`materials/${library[n].base}_orm.webp`, opt)] : []),
        ...(s.normalMaps ? [loadTexture(`materials/${library[n].base}_n.jpg`, opt)] : []),
      ]))).catch(err => console.warn("textures", err.message));
    },
    dispose() {
      made.forEach(m => m.dispose());
      made.clear();
    },
  };
  return api;
}
