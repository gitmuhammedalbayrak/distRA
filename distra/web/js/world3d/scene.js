// Split out of world3d.js (#44). Native ES module: no build step.

/** Procedural canvas textures used by the 3D world. */
export function createWorldTextures() {
  function makeTex(size, drawFn, repX, repY) {
    const c = document.createElement("canvas");
    c.width = size; c.height = size;
    drawFn(c.getContext("2d"), size);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    if (repX && repY) tex.repeat.set(repX, repY);
    return tex;
  }
  const grassTex = makeTex(128, (ctx, s) => {
    ctx.fillStyle = "#2d6a31";
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 420; i++) {
      ctx.fillStyle = i % 3 === 0 ? "#3c8c3f" : (i % 3 === 1 ? "#245526" : "#4ea64b");
      ctx.fillRect((i * 37) % s, (i * 53) % s, 3, 6);
    }
    for (let i = 0; i < 14; i++) {
      ctx.fillStyle = i % 2 === 0 ? "#fde047" : "#f8fafc";
      ctx.fillRect((i * 71) % s, (i * 29) % s, 3, 3);
    }
  }, 48, 48);
  const roadTex = makeTex(128, (ctx, s) => {
    ctx.fillStyle = "#334155";
    ctx.fillRect(0, 0, s, s);
    ctx.fillStyle = "#475569";
    for (let y = 0; y < s; y += 16) {
      for (let x = (y % 32 === 0 ? 0 : 8); x < s; x += 24) {
        ctx.fillRect(x + 1, y + 1, 20, 12);
      }
    }
  }, 12, 12);
  const brickTex = makeTex(128, (ctx, s) => {
    ctx.fillStyle = "#cbd5e1";
    ctx.fillRect(0, 0, s, s);
    ctx.fillStyle = "#94a3b8";
    for (let y = 0; y < s; y += 16) {
      ctx.fillRect(0, y, s, 2);
      const off = (y / 16) % 2 === 0 ? 0 : 16;
      for (let x = off; x < s; x += 32) ctx.fillRect(x, y, 2, 16);
    }
  }, 3, 2);
  const sarayTex = makeTex(128, (ctx, s) => {
    ctx.fillStyle = "#e7d3b0";
    ctx.fillRect(0, 0, s, s);
    ctx.fillStyle = "#cbb084";
    for (let y = 0; y < s; y += 24) ctx.fillRect(0, y, s, 2);
    for (let x = 0; x < s; x += 32) ctx.fillRect(x, 0, 2, s);
  }, 4, 2);
  const woodTex = makeTex(128, (ctx, s) => {
    ctx.fillStyle = "#7c5338";
    ctx.fillRect(0, 0, s, s);
    ctx.fillStyle = "#5c3a21";
    for (let y = 0; y < s; y += 16) ctx.fillRect(0, y, s, 2);
    for (let i = 0; i < 40; i++) ctx.fillRect((i * 43) % s, (i * 19) % s, 14, 1);
  }, 4, 4);
  const waterTex = makeTex(128, (ctx, s) => {
    ctx.fillStyle = "#0284c7";
    ctx.fillRect(0, 0, s, s);
    ctx.fillStyle = "#38bdf8";
    for (let i = 0; i < 45; i++) ctx.fillRect((i * 29) % s, (i * 17) % s, 18, 3);
    ctx.fillStyle = "#bae6fd";
    for (let i = 0; i < 18; i++) ctx.fillRect((i * 53) % s, (i * 41) % s, 10, 2);
  }, 24, 3);
  return { makeTex, grassTex, roadTex, brickTex, sarayTex, woodTex, waterTex };
}

/** Trees and nature props that keep clear of building footprints. */
export function createNature({ scene, bFootprints }) {
  function isClearNature(nx, nz) {
    if (Math.abs(nx) < 4.5) return false; // main road/bridge
    if (Math.abs(nz + 15) < 5.0) return false; // river
    for (const fp of bFootprints) {
      if (nx >= fp.minX && nx <= fp.maxX && nz >= fp.minZ && nz <= fp.maxZ) return false;
    }
    return true;
  }
  function addVariedTree(tx, tz, kind, sc) {
    if (!isClearNature(tx, tz)) return;
    const tg = new THREE.Group();
    const barkColor = kind === 2 ? 0xe2e8f0 : 0x5c3a21;
    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16 * sc, 0.28 * sc, 2.4 * sc, 7),
      new THREE.MeshStandardMaterial({ color: barkColor, roughness: 0.9 })
    );
    trunk.position.y = 1.2 * sc;
    tg.add(trunk);
    if (kind === 0) {
      // Pine
      const c1 = new THREE.Mesh(new THREE.ConeGeometry(1.4 * sc, 2.7 * sc, 8), new THREE.MeshStandardMaterial({ color: 0x1b4d24 }));
      c1.position.y = 3.0 * sc;
      const c2 = new THREE.Mesh(new THREE.ConeGeometry(1.0 * sc, 2.1 * sc, 8), new THREE.MeshStandardMaterial({ color: 0x256b31 }));
      c2.position.y = 4.2 * sc;
      tg.add(c1, c2);
    } else {
      // Oak / Birch rounded multi-canopy
      const leafCol = kind === 2 ? 0x65a30d : 0x2e7d32;
      const mat = new THREE.MeshStandardMaterial({ color: leafCol, roughness: 0.85 });
      [[0, 3.1, 0, 1.35], [-0.7, 2.7, 0.5, 0.9], [0.7, 2.8, -0.4, 0.95]].forEach(([cx, cy, cz, cr]) => {
        const sp = new THREE.Mesh(new THREE.SphereGeometry(cr * sc, 8, 8), mat);
        sp.position.set(cx * sc, cy * sc, cz * sc);
        tg.add(sp);
      });
    }
    tg.position.set(tx, 0, tz);
    scene.add(tg);
  }
  return { isClearNature, addVariedTree };
}
