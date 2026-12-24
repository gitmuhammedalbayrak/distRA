// Builds clips_<set>.glb from the table in moves.mjs and measures what the runtime has to know about the clips.
import path from "node:path";
import fs from "node:fs";
import * as THREE from "three";
import { guideArms } from "./arms.mjs";
import { closeLoop, extractMotion, footContacts, poseAt, reduce, settle, trim } from "./clips.mjs";
import { writeClips } from "./clipfile.mjs";
import { vertexCount, posePositions, readParts } from "./mesh.mjs";
import { convertFbx, isFaceBone, readClip, readSkeleton } from "./rig.mjs";

const EASE = 0.5;   // seconds in which a clip that is cut out leaves and reaches the common pose
const round = (v, digits = 4) => +v.toFixed(digits);

/** Reader for the animations and the skeleton of a set. */
export async function openSet(id, set, { rocketbox, cache }) {
  const dir = path.join(rocketbox, "Assets/Animations");
  const files = new Map(fs.readdirSync(dir).flatMap(d => fs.readdirSync(path.join(dir, d)).map(f => [f, path.join(dir, d, f)])));
  const avatar = path.join(rocketbox, "Assets/Avatars", set.skeleton, "Export", `${path.basename(set.skeleton)}.fbx`);
  const doc = await convertFbx(avatar, path.join(cache, "avatars"));
  const skeleton = readSkeleton(doc);
  const read = async (source) => {
    const file = files.get(`${id}_${source}.max.fbx`);
    if (!file) throw new Error(`no animation ${id}_${source}`);
    return readClip(await convertFbx(file, path.join(cache, "clips"), { animation: true }), skeleton);
  };
  return { id, set, skeleton, body: readParts(doc, skeleton).body, read };
}

/** Matrices that bend a mesh from the rest pose into the pose of a clip at `seconds`. */
export async function bend({ skeleton, read }, [source, seconds]) {
  const clip = await read(source);
  return skinning(clip, skeleton, Math.round(seconds * clip.fps));
}

/**
 * Matrices that bring a share of a recorded smile into a resting face: brows, cheeks and the corners of the mouth.
 * The lips themselves stay closed.
 */
export async function soften({ skeleton, read }, [source, seconds, share]) {
  const clip = await read(source);
  const i = Math.round(seconds * clip.fps);
  const bones = skeleton.map((b, k) => {
    const f = /Eyebrow|Corner|Cheek|Masseter|Caninus/.test(b.name) ? share : 0;
    return { t: [b.t.clone().lerp(clip.bones[k].t[i], f)], q: [b.q] };
  });
  return skinning({ bones }, skeleton, 0);
}

const skinning = (clip, skeleton, frame) => poseAt(clip, skeleton, frame)
  .map((m, i) => m.multiply(skeleton[i].world.clone().invert()));

export async function buildClips(source, out) {
  const { id, set, skeleton, read } = source;
  const clips = [];
  const info = {};
  for (const [name, spec] of Object.entries(set.clips)) {
    const raw = await read(spec.source);
    const actor = typeof spec.face === "string" ? withFace(raw, await read(spec.face), skeleton) : raw;
    const { clip, way } = prepare(actor, spec);
    if (spec.arms) guideArms(clip, skeleton, spec.arms((clip.count - 1) / clip.fps));
    const face = spec.face || spec.layer === "face";
    const tracks = [
      ...(spec.layer === "face" ? [] : reduce(clip, skeleton)),
      ...(face ? reduce(clip, skeleton, { face: true }) : []),
    ];
    clips.push({ name, fps: clip.fps, tracks });
    info[name] = describe(clip, skeleton, spec, way);
  }
  const file = `clips_${id}.glb`;
  const bytes = await writeClips(path.join(out, file), `clips_${id}`, skeleton, clips);
  return { file, bytes, clips: info };
}

/** The body of one recording with the face of another. */
const withFace = (raw, other, skeleton) => ({ ...raw, bones: raw.bones.map((b, k) => (isFaceBone(skeleton[k].name) ? other.bones[k] : b)) });

/** Cuts and closes a raw clip; way = its path over the ground. */
function prepare(raw, spec) {
  const pose = raw.bones.map(b => ({ t: b.t[0], q: b.q[0] }));
  const clip = trim(raw, ...(spec.cut || []));
  const ease = spec.ease ?? EASE;
  if (spec.cut && !spec.loop && !spec.path) settle(clip, pose, { start: spec.cut[0] > 0 ? ease : 0, end: spec.cut[1] < raw.count / raw.fps ? ease : 0 });
  let way = null;
  if (spec.walk || spec.path) way = extractMotion(clip, { even: spec.walk });
  if (spec.loop && !spec.walk) closeLoop(clip, spec.cut ? 1 : 0.5);
  return { clip, way };
}

function describe(clip, skeleton, spec, way) {
  const duration = (clip.count - 1) / clip.fps;
  const out = { duration: round(duration), loop: Boolean(spec.loop), layer: spec.layer || "full" };
  if (spec.source.startsWith("sit_") && !spec.path) out.seated = true;
  if (spec.face) out.face = true;
  if (spec.table) out.table = spec.table;
  if (spec.walk) out.speed = round(Math.hypot(way[1][1], way[1][2]) / duration, 3);
  if (spec.path) out.path = way.map(([t, ...rest]) => [round(t, 3), ...rest.map(v => round(v, 3))]);
  if (way) {
    const { L, R } = footContacts(clip, skeleton, way);
    out.feet = { L: L.map(s => s.map(v => round(v, 2))), R: R.map(s => s.map(v => round(v, 2))) };
  }
  return out;
}

/** Heights and turns that belong to a skeleton: how it stands and how it sits. */
export async function measureSet({ skeleton, body, read }) {
  const at = (name) => skeleton.findIndex(b => b.name === name);
  const stand = await read("idle_neutral_01");
  const sit = await read("sit_chair_breathe_01");
  const seated = poseAt(sit, skeleton, 0);
  const place = (name) => new THREE.Vector3().setFromMatrixPosition(seated[at(name)]);
  const [l, r] = [place("Bip01_L_Foot"), place("Bip01_R_Foot")];
  // Seated hips lean back and the spine bends forward again. A standing gesture on a seated body needs one turn that
  // brings its chest into the seated posture: spine = spineFix * (spine of the gesture).
  const chest = (clip) => ["Bip01_Spine", "Bip01_Spine1", "Bip01_Spine2"]
    .reduce((q, name) => q.multiply(clip.bones[at(name)].q[0]), new THREE.Quaternion());
  const fix = chest(sit).multiply(chest(stand).invert());
  if (fix.w < 0) fix.set(-fix.x, -fix.y, -fix.z, -fix.w);
  return {
    hip: round(stand.bones[0].t[0].y, 3),
    seat: {
      height: round(seatHeight(body, skeleton, sit), 3), hip: round(sit.bones[0].t[0].y, 3),
      ankle: round(Math.min(l.y, r.y), 3), feet: round((l.z + r.z) / 2, 3),
    },
    spineFix: fix.toArray().map(v => round(v, 5)),
  };
}

/** Height of the surface on which the seated body rests: the underside of the thighs near the hips. */
function seatHeight(body, skeleton, sit) {
  const posed = posePositions(body, skinning(sit, skeleton, 0));
  const thigh = skeleton.map(b => /Thigh|Pelvis/.test(b.name));
  const heights = [];
  for (let i = 0; i < vertexCount(body); i += 1) {
    const [y, z] = [posed[i * 3 + 1], posed[i * 3 + 2]];
    if (thigh[body.joints[i * 4]] && z > -0.12 && z < 0.2) heights.push(y);
  }
  heights.sort((a, b) => a - b);
  return heights[Math.floor(heights.length * 0.05)];
}

/** Bones by body part, as names. */
export function boneGroups(skeleton) {
  const names = skeleton.map(b => b.name);
  const below = (root) => {
    const inside = new Set([names.indexOf(root)]);
    skeleton.forEach((b, i) => { if (inside.has(b.parent)) inside.add(i); });
    return [...inside].map(i => names[i]).filter(n => !isFaceBone(n));
  };
  return {
    upper: below("Bip01_Spine"), armL: below("Bip01_L_Clavicle"), armR: below("Bip01_R_Clavicle"),
    head: ["Bip01_Neck", "Bip01_Head"], face: names.filter(isFaceBone),
  };
}
