// Split out of world3d.js (#44). Native ES module: no build step.

/** Desks, cabinets and decor placed into the scene. */
export function createFurniturePlacer({ scene }) {
  function addOfficeDesk(dx, dy, dz, roomLabel, masaId) {
    const deskGroup = new THREE.Group();
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x6b4423, roughness: 0.7 });
    const top = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.1, 1.0), woodMat);
    top.position.y = 0.75;
    deskGroup.add(top);
    [[-0.8, -0.4], [0.8, -0.4], [-0.8, 0.4], [0.8, 0.4]].forEach(([lx, lz]) => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.75, 0.08), woodMat);
      leg.position.set(lx, 0.375, lz);
      deskGroup.add(leg);
    });
    const stand = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.25, 0.12), new THREE.MeshStandardMaterial({ color: 0x1e293b }));
    stand.position.set(0, 0.9, -0.2);
    const screen = new THREE.Mesh(
      new THREE.BoxGeometry(0.86, 0.52, 0.08),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, emissive: 0x14b8a6, emissiveIntensity: 0.6 })
    );
    screen.position.set(0, 1.15, -0.2);
    screen.userData = {
      kind: "masa",
      targetId: masaId,
      label: roomLabel + " (Otur & Yaz)",
      sitPos: { x: dx, y: dy, z: dz + 0.95 }
    };
    deskGroup.add(stand, screen);
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.08, 0.55), new THREE.MeshStandardMaterial({ color: 0x1e293b }));
    seat.position.set(0, 0.45, 0.72);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.08), new THREE.MeshStandardMaterial({ color: 0x1e293b }));
    back.position.set(0, 0.75, 0.96);
    deskGroup.add(seat, back);
    deskGroup.position.set(dx, dy, dz);
    scene.add(deskGroup);
    return screen;
  }

  function addCabinet(cx, cy, cz, roomLabel, dolapId) {
    const cab = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(1.3, 2.0, 0.65),
      new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.35, roughness: 0.55 })
    );
    body.position.y = 1.0;
    body.userData = { kind: "dolap", targetId: dolapId, label: roomLabel + " (Dolabı Aç)" };
    cab.add(body);
    [0.45, 1.0, 1.55].forEach(hy => {
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.06, 0.06), new THREE.MeshStandardMaterial({ color: 0x94a3b8 }));
      handle.position.set(0, hy, 0.34);
      cab.add(handle);
    });
    cab.position.set(cx, cy, cz);
    scene.add(cab);
    return body;
  }

  function addDecorMesh(rx, ry, rz, dec) {
    const modelId = dec.model_id || dec.type || "bitki";
    let g;
    if (window.buildFurnitureMesh) {
      g = window.buildFurnitureMesh(modelId, dec.material, dec, {});
    } else {
      g = new THREE.Group();
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.8, 0.6), new THREE.MeshStandardMaterial({ color: 0x475569 }));
      box.position.y = 0.4;
      g.add(box);
    }
    g.position.set(rx + (dec.x || 0), ry + (dec.y || 0), rz + (dec.z || 0));
    if (dec.rot_y) g.rotation.y = (dec.rot_y * Math.PI) / 180;
    scene.add(g);
    return g;
  }
  return { addOfficeDesk, addCabinet, addDecorMesh };
}
