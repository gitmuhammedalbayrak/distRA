// Things that stand around: lamps, benches, bins, planters, the fountain, the bus shelter, the sign post, stones and a boat.
// From afar all of them together are one light mesh per material; near the eye detailed models take over.
import { loadGLB, loadTexture } from "../assets.js";
import { BOUNCE, DITHER, after, instead, patch } from "./shade.js";

/** Distance in metres up to which the detailed model is drawn. */
const NEAR = { lamba: 17, lamba_cift: 19, bank: 14, cop: 11, saksi: 13, sadirvan: 30, durak: 24, direk: 12, kayik: 17, kazik: 11, tas0: 9, tas1: 9, tas2: 9, tas3: 9 };
const FADE = 1.5;
/** Model part as plain floats in metres. */
function partOf(mesh) {
  mesh.updateWorldMatrix(true, false);
  const geo = new THREE.BufferGeometry();
  const { position, normal, uv, color } = mesh.geometry.attributes;
  for (const [key, from, size] of [["position", position, 3], ["normal", normal, 3], ["uv", uv, 2], ["color", color, 3]]) {
    const out = new Float32Array(position.count * size);
    const get = ["getX", "getY", "getZ"].slice(0, size);
    if (from) for (let i = 0; i < position.count; i += 1) for (let k = 0; k < size; k += 1) out[i * size + k] = from[get[k]](i);
    geo.setAttribute(key, new THREE.BufferAttribute(out, size));
  }
  geo.setIndex(mesh.geometry.index);
  return geo.applyMatrix4(mesh.matrixWorld);
}

/** One mesh out of many copies of parts; aHome holds the place of the prop and the distance where it changes (negative: it floats). */
function merged(copies) {
  const count = copies.reduce((n, c) => n + c.geo.attributes.position.count, 0);
  const out = { position: new Float32Array(count * 3), normal: new Float32Array(count * 3), uv: new Float32Array(count * 2), color: new Float32Array(count * 3), aHome: new Float32Array(count * 3) };
  const index = [];
  const v = new THREE.Vector3();
  const turn = new THREE.Matrix3();
  let at = 0;
  for (const { geo, matrix, home } of copies) {
    const { position, normal, uv, color } = geo.attributes;
    turn.getNormalMatrix(matrix);
    for (let i = 0; i < position.count; i += 1) {
      v.fromBufferAttribute(position, i).applyMatrix4(matrix).toArray(out.position, (at + i) * 3);
      v.fromBufferAttribute(normal, i).applyMatrix3(turn).normalize().toArray(out.normal, (at + i) * 3);
      out.aHome.set(home, (at + i) * 3);
    }
    out.uv.set(uv.array, at * 2);
    out.color.set(color.array, at * 3);
    for (const i of geo.index.array) index.push(at + i);
    at += position.count;
  }
  const all = new THREE.BufferGeometry();
  for (const [key, array] of Object.entries(out)) all.setAttribute(key, new THREE.BufferAttribute(array, key === "uv" ? 2 : 3));
  all.setIndex(index);
  return all;
}

export function createProps({ core, materials, quality }, site, shared, print) {
  const s = quality.settings;
  const group = new THREE.Group();
  group.name = "props";
  const detailed = s.pbr;

  /** Place list per model. */
  const places = {
    lamba: site.lamps.filter(l => !l.square), lamba_cift: site.lamps.filter(l => l.square), bank: site.benches, cop: site.bins, saksi: site.planters,
    sadirvan: [site.fountain], durak: [{ x: site.stop.x, z: site.stop.z }], direk: [site.signpost],
    kayik: [site.boat], kazik: [site.post],
  };
  for (let k = 0; k < 4; k += 1) places[`tas${k}`] = site.rocks.filter((r, i) => r.kind === k && (detailed || i % 2));

  /** far: +1 for the light mesh, -1 for the detailed one. */
  function dress(mat, slot, far) {
    const finish = slot === "paint";
    return patch(mat, `prop-${slot}-${far}-${detailed}`, { uViewer: shared.uEye, uTime: shared.uTime }, {
      vertexShader: [
        ["", "attribute vec3 aHome; uniform vec3 uViewer; uniform float uTime; varying float vFade; varying vec2 vFinish;"],
        after("begin_vertex", `
          vFinish = uv;
          vFade = clamp((distance(uViewer, vec3(aHome.x, uViewer.y * 0.6, aHome.y)) - abs(aHome.z)) / ${FADE.toFixed(1)}, 0.0, 1.0);
          if (aHome.z < 0.0) {
            // Afloat: it heaves and rolls a little. The boat lies along the river, so z of the world is across it.
            float across = ${far > 0 ? "transformed.z - aHome.y" : "transformed.x"};
            transformed.y += 0.012 * sin(uTime * 1.23) + 0.028 * across * sin(uTime * 0.87 + 1.0);
          }
          ${detailed ? (far > 0 ? "if (vFade <= 0.0) transformed = vec3(0.0, -1e4, 0.0);" : "vFade = -vFade;") : "vFade = 1.0;"}`),
      ],
      fragmentShader: [
        ["", `varying float vFade; varying vec2 vFinish; ${DITHER}`],
        after("map_fragment", detailed ? "if (vFade != 0.0 && fadedOut(vFade)) discard;" : ""),
        ...(slot === "print" ? [] : [BOUNCE]),
        // Stones lie low between bright pebbles, which light them from all sides.
        ...(slot === "rock" ? [after("lights_fragment_end", "reflectedLight.indirectDiffuse *= 2.1;")] : []),
        ...(finish && s.pbr ? [instead("roughnessmap_fragment", "float roughnessFactor = vFinish.x;"), instead("metalnessmap_fragment", "float metalnessFactor = vFinish.y;")] : []),
      ],
    });
  }

  let rock = {};   // the pictures of the stones
  function material(slot, far) {
    const variant = `prop-${slot}-${far}`;
    let mat;
    if (slot === "wood") mat = materials.surface("wood.oak", { variant });
    else if (slot === "stone") mat = materials.surface("wall.stucco", { variant, tint: 0xffffff, roughness: 0.75, normalScale: 0.5 });
    else if (slot === "glass") return materials.glass({ tint: 0xcfe2de, opacity: 0.16 });
    else if (slot === "print") mat = materials.copyOf(materials.plain({ variant, color: 0xffffff, roughness: 0.4 }), { map: print });
    else if (slot === "rock") mat = materials.copyOf(materials.plain({ variant, color: 0xffffff, roughness: 0.92 }), rock);
    else mat = materials.copyOf(materials.plain({ variant, color: 0xffffff }));
    core.useEnvironment(mat, "day");
    mat.vertexColors = true;
    return dress(mat, slot, far);
  }

  const near = [];
  const up = new THREE.Vector3(0, 1, 0);
  const matrixOf = (p, size) => new THREE.Matrix4().compose(new THREE.Vector3(p.x, p.y ?? site.heightAt(p.x, p.z), p.z), new THREE.Quaternion().setFromAxisAngle(up, p.turn || 0), new THREE.Vector3(size, size, size));

  const ready = Promise.all([
    loadGLB("nature/props.glb"), loadTexture("nature/rock_c.webp", { srgb: true, size: s.textureSize, anisotropy: s.anisotropy }), s.normalMaps ? loadTexture("nature/rock_n.jpg", { anisotropy: s.anisotropy }) : null,
  ]).then(([gltf, map, normalMap]) => {
    rock = { map, normalMap };
    const parts = (name) => {
      const node = gltf.scene.getObjectByName(name);
      const found = [];
      node?.traverse((o) => { if (o.isMesh) found.push({ slot: o.material.name, geo: partOf(o) }); });
      // The grain of the wood picture runs along v, that of the models along u.
      found.filter(f => f.slot === "wood").forEach(({ geo: { attributes: { uv } } }) => { for (let i = 0; i < uv.count; i += 1) uv.setXY(i, uv.getY(i), uv.getX(i)); });
      return found;
    };
    const bySlot = new Map();
    const nearMaterials = new Map();
    for (const [name, list] of Object.entries(places)) {
      if (!list.length) continue;
      const homes = list.map(p => [p.x, p.z, p === site.boat ? -NEAR[name] : NEAR[name]]);
      const matrices = list.map(p => matrixOf(p, p.s || 1));
      for (const { slot, geo } of parts(`${name}_far`)) {
        if (!bySlot.has(slot)) bySlot.set(slot, []);
        matrices.forEach((matrix, i) => bySlot.get(slot).push({ geo, matrix, home: homes[i] }));
      }
      if (!detailed) continue;
      const meshes = parts(`${name}_near`).map(({ slot, geo }) => {
        if (!nearMaterials.has(slot)) nearMaterials.set(slot, material(slot, -1));
        geo.setAttribute("aHome", new THREE.InstancedBufferAttribute(new Float32Array(list.length * 3), 3));
        const mesh = new THREE.InstancedMesh(geo, nearMaterials.get(slot), list.length);
        mesh.name = `${name} ${slot}`;
        mesh.count = 0;
        mesh.frustumCulled = false;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        group.add(mesh);
        return mesh;
      });
      near.push({ list, homes, matrices, meshes, reach: NEAR[name] + FADE, shown: "" });
    }
    for (const [slot, copies] of bySlot) {
      const mesh = new THREE.Mesh(merged(copies), material(slot, 1));
      mesh.name = `props ${slot}`;
      mesh.castShadow = slot !== "glass" && slot !== "print";
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
    }
  }).catch(err => console.warn("props", err.message));

  let settled = false;
  return {
    group, ready,
    update(dt, now, eye) {
      if (!near.length || (settled && !shared.view.moved)) return;
      settled = true;
      for (const kind of near) {
        const ids = [];
        kind.list.forEach((p, i) => {
          if (Math.hypot(p.x - eye.x, p.z - eye.z) > kind.reach) return;
          if (shared.view.sees(p.x, 1.8, p.z, 3.2)) ids.push(i);
        });
        const shown = ids.join();
        if (shown === kind.shown) continue;
        kind.shown = shown;
        for (const mesh of kind.meshes) {
          const home = mesh.geometry.attributes.aHome;
          ids.forEach((id, k) => { mesh.setMatrixAt(k, kind.matrices[id]); home.array.set(kind.homes[id], k * 3); });
          mesh.count = ids.length;
          mesh.instanceMatrix.needsUpdate = true;
          home.needsUpdate = true;
        }
      }
    },
    dispose() { group.children.forEach((m) => { m.geometry.dispose(); if (m.isInstancedMesh) m.dispose(); }); },
  };
}
