// Builds one person: <id>.glb with the detailed mesh (lod0_*) and the far version (lod1).
import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { drapeTunic, tuckTrousers } from "./clothes.mjs";
import { addBones, addMesh, addSkin, newDocument, positionGrid, writeGlb } from "./glb.mjs";
import { paste, readTga, resize, resizeNormals, toSharp } from "./images.mjs";
import {
  bothSides, clearFace, dropFaceWeights, filterTriangles, fingertips, fitNormals, joinParts, mendFacets, outerSheet, posePositions,
  readParts, refine, shadeAsVolume, simplify, triangleCount, underHair, vertexCount, weighCreases,
} from "./mesh.mjs";
import { vertexOcclusion } from "./occlusion.mjs";
import { convertFbx, isFaceBone, readSkeleton } from "./rig.mjs";
import {
  bodySurface, cardMap, cardSurface, colorMap, faceTone, findSkin, headSkin, headSurface, mouthParts, shadeColor, skinBalance,
} from "./textures.mjs";

const LOD0_TRIANGLES = 8000;
const LOD1_TRIANGLES = { body: 1050, head: 650, opacity: 280 };
/** Metres over which the far version averages the normals of the detailed one. */
const LOD1_REACH = { body: 0.022, head: 0.018 };
/** Far version: body, head and hair cards share one picture. [x, y, size] in texels. */
const ATLAS = { width: 768, height: 512, body: [0, 0, 512], head: [512, 0, 256], opacity: [512, 256, 256] };
/** WebP quality to begin with, and the size in bytes a picture may have. */
const PICTURES = {
  color: { quality: 86, limit: 200e3 },
  normal: { quality: 84, limit: 100e3 },
  surface: { quality: 82, limit: 30e3 },
  hair: { quality: 84, limit: 90e3 },
  far: { quality: 80, limit: 42e3 },
};

/** poses, smile: skinning matrices from clipset.mjs; the meshes keep their shape in `poses`, the face rests in `smile`. */
export async function buildLook(look, { rocketbox, cache, out, poses, smile }) {
  const dir = path.join(rocketbox, "Assets/Avatars", look.source);
  const doc = await convertFbx(path.join(dir, "Export", `${path.basename(look.source)}.fbx`), cache);
  const skeleton = readSkeleton(doc);
  const parts = readParts(doc, skeleton);
  const maps = textureReader(path.join(dir, "Textures"));
  delete parts.equipment;  // radio, baton and pistol of the security guard
  if (look.cropped) delete parts.opacity;
  mendFacets(parts.body);
  mendFacets(parts.head);
  weighCreases(parts.head);
  if (look.hem) drapeTunic(parts.body, skeleton, look.hem);
  else tuckTrousers(parts.body);
  if (parts.opacity) parts.opacity = clearFace(parts.opacity, skeleton);
  for (const part of [parts.head, parts.opacity]) if (part) part.position = posePositions(part, smile);

  const crown = new THREE.Vector3().setFromMatrixPosition(skeleton.find(b => b.name === "Bip01_Head").world);
  crown.y += 0.1;
  const hair = parts.opacity && !look.headwear;
  if (hair) shadeAsVolume(parts.opacity, parts.head, crown);
  const near = roundOff(parts, skeleton, poses, hair);
  const surfaces = await surfaceMaps(look, near, maps, skeleton);

  const glb = newDocument();
  const root = glb.createNode(look.id).setScale([1, 1, 1].map(() => look.scale ?? 1));
  glb.createScene(look.id).addChild(root);
  const bones = addBones(glb, root, skeleton);
  const grid = positionGrid(Object.values(near));
  const skin = addSkin(glb, bones, skeleton, grid);
  const add = (name, part, material) => root.addChild(addMesh(glb, name, part, { grid, skin, material }));

  const faceBones = new Set(skeleton.map((b, i) => (isFaceBone(b.name) ? i : -1)));
  const face = faceTone(near.head, maps("head_color"), skeleton);
  const balance = skinBalance(face);
  const skins = {
    body: findSkin(near.body, await resize(maps("body_color"), 1024), skeleton, look.bareSkin),
    head: headSkin(near.head, skeleton, face, look.headwear),
  };
  const color = {
    body: await colorMap(maps("body_color"), near.body, 1024, { faceBones, balance, skin: skins.body }),
    head: await colorMap(maps("head_color"), near.head, 1024, { faceBones, balance, skin: skins.head, blotchy: look.blotchy }),
  };
  for (const name of ["body", "head"]) {
    const surface = await webp(glb, `${name}_orm`, surfaces[name], "surface");
    add(`lod0_${name}`, near[name], glb.createMaterial(name).setMetallicFactor(0)
      .setBaseColorTexture(await webp(glb, `${name}_color`, color[name], "color"))
      .setNormalTexture(await webp(glb, `${name}_normal`, await resizeNormals(maps(`${name}_normal`), 1024), "normal"))
      .setOcclusionTexture(surface).setMetallicRoughnessTexture(surface));
  }
  const cards = parts.opacity && await cardMap(maps("opacity_color"), 512, balance(face), look.blotchy);
  if (cards) {
    const surface = await webp(glb, "hair_orm", surfaces.hair, "surface");
    add("lod0_hair", near.opacity, glb.createMaterial("hair").setMetallicFactor(0).setAlphaMode("MASK").setAlphaCutoff(0.4)
      .setBaseColorTexture(await webp(glb, "hair_color", cards, "hair"))
      .setOcclusionTexture(surface).setMetallicRoughnessTexture(surface));
  }
  if (near.glasses) {
    add("lod0_glasses", near.glasses, glb.createMaterial("glasses").setMetallicFactor(0).setRoughnessFactor(0.3)
      .setAlphaMode("MASK").setAlphaCutoff(0.5).setBaseColorTexture(await webp(glb, "glasses_color", maps("glasses_opacity_color"), "hair")));
  }

  const far = farMesh(parts, skeleton, poses);
  add("lod1", far, glb.createMaterial("far").setMetallicFactor(0).setRoughnessFactor(0.8)
    .setAlphaMode(cards ? "MASK" : "OPAQUE")
    .setBaseColorTexture(await webp(glb, "far_color", await atlas(color, surfaces, cards), "far")));

  const file = path.join(out, `${look.id}.glb`);
  await writeGlb(glb, file);
  const triangles = (list) => list.reduce((n, p) => n + triangleCount(p), 0);
  return { height: grid.top, bytes: fs.statSync(file).size, lod0: triangles(Object.values(near)), lod1: triangles([far]) };
}

/** maps("body_color") -> picture from the avatar's Textures directory. */
function textureReader(dir) {
  const prefix = fs.readdirSync(dir).find(f => f.endsWith("_body_color.tga")).split("_")[0];
  return (name) => readTga(path.join(dir, `${prefix}_${name}.tga`));
}

/** Takes triangles away where they show nothing and spends them on round outlines. */
function roundOff(parts, skeleton, poses, hair) {
  const total = (list) => Object.values(list).reduce((n, p) => n + triangleCount(p), 0);
  const tips = fingertips(parts.body, skeleton);
  let near;
  let error = 0.0005;
  do {  // much hair or jewellery leaves less for the rest
    const [body, head] = [simplify(parts.body, 0, error, { poses, still: tips }), simplify(parts.head, 0, error * 0.6, { poses })];
    near = { ...parts, body, head };
    error *= 1.25;
  } while (total(near) > LOD0_TRIANGLES * 0.9);
  const still = (part) => {  // rounded off, the scalp would come through the hair and a sole would sink into the floor
    const scalp = parts.opacity ? underHair(part, parts.opacity) : [];
    return Array.from({ length: vertexCount(part) }, (_, i) => scalp[i] || part.position[i * 3 + 1] < 0.01);
  };
  const [stillBody, stillHead] = [still(near.body), still(near.head)];
  const sheet = hair && outerSheet(parts.opacity);
  const rounder = (gain) => ({
    ...near, body: refine(near.body, gain, stillBody), head: refine(near.head, gain / 4, stillHead),
    ...(sheet && { opacity: bothSides(refine(sheet, gain / 4)) }),
  });
  let low = 0.0005;
  let high = 0.03;
  for (let i = 0; i < 12; i += 1) {
    const gain = Math.sqrt(low * high);
    if (total(rounder(gain)) > LOD0_TRIANGLES) low = gain;
    else high = gain;
  }
  return rounder(high);
}

async function surfaceMaps(look, near, maps, skeleton) {
  const cards = near.opacity && await resize(maps("opacity_color"), 256);
  const texel = (t) => Math.min(255, Math.max(0, Math.floor(t * 256)));
  const alpha = (u, v) => cards.data[(texel(v) * 256 + texel(u)) * 4 + 3] / 255;
  const [body, head, hair] = vertexOcclusion([near.body, near.head, ...(cards ? [near.opacity] : [])],
    [{ part: near.body }, { part: near.head }, ...(cards ? [{ part: near.opacity, alpha }] : [])]);
  return {
    body: await bodySurface(near.body, body, skeleton, { color: maps("body_color"), specular: maps("body_specular"), size: 512, bareSkin: look.bareSkin }),
    head: await headSurface(near.head, head, skeleton, { color: maps("head_color"), specular: maps("head_specular"), size: 512, headwear: look.headwear }),
    hair: cards && cardSurface(near.opacity, hair, 256, look.headwear),
  };
}

function farMesh(parts, skeleton, poses) {
  const names = ["body", "head", "opacity"].filter(n => parts[n]);
  const inMouth = mouthParts(parts.head, skeleton);
  const shown = {
    body: parts.body,
    head: filterTriangles(parts.head, v => !inMouth(v)),
    opacity: parts.opacity && outerSheet(parts.opacity),
  };
  const small = names.map((n) => {
    const part = simplify(shown[n], LOD1_TRIANGLES[n], 0.05, { poses, keepSeams: false, uvWeight: 0.15 });
    return LOD1_REACH[n] ? fitNormals(part, shown[n], LOD1_REACH[n]) : part;
  });
  const far = joinParts(small, (k, u, v) => {
    const [x, y, size] = ATLAS[names[k]];
    return [(x + u * size) / ATLAS.width, (y + v * size) / ATLAS.height];
  });
  return dropFaceWeights(far, skeleton);
}

async function atlas(color, surfaces, cards) {
  const { width, height } = ATLAS;
  const out = { width, height, channels: 4, data: Buffer.alloc(width * height * 4, 255) };
  const add = async (img, [left, top, size]) => paste(out, await resize(img, size), left, top);
  await add(await shadeColor(color.body, surfaces.body), ATLAS.body);
  await add(await shadeColor(color.head, surfaces.head), ATLAS.head);
  if (cards) await add(cards, ATLAS.opacity);
  return out;
}

/** kind: a key of PICTURES. Tweed and knitwear give way in quality until they fit. */
async function webp(glb, name, img, kind) {
  const { limit } = PICTURES[kind];
  let { quality } = PICTURES[kind];
  const encode = () => toSharp(img).webp({ quality, alphaQuality: 60, effort: 6, exact: true }).toBuffer();
  let image = await encode();
  while (image.length > limit && quality > 56) {
    quality -= 5;
    image = await encode();
  }
  return glb.createTexture(name).setMimeType("image/webp").setImage(image);
}
