// Animation clips as flat arrays, sampled straight into a pose.

/**
 * Packs a THREE.AnimationClip for a skeleton. Tracks of the same key times stay together, so that a
 * limb needs one search for its place in time. Bones without a track keep their rest pose.
 */
export function packClip(source, rig, info = {}) {
  const groups = new Map();
  for (const track of source.tracks) {
    const dot = track.name.lastIndexOf(".");
    const bone = rig.at.get(track.name.slice(0, dot));
    if (bone === undefined) continue;
    if (!groups.has(track.times)) groups.set(track.times, { times: track.times, turns: [], moves: [] });
    const kind = track.name.slice(dot + 1);
    if (kind === "quaternion") groups.get(track.times).turns.push({ bone, values: track.values });
    if (kind === "position") groups.get(track.times).moves.push({ bone, values: track.values });
  }
  const list = [...groups.values()];
  return {
    name: source.name, duration: info.duration || source.duration, loop: Boolean(info.loop),
    seated: Boolean(info.seated), face: Boolean(info.face), speed: info.speed || 0, path: info.path || null, feet: info.feet || null, groups: list,
    bones: Int16Array.from(new Set(list.flatMap(g => g.turns.map(t => t.bone)))),
  };
}

/** Index of the last key at or before `time`. */
function keyBefore(times, time) {
  let low = 0, high = times.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (times[mid] <= time) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** Writes the clip at `time` into the local rotations and positions of a pose, for the bones from..to. */
export function sample(clip, time, pose, from = 0, to = Infinity) {
  const { q, p } = pose;
  for (const group of clip.groups) {
    const { times } = group;
    const k = keyBefore(times, time);
    const next = Math.min(k + 1, times.length - 1);
    const t = next > k ? Math.min(1, Math.max(0, (time - times[k]) / (times[next] - times[k]))) : 0;
    const s = 1 - t;
    for (const { bone, values } of group.turns) {
      if (bone < from || bone >= to) continue;
      const a = k * 4, b = next * 4, o = bone * 4;
      const dot = values[a] * values[b] + values[a + 1] * values[b + 1] + values[a + 2] * values[b + 2] + values[a + 3] * values[b + 3];
      const u = dot < 0 ? -t : t;
      const x = values[a] * s + values[b] * u, y = values[a + 1] * s + values[b + 1] * u;
      const z = values[a + 2] * s + values[b + 2] * u, w = values[a + 3] * s + values[b + 3] * u;
      const n = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
      q[o] = x * n; q[o + 1] = y * n; q[o + 2] = z * n; q[o + 3] = w * n;
    }
    for (const { bone, values } of group.moves) {
      if (bone < from || bone >= to) continue;
      const a = k * 3, b = next * 3, o = bone * 3;
      p[o] = values[a] * s + values[b] * t;
      p[o + 1] = values[a + 1] * s + values[b + 1] * t;
      p[o + 2] = values[a + 2] * s + values[b + 2] * t;
    }
  }
}

/** Way over the ground at `time`: out = [x, z, yaw] since the start of the clip. */
export function travel(path, time, out) {
  let k = 1;
  while (k < path.length - 1 && path[k][0] < time) k += 1;
  const a = path[k - 1], b = path[k];
  const t = Math.min(1, Math.max(0, (time - a[0]) / (b[0] - a[0])));
  for (let i = 0; i < 3; i += 1) out[i] = a[i + 1] + (b[i + 1] - a[i + 1]) * t;
  return out;
}
