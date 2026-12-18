export function createFishing({ scene, camera, playerRig, dom }) {
  // Swimming 3D Fish in the River & Bridge Fishing Mini-Game
  const fishList = [];
  const fishColors = [0xf97316, 0x38bdf8, 0xfacc15, 0xfb7185, 0xa3e635];
  for (let fi = 0; fi < 10; fi++) {
    const fg = new THREE.Group();
    const fCol = fishColors[fi % fishColors.length];
    const fBody = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.18, 0.14), new THREE.MeshStandardMaterial({ color: fCol }));
    const fTail = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.22, 4), new THREE.MeshStandardMaterial({ color: fCol }));
    fTail.rotation.z = Math.PI / 2;
    fTail.position.x = -0.28;
    fg.add(fBody, fTail);
    const fx = -14 + fi * 3.1;
    const fz = -17.0 + (fi % 4) * 1.3;
    fg.position.set(fx, 0.09, fz);
    fg.userData = { dir: fi % 2 === 0 ? 1 : -1, speed: 1.1 + (fi % 3) * 0.5, tail: fTail, phase: fi };
    scene.add(fg);
    fishList.push(fg);
  }

  // Visible 3D Fishing Rod pointing forward-upward + Reel + Live Fishing Line
  const rodGroup = new THREE.Group();
  const handleMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 0.34, 10), new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.8 }));
  handleMesh.position.y = 0.17;
  const reelMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.05, 10), new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.7, roughness: 0.3 }));
  reelMesh.rotation.z = Math.PI / 2;
  reelMesh.position.set(0, 0.30, -0.04);
  const poleMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.018, 1.35, 10), new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.5 }));
  poleMesh.position.y = 0.98;
  const tipRing = new THREE.Mesh(new THREE.TorusGeometry(0.014, 0.004, 6, 12), new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x38bdf8, emissiveIntensity: 0.6 }));
  tipRing.position.y = 1.66;
  const rodTip = new THREE.Object3D();
  rodTip.position.set(0, 1.66, 0);
  rodGroup.add(handleMesh, reelMesh, poleMesh, tipRing, rodTip);
  rodGroup.position.set(0.38, -0.34, -0.45);
  rodGroup.rotation.set(-Math.PI / 3.2, 0.12, 0);
  rodGroup.visible = false;
  camera.add(rodGroup);

  const bobber = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 8), new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xef4444, emissiveIntensity: 0.45 }));
  bobber.visible = false;
  scene.add(bobber);

  const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
  const fishLine = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0xe2e8f0 }));
  fishLine.visible = false;
  scene.add(fishLine);

  let fishState = "idle"; // "idle" | "cast" | "reel"
  let fishTimer = 0;
  const caughtBag = [];
  const fishHud = document.getElementById("twin3d-fish-hud");
  const fishGameBox = document.getElementById("twin3d-fish-game");
  const fgBarEl = document.getElementById("fg-bar");
  const fgFishEl = document.getElementById("fg-fish");
  const fgProgEl = document.getElementById("fg-prog");
  let fgBarY = 40, fgBarVel = 0, fgFishY = 100, fgFishTarget = 120, fgFishTimer = 0, fgProg = 35;
  let currentFishSpec = null;

  const FISH_SPECIES = [
    ["Alabalık", 1.2, 1.0], ["Dere Sazanı", 2.4, 1.15], ["Gümüş Levrek", 1.8, 1.25], ["Yayın Balığı", 3.6, 1.35], ["Altın Balık (Nadir!)", 0.9, 1.6]
  ];
  function updateFishHud() {
    if (!caughtBag.length) { fishHud.textContent = "🎒 Çanta [C] (0)"; return; }
    const last = caughtBag[caughtBag.length - 1];
    fishHud.textContent = `🐟 ${last.name} (${last.kg} kg) | Çanta [C] (${caughtBag.length})`;
  }
  function renderBagModal() {
    const list = document.getElementById("bag-list");
    list.innerHTML = "";
    if (!caughtBag.length) {
      list.innerHTML = `<div class="hint">Çantan boş! Köprüye çıkıp [H] ile balık tutabilirsin.</div>`;
      return;
    }
    const totalKg = caughtBag.reduce((s, f) => s + parseFloat(f.kg), 0).toFixed(1);
    const hdr = document.createElement("div");
    hdr.className = "hint";
    hdr.textContent = `Toplam ${caughtBag.length} balık • ${totalKg} kg`;
    list.appendChild(hdr);
    caughtBag.slice().reverse().forEach(f => {
      const d = document.createElement("div");
      d.className = "list-item";
      d.innerHTML = `<strong style="color:#38bdf8">🐟 ${f.name}</strong> &bull; <span>${f.kg} kg</span> <span class="hint" style="float:right;">${f.time}</span>`;
      list.appendChild(d);
    });
  }
  function stopFishing() {
    fishState = "idle";
    rodGroup.visible = false;
    bobber.visible = false;
    fishLine.visible = false;
    fishGameBox.style.display = "none";
  }
  function toggleFishing() {
    const nearRiver = Math.abs(playerRig.position.z + 15) < 6.5;
    if (fishState === "idle") {
      if (!nearRiver) {
        fishHud.textContent = "🎣 Köprüye / Dereye yaklaş (Z ≈ -15)!";
        return;
      }
      fishState = "cast";
      fishTimer = 1.6 + Math.random() * 2.0;
      rodGroup.visible = true;
      bobber.visible = true;
      fishLine.visible = true;
      bobber.position.set(playerRig.position.x + (playerRig.position.x >= 0 ? 3.8 : -3.8), 0.08, -15 + (Math.random() - 0.5) * 2.2);
      fishHud.textContent = "🎣 Olta atıldı... Bekleniyor";
    } else if (fishState === "cast") {
      stopFishing();
      updateFishHud();
    }
  }
  document.getElementById("btn-fish-3d").onclick = () => { document.getElementById("twin3d-info-modal").style.display = "none"; toggleFishing(); };
  fishHud.onclick = () => {
    if (document.pointerLockElement === dom) document.exitPointerLock();
    renderBagModal();
    const bm = document.getElementById("twin3d-bag-modal");
    bm.style.display = bm.style.display === "block" ? "none" : "block";
  };
  document.getElementById("btn-bag-3d").onclick = () => { document.getElementById("twin3d-info-modal").style.display = "none"; fishHud.click(); };
  document.getElementById("close-bag-3d").onclick = () => { document.getElementById("twin3d-bag-modal").style.display = "none"; };

  function update(now, dt, reeling) {
    fishList.forEach(fg => {
      fg.position.x += fg.userData.dir * fg.userData.speed * dt;
      if (fg.position.x > 22) { fg.userData.dir = -1; fg.rotation.y = Math.PI; }
      if (fg.position.x < -22) { fg.userData.dir = 1; fg.rotation.y = 0; }
      fg.userData.tail.rotation.y = Math.sin(now * 0.015 + fg.userData.phase) * 0.4;
    });
    if (fishLine.visible) {
      const tipWorld = new THREE.Vector3();
      rodTip.getWorldPosition(tipWorld);
      const posAttr = fishLine.geometry.attributes.position;
      posAttr.setXYZ(0, tipWorld.x, tipWorld.y, tipWorld.z);
      posAttr.setXYZ(1, bobber.position.x, bobber.position.y, bobber.position.z);
      posAttr.needsUpdate = true;
    }
    if (fishState === "cast") {
      fishTimer -= dt;
      bobber.position.y = 0.08 + Math.sin(now * 0.004) * 0.03;
      if (fishTimer <= 0) {
        fishState = "reel";
        currentFishSpec = FISH_SPECIES[Math.floor(Math.random() * FISH_SPECIES.length)];
        fgBarY = 30; fgBarVel = 0; fgFishY = 90; fgFishTarget = 120; fgFishTimer = 0.6; fgProg = 35;
        fishGameBox.style.display = "block";
        fishHud.textContent = "🔥 BALIK VURDU! [R veya Basılı Tut] ile yeşil barda tut!";
      }
    } else if (fishState === "reel") {
      bobber.position.y = 0.03 + Math.sin(now * 0.035) * 0.12;
      // Green catch bar physics (hold R or Mouse button to rise; Space stays dedicated to jump)
      if (reeling) fgBarVel += 640 * dt;
      else fgBarVel -= 480 * dt;
      fgBarVel = Math.max(-280, Math.min(280, fgBarVel));
      fgBarY += fgBarVel * dt;
      if (fgBarY < 0) { fgBarY = 0; fgBarVel = 0; }
      if (fgBarY > 164) { fgBarY = 164; fgBarVel = 0; }
      // Fish movement (difficulty scaled by species)
      const diff = currentFishSpec ? currentFishSpec[2] : 1.0;
      fgFishTimer -= dt;
      if (fgFishTimer <= 0) {
        fgFishTarget = 10 + Math.random() * 190;
        fgFishTimer = (0.5 + Math.random() * 0.9) / diff;
      }
      fgFishY += (fgFishTarget - fgFishY) * Math.min(1, dt * 2.4 * diff);
      const overlap = (fgFishY >= fgBarY - 6 && fgFishY <= fgBarY + 54);
      fgProg += (overlap ? 26 : -22) * dt;
      fgBarEl.style.bottom = fgBarY + "px";
      fgFishEl.style.bottom = fgFishY + "px";
      fgProgEl.style.height = Math.max(0, Math.min(100, fgProg)) + "%";
      if (fgProg >= 100) {
        const kg = (currentFishSpec[1] + Math.random() * 1.1).toFixed(1);
        const nowStr = new Date().toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
        caughtBag.push({ name: currentFishSpec[0], kg, time: nowStr });
        stopFishing();
        fishHud.textContent = `🎉 Yakaladın: ${currentFishSpec[0]} (${kg} kg)! Çanta [C] (${caughtBag.length})`;
      } else if (fgProg <= 0) {
        stopFishing();
        fishHud.textContent = `💨 Balık kaçtı! Çanta [C] (${caughtBag.length})`;
      }
    }
  }

  return { update, toggleFishing, fishHud, isIdle: () => fishState === "idle" };
}
