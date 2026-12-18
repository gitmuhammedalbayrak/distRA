export function createCollisionWorld() {
  const colliders = [];
  function addCollider(minX, maxX, minZ, maxZ, yMin, yMax) {
    colliders.push({ minX, maxX, minZ, maxZ, yMin: yMin ?? 0, yMax: yMax ?? 4 });
  }

  function resolveXZ(nx, nz, py) {
    const rad = 0.35;
    let rx = nx, rz = nz;
    for (const c of colliders) {
      if (py + 1.6 < c.yMin || py > c.yMax) continue;
      if (rx + rad > c.minX && rx - rad < c.maxX && rz + rad > c.minZ && rz - rad < c.maxZ) {
        const dx1 = Math.abs((c.minX - rad) - rx);
        const dx2 = Math.abs((c.maxX + rad) - rx);
        const dz1 = Math.abs((c.minZ - rad) - rz);
        const dz2 = Math.abs((c.maxZ + rad) - rz);
        const m = Math.min(dx1, dx2, dz1, dz2);
        if (m === dx1) rx = c.minX - rad;
        else if (m === dx2) rx = c.maxX + rad;
        else if (m === dz1) rz = c.minZ - rad;
        else rz = c.maxZ + rad;
      }
    }
    return [rx, rz];
  }

  return { addCollider, resolveXZ };
}
