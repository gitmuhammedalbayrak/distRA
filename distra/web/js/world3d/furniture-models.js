// Furniture of the 3D world: loads the models of /web/assets/furniture, dresses them in the finish that people
// chose and swaps to a light version with distance. The models are built by tools/assets/furniture; their
// manifest also knows where one sits, where the light of a lamp is and how high a desk is.
import { loadGLB, loadJSON, loadTexture } from "./assets.js";
import { boardTexture } from "./boards.js";
import { PALETTE, evenShade } from "./materials.js";

const ROOT = "furniture/";
const FALLBACK = "yedek-dolap";
// All furniture is veneered with the oak of the library. "ceviz" is the same veneer stained to the colour of the
// palette: the walnut picture of the library has broad red stripes, which look wrong on small parts.
const VENEER = "wood.oak";
const STAIN = [0.41, 0.276, 0.173];
// A bed is chosen by the colour of its cloth: under these its frame is made of wood and not painted to match.
const FRAME = { lacivert: "mese", zumrut: "ceviz", bordo: "ceviz" };
// Roughness of satin varnish and satin paint: anything smoother turns pale where one looks along it toward a window.
const SATIN = { wood: 0.82, paint: 0.6 };
// The low tier mirrors nothing: a metal in its own colour would look like white plastic there. A room makes it this dark.
const DULL_METAL = 0.55;
// And dark paint would look like a hole there: this share of the light comes back from any varnish, whatever its colour.
// Metal parts need none of it, they shine in their own colour.
const SHEEN = 0.04;
// Cloth on furniture is coarser and duller than the library pictures say.
const CLOTH = {
  fabric: { surface: "fabric.wool", roughness: 1.4, normalScale: 1.8 },
  velvet: { surface: "fabric.velvet", roughness: 1.1, normalScale: 1.4 },
};
// Distance in metres at which a piece of 1.2 m changes to its far version. Bigger things change later.
const FAR = { low: 3, medium: 9, high: 15 };

/**
 * Changes the shader of a material. What comes from the vertices is always read inside of the triangles: beside a thin
 * one, such as the line on a saucer, it would be far too much of a colour or of light.
 */
function reshape(mat, key, change = () => {}) {
  mat.onBeforeCompile = (shader) => {
    change(shader);
    shader.vertexShader = `#undef varying\n#define varying centroid out\n${shader.vertexShader}`;
    shader.fragmentShader = `#undef varying\n#define varying centroid in\n${shader.fragmentShader}`;
  };
  mat.customProgramCacheKey = () => key;
  mat.needsUpdate = true;
}

/**
 * Upholstery: `map` holds the folds and seams of one model (rg: tangent space normal, b: shade) on its own
 * uv set. They are laid under the weave, which repeats every few centimetres.
 */
function addRelief(mat, map) {
  reshape(mat, "relief", (shader) => {
    shader.uniforms.reliefMap = { value: map };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vRelief;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRelief = uv1;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D reliefMap;\nvarying vec2 vRelief;")
      .replace("#include <color_fragment>", `#include <color_fragment>
        vec3 relief = texture2D(reliefMap, vRelief).xyz;
        diffuseColor.rgb *= relief.z;`)
      .replace("#include <normal_fragment_begin>", `#include <normal_fragment_begin>
        #ifdef USE_NORMALMAP_TANGENTSPACE
          vec2 fold = relief.xy * 2.0 - 1.0;
          normal = normalize(getTangentFrame(-vViewPosition, normal, vRelief) * vec3(fold, sqrt(max(0.0, 1.0 - dot(fold, fold)))));
          tbn = getTangentFrame(-vViewPosition, normal, vNormalMapUv);
        #endif`);
  });
}

/** Carpets: the woven picture on its own uv set gives the colour, the library surface under it the pile. */
function addMotif(mat, map) {
  reshape(mat, "motif", (shader) => {
    shader.uniforms.motifMap = { value: map };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vMotif;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvMotif = uv1;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D motifMap;\nvarying vec2 vMotif;")
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= texture2D(motifMap, vMotif).rgb;");
  });
}

/**
 * Drinking glass: only its body is see-through, what it mirrors is not. Toward the outline one looks through more of it.
 * The picture of "high" is mixed in linear light, where the same share of pale glass would look like milk in front of tea.
 */
function addClarity(mat) {
  reshape(mat, "clarity", (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", `
      float slant = 1.0 - abs(dot(normal, normalize(vViewPosition)));
      float body = min(1.0, diffuseColor.a * (1.0 + 7.0 * slant * slant * slant));
      float shine = max(totalSpecular.r, max(totalSpecular.g, totalSpecular.b));
      diffuseColor.a = clamp(max(body, shine), 0.001, 1.0);
      outgoingLight = (totalDiffuse * body + totalSpecular) / diffuseColor.a;
      if (linearToOutputTexel(vec4(0.5)).r < 0.6) diffuseColor.a = pow(diffuseColor.a, 2.2);
      #include <opaque_fragment>`);
  });
}

/** Tea and the like: the colour of the slot where one looks through all of it, `thin` toward the outline. The glass around
 *  it does the mirroring. */
function addDepth(mat, thin) {
  reshape(mat, "depth", (shader) => {
    shader.uniforms.thinColor = { value: new THREE.Color(thin) };
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 thinColor;")
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
        vec3 through = pow(thinColor / diffuse, vec3(1.0 - abs(dot(normal, normalize(vViewPosition)))));
        diffuseColor.rgb *= through;
        totalEmissiveRadiance *= through * vColor.rgb;`)
      .replace("#include <lights_physical_fragment>", `#include <lights_physical_fragment>
        material.specularColor *= 0.1;
        material.specularF90 = 0.1;`);
  });
}

/** Colour of dyed cloth: fibres always throw back some light of every colour, unlike a pure tone on a screen. */
function dyed(hex) {
  const c = new THREE.Color(hex);
  return c.setRGB(c.r + 0.014, c.g + 0.014, c.b + 0.014).getHex();
}

/** Face of an official envelope (#60): sender top left, address in the middle, red marks top right. */
function envelopeTexture({ sol_ust: from = [], orta: to = [], sag_ust: marks = [] } = {}) {
  const cv = document.createElement("canvas");
  cv.width = 1024;
  cv.height = 712;
  const g = cv.getContext("2d");
  g.fillStyle = "#f1e6cb";
  g.fillRect(0, 0, cv.width, cv.height);
  g.lineWidth = 1.4;
  for (let i = 0; i < 1400; i += 1) {  // fibres of the paper
    const x = (i * 0.61803399 % 1) * cv.width;
    const y = (i * 0.75487767 % 1) * cv.height;
    g.strokeStyle = i % 3 ? "rgba(150, 118, 66, 0.13)" : "rgba(255, 252, 240, 0.4)";
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(x + Math.cos(i) * 12, y + Math.sin(i) * 12, x + Math.cos(i * 1.3) * 22, y + Math.sin(i * 1.3) * 22);
    g.stroke();
  }
  const line = (text, x, y, font, color, align) => {
    g.font = font;
    g.fillStyle = color;
    g.textAlign = align;
    g.fillText(String(text).slice(0, 46), x, y, 620);
  };
  from.slice(0, 5).forEach((t, i) => line(t, 48, 76 + i * 34, `${i < 2 ? "bold " : ""}27px Arial, sans-serif`, "#1c2230", "left"));
  marks.slice(0, 4).forEach((t, i) => line(t, 976, 80 + i * 40, "bold 34px Arial, sans-serif", "#b3261e", "right"));
  to.slice(0, 4).forEach((t, i) => line(t, 540, 400 + i * 46, `${i === 0 ? "bold " : ""}36px Arial, sans-serif`, "#1c2230", "center"));
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function createFurniture(world) {
  const { core, materials } = world;
  const s = world.quality.settings;
  const looks = new Map();
  const models = new Map();
  const own = [];  // textures and geometries made here
  let manifest = {};
  let shade = null;

  const ready = loadJSON(`${ROOT}manifest.json`).then((m) => { manifest = m; });
  ready.catch(err => console.warn("furniture", err.message));

  const picture = (name, srgb) => loadTexture(ROOT + name, { srgb, size: s.textureSize, anisotropy: s.anisotropy, wrap: "clamp" });

  /**
   * Material of a slot. "p:" with wood, fabric, velvet, metal or paint takes the finish; "m:wood.oak#hex" is a
   * library material; "c:#hex" a plain colour; "t:name.webp" a picture of its own; "g:#hex" glass. Options follow
   * after semicolons: r roughness, m metalness, e glow (d: the picture takes light as well, as a lamp shade does and
   * a screen does not), a alpha test (glass: opacity), ds two-sided, n normal map, relief upholstery map, motif
   * carpet picture, thin colour of the thin parts of a liquid, frame wood that carries cloth.
   */
  function look(slot, key) {
    const id = slot.startsWith("p:") ? `${slot}|${key}` : slot;
    if (!looks.has(id)) looks.set(id, makeLook(slot, key));
    return looks.get(id);
  }

  function veneer(wood, variant) {
    const mat = materials.surface(VENEER, { indoor: true, tint: 0xffffff, ao: false, variant: variant + wood });
    if (wood === "wood.walnut") mat.color.setRGB(...STAIN);
    // Varnish closes the pores and shines evenly. With the roughness of bare wood its fibres mirror a window as pale streaks.
    if (s.pbr) materials.preload([VENEER]).then(() => Object.assign(mat, { roughnessMap: null, roughness: SATIN.wood, needsUpdate: true }));
    return mat;
  }

  function makeLook(slot, key) {
    const [head, ...rest] = slot.split(";");
    const opt = Object.fromEntries(rest.map(x => x.split("=")));
    const kind = head[0];
    const name = head.slice(2);
    const variant = `furniture ${opt.relief || opt.motif || ""}`;
    const pictures = [];
    const put = (file, srgb, use) => pictures.push(picture(file, srgb).then(use).catch(err => console.warn("furniture", err.message)));
    let mat;
    if (kind === "p") {
      const dye = ("frame" in opt && FRAME[key]) || key;
      const finish = PALETTE[dye] || PALETTE.ceviz;
      if (CLOTH[name]) {
        const { surface, ...how } = CLOTH[name];
        mat = materials.surface(surface, { indoor: true, tint: dyed(finish.hex), variant, ...how });
      } else if (name === "wood" && finish.wood) {
        mat = veneer(finish.wood, variant);
      } else {
        // Plain finishes are shared with the rest of the world; the shade in the vertices needs its own copy.
        mat = materials.copyOf(materials.palette(dye, name), name === "wood" && !finish.metal ? { roughness: SATIN.paint } : {});
        if (!s.pbr && finish.metal) mat.color.multiplyScalar(DULL_METAL);
        else if (!s.pbr && name !== "metal") mat.color.addScalar(SHEEN);
        core.useEnvironment(mat, "room");
      }
      mat.vertexColors = true;
    } else if (kind === "m") {
      const [surface, tint] = name.split("#");
      mat = surface.startsWith("wood.")
        ? veneer(surface, variant)
        : materials.surface(surface, { indoor: true, tint: tint ? parseInt(tint, 16) : 0xffffff, variant });
      mat.vertexColors = true;
    } else if (kind === "g") {
      mat = materials.glass({ indoor: true, tint: parseInt(name.slice(1), 16), opacity: +opt.a });
      if (s.pbr) {
        mat = materials.copyOf(mat);  // window panes keep the simpler glass
        core.useEnvironment(mat, "room", 1.6);
        addClarity(mat);
      }
    } else {
      const color = new THREE.Color(kind === "c" ? name : "#ffffff");
      if (opt.m > 0.5 && !s.pbr) color.multiplyScalar(DULL_METAL);
      const params = {
        indoor: true, variant: slot, color: color.getHex(), vertexColors: true,
        roughness: +(opt.r ?? 0.7), metalness: +(opt.m ?? 0),
      };
      if (opt.a) params.alphaTest = +opt.a;
      if (opt.a || "ds" in opt) params.side = THREE.DoubleSide;
      if (opt.e) Object.assign(params, { emissive: kind === "c" ? params.color : 0xffffff, emissiveIntensity: +opt.e });
      const dark = kind === "t" && opt.e && !("d" in opt);
      if (dark) params.color = 0x050505;
      mat = materials.plain(params);
      if (kind === "t") {
        put(name, true, (tex) => {
          if (opt.e) mat.emissiveMap = tex;
          if (!dark) mat.map = tex;
          mat.needsUpdate = true;
        });
      }
      if (opt.n && s.normalMaps) put(opt.n, false, tex => Object.assign(mat, { normalMap: tex, needsUpdate: true }));
    }
    if (kind !== "g") reshape(mat, "furniture");
    if (opt.thin && s.pbr) addDepth(mat, opt.thin);
    if (opt.motif) put(opt.motif, true, tex => addMotif(mat, tex));
    if (opt.relief && s.normalMaps) put(opt.relief, false, tex => addRelief(mat, tex));
    mat.userData.pictures = Promise.all(pictures);
    return mat;
  }

  /** Plain geometry in furniture space, with the UVs back in metres. */
  function decode(mesh) {
    mesh.updateMatrix();
    const src = mesh.geometry;
    const slot = mesh.material.name;
    const count = src.attributes.position.count;
    const pos = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);
    const extent = mesh.userData.uv || 1;
    const wood = /^[pm]:wood/.test(slot);  // the models have the grain along u, the veneer along v
    const v = new THREE.Vector3();
    for (let i = 0; i < count; i += 1) {
      v.fromBufferAttribute(src.attributes.position, i).applyMatrix4(mesh.matrix).toArray(pos, i * 3);
      if (!src.attributes.uv) continue;  // plain colours
      const a = src.attributes.uv.getX(i) * extent;
      const b = src.attributes.uv.getY(i) * extent;
      uv[i * 2] = wood ? -b : a;
      uv[i * 2 + 1] = wood ? a : b;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(src.index);
    geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    ["normal", "color", "uv1"].forEach(n => src.attributes[n] && geometry.setAttribute(n, src.attributes[n]));
    geometry.computeBoundingSphere();
    own.push(geometry);
    // The loader numbers names that come twice, and both levels of detail use the same ones.
    const name = mesh.name.replace(/_\d+$/, "");
    return { slot, name: name === slot.replace(/[[\]./:]/g, "") ? "" : name, geometry };
  }

  function load(id) {
    if (!models.has(id)) {
      models.set(id, loadGLB(ROOT + manifest[id].file).then(({ scene }) => ({
        lods: ["lod0", "lod1"].map(n => scene.getObjectByName(n).children.map(decode)),
        shadow: shadowGeometry(manifest[id]),
      })));
    }
    return models.get(id);
  }

  /** Rectangle under the model (behind it for wall pictures) with its tile of the contact shadow picture. */
  function shadowGeometry({ tile, shadow, stands, size }) {
    if (!tile) return null;
    const [a0, a1, b0, b1] = shadow;
    const [u0, v0, u1, v1] = tile;
    const g = new THREE.BufferGeometry();
    const wall = stands === "wall";
    const height = stands === "table" ? 0.0012 : 0.003;  // a sheet of paper has to lie above its own shade
    const corners = [[a0, b0], [a1, b0], [a1, b1], [a0, b1]];
    g.setAttribute("position", new THREE.Float32BufferAttribute(corners.flatMap(([a, b]) => (wall ? [a, b, 0.004 - size[1] / 2] : [a, height, b])), 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(wall ? [u0, v0, u1, v0, u1, v1, u0, v1] : [u0, v1, u1, v1, u1, v0, u0, v0], 2));
    g.setIndex(wall ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]);
    own.push(g);
    return g;
  }

  function shadowMaterial() {
    if (!shade) {
      shade = evenShade(new THREE.MeshBasicMaterial({
        color: 0x000000, transparent: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: -4,
      }));
      const opacity = s.shadows > 0 ? 0.8 : 1;  // where no light throws shadows, this one has to hold the things on the floor
      picture("golge.webp", false).then((tex) => { Object.assign(shade, { alphaMap: tex, opacity, needsUpdate: true }); })
        .catch(err => console.warn("furniture", err.message));
    }
    return shade;
  }

  /** Meshes whose picture comes from the data of the item. */
  function faceMaterial(name, slot, key, { pano, data }) {
    let map = null;
    if (name === "pano-yuz") map = boardTexture(pano || data?.pano || {});
    else if (name === "zarf-yuz") map = envelopeTexture(data?.zarf_yuzu);
    if (!map) return look(slot, key);
    own.push(map);
    const roughness = name === "pano-yuz" ? 0.3 : 0.88;  // enamel, paper
    const mat = materials.plain({ indoor: true, color: 0xffffff, roughness, vertexColors: true, variant: map.uuid });
    mat.map = map;
    return mat;
  }

  function dress(parts, key, opts, ghost) {
    const g = new THREE.Group();
    for (const part of parts) {
      const mat = ghost || (part.name ? faceMaterial(part.name, part.slot, key, opts) : look(part.slot, key));
      const mesh = new THREE.Mesh(part.geometry, mat);
      mesh.name = part.name || part.slot;
      mesh.castShadow = s.shadows > 0 && !ghost && opts.casts && !mat.transparent;
      mesh.receiveShadow = s.shadows > 0 && !ghost;
      mesh.matrixAutoUpdate = false;
      g.add(mesh);
    }
    return g;
  }

  /** Papers and bookcases stand side by side and must not look like copies. The id decides, so an item always looks the same to everybody. */
  function versionOf(modelId, item) {
    const { versions } = manifest[modelId];
    if (!versions || !item?.id) return modelId;
    return versions[[...String(item.id)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 0) % versions.length];
  }

  async function fill(group, modelId, key, opts) {
    await ready;
    const known = Boolean(manifest[modelId]);
    if (!known) console.warn(`furniture: unknown model ${modelId}, showing a cabinet`);
    const id = known ? versionOf(modelId, opts.data) : FALLBACK;
    const facts = manifest[id];
    const [w, d, h] = facts.size;
    const want = known ? facts.size : [opts.data?.width || w, opts.data?.depth || d, opts.data?.height || h];
    group.userData.size = { width: want[0], depth: want[1], height: want[2] };
    const { lods, shadow } = await load(id);
    if (group.userData.gone) return;
    const big = Math.max(...want);
    const ghost = opts.ghost && materials.plain({
      indoor: true, color: (PALETTE[key] || PALETTE.ceviz).hex, roughness: 0.6, vertexColors: true, transparent: true, opacity: 0.5, variant: "ghost",
    });
    const how = { ...opts, casts: h > 0.08 };
    const lod = new THREE.LOD();
    lod.addLevel(dress(lods[0], key, how, ghost), 0);
    lod.addLevel(dress(lods[1], key, how, ghost), FAR[s.name] * Math.min(1.8, Math.max(0.35, big / 1.2)), 0.1);
    lod.addLevel(new THREE.Object3D(), 70 * big, 0.1);
    lod.scale.set(want[0] / w, want[2] / h, want[1] / d);
    if (shadow && !ghost) {
      const under = new THREE.Mesh(shadow, shadowMaterial());
      under.name = "golge";
      under.renderOrder = 1;
      lod.levels.slice(0, 2).forEach(({ object }, i) => object.add(i ? under.clone() : under));
    }
    group.add(lod);
    await Promise.all(lod.levels.flatMap(({ object }) => object.children).map(mesh => mesh.material.userData.pictures));
  }

  return {
    ready,
    /** Facts of a model: size, stands ("floor"|"table"|"wall"|"ceiling"), seats, desk, light, triangles. */
    info: modelId => manifest[modelId] || null,
    /** Places to sit in furniture space; yaw 0 looks along +z. */
    seatsOf: modelId => manifest[modelId]?.seats || [],
    /**
     * A piece of furniture. The group is returned at once; `group.userData.loaded` resolves when the model and
     * its pictures are there.
     * opts: ghost (translucent preview), pano (task board content), data (the item as the server sent it).
     */
    build(modelId, materialKey, opts = {}) {
      const group = new THREE.Group();
      group.name = modelId;
      const f = manifest[modelId]?.size;
      if (f) group.userData.size = { width: f[0], depth: f[1], height: f[2] };
      group.userData.loaded = fill(group, modelId, materialKey, opts).catch(err => console.warn("furniture", modelId, err.message));
      return group;
    },
    /** Frees the pictures that belong to this piece alone: what is written on a task board or an envelope. */
    wipe(group) {
      group.traverse(({ material, userData }) => {
        const map = (userData.finish || material)?.map;      // edit.js paints what stands in a wrong place red
        if (!map?.isCanvasTexture) return;
        map.dispose();
        map.image.width = 0;                     // the material stays in the library, but not the big picture
      });
    },
    dispose() {
      own.forEach(x => x.dispose());
      shade?.dispose();
      looks.clear();
      models.clear();
    },
  };
}
