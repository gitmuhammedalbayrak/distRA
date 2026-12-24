// Collects simple solids into one mesh per material. Texture coordinates are metres, taken from the position along
// the main axis of each face, so stone and wood show at their real size on any shape.

export function createSolid() {
  const parts = new Map();
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3();
  const white = [1, 1, 1];

  /**
   * geometry: any three.js geometry; it is used up. matrix: where it goes. tint: colour factor [r, g, b].
   * shade(point, normal): brightness factor for dirt and hollows. shift: moves the texture, so that equal stones differ.
   */
  function add(key, geometry, { matrix = null, tint = white, shade = null, shift = 0 } = {}) {
    if (!parts.has(key)) parts.set(key, { pos: [], nor: [], uv: [], col: [] });
    const out = parts.get(key);
    const geo = geometry.index ? geometry.toNonIndexed() : geometry;
    const { position, normal } = geo.attributes;
    if (matrix) normalMatrix.getNormalMatrix(matrix);
    const mirrored = matrix && matrix.determinant() < 0;
    for (let f = 0; f < position.count; f += 3) {
      const at = [];
      const up = [];
      for (const k of mirrored ? [0, 2, 1] : [0, 1, 2]) {
        v.fromBufferAttribute(position, f + k);
        n.fromBufferAttribute(normal, f + k);
        if (matrix) { v.applyMatrix4(matrix); n.applyMatrix3(normalMatrix).normalize(); }
        at.push(v.clone());
        up.push(n.clone());
      }
      const face = at[1].clone().sub(at[0]).cross(at[2].clone().sub(at[0]));
      const [ax, ay, az] = [Math.abs(face.x), Math.abs(face.y), Math.abs(face.z)];
      for (let k = 0; k < 3; k += 1) {
        const p = at[k];
        const q = up[k];
        out.pos.push(p.x, p.y, p.z);
        out.nor.push(q.x, q.y, q.z);
        if (ay >= ax && ay >= az) out.uv.push(p.x + shift, -p.z + shift);
        else if (ax >= az) out.uv.push(-p.z * Math.sign(face.x) + shift, p.y + shift);
        else out.uv.push(p.x * Math.sign(face.z) + shift, p.y + shift);
        const b = shade ? shade(p, q) : 1;
        out.col.push(tint[0] * b, tint[1] * b, tint[2] * b);
      }
    }
    geometry.dispose();
  }

  return {
    add,
    /** Box between two corners. */
    box(key, [x0, y0, z0], [x1, y1, z1], opts = {}) {
      const at = new THREE.Matrix4().makeTranslation((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      add(key, new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0), { ...opts, matrix: opts.matrix ? opts.matrix.clone().multiply(at) : at });
    },
    /** Meshes for the collected parts; materials[key] should use vertex colours. */
    build(group, materials, { castShadow = true } = {}) {
      return [...parts].map(([key, p]) => {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.Float32BufferAttribute(p.pos, 3));
        geo.setAttribute("normal", new THREE.Float32BufferAttribute(p.nor, 3));
        geo.setAttribute("uv", new THREE.Float32BufferAttribute(p.uv, 2));
        geo.setAttribute("color", new THREE.Float32BufferAttribute(p.col, 3));
        const mesh = new THREE.Mesh(geo, materials[key]);
        mesh.name = key;
        mesh.castShadow = castShadow;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        group.add(mesh);
        return mesh;
      });
    },
  };
}
