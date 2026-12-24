// Models the parts of a building and merges them per material ("bucket"), so that a whole house needs only a few
// draw calls. Parts are described in the frame of the wall, floor or roof that they sit on: a runs to the right,
// b up, c towards the viewer; everything is in metres, texture coordinates too. finish() cuts all triangles at the
// given heights and sorts them by storey: hiding what lies above a cut is then a draw range, not another mesh.

const STRIDE = 16;  // position 3, normal 3, uv 2, light uv 2, colour 3, roughness, metalness, glow
const SMOOTH = Math.cos((38 * Math.PI) / 180);  // edges flatter than this are shaded round

const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const unit = (p) => { const l = Math.hypot(...p) || 1; return p.map(v => v / l); };

/**
 * Local axes at `o`: u to the right, v up, n = u x v towards the viewer. light(a, b, c, normal) gives the second uv set.
 * A frame may also have shade(normal): how much lighter or darker faces that look that way are than the wall itself.
 */
export const frameOf = (o, u, v, light = null) => ({ o, u, v, n: cross(u, v), light });

/** Frame of a vertical face: axis "x" | "z" is the direction of the wall, facing +1 | -1 the side it shows. */
export function wallFrame(axis, facing, at, from, to, y = 0) {
  const dir = axis === "x" ? facing : -facing;  // seen from its front a face always runs to the right
  const start = dir > 0 ? from : to;
  const f = axis === "x" ? frameOf([start, y, at], [dir, 0, 0], [0, 1, 0]) : frameOf([at, y, start], [0, 0, dir], [0, 1, 0]);
  f.along = (t) => (t - start) * dir;  // world coordinate -> a
  f.width = to - from;
  return f;
}

/** The same frame moved by (a, b, c). */
export function shifted(f, a, b = 0, c = 0) {
  const o = f.o.map((v, i) => v + f.u[i] * a + f.v[i] * b + f.n[i] * c);
  return { ...f, o, light: f.light && ((x, y, z, n) => f.light(x + a, y + b, z + c, n)) };
}

/** Is v between p and q on the line that joins them? */
function onEdge(p, q, v) {
  const [x, y] = [q[0] - p[0], q[1] - p[1]];
  const l = Math.hypot(x, y);
  const t = ((v[0] - p[0]) * x + (v[1] - p[1]) * y) / l;
  return t > 1e-4 && t < l - 1e-4 && Math.abs((v[0] - p[0]) * y - (v[1] - p[1]) * x) / l < 1e-5;
}

/**
 * Triangles [i, j, k] over the points of a face, none of which has a point in the middle of an edge. The triangulation
 * leaves such points out where corners of openings stand in one line, and light shines through pinholes there.
 */
export function triangulate(outline, holes = []) {
  const v2 = (list) => list.map(p => new THREE.Vector2(p[0], p[1]));
  const all = [outline, ...holes].flat();
  const open = THREE.ShapeUtils.triangulateShape(v2(outline), holes.map(v2));
  const done = [];
  while (open.length) {
    const t = open.pop();
    const [i, j, k] = t;
    const area = (all[j][0] - all[i][0]) * (all[k][1] - all[i][1]) - (all[k][0] - all[i][0]) * (all[j][1] - all[i][1]);
    if (Math.abs(area) < 1e-9) continue;
    const e = [0, 1, 2].find(n => all.some(v => onEdge(all[t[n]], all[t[(n + 1) % 3]], v)));
    if (e === undefined) {
      done.push(area > 0 ? t : [i, k, j]);
      continue;
    }
    const [p, q, r] = [t[e], t[(e + 1) % 3], t[(e + 2) % 3]];
    const m = all.findIndex(v => onEdge(all[p], all[q], v));
    open.push([p, m, r], [m, q, r]);
  }
  return done;
}

/** cuts: heights at which the storeys end; light0: second uv of parts whose frame has no light(). */
export function createMesher({ cuts = [], light0 = [0, 0] } = {}) {
  const buckets = new Map();
  let forced = -1;

  function bucketOf(name) {
    let b = buckets.get(name);
    if (!b) buckets.set(name, b = { data: new Float32Array(STRIDE * 2048), count: 0, index: [], bin: [], quads: new Set() });
    return b;
  }

  function vert(b, f, s, p, n, u, v, tone = 1) {
    let i = b.count * STRIDE;
    if (i + STRIDE > b.data.length) { const d = new Float32Array(b.data.length * 2); d.set(b.data); b.data = d; }
    const d = b.data;
    for (let k = 0; k < 3; k += 1) {
      d[i + k] = f.o[k] + f.u[k] * p[0] + f.v[k] * p[1] + f.n[k] * p[2];
      d[i + 3 + k] = f.u[k] * n[0] + f.v[k] * n[1] + f.n[k] * n[2];
    }
    const scale = s.scale || 1;
    d[i + 6] = (s.turn ? v : u) * scale + (s.shift ? s.shift[0] : 0);
    d[i + 7] = (s.turn ? u : v) * scale + (s.shift ? s.shift[1] : 0);
    const l = f.light ? f.light(p[0], p[1], p[2], n) : light0;
    d[i + 8] = l[0];
    d[i + 9] = l[1];
    const c = s.color || [1, 1, 1];
    const shade = (f.shade ? f.shade(n) : 1) * tone;
    d[i + 10] = c[0] * shade; d[i + 11] = c[1] * shade; d[i + 12] = c[2] * shade;
    d[i + 13] = s.rough ?? 0.6; d[i + 14] = s.metal || 0; d[i + 15] = s.glow || 0;
    i = b.count;
    b.count += 1;
    return i;
  }
  function tri(b, i, j, k) { b.index.push(i, j, k); b.bin.push(forced); }
  /** Convex, in this order: finish() can cut it in one piece. */
  function quad(b, i, j, k, l) { b.quads.add(b.bin.length); tri(b, i, j, k); tri(b, i, k, l); }

  /** Texture coordinates of a point on a plane with local normal n: the two axes that see it best. */
  const planar = (p, n) => {
    const [x, y, z] = n.map(Math.abs);
    if (z >= x && z >= y) return [p[0], p[1]];
    return x > y ? [p[2], p[1]] : [p[0], p[2]];
  };

  const m = {
    /** Everything drawn by make() counts as storey bin `bin`, whatever its height. */
    inBin(bin, make) { const old = forced; forced = bin; make(); forced = old; },
    /** Everything drawn by make() goes into one more bin after the last storey: what is only wanted without the rooms. */
    extra(make) { m.inBin(cuts.length + 1, make); },
    names: () => [...buckets.keys()].filter(k => buckets.get(k).index.length),

    /** Flat convex polygon through local points, counterclockwise from the front. uv, normals, tones (lighter, darker): one per point. */
    poly(f, s, pts, { uv = null, normals = null, tones = null } = {}) {
      const b = bucketOf(s.bucket);
      const n = unit(cross(sub(pts[1], pts[0]), sub(pts[pts.length - 1], pts[0])));
      const ids = pts.map((p, i) => vert(b, f, s, p, normals ? normals[i] : n, ...(uv ? uv[i] : planar(p, n)), tones ? tones[i] : 1));
      if (ids.length === 4) quad(b, ...ids); else for (let i = 1; i + 1 < ids.length; i += 1) tri(b, ids[0], ids[i], ids[i + 1]);
    },

    /** Flat face at depth c with holes; outlines are lists of [a, b]. */
    face(f, s, outline, holes = [], c = 0, { back = false } = {}) {
      const b = bucketOf(s.bucket);
      const n = [0, 0, back ? -1 : 1];
      const ids = [outline, ...holes].flat().map(p => vert(b, f, s, [p[0], p[1], c], n, p[0], p[1]));
      for (const [i, j, k] of triangulate(outline, holes)) if (back) tri(b, ids[i], ids[k], ids[j]); else tri(b, ids[i], ids[j], ids[k]);
    },

    /** Box. faces: any of F(ront) K(back) L R T B; bevel rounds the edges of the front face. */
    box(f, s, a0, a1, b0, b1, c0, c1, { faces = "FLRTB", bevel = 0 } = {}) {
      const e = Math.min(bevel, (a1 - a0) / 2.01, (b1 - b0) / 2.01, c1 - c0);
      const q = (p0, p1, p2, p3) => m.poly(f, s, [p0, p1, p2, p3]);
      const z = c1 - e;
      if (faces.includes("F")) q([a0 + e, b0 + e, c1], [a1 - e, b0 + e, c1], [a1 - e, b1 - e, c1], [a0 + e, b1 - e, c1]);
      if (faces.includes("K")) q([a1, b0, c0], [a0, b0, c0], [a0, b1, c0], [a1, b1, c0]);
      if (faces.includes("L")) q([a0, b0, c0], [a0, b0, z], [a0, b1, z], [a0, b1, c0]);
      if (faces.includes("R")) q([a1, b0, z], [a1, b0, c0], [a1, b1, c0], [a1, b1, z]);
      if (faces.includes("T")) q([a0, b1, z], [a1, b1, z], [a1, b1, c0], [a0, b1, c0]);
      if (faces.includes("B")) q([a0, b0, c0], [a1, b0, c0], [a1, b0, z], [a0, b0, z]);
      if (e > 0) {
        const N = [0, 0, 1];
        const edge = (p, n) => m.poly(f, s, p, { normals: [n, n, N, N] });
        edge([[a0, b0, z], [a1, b0, z], [a1 - e, b0 + e, c1], [a0 + e, b0 + e, c1]], [0, -1, 0]);
        edge([[a1, b0, z], [a1, b1, z], [a1 - e, b1 - e, c1], [a1 - e, b0 + e, c1]], [1, 0, 0]);
        edge([[a1, b1, z], [a0, b1, z], [a0 + e, b1 - e, c1], [a1 - e, b1 - e, c1]], [0, 1, 0]);
        edge([[a0, b1, z], [a0, b0, z], [a0 + e, b0 + e, c1], [a0 + e, b1 - e, c1]], [-1, 0, 0]);
      }
    },

    /**
     * Moulding: moves a profile along a path in the plane of the frame, with mitred corners. Profile points are
     * [d, c]: d to the right of the direction of travel, c towards the viewer; the visible side is the right hand
     * side of a profile that runs towards the viewer. Paths around a building run counterclockwise.
     */
    sweep(f, s, path, profile, { closed = false, caps = false } = {}) {
      const b = bucketOf(s.bucket);
      const count = closed ? path.length : path.length - 1;
      const dirs = [];
      for (let i = 0; i < count; i += 1) {
        const p = path[i];
        const q = path[(i + 1) % path.length];
        const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
        dirs.push({ r: [(q[1] - p[1]) / l, -(q[0] - p[0]) / l], l });
      }
      const joint = (i) => {  // mitre offset, and the shared normal where the path bends gently
        const before = closed ? dirs[(i + count - 1) % count] : dirs[i - 1];
        const after = closed ? dirs[i % count] : dirs[i];
        if (!before || !after) return { m: (before || after).r, soft: null };
        const dot = before.r[0] * after.r[0] + before.r[1] * after.r[1];
        const k = 1 / Math.max(0.15, 1 + dot);
        const mid = [(before.r[0] + after.r[0]) * k, (before.r[1] + after.r[1]) * k];
        return { m: mid, soft: dot > SMOOTH ? unit([...mid, 0]) : null };
      };
      const segs = [];
      for (let j = 0; j + 1 < profile.length; j += 1) {
        const dd = profile[j + 1][0] - profile[j][0];
        const dc = profile[j + 1][1] - profile[j][1];
        const l = Math.hypot(dd, dc);
        segs.push({ n: l ? [dc / l, -dd / l] : [0, 0], l });
      }
      const edgeNormal = (j, side) => {  // rounded profiles share normals, sharp ones do not
        const here = segs[j];
        const other = segs[j + side];
        if (!other || !other.l || here.n[0] * other.n[0] + here.n[1] * other.n[1] < SMOOTH) return here.n;
        return unit([here.n[0] + other.n[0], here.n[1] + other.n[1], 0]);
      };
      let u = 0;
      for (let i = 0; i < count; i += 1) {
        const [p, q] = [path[i], path[(i + 1) % path.length]];
        const [A, B] = [joint(i), joint(i + 1)];
        let v = 0;
        for (let j = 0; j < segs.length; j += 1) {
          if (!segs[j].l) continue;
          const [d0, c0] = profile[j];
          const [d1, c1] = profile[j + 1];
          const [n0, n1] = [edgeNormal(j, -1), edgeNormal(j, 1)];
          const at = (o, J, d, c) => [o[0] + J.m[0] * d, o[1] + J.m[1] * d, c];
          const nor = (J, n) => { const r = J.soft || dirs[i].r; return [r[0] * n[0], r[1] * n[0], n[1]]; };
          const ids = [
            vert(b, f, s, at(p, A, d0, c0), nor(A, n0), u, v), vert(b, f, s, at(q, B, d0, c0), nor(B, n0), u + dirs[i].l, v),
            vert(b, f, s, at(q, B, d1, c1), nor(B, n1), u + dirs[i].l, v + segs[j].l), vert(b, f, s, at(p, A, d1, c1), nor(A, n1), u, v + segs[j].l),
          ];
          quad(b, ...ids);
          v += segs[j].l;
        }
        u += dirs[i].l;
      }
      if (caps && !closed) {
        const end = (o, J, flip) => {
          const pts = profile.map(([d, c]) => [o[0] + J.m[0] * d, o[1] + J.m[1] * d, c]);
          const tris = THREE.ShapeUtils.triangulateShape(profile.map(p => new THREE.Vector2(p[0], p[1])), []);
          tris.forEach(t => {
            const [x, y, z] = t.map(i => pts[i]);
            const want = [dirs[flip ? 0 : count - 1].r[1], -dirs[flip ? 0 : count - 1].r[0]].map(w => (flip ? w : -w));
            const n = cross(sub(y, x), sub(z, x));
            m.poly(f, s, n[0] * want[0] + n[1] * want[1] > 0 ? [x, y, z] : [x, z, y]);
          });
        };
        end(path[0], joint(0), true);
        end(path[path.length - 1], joint(count), false);
      }
    },

    /**
     * Turned part: rotates a profile of [radius, height] (from bottom to top on the outside) around an axis
     * through `at`. axis: "b" upright, "c" towards the viewer. from/to: part of the circle in radians. around: what a full
     * turn counts for the texture, where it shall get narrower with the part (sheets on a dome); default: true metres.
     */
    lathe(f, s, at, profile, { segments = 16, axis = "b", from = 0, to = Math.PI * 2, around = 0 } = {}) {
      const b = bucketOf(s.bucket);
      const place = axis === "b"
        ? (r, h, sn, cs) => [at[0] + r * cs, at[1] + h, at[2] - r * sn]
        : (r, h, sn, cs) => [at[0] + r * cs, at[1] + r * sn, at[2] + h];
      const dir = axis === "b" ? (r, h, sn, cs) => [r * cs, h, -r * sn] : (r, h, sn, cs) => [r * cs, r * sn, h];
      let v = 0;
      for (let j = 0; j + 1 < profile.length; j += 1) {
        const [r0, h0] = profile[j];
        const [r1, h1] = profile[j + 1];
        const l = Math.hypot(r1 - r0, h1 - h0);
        if (l < 1e-6) continue;
        const nOf = (i) => {
          if (i < 0 || i + 1 >= profile.length) return null;
          const d = [profile[i + 1][0] - profile[i][0], profile[i + 1][1] - profile[i][1]];
          const k = Math.hypot(...d);
          return k < 1e-6 ? null : [d[1] / k, -d[0] / k];
        };
        const here = nOf(j);
        const mix = (o) => (o && o[0] * here[0] + o[1] * here[1] > SMOOTH ? unit([o[0] + here[0], o[1] + here[1], 0]) : here);
        const [n0, n1] = [mix(nOf(j - 1)), mix(nOf(j + 1))];
        const mean = around ? around / (Math.PI * 2) : Math.max(r0, r1);
        let last = null;
        for (let i = 0; i <= segments; i += 1) {
          const t = from + ((to - from) * i) / segments;
          const [sn, cs] = [Math.sin(t), Math.cos(t)];
          const now = [vert(b, f, s, place(r0, h0, sn, cs), dir(n0[0], n0[1], sn, cs), t * mean, v),
            vert(b, f, s, place(r1, h1, sn, cs), dir(n1[0], n1[1], sn, cs), t * mean, v + l)];
          if (last) {
            if (r0 > 1e-6 && r1 > 1e-6) quad(b, last[0], now[0], now[1], last[1]);
            else if (r0 > 1e-6) tri(b, last[0], now[0], now[1]); else tri(b, last[0], now[1], last[1]);
          }
          last = now;
        }
        v += l;
      }
    },

    /** Round bar along local points. */
    tube(f, s, pts, radius, { sides = 6, caps = false } = {}) {
      const b = bucketOf(s.bucket);
      const n = pts.length;
      let side = null;
      let u = 0;
      let last = null;
      for (let i = 0; i < n; i += 1) {
        const p = pts[i];
        const prev = i > 0 ? pts[i - 1] : null;
        const next = i + 1 < n ? pts[i + 1] : null;
        const t = unit(sub(next || p, prev || p));
        const hint = side || (Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
        const w = unit(cross(cross(t, hint), t));
        side = w;
        const h = cross(t, w);
        if (i > 0) u += Math.hypot(...sub(p, prev));
        const r = Array.isArray(radius) ? radius[i] : radius;
        const ring = [];
        for (let k = 0; k <= sides; k += 1) {
          const q = (k / sides) * Math.PI * 2;
          const d = [0, 1, 2].map(x => w[x] * Math.cos(q) + h[x] * Math.sin(q));
          ring.push(vert(b, f, s, [0, 1, 2].map(x => p[x] + d[x] * r), d, u, (q * r)));
        }
        if (last) {
          for (let k = 0; k < sides; k += 1) quad(b, last[k], last[k + 1], ring[k + 1], ring[k]);
        }
        if (caps && (i === 0 || i === n - 1)) {
          const nn = i === 0 ? t.map(x => -x) : t;
          const mid = vert(b, f, s, p, nn, 0, 0);
          const rim = ring.map((_, k) => {
            const q = (k / sides) * Math.PI * 2;
            return vert(b, f, s, [0, 1, 2].map(x => p[x] + (w[x] * Math.cos(q) + h[x] * Math.sin(q)) * r), nn, 0, 0);
          });
          for (let k = 0; k < sides; k += 1) if (i === 0) tri(b, mid, rim[k + 1], rim[k]); else tri(b, mid, rim[k], rim[k + 1]);
        }
        last = ring;
      }
    },

    /** Geometry of a bucket plus `ends[bin]`: how many indices to draw to show the storey bins 0..bin (last: extra). */
    finish(name, { bare = false } = {}) {
      const b = buckets.get(name);
      if (!b || !b.index.length) return null;
      const bins = Array.from({ length: cuts.length + 2 }, () => []);
      const y = (i) => b.data[i * STRIDE + 1];
      const made = new Map();
      const between = (i, j, k) => {  // vertex on edge ij at height cuts[k], shared by both triangles of the edge
        if (y(i) > y(j)) [i, j] = [j, i];
        const key = `${i}|${j}|${k}`;
        if (!made.has(key)) {
          if ((b.count + 1) * STRIDE > b.data.length) { const d = new Float32Array(b.data.length * 2); d.set(b.data); b.data = d; }
          const t = (cuts[k] - y(i)) / (y(j) - y(i));
          for (let q = 0; q < STRIDE; q += 1) {
            b.data[b.count * STRIDE + q] = b.data[i * STRIDE + q] + (b.data[j * STRIDE + q] - b.data[i * STRIDE + q]) * t;
          }
          made.set(key, b.count);
          b.count += 1;
        }
        return made.get(key);
      };
      /** First bin at or after `from` that some part of the vertices belongs to, and whether all of them do. */
      const binOf = (list, from) => {
        const heights = list.map(y);
        const [low, top] = [Math.min(...heights), Math.max(...heights)];
        let bin = from;
        while (bin < cuts.length && low > cuts[bin] - 1e-4) bin += 1;
        return [bin, bin >= cuts.length || top < cuts[bin] + 1e-4];
      };
      const place = (i, j, k, from) => {
        const [bin, whole] = binOf([i, j, k], from);
        if (whole) { bins[bin].push(i, j, k); return; }
        const up = [i, j, k].map(v => y(v) > cuts[bin]);
        const n = up.filter(Boolean).length;
        let [p, q, r] = [i, j, k];
        while (up[0] !== (n === 1) || up[1] === up[0]) { up.push(up.shift()); [p, q, r] = [q, r, p]; }  // p is alone on its side
        const [pq, pr] = [between(p, q, bin), between(p, r, bin)];
        place(p, pq, pr, bin);
        place(pq, q, r, bin);
        place(pq, r, pr, bin);
      };
      const placeQuad = (q, from) => {  // stays one piece on either side of a cut: fewer triangles than two cut triangles
        const [bin, whole] = binOf(q, from);
        if (whole) { bins[bin].push(q[0], q[1], q[2], q[0], q[2], q[3]); return; }
        const up = q.map(v => y(v) > cuts[bin]);
        const at = up.findIndex((_, i) => up[i] && up[(i + 1) % 4] && !up[(i + 2) % 4] && !up[(i + 3) % 4]);
        if (at < 0) { place(q[0], q[1], q[2], bin); place(q[0], q[2], q[3], bin); return; }
        const [p0, p1, p2, p3] = [0, 1, 2, 3].map(i => q[(at + i) % 4]);  // p0 and p1 lie above the cut
        const [r, l] = [between(p1, p2, bin), between(p0, p3, bin)];
        placeQuad([p0, p1, r, l], bin);
        placeQuad([l, r, p2, p3], bin);
      };
      for (let t = 0; t < b.bin.length; t += 1) {
        const [i, j, k, , , l] = b.index.slice(t * 3, t * 3 + 6);
        if (b.bin[t] >= 0) bins[b.bin[t]].push(i, j, k);
        else if (![i, j, k].every(v => Number.isFinite(y(v)))) continue;
        else if (b.quads.has(t)) { placeQuad([i, j, k, l], 0); t += 1; } else place(i, j, k, 0);
      }
      const total = bins.reduce((sum, l) => sum + l.length, 0);
      const index = b.count > 65535 ? new Uint32Array(total) : new Uint16Array(total);
      const ends = [];
      let at = 0;
      for (const l of bins) { index.set(l, at); at += l.length; ends.push(at); }

      const g = new THREE.BufferGeometry();
      const take = (Type, from, size, scale, pad = 0) => {
        const out = new Type(b.count * (size + pad));
        for (let i = 0; i < b.count; i += 1) {
          for (let k = 0; k < size; k += 1) out[i * (size + pad) + k] = scale ? Math.round(Math.max(-1, Math.min(1, b.data[i * STRIDE + from + k])) * scale) : b.data[i * STRIDE + from + k];
        }
        return new THREE.BufferAttribute(out, size + pad, Boolean(scale));
      };
      g.setIndex(new THREE.BufferAttribute(index, 1));
      g.setAttribute("position", take(Float32Array, 0, 3, 0));
      if (!bare) {
        g.setAttribute("normal", take(Int16Array, 3, 3, 32767, 1));
        g.setAttribute("uv", take(Float32Array, 6, 2, 0));
        g.setAttribute("uv1", take(Uint16Array, 8, 2, 65535));
        g.setAttribute("color", take(Uint16Array, 10, 3, 65535));
        g.setAttribute("surf", take(Uint8Array, 13, 3, 255, 1));
      }
      buckets.delete(name);
      return { geometry: g, ends };
    },
  };
  return m;
}
