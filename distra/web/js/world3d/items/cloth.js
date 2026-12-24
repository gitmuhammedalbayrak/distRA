// Makes the cloth of curtains smooth. Pure numbers, no three.js: `a` holds the arrays of a geometry (see arraysOf in batch.js).

/**
 * A curtain has two cloths in the same place, one looks into the room and one to the wall, and both are made of strips, one
 * above the other, that have shades and normals of their own. One would see dots where a fold is seen edge-on and steps from
 * strip to strip. So all corners in one place get the same shade, the lightest there (the power makes it deep enough again),
 * and the same normal, square to the way the cloth runs from its neighbour on the left to the one on the right.
 */
const evened = new WeakMap();
export function evenCloth(a) {
  if (!evened.has(a)) {
    const { position: p, index } = a;
    const places = new Map();
    const placeOf = Array.from({ length: a.count }, (_, i) => {
      const name = `${Math.round(p[i * 3] * 5000)},${Math.round(p[i * 3 + 1] * 5000)},${Math.round(p[i * 3 + 2] * 5000)}`;
      if (!places.has(name)) places.set(name, { shade: 0, beside: new Map() });
      const place = places.get(name);
      place.shade = Math.max(place.shade, a.color[i * 3]);
      return place;
    });
    for (let k = 0; k < index.length; k += 1) {
      const i = index[k];
      const j = index[k % 3 === 2 ? k - 2 : k + 1];
      if (Math.abs(p[j * 3 + 1] - p[i * 3 + 1]) > 0.01 || placeOf[i].beside.has(placeOf[j])) continue;   // to another strip, or known
      const x = p[j * 3] - p[i * 3];
      const z = p[j * 3 + 2] - p[i * 3 + 2];
      const length = Math.hypot(x, z) || 1;
      placeOf[i].beside.set(placeOf[j], [x / length, z / length]);
      placeOf[j].beside.set(placeOf[i], [-x / length, -z / length]);
    }
    // The side to which a corner looks is that of its triangles: a few normals of the model look the wrong way.
    const facing = new Float32Array(a.count * 2);
    for (let k = 0; k < index.length; k += 3) {
      const [i, j, l] = index.subarray(k, k + 3);
      const [ux, uy, uz, vx, vy, vz] = [j, l].flatMap(q => [0, 1, 2].map(c => p[q * 3 + c] - p[i * 3 + c]));
      for (const q of [i, j, l]) {
        facing[q * 2] += uy * vz - uz * vy;
        facing[q * 2 + 1] += ux * vy - uy * vx;
      }
    }
    const normal = a.normal.slice();
    placeOf.forEach(({ beside }, i) => {
      const [one = [0, 0], two = [0, 0]] = beside.values();
      const x = one[0] - two[0];
      const z = one[1] - two[1];
      const length = Math.hypot(x, z);
      if (length < 0.05) return;
      const side = Math.sign(facing[i * 2 + 1] * x - facing[i * 2] * z) / length;
      normal.set([-z * side, 0, x * side], i * 3);
    });
    evened.set(a, { ...a, normal, color: a.color.map((_, k) => placeOf[Math.floor(k / 3)].shade ** 1.5) });
  }
  return evened.get(a);
}

/** Shade in the folds of a cloth: the lighter its colour, the more light bounces to and fro in there (Jimenez et al. 2016). */
export const inFolds = (shade, colour) => Math.max(shade, (((2.0404 * colour - 0.3324) * shade - 4.7951 * colour + 0.6417) * shade + 2.7552 * colour + 0.6903) * shade);
