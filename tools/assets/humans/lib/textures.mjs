// Textures of a look: colour maps without fringes, and one packed map with occlusion (R) and roughness (G) that is
// derived from the specular maps and from what each texel shows (skin, cloth, leather, eyes, metal bits).
import { bleed, pick, rasterize, resize, toSharp } from "./images.mjs";
import { islands, vertexCount } from "./mesh.mjs";

const mix = (a, b, f) => a + (b - a) * f;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const step = (lo, hi, v) => { const f = clamp((v - lo) / (hi - lo), 0, 1); return f * f * (3 - 2 * f); };

/** Which texels a part uses. grow: extra border in texels. */
export function coverage(part, size, grow) {
  const used = new Uint8Array(size * size);
  rasterize(part, size, size, (i) => { used[i] = 1; }, { grow });
  return used;
}

/**
 * Colour map: the unused area takes the colours of its surroundings, so no dark lines appear at seams.
 * faceBones: numbers of the bones of the face, whose lashes, nostrils and pupils stay black.
 * skin: from findSkin or headSkin; balance: from skinBalance; blotchy: the painted hair has to be evened out.
 */
export async function colorMap(source, part, size, { faceBones, skin, balance, blotchy }) {
  const img = await resize(source, size);
  const cloth = new Float32Array(size * size).fill(1);
  const tint = new Array(size * size);
  const crown = new Float32Array(size * size);
  const isFace = Array.from({ length: vertexCount(part) }, (_, i) => [0, 1, 2, 3]
    .reduce((sum, k) => sum + (faceBones.has(part.joints[i * 4 + k]) ? part.weights[i * 4 + k] : 0), 0));
  rasterize(part, size, size, (i, a, b, c, t) => {
    const [x, y, z] = part.index.subarray(t * 3, t * 3 + 3);
    cloth[i] = clamp(1 - isFace[x] * a - isFace[y] * b - isFace[z] * c, 0, 1);
    const share = skin.share(i, t);
    const of = (weights) => (weights ? weights[x] * a + weights[y] * b + weights[z] * c : 0);
    crown[i] = of(skin.crown);
    tint[i] = share && { share, lid: of(skin.lid), scalp: of(skin.scalp), ...balance(skin.tone(t)) };
  }, { grow: 1 });
  balanceSkin(img, i => tint[i]);
  liftBlacks(img, i => cloth[i]);
  const used = coverage(part, size, 2);
  bleed(img, i => used[i] === 1);
  return blotchy ? evenHair(img, i => crown[i], size * 0.028, luma(...skin.tone())) : img;
}

const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

/**
 * How far red lies above and blue below the brightness of skin in a good photograph, as a share of the brightness.
 * Measured skin is paler still (0.2), but looks lifeless in the blue light of an open sky.
 */
const SKIN = { red: 0.24, blue: -0.265 };
const hue = ([r, g, b]) => {
  const light = Math.max(1, luma(r, g, b));
  return { red: (r - light) / light, blue: (b - light) / light };
};

/**
 * Some people were painted more orange than skin is, and hands, neckline and feet often have another hue than the face.
 * face: its colour [r, g, b]. Returns a function: colour of an area of skin -> {red, blue, goal}, factors for the distance
 * of these channels from the brightness that take the face most of the way to SKIN and other areas to the hue of the face
 * (goal: this hue).
 */
export function skinBalance(face) {
  const from = hue(face);
  const calm = (k) => mix(from[k], Math.abs(from[k]) > Math.abs(SKIN[k]) ? SKIN[k] : from[k], 0.85);
  const goal = { red: calm("red"), blue: calm("blue") };
  const factor = (own, k) => clamp(goal[k] / own[k], 0.5, 1.25);
  return (tone) => ({ red: factor(hue(tone), "red"), blue: factor(hue(tone), "blue"), goal });
}

/** Median colour of some texels. */
const toneOf = (texels, { channels, data }) => [0, 1, 2]
  .map(k => texels.map(i => data[i * channels + k]).sort((x, y) => x - y)[texels.length >> 1]);

/** Colour of cheeks and forehead. */
export function faceTone(part, color, skeleton) {
  const texels = [];
  for (let i = 0; i < vertexCount(part); i += 1) {
    if (!/Cheek|Masseter|Eyebrow/.test(skeleton[part.joints[i * 4]].name) || part.normal[i * 3 + 2] < 0.3) continue;
    const [x, y] = [part.uv[i * 2] * color.width, part.uv[i * 2 + 1] * color.height].map(Math.floor);
    texels.push(y * color.width + x);
  }
  return toneOf(texels, color);
}

/**
 * tint(texel): {share, red, blue, goal, lid, scalp}, or nothing where there is no skin. Reddish eye shadow makes eyes look
 * inflamed and a red scalp looks burnt: there (lid, scalp: 0..1) what is much redder than the face goes back to its hue.
 */
function balanceSkin({ width, height, channels, data }, tint) {
  for (let i = 0; i < width * height; i += 1) {
    const f = tint(i);
    if (!f) continue;
    const o = i * channels;
    const light = Math.max(1, luma(data[o], data[o + 1], data[o + 2]));
    const red = (data[o] / light - 1) * mix(1, f.red, f.share);
    const blue = (data[o + 2] / light - 1) * mix(1, f.blue, f.share);
    const bare = f.scalp * step(80, 120, light);  // and not hair
    const back = Math.max(f.lid, bare) * 0.8 * step(1, 1.5, red / f.goal.red);
    const r = light * (1 + mix(red, f.goal.red * 1.1, back));
    const b = light * (1 + mix(blue, f.goal.blue * 1.1, back));
    [r, (light - 0.299 * r - 0.114 * b) / 0.587, b].forEach((v, k) => { data[o + k] = clamp(Math.round(v), 0, 255); });
  }
}

/**
 * The pictures were painted with pure black, but black cloth and hair still reflect 2 to 3 % of the light. Without
 * that share folds and locks vanish in the shade. share(texel): 0 leaves a texel as it is.
 */
function liftBlacks({ width, height, channels, data }, share) {
  const TOP = 105;  // brighter texels stay as they are
  for (let i = 0; i < width * height; i += 1) {
    const o = i * channels;
    const light = luma(data[o], data[o + 1], data[o + 2]);
    if (light >= TOP) continue;
    const gain = Math.min(2.2, (TOP / Math.max(1, light)) ** 0.35) ** share(i);
    for (let k = 0; k < 3; k += 1) data[o + k] = Math.min(255, Math.round(data[o + k] * gain));
  }
}

/**
 * Takes black hollows and light partings out of painted hair, which from behind look like holes and scars. Blotches of
 * about `size` texels come close to the colour of the hair around them, single strands stay. share(texel): 0..1;
 * skin: brightness of the scalp that shines through, nothing for cards.
 */
async function evenHair(img, share, size, skin) {
  const { channels, data } = img;
  const [near, far] = await Promise.all([size / 7, size].map(sigma => toSharp(pick(img, [0, 1, 2])).blur(sigma).raw().toBuffer()));
  const inHair = (i) => share(i) * (skin ? 1 - step(0.5, 0.8, luma(...far.subarray(i * 3, i * 3 + 3)) / skin) : 1);
  const texels = Array.from({ length: img.width * img.height }, (_, i) => i).filter(i => inHair(i) > 0);
  const hair = toneOf(texels.filter(i => inHair(i) > 0.9), img);
  for (const i of texels) {
    for (let k = 0; k < 3; k += 1) {
      const [own, here, around] = [data[i * channels + k], near[i * 3 + k], far[i * 3 + k]];
      const goal = Math.max(skin ? Math.min(here, around) : here, hair[k] * 0.85);
      const even = goal > here ? own + goal - here : (own * goal) / here;
      data[i * channels + k] = Math.min(255, Math.round(mix(own, even, 0.8 * inHair(i))));
    }
  }
  return img;
}

/** Colour with opacity: hair colour spreads below the transparent area. tint: factors of the skin of the head; blotchy: see colorMap. */
export async function cardMap(source, size, tint, blotchy) {
  const solid = bleed({ ...source, data: Buffer.from(source.data) }, i => source.data[i * 4 + 3] > 150);
  const img = await resize(solid, size);
  balanceSkin(img, () => ({ share: 1, lid: 0, scalp: 0, ...tint }));  // the cards go on from the hair that is painted on the head
  liftBlacks(img, () => 1);
  if (blotchy) await evenHair(img, i => img.data[i * 4 + 3] / 255, size * 0.028);
  for (let i = 3; i < img.data.length; i += 4) {
    const a = source === img ? source.data[i] : img.data[i];
    img.data[i] = clamp(Math.round((a - 8) * 1.18), 0, 255);  // fine hair survives the smaller sizes
  }
  return img;
}

/**
 * Skin on the body: the hands, which have texture islands of their own, and whatever has the colour of the hands on the
 * bones of a look's `bareSkin`. Returns {share(texel, triangle): 0..1, tone(triangle): median colour of the skin there}.
 */
export function findSkin(part, color, skeleton, bareSkin) {
  const isle = islands(part);
  const fingers = new Map();  // island -> [vertices, of them on fingers]; cuffs and buttons hang on the hand, not on fingers
  for (let v = 0; v < vertexCount(part); v += 1) {
    const [all, mine] = fingers.get(isle.of(v)) ?? [0, 0];
    fingers.set(isle.of(v), [all + 1, mine + /Finger/.test(skeleton[part.joints[v * 4]].name)]);
  }
  const onHand = (v) => { const [all, mine] = fingers.get(isle.of(v)); return mine > all * 0.2; };
  /** Median colour per area for the texels where test(texel, vertex) holds. */
  const tones = (areaOf, test) => {
    const texels = new Map();
    rasterize(part, color.width, color.height, (i, a, b, c, t) => {
      const v = part.index[t * 3];
      if (!test(i, v)) return;
      if (!texels.has(areaOf(v))) texels.set(areaOf(v), []);
      texels.get(areaOf(v)).push(i);
    });
    return new Map([...texels].map(([area, list]) => [area, toneOf(list, color)]));
  };
  const hands = tones(() => "hands", (i, v) => onHand(v)).get("hands");
  const bare = skeleton.map(b => Boolean(bareSkin?.test(b.name)));
  const share = (i, v) => {
    if (onHand(v)) return 1;
    return bare[part.joints[v * 4]] ? skinLike([0, 1, 2].map(k => color.data[i * color.channels + k]), hands) : 0;
  };
  const areas = tones(isle.of, (i, v) => share(i, v) > 0.5);
  return { share: (i, t) => share(i, part.index[t * 3]), tone: (t) => areas.get(isle.of(part.index[t * 3])) ?? hands };
}

/** 1 for a colour with the hue of `skin`, 0 for cloth. Seen from grey both lie in the same direction, cloth is paler or darker. */
function skinLike(rgb, skin) {
  const fromGrey = (c) => { const sum = Math.max(1, c[0] + c[1] + c[2]); return [c[0] / sum - 1 / 3, c[2] / sum - 1 / 3]; };
  const [a, b] = [fromGrey(rgb), fromGrey(skin)];
  const length = Math.hypot(...b) ** 2;
  const along = (a[0] * b[0] + a[1] * b[1]) / length;
  const across = Math.abs(a[0] * b[1] - a[1] * b[0]) / length;
  return step(0.65, 0.85, along) * (1 - step(0.1, 0.22, across)) * step(0.25, 0.42, luma(...rgb) / luma(...skin));
}

/**
 * Skin on the head, as from findSkin: everything but eyes and headwear. Hair keeps its tint relative to the skin.
 * For every vertex 0..1: lid, how close it lies around an eye; scalp, whether it lies above the brows; crown, whether also
 * behind the hairline.
 */
export function headSkin(part, skeleton, tone, headwear) {
  const isle = islands(part);
  const face = isle.of(nearestVertex(part, skeleton, "Bip01_MNose"));
  const eye = skeleton.map(b => /Eye$/.test(b.name));
  const share = (i, t) => {
    const v = part.index[t * 3];
    return eye[part.joints[v * 4]] || (headwear && isle.of(v) !== face) ? 0 : 1;
  };
  const eyes = skeleton.filter((_, i) => eye[i]).map(b => b.world.elements.slice(12, 15));
  const lid = Float32Array.from({ length: vertexCount(part) }, (_, v) => (
    1 - step(0.022, 0.036, Math.min(...eyes.map(e => Math.hypot(...e.map((x, k) => x - part.position[v * 3 + k])))))));
  const [, height, front] = eyes[0];
  const scalp = lid.map((_, v) => (isle.of(v) === face ? step(0.035, 0.06, part.position[v * 3 + 1] - height) : 0));
  const crown = scalp.map((w, v) => w * step(0.05, 0.08, front - part.position[v * 3 + 2]));
  return { share, tone: () => tone, lid, scalp, crown };
}

/** Packed map of the body. */
export async function bodySurface(part, occlusion, skeleton, { color, specular, size, bareSkin }) {
  const col = await resize(color, size);
  const spec = await resize(specular, size);
  const skin = findSkin(part, col, skeleton, bareSkin);
  const isle = islands(part);
  const middle = median(spec, coverage(part, size, 0));
  return pack(part, occlusion, size, (i, t) => {
    const v = part.index[t * 3];
    const s = spec.data[i * spec.channels] / 255;
    const shoe = isle.top.get(isle.of(v)) < 0.36;
    const metal = step(0.18, 0.34, s - middle);
    const cloth = clamp(0.88 - (s - middle) * 0.7, 0.72, 0.95);
    const rough = shoe ? clamp(0.5 - (s - 0.2) * 0.5, 0.36, 0.55) : mix(cloth, 0.38, metal);
    return mix(rough, clamp(0.6 - s * 0.28, 0.44, 0.58), skin.share(i, t));
  });
}

/**
 * Hair has no surface but volume: most of the sky light that falls on it is lost between the strands. Without this
 * dark hair gets a grey plastic sheen.
 */
const HAIR_LIGHT = 0.8;
/** Smoother hair turns white on the crown when the sun stands behind somebody. */
const HAIR_ROUGHNESS = 0.86;

/** Test for the vertices of teeth, gums and tongue: they have a corner of the head map, which hair may share. */
export function mouthParts(part, skeleton) {
  const tongue = skeleton.find(b => b.name === "Bip01_MTongue").world.elements;
  const away = (v) => Math.hypot(...[0, 1, 2].map(k => part.position[v * 3 + k] - tongue[12 + k]));
  return (v) => part.uv[v * 2] < 0.225 && part.uv[v * 2 + 1] > 0.58 && away(v) < 0.058;
}

/** Packed map of the head. headwear: other islands than the face are cloth (scarf, cap) instead of hair. */
export async function headSurface(part, occlusion, skeleton, { color, specular, size, headwear }) {
  const spec = await resize(specular, size);
  const col = await resize(color, size);
  const isEye = (v) => /Eye$/.test(skeleton[part.joints[v * 4]].name);
  const hair = (i, v) => {  // dark texels are hair or brows
    const [r, g, b] = [0, 1, 2].map(k => col.data[i * col.channels + k] / 255);
    return isEye(v) ? 0 : 1 - step(0.1, 0.34, 0.3 * r + 0.6 * g + 0.1 * b);
  };
  const isle = islands(part);
  const face = isle.of(nearestVertex(part, skeleton, "Bip01_MNose"));
  const inMouth = mouthParts(part, skeleton);
  return pack(part, occlusion, size, (i, t) => {
    const v = part.index[t * 3];
    const s = spec.data[i * spec.channels] / 255;
    if (isEye(v)) return 0.1;
    if (inMouth(v)) return 0.3;
    if (headwear && isle.of(v) !== face) return mix(0.88, 0.35, step(0.3, 0.55, s));
    return mix(clamp(0.68 - s * 0.6, 0.42, 0.66), HAIR_ROUGHNESS, hair(i, v));
  }, (i, t) => mix(1, HAIR_LIGHT, hair(i, part.index[t * 3])));
}

/**
 * Packed map of the cards. The roots of hair lie on the scalp, but light still comes through between the strands.
 * headwear: the cards are the fringe of a scarf.
 */
export function cardSurface(part, occlusion, size, headwear) {
  return pack(part, occlusion.map(v => mix(0.5, 1, v)), size, () => (headwear ? 0.88 : HAIR_ROUGHNESS), () => (headwear ? 1 : HAIR_LIGHT));
}

function nearestVertex(part, skeleton, bone) {
  const e = skeleton.find(b => b.name === bone).world.elements;
  let best = 0;
  let near = Infinity;
  for (let i = 0; i < vertexCount(part); i += 1) {
    const d = Math.hypot(part.position[i * 3] - e[12], part.position[i * 3 + 1] - e[13], part.position[i * 3 + 2] - e[14]);
    if (d < near) { near = d; best = i; }
  }
  return best;
}

function median(img, used) {
  const count = new Uint32Array(256);
  let n = 0;
  used.forEach((u, i) => { if (u) { count[img.data[i * img.channels]] += 1; n += 1; } });
  let sum = 0;
  for (let v = 0; v < 256; v += 1) {
    sum += count[v];
    if (sum >= n / 2) return v / 255;
  }
  return 0;
}

/** light(texel, triangle): share of the sky light that is not lost inside the material. */
function pack(part, occlusion, size, roughness, light = () => 1) {
  const data = Buffer.alloc(size * size * 3);
  const used = new Uint8Array(size * size);
  // First with a border, then exactly: a texel inside a triangle always belongs to that triangle.
  for (const grow of [1.5, 0]) {
    rasterize(part, size, size, (i, a, b, c, t) => {
      used[i] = 1;
      const [x, y, z] = part.index.subarray(t * 3, t * 3 + 3);
      const ao = clamp(occlusion[x] * a + occlusion[y] * b + occlusion[z] * c, 0, 1);
      data[i * 3] = Math.round(mix(0.12, 1, ao) * light(i, t) * 255);
      data[i * 3 + 1] = Math.round(roughness(i, t) * 255);
    }, { grow });
  }
  return bleed({ width: size, height: size, channels: 3, data }, i => used[i] === 1);
}

/**
 * Colour times a part of the occlusion, for the far version that has no other maps. Only a part, because in the colour
 * it darkens sunlit places too.
 */
export async function shadeColor(color, surface) {
  const ao = await resize(surface, color.width);
  const out = { ...color, data: Buffer.from(color.data) };
  for (let i = 0; i < color.width * color.height; i += 1) {
    const k = mix(1, ao.data[i * 3] / 255, 0.35);
    for (let n = 0; n < 3; n += 1) out.data[i * color.channels + n] = Math.round(out.data[i * color.channels + n] * k);
  }
  return out;
}
