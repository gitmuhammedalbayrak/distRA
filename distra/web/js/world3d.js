let twinCleanup = null;
async function render3DTwin() {
  const container = document.getElementById("twin3d-canvas");
  const statusEl = document.getElementById("twin3d-status");
  const hudEl = document.getElementById("twin3d-hud");
  const crosshairEl = document.getElementById("twin3d-crosshair");
  const btnTps = document.getElementById("cam-tps-btn");
  const btnFps = document.getElementById("cam-fps-btn");
  const btnVr = document.getElementById("btn-vr-mode");

  statusEl.textContent = "3D dünya yükleniyor...";
  if (!window.THREE) {
    try {
      await new Promise((res, rej) => {
        const s = document.createElement("script");
        s.src = "/three.min.js";
        s.onload = res;
        s.onerror = () => {
          const s2 = document.createElement("script");
          s2.src = "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js";
          s2.onload = res; s2.onerror = rej;
          document.head.appendChild(s2);
        };
        document.head.appendChild(s);
      });
    } catch (e) {
      statusEl.textContent = "Three.js CDN erişilemedi (çevrimdışı mod).";
      return;
    }
  }
  if (twinCleanup) { twinCleanup(); twinCleanup = null; }
  container.innerHTML = "";
  const data = await api("/api/gui/state");
  const map = data.world_map || [];
  statusEl.textContent = `${data.sovereignty ? data.sovereignty.ulke + " • " + data.sovereignty.arazi : "Arazi"} (${map.length} yapı)`;

  const w = container.clientWidth || window.innerWidth;
  const h = container.clientHeight || (window.innerHeight - 48);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x7ec8f2);
  scene.fog = new THREE.FogExp2(0xb6e1fa, 0.0085);

  const camera = new THREE.PerspectiveCamera(65, w / h, 0.08, 280);
  const playerRig = new THREE.Group();
  playerRig.position.set(0, 0, 18);
  playerRig.add(camera);
  scene.add(playerRig);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  if (window.DISTRA_ENABLE_XR) window.DISTRA_ENABLE_XR(renderer); else renderer.xr.enabled = true;
  container.appendChild(renderer.domElement);

  // Procedural Canvas Textures (Duke Nukem 3D / GTA 3 crisp pixel-art/architectural feel)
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

  // Sky Dome, Sun, Drifting Clouds & Natural Daylight
  const hemi = new THREE.HemisphereLight(0xe0f2fe, 0x3b6e28, 0.95);
  scene.add(hemi);
  const sunLight = new THREE.DirectionalLight(0xfff5e0, 1.2);
  sunLight.position.set(40, 62, 30);
  scene.add(sunLight);
  const sunMesh = new THREE.Mesh(
    new THREE.SphereGeometry(5.2, 16, 16),
    new THREE.MeshBasicMaterial({ color: 0xfef08a })
  );
  sunMesh.position.set(60, 82, -75);
  scene.add(sunMesh);

  const clouds = [];
  const cloudMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.88 });
  for (let ci = 0; ci < 14; ci++) {
    const cg = new THREE.Group();
    [[0, 0, 0, 2.4], [2.1, -0.3, 0.4, 1.8], [-2.0, -0.4, -0.3, 1.7], [0.8, 0.5, -0.5, 1.6]].forEach(([cx, cy, cz, cr]) => {
      const puff = new THREE.Mesh(new THREE.SphereGeometry(cr, 8, 8), cloudMat);
      puff.position.set(cx, cy, cz);
      cg.add(puff);
    });
    cg.position.set((ci - 7) * 18, 34 + (ci % 4) * 4, -55 + (ci % 5) * 24);
    cg.userData = { speed: 0.55 + (ci % 3) * 0.25 };
    scene.add(cg);
    clouds.push(cg);
  }

  // Grass Ground + River (Dere) + Stone Bridge + Stone Plaza
  const grass = new THREE.Mesh(
    new THREE.PlaneGeometry(240, 240),
    new THREE.MeshStandardMaterial({ map: grassTex, roughness: 0.95 })
  );
  grass.rotation.x = -Math.PI / 2;
  grass.position.y = 0;
  scene.add(grass);

  // Shimmering River (Dere) flowing at Z = -15
  const river = new THREE.Mesh(
    new THREE.PlaneGeometry(240, 6.5),
    new THREE.MeshStandardMaterial({ map: waterTex, roughness: 0.2, metalness: 0.15 })
  );
  river.rotation.x = -Math.PI / 2;
  river.position.set(0, 0.02, -15);
  scene.add(river);
  // Wooden/Stone Bridge over the River at X = 0
  const bridgeDeck = new THREE.Mesh(
    new THREE.BoxGeometry(6.2, 0.28, 8.2),
    new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.8 })
  );
  bridgeDeck.position.set(0, 0.18, -15);
  scene.add(bridgeDeck);
  [-2.9, 2.9].forEach(rx => {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.9, 8.2), new THREE.MeshStandardMaterial({ color: 0x5c3a21 }));
    rail.position.set(rx, 0.65, -15);
    scene.add(rail);
  });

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

  const plaza = new THREE.Mesh(
    new THREE.BoxGeometry(Math.max(26, map.length * 14), 0.06, 20),
    new THREE.MeshStandardMaterial({ map: roadTex, roughness: 0.85 })
  );
  plaza.position.set(0, 0.03, 4);
  scene.add(plaza);

  // Track building footprints & colliders so trees NEVER spawn inside buildings or roads
  const bFootprints = [];
  const colliders = [];
  function addCollider(minX, maxX, minZ, maxZ, yMin, yMax) {
    colliders.push({ minX, maxX, minZ, maxZ, yMin: yMin ?? 0, yMax: yMax ?? 4 });
  }

  function makeLabelSprite(text, color) {
    const c = document.createElement("canvas");
    c.width = 320; c.height = 72;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "rgba(10,14,22,0.85)";
    ctx.fillRect(4, 8, 312, 56);
    ctx.strokeStyle = color || "#5eead4";
    ctx.lineWidth = 3;
    ctx.strokeRect(4, 8, 312, 56);
    ctx.fillStyle = "#f1f5f9";
    ctx.font = "bold 22px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text.slice(0, 22), 160, 36);
    const tex = new THREE.CanvasTexture(c);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
    sp.scale.set(3.4, 0.78, 1);
    return sp;
  }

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

  // Articulated Humanoid Builder (real head, torso, arms, legs, shoes)
  function makeHumanoid(opts) {
    const g = new THREE.Group();
    const skin = new THREE.MeshStandardMaterial({ color: opts.skin || 0xf1c27d, roughness: 0.7 });
    const shirt = new THREE.MeshStandardMaterial({ color: opts.shirt || 0x2563eb, roughness: 0.7 });
    const pants = new THREE.MeshStandardMaterial({ color: opts.pants || 0x1e293b, roughness: 0.8 });
    const shoe = new THREE.MeshStandardMaterial({ color: 0x0f172a });
    const hair = new THREE.MeshStandardMaterial({ color: opts.hair || 0x291d14 });

    const legL = new THREE.Group();
    const lMesh = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.72, 0.18), pants);
    lMesh.position.y = -0.36;
    const sL = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, 0.26), shoe);
    sL.position.set(0, -0.72, -0.04);
    legL.add(lMesh, sL);
    legL.position.set(-0.12, 0.78, 0);

    const legR = new THREE.Group();
    const rMesh = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.72, 0.18), pants);
    rMesh.position.y = -0.36;
    const sR = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, 0.26), shoe);
    sR.position.set(0, -0.72, -0.04);
    legR.add(rMesh, sR);
    legR.position.set(0.12, 0.78, 0);

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.58, 0.24), shirt);
    torso.position.y = 1.08;

    const armL = new THREE.Group();
    const aL = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.54, 0.14), shirt);
    aL.position.y = -0.24;
    const hL = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.12, 0.12), skin);
    hL.position.y = -0.52;
    armL.add(aL, hL);
    armL.position.set(-0.31, 1.32, 0);

    const armR = new THREE.Group();
    const aR = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.54, 0.14), shirt);
    aR.position.y = -0.24;
    const hR = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.12, 0.12), skin);
    hR.position.y = -0.52;
    armR.add(aR, hR);
    armR.position.set(0.31, 1.32, 0);

    const head = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, 0.28), skin);
    head.position.y = 1.56;
    const hairTop = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.1, 0.30), hair);
    hairTop.position.y = 1.71;
    const eyeMat = new THREE.MeshBasicMaterial({ color: opts.isAgent ? 0x5eead4 : 0x0f172a });
    const eyeL = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.04, 0.02), eyeMat);
    eyeL.position.set(-0.07, 1.58, -0.145);
    const eyeR = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.04, 0.02), eyeMat);
    eyeR.position.set(0.07, 1.58, -0.145);

    g.add(legL, legR, torso, armL, armR, head, hairTop, eyeL, eyeR);
    g.userData.limbs = { legL, legR, armL, armR, torso };
    return g;
  }

  const agentAvatars = [];
  function addAgentPerson(ax, ay, az, agentName, targetId, roomBounds) {
    const ag = makeHumanoid({ shirt: 0x059669, pants: 0x1e293b, hair: 0x0f172a, isAgent: true });
    ag.userData.limbs.torso.userData = { kind: "agent", targetId, label: `AI Personel: ${agentName}` };
    const lbl = makeLabelSprite(`${agentName} (Aktif)`, "#10b981");
    lbl.scale.set(2.1, 0.48, 1);
    lbl.position.y = 2.15;
    ag.add(lbl);
    ag.position.set(ax, ay, az);
    ag.userData.patrol = {
      baseX: ax, baseY: ay, baseZ: az,
      minX: roomBounds.minX + 0.6, maxX: roomBounds.maxX - 0.6,
      minZ: roomBounds.minZ + 0.6, maxZ: roomBounds.maxZ - 0.6,
      targetX: ax, targetZ: az,
      timer: Math.random() * 3
    };
    scene.add(ag);
    agentAvatars.push(ag);
    return ag.userData.limbs.torso;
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

  const clickTargets = [];
  const roomCenters = [];
  const teleportTargets = [];
  const landCounters = {};

  map.forEach((b) => {
    const li = b.land_index || 0;
    const localIdx = landCounters[li] || 0;
    landCounters[li] = localIdx + 1;
    const bx = (localIdx - 0.5) * 18.0;
    const bz = li === 0 ? 0 : (-18 - li * 26);
    const isSaray = b.node_type === "saray";
    const floors = b.floors || [];
    const wallColor = isSaray ? 0xd97706 : 0x3b82f6;
    const wallMat = new THREE.MeshStandardMaterial({ map: isSaray ? sarayTex : brickTex, roughness: 0.85 });
    const woodFloorMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.8 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.35 });

    if (localIdx === 0 && li > 0) {
      const road = new THREE.Mesh(new THREE.BoxGeometry(5.8, 0.06, 36), new THREE.MeshStandardMaterial({ map: roadTex }));
      road.position.set(0, 0.03, bz + 18);
      scene.add(road);
      const lRoad = new THREE.Mesh(new THREE.BoxGeometry(40, 0.06, 16), new THREE.MeshStandardMaterial({ map: roadTex }));
      lRoad.position.set(0, 0.03, bz + 5);
      scene.add(lRoad);
      const sign = makeLabelSprite("Arazi: " + (b.arazi_name || "köy"), "#4ade80");
      sign.position.set(-10, 2.8, bz + 10);
      scene.add(sign);
    }

    const bLabel = makeLabelSprite(`${b.name} (${b.arazi_name || ""})`, isSaray ? "#fbbf24" : "#60a5fa");
    bLabel.position.set(bx, floors.length * 3.8 + 3.2, bz);
    scene.add(bLabel);
    teleportTargets.push({ label: `${b.arazi_name || "disk0"} → ${b.name}`, x: bx, y: 0, z: bz + 8.5 });

    let maxW = 12;
    floors.forEach((fl, fi) => {
      const fy = fi * 3.8 + 0.08;
      const rooms = fl.rooms || [];
      const bWidth = Math.max(12, rooms.length * 4.8);
      if (bWidth > maxW) maxW = bWidth;
      const bDepth = 8.8;
      bFootprints.push({ minX: bx - bWidth / 2 - 3.5, maxX: bx + bWidth / 2 + 3.5, minZ: bz - bDepth / 2 - 3.5, maxZ: bz + bDepth / 2 + 3.5 });

      const floorSlab = new THREE.Mesh(new THREE.BoxGeometry(bWidth, 0.16, bDepth), woodFloorMat);
      floorSlab.position.set(bx, fy, bz);
      scene.add(floorSlab);

      const ceiling = new THREE.Mesh(new THREE.BoxGeometry(bWidth + 0.5, 0.24, bDepth + 0.5), new THREE.MeshStandardMaterial({ color: wallColor }));
      ceiling.position.set(bx, fy + 3.65, bz);
      scene.add(ceiling);

      // Solid walls + colliders
      const backWall = new THREE.Mesh(new THREE.BoxGeometry(bWidth, 3.6, 0.28), wallMat);
      backWall.position.set(bx, fy + 1.8, bz - bDepth / 2);
      addCollider(bx - bWidth / 2, bx + bWidth / 2, bz - bDepth / 2 - 0.35, bz - bDepth / 2 + 0.35, fy, fy + 3.6);

      const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.28, 3.6, bDepth), wallMat);
      leftWall.position.set(bx - bWidth / 2, fy + 1.8, bz);
      addCollider(bx - bWidth / 2 - 0.35, bx - bWidth / 2 + 0.35, bz - bDepth / 2, bz + bDepth / 2, fy, fy + 3.6);

      const rightWall = new THREE.Mesh(new THREE.BoxGeometry(0.28, 3.6, bDepth), wallMat);
      rightWall.position.set(bx + bWidth / 2, fy + 1.8, bz);
      addCollider(bx + bWidth / 2 - 0.35, bx + bWidth / 2 + 0.35, bz - bDepth / 2, bz + bDepth / 2, fy, fy + 3.6);
      scene.add(backWall, leftWall, rightWall);

      // Front facade with real doorway frame + ajar wooden door + windows
      const doorW = 2.8;
      const sideFrontW = (bWidth - doorW) / 2;
      if (sideFrontW > 0.2) {
        const flWall = new THREE.Mesh(new THREE.BoxGeometry(sideFrontW, 3.6, 0.26), wallMat);
        flWall.position.set(bx - bWidth / 2 + sideFrontW / 2, fy + 1.8, bz + bDepth / 2);
        const frWall = new THREE.Mesh(new THREE.BoxGeometry(sideFrontW, 3.6, 0.26), wallMat);
        frWall.position.set(bx + bWidth / 2 - sideFrontW / 2, fy + 1.8, bz + bDepth / 2);
        scene.add(flWall, frWall);
        addCollider(bx - bWidth / 2, bx - doorW / 2, bz + bDepth / 2 - 0.35, bz + bDepth / 2 + 0.35, fy, fy + 3.6);
        addCollider(bx + doorW / 2, bx + bWidth / 2, bz + bDepth / 2 - 0.35, bz + bDepth / 2 + 0.35, fy, fy + 3.6);
        // Windows
        const winL = new THREE.Mesh(new THREE.BoxGeometry(Math.min(2.2, sideFrontW * 0.6), 1.4, 0.32), glassMat);
        winL.position.set(bx - bWidth / 2 + sideFrontW / 2, fy + 1.9, bz + bDepth / 2);
        const winR = new THREE.Mesh(new THREE.BoxGeometry(Math.min(2.2, sideFrontW * 0.6), 1.4, 0.32), glassMat);
        winR.position.set(bx + bWidth / 2 - sideFrontW / 2, fy + 1.9, bz + bDepth / 2);
        scene.add(winL, winR);
      }
      // Doorway header & open wooden door leaf
      const doorHeader = new THREE.Mesh(new THREE.BoxGeometry(doorW + 0.3, 0.9, 0.28), wallMat);
      doorHeader.position.set(bx, fy + 3.15, bz + bDepth / 2);
      const doorLeaf = new THREE.Mesh(new THREE.BoxGeometry(1.2, 2.6, 0.1), woodFloorMat);
      doorLeaf.position.set(bx - doorW / 2 + 0.15, fy + 1.35, bz + bDepth / 2 - 0.55);
      doorLeaf.rotation.y = 1.25;
      scene.add(doorHeader, doorLeaf);

      rooms.forEach((rm, ri) => {
        const roomSpan = bWidth / Math.max(1, rooms.length);
        const rx = bx - bWidth / 2 + roomSpan * (ri + 0.5);
        if (ri > 0) {
          const divX = bx - bWidth / 2 + roomSpan * ri;
          const divWall = new THREE.Mesh(new THREE.BoxGeometry(0.18, 3.4, bDepth * 0.62), wallMat);
          divWall.position.set(divX, fy + 1.7, bz - bDepth * 0.18);
          scene.add(divWall);
          addCollider(divX - 0.25, divX + 0.25, bz - bDepth / 2, bz + bDepth * 0.12, fy, fy + 3.4);
        }
        const roomTitle = `${b.name} / ${rm.name}`;
        roomCenters.push({ id: rm.id, name: rm.name, label: roomTitle, x: rx, y: fy + 0.08, z: bz });
        teleportTargets.push({ label: `  ↳ ${b.name} / ${rm.name}`, x: rx, y: fy, z: bz + 2.8 });

        const masas = rm.masas || [];
        const dolaps = rm.dolaps || [];
        masas.forEach((ms, mi) => {
          const mx = rx + (mi - (masas.length - 1) / 2) * 2.1;
          const deskScreen = addOfficeDesk(mx, fy + 0.08, bz - 1.4, `${roomTitle} (${ms.name})`, ms.id);
          clickTargets.push(deskScreen);
        });
        dolaps.forEach((dl, di) => {
          const dxOff = masas.length ? (rx + 1.5) : (rx + (di - (dolaps.length - 1) / 2) * 1.6);
          const dzOff = masas.length ? (bz - 3.3) : (bz - 1.5);
          const cabMesh = addCabinet(dxOff, fy + 0.08, dzOff, `${roomTitle} (${dl.name})`, dl.id);
          clickTargets.push(cabMesh);
        });

        (rm.agents || []).forEach((ag, ai) => {
          const agX = rx + (ai % 2 === 0 ? 0.65 : -0.65);
          const rBounds = { minX: rx - roomSpan / 2 + 0.4, maxX: rx + roomSpan / 2 - 0.4, minZ: bz - bDepth / 2 + 0.5, maxZ: bz + bDepth / 2 - 0.8 };
          const agMesh = addAgentPerson(agX, fy + 0.08, bz + 0.4, ag.actor, ag.masa_id || rm.main_masa_id || rm.id, rBounds);
          clickTargets.push(agMesh);
        });

        (rm.decor || []).forEach((dec) => {
          addDecorMesh(rx, fy + 0.08, bz, dec);
        });

        const rLabel = makeLabelSprite(rm.name, "#5eead4");
        rLabel.scale.set(2.4, 0.55, 1);
        rLabel.position.set(rx, fy + 2.55, bz - 1.2);
        scene.add(rLabel);
      });
    });

    if (isSaray) {
      const dome = new THREE.Mesh(
        new THREE.ConeGeometry(3.4, 2.5, 12),
        new THREE.MeshStandardMaterial({ color: 0xfbbf24, metalness: 0.35, roughness: 0.35 })
      );
      dome.position.set(bx, floors.length * 3.8 + 1.35, bz);
      scene.add(dome);
    } else {
      const roof = new THREE.Mesh(
        new THREE.ConeGeometry(maxW * 0.58, 2.2, 4),
        new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.8 })
      );
      roof.rotation.y = Math.PI / 4;
      roof.position.set(bx, floors.length * 3.8 + 1.2, bz);
      scene.add(roof);
    }
  });

  // Varied Trees, Bushes & Grass Tufts (strictly outside building footprints, roads & river)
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
  for (let i = 0; i < 60; i++) {
    const ang = (i / 60) * Math.PI * 2 + (i % 5) * 0.13;
    const dist = 22 + (i % 7) * 8;
    addVariedTree(Math.cos(ang) * dist, Math.sin(ang) * dist - 18, i % 3, 0.8 + (i % 4) * 0.25);
  }

  // Third-person articulated human avatar
  const avatarGroup = makeHumanoid({ shirt: 0x0284c7, pants: 0x0f172a, hair: 0x3b2314, isAgent: false });
  playerRig.add(avatarGroup);

  // Following Companion AI Agent (stays beside player until dismissed)
  const companion = makeHumanoid({ shirt: 0x7c3aed, pants: 0x1e293b, hair: 0xf59e0b, isAgent: true });
  companion.position.set(1.8, 0, 16.8);
  const compLabel = makeLabelSprite("Asistan Ajan [E]", "#c084fc");
  compLabel.scale.set(2.1, 0.48, 1);
  compLabel.position.y = 2.15;
  companion.add(compLabel);
  companion.userData.limbs.torso.userData = { kind: "companion", targetId: "companion", label: "Asistan Ajan (Durum Raporu Sor)" };
  scene.add(companion);
  clickTargets.push(companion.userData.limbs.torso);
  let companionFollowing = true;

  // Camera & Movement State (Default: FPS)
  let camMode = "fps";
  let yaw = 0, pitch = -0.05, tpsDist = 5.4;
  let velY = 0;
  const keys = {};
  let dragging = false, moved = false, px = 0, py = 0;
  let hoveredTarget = null;
  const dom = renderer.domElement;

  function setCamMode(mode) {
    camMode = mode;
    const isFps = mode === "fps";
    avatarGroup.visible = !isFps;
    crosshairEl.style.display = isFps ? "block" : "none";
    btnTps.style.borderColor = !isFps ? "var(--accent)" : "var(--border)";
    btnTps.style.color = !isFps ? "var(--accent)" : "var(--text)";
    btnFps.style.borderColor = isFps ? "var(--accent)" : "var(--border)";
    btnFps.style.color = isFps ? "var(--accent)" : "var(--text)";
    if (isFps && pitch < -0.6) pitch = -0.05;
  }
  setCamMode("fps");

  btnTps.onclick = () => setCamMode("tps");
  btnFps.onclick = () => setCamMode("fps");

  // WebXR VR Headset toggle
  let activeXRSession = null;
  btnVr.onclick = async () => {
    if (activeXRSession) {
      await activeXRSession.end();
      return;
    }
    if (!navigator.xr) {
      statusEl.textContent = "WebXR bu tarayıcıda yok (HTTPS/localhost veya XR destekli tarayıcı gerekir).";
      return;
    }
    try {
      const supported = await navigator.xr.isSessionSupported("immersive-vr");
      if (!supported) {
        statusEl.textContent = "VR başlık (immersive-vr) algılanmadı; FPS/TPS modu aktif.";
        return;
      }
      const session = await navigator.xr.requestSession("immersive-vr", { optionalFeatures: ["local-floor"] });
      activeXRSession = session;
      avatarGroup.visible = false;
      btnVr.textContent = "VR'dan Çık";
      session.addEventListener("end", () => {
        activeXRSession = null;
        btnVr.textContent = "VR Başlık (WebXR)";
        setCamMode(camMode);
      });
      await renderer.xr.setSession(session);
    } catch (err) {
      statusEl.textContent = "VR oturumu açılamadı: " + (err && err.message ? err.message : err);
    }
  };

  let sittingAt = null;
  const tpModal = document.getElementById("twin3d-teleport-modal");
  const tpList = document.getElementById("teleport-list");
  const decModal = document.getElementById("twin3d-decor-modal");
  const decBtns = document.getElementById("decor-catalog-btns");
  const deskModal = document.getElementById("twin3d-desk-modal");

  function populateTeleport() {
    tpList.innerHTML = "";
    teleportTargets.forEach(t => {
      const btn = document.createElement("button");
      btn.className = "crumb";
      btn.style.textAlign = "left";
      btn.textContent = t.label;
      btn.onclick = () => {
        sittingAt = null;
        deskModal.style.display = "none";
        playerRig.position.set(t.x, t.y, t.z);
        yaw = 0; pitch = -0.05;
        tpModal.style.display = "none";
      };
      tpList.appendChild(btn);
    });
  }
  populateTeleport();

  document.getElementById("btn-teleport-3d").onclick = () => {
    if (document.pointerLockElement === dom) document.exitPointerLock();
    tpModal.style.display = tpModal.style.display === "none" ? "block" : "none";
  };
  document.getElementById("close-teleport-3d").onclick = () => { tpModal.style.display = "none"; };

  function findNearestRoom() {
    let best = null, bestD = 999;
    roomCenters.forEach(rc => {
      const d = Math.hypot(playerRig.position.x - rc.x, playerRig.position.z - rc.z) + Math.abs(playerRig.position.y - rc.y) * 2;
      if (d < bestD) { bestD = d; best = rc; }
    });
    return bestD < 8 ? best : null;
  }

  const catTabsEl = document.getElementById("catalog-cat-tabs");
  let activeCatalogCategory = "all";
  let selectedMaterials = {};
  let catalogPayload = null;

  async function ensureCatalogLoaded() {
    if (catalogPayload) return catalogPayload;
    try {
      catalogPayload = await api("/api/gui/catalog");
    } catch (_) {
      const legacy = Object.entries(data.decor_catalog || {}).map(([key, meta]) => ({
        model_id: key,
        label: meta.label,
        category: "aydinlatma",
        surface: meta.kind || "floor",
        footprint_label: "Standart",
        default_material: "ceviz",
        materials: ["ceviz", "mese", "antrasit"],
        description: ""
      }));
      catalogPayload = {
        categories: [{ id: "aydinlatma", label: "Dekor" }],
        materials: { ceviz: { label: "Ceviz", hex: "#6b4423" }, mese: { label: "Meşe", hex: "#b6895b" }, antrasit: { label: "Antrasit", hex: "#334155" } },
        items: legacy
      };
    }
    return catalogPayload;
  }

  function startPendingCatalogPlacement(spec, matKey) {
    if (typeof window.__distraStartCatalogPreview === "function") {
      window.__distraStartCatalogPreview(spec, matKey);
      return true;
    }
    return false;
  }

  async function renderCatalogDrawer() {
    const cat = await ensureCatalogLoaded();
    const cats = [{ id: "all", label: "Tümü" }].concat(cat.categories || []);
    catTabsEl.innerHTML = "";
    cats.forEach(c => {
      const tab = document.createElement("button");
      tab.className = "catalog-tab" + (activeCatalogCategory === c.id ? " active" : "");
      tab.textContent = c.label;
      tab.onclick = () => {
        activeCatalogCategory = c.id;
        renderCatalogDrawer();
      };
      catTabsEl.appendChild(tab);
    });

    decBtns.innerHTML = "";
    const filtered = (cat.items || []).filter(it => activeCatalogCategory === "all" || it.category === activeCatalogCategory);
    filtered.forEach(spec => {
      const matKey = selectedMaterials[spec.model_id] || spec.default_material;
      const matHex = (cat.materials[matKey] && cat.materials[matKey].hex) || "#6b4423";
      const card = document.createElement("div");
      card.className = "catalog-card";

      const thumbWrap = document.createElement("div");
      thumbWrap.innerHTML = window.renderCatalogThumbnailSvg ? window.renderCatalogThumbnailSvg(spec, matHex) : "";
      card.appendChild(thumbWrap);

      const info = document.createElement("div");
      info.style.flex = "1";
      const surfLabel = spec.surface === "wall" ? "Duvar" : (spec.surface === "tabletop" ? "Masaüstü" : "Zemin");
      info.innerHTML = `<div style="font-size:12px;font-weight:700;color:#f8fafc;">${spec.label}</div>` +
        `<div class="hint" style="font-size:10px;">Alan: ${spec.footprint_label || "-"} &bull; ${surfLabel}</div>`;

      const swRow = document.createElement("div");
      swRow.className = "catalog-swatches";
      (spec.materials || [spec.default_material]).forEach(mk => {
        const sw = document.createElement("button");
        sw.className = "catalog-swatch" + (mk === matKey ? " active" : "");
        sw.title = (cat.materials[mk] && cat.materials[mk].label) || mk;
        sw.style.background = (cat.materials[mk] && cat.materials[mk].hex) || "#6b4423";
        sw.onclick = () => {
          selectedMaterials[spec.model_id] = mk;
          renderCatalogDrawer();
        };
        swRow.appendChild(sw);
      });
      info.appendChild(swRow);

      const placeBtn = document.createElement("button");
      placeBtn.className = "crumb";
      placeBtn.style.fontSize = "11px";
      placeBtn.textContent = "Odaya Yerleştir";
      placeBtn.onclick = async () => {
        if (startPendingCatalogPlacement(spec, matKey)) {
          decModal.style.display = "none";
          return;
        }
        const rm = findNearestRoom();
        if (!rm) { alert("Lütfen önce bir odanın içine yürüyün."); return; }
        const isWall = spec.surface === "wall";
        const px = isWall ? 0 : 0.4;
        const py = isWall ? 2.0 : 0;
        const pz = isWall ? -4.1 : 0.8;
        try {
          await api("/api/gui/layout/item/place", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              room_id: rm.id,
              model_id: spec.model_id,
              material: matKey,
              x: px,
              y: py,
              z: pz,
              auto_support: spec.surface === "tabletop",
              actor: state.actor
            })
          });
          decModal.style.display = "none";
          render3DTwin();
        } catch (err) { alert(err.message); }
      };
      info.appendChild(placeBtn);
      card.appendChild(info);
      decBtns.appendChild(card);
    });
  }
  renderCatalogDrawer();

  document.getElementById("btn-decor-3d").onclick = () => {
    if (document.pointerLockElement === dom) document.exitPointerLock();
    const rm = findNearestRoom();
    document.getElementById("decor-room-hint").textContent = rm ? `Aktif Oda: ${rm.label}` : "Bir odanın içine yürüyün veya Üstten Modu seçin.";
    renderCatalogDrawer();
    decModal.style.display = decModal.style.display === "none" ? "block" : "none";
  };
  document.getElementById("close-decor-3d").onclick = () => { decModal.style.display = "none"; };

  async function openDeskModal(target) {
    if (document.pointerLockElement === dom) document.exitPointerLock();
    sittingAt = target.userData.sitPos || null;
    if (sittingAt) {
      playerRig.position.set(sittingAt.x, sittingAt.y, sittingAt.z);
      yaw = 0; pitch = -0.15;
    }
    document.getElementById("desk-modal-title").textContent = target.userData.label;
    const docsEl = document.getElementById("desk-modal-docs");
    docsEl.innerHTML = `<span class="hint">Evraklar yükleniyor...</span>`;
    deskModal.style.display = "block";
    try {
      const st = await api(`/api/gui/state?node_id=${encodeURIComponent(target.userData.targetId)}`);
      docsEl.innerHTML = "";
      (st.children || []).filter(c => c.node_type === "evrak").forEach(ev => {
        const btn = document.createElement("button");
        btn.className = "crumb";
        btn.textContent = ev.name.replace(/\.(txt|md)$/i, "");
        btn.onclick = async () => {
          const evSt = await api(`/api/gui/state?node_id=${encodeURIComponent(ev.id)}`);
          document.getElementById("desk-modal-evrak-name").value = ev.name;
          document.getElementById("desk-modal-evrak-body").value = evSt.evrak_content || "";
        };
        docsEl.appendChild(btn);
      });
      if (!docsEl.children.length) docsEl.innerHTML = `<span class="hint">Masada henüz evrak yok; aşağıdan yazabilirsiniz.</span>`;
    } catch (err) {
      docsEl.innerHTML = `<span class="hint">${err.message}</span>`;
    }
    document.getElementById("desk-modal-save-btn").onclick = async () => {
      const name = document.getElementById("desk-modal-evrak-name").value.trim() || "masa-notu.txt";
      const content = document.getElementById("desk-modal-evrak-body").value;
      try {
        await api("/api/gui/evrak", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ parent_id: target.userData.targetId, name, content, actor: state.actor })
        });
        openDeskModal(target);
      } catch (err) { alert(err.message); }
    };
    document.getElementById("desk-modal-open2d-btn").onclick = () => {
      deskModal.style.display = "none";
      sittingAt = null;
      switchTab("spaces");
      load(target.userData.targetId);
    };
    const termOut = document.getElementById("desk-term-out");
    const termIn = document.getElementById("desk-term-input");
    const termBadge = document.getElementById("desk-term-badge");
    async function runDeskTerm(cmdText) {
      try {
        const res = await api("/api/gui/terminal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ node_id: target.userData.targetId, cmd: cmdText, actor: state.actor })
        });
        if (res.mode === "full") {
          termBadge.textContent = "Saray: Tam Linux Terminali";
          termBadge.style.borderColor = "#33d6a6";
          termBadge.style.color = "#33d6a6";
        } else {
          termBadge.textContent = "Kısıtlı Masa Terminali";
          termBadge.style.borderColor = "#f5b841";
          termBadge.style.color = "#f5b841";
        }
        if (cmdText && cmdText !== "help") {
          termOut.textContent += `\n$ ${cmdText}\n${res.output || ""}\n`;
        } else {
          termOut.textContent = res.output || "";
        }
        termOut.scrollTop = termOut.scrollHeight;
      } catch (err) {
        termOut.textContent += `\n[Hata] ${err.message}\n`;
      }
    }
    termOut.textContent = "Masa bilgisayarı açılıyor...";
    runDeskTerm("help");
    document.getElementById("desk-term-run").onclick = () => {
      const c = termIn.value.trim();
      if (!c) return;
      termIn.value = "";
      runDeskTerm(c);
    };
    termIn.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        document.getElementById("desk-term-run").click();
      }
    };
  }

  document.getElementById("stand-up-btn").onclick = () => {
    sittingAt = null;
    deskModal.style.display = "none";
  };

  const compModal = document.getElementById("twin3d-companion-modal");
  const compList = document.getElementById("comp-status-list");
  const compReply = document.getElementById("comp-reply-box");
  const compDismiss = document.getElementById("comp-dismiss-btn");
  const compFollow = document.getElementById("comp-follow-btn");

  async function openCompanionModal() {
    if (document.pointerLockElement === dom) document.exitPointerLock();
    compModal.style.display = "block";
    compList.innerHTML = `<span class="hint">Ajan raporları yükleniyor...</span>`;
    try {
      const st = await api("/api/gui/state");
      const outs = st.recent_agent_outputs || [];
      compList.innerHTML = "";
      if (!outs.length) {
        compList.innerHTML = `<div class="hint">Henüz kaydedilmiş ajan raporu yok.</div>`;
      } else {
        outs.slice(0, 6).forEach(o => {
          const row = document.createElement("div");
          row.className = "list-item";
          row.style.cursor = "pointer";
          const safe = (o.content || o.preview || "").replace(/</g, "&lt;");
          row.innerHTML = `<strong style="color:#c084fc">${o.owner}</strong> &bull; <span>${o.name.replace(/\.(txt|md)$/i, "")}</span> <span class="hint" style="float:right;">(2D'de Aç &rarr;)</span><pre style="margin:6px 0 0;white-space:pre-wrap;font-family:monospace;font-size:11px;line-height:1.4;color:#e2e8f0;">${safe}</pre>`;
          row.onclick = () => { compModal.style.display = "none"; switchTab("spaces"); load(o.id); };
          compList.appendChild(row);
        });
      }
    } catch (err) {
      compList.innerHTML = `<span class="hint">${err.message}</span>`;
    }
  }

  compDismiss.onclick = () => {
    companionFollowing = false;
    compDismiss.style.display = "none";
    compFollow.style.display = "inline-block";
    compReply.textContent = "Asistan Ajan: Tamam, başından gidiyorum. İhtiyacın olursa 'G' tuşuna basıp çağırabilirsin.";
  };
  compFollow.onclick = () => {
    companionFollowing = true;
    compFollow.style.display = "none";
    compDismiss.style.display = "inline-block";
    compReply.textContent = "Asistan Ajan: Yanına geliyorum!";
  };
  document.getElementById("comp-close-btn").onclick = () => { compModal.style.display = "none"; };
  document.getElementById("btn-companion-3d").onclick = () => {
    if (compModal.style.display === "block") compModal.style.display = "none";
    else openCompanionModal();
  };
  let activeChatAgent = "Asistan Ajan";
  const infoModal = document.getElementById("twin3d-info-modal");
  document.getElementById("btn-info-3d").onclick = () => {
    if (document.pointerLockElement === dom) document.exitPointerLock();
    infoModal.style.display = infoModal.style.display === "block" ? "none" : "block";
  };
  document.getElementById("close-info-3d").onclick = () => { infoModal.style.display = "none"; };
  document.getElementById("btn-desktop-3d").onclick = () => { infoModal.style.display = "none"; document.getElementById("exit-3d-btn").click(); };

  document.getElementById("comp-ask-btn").onclick = async () => {
    const q = document.getElementById("comp-ask-input").value.trim() || "Diğer ajanlar şu an ne iş yapıyor?";
    compReply.textContent = "Yanıt hazırlanıyor...";
    try {
      const res = await api("/api/gui/agent-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent: activeChatAgent, question: q })
      });
      compReply.textContent = res.reply || "Rapor hazır.";
    } catch (err) {
      compReply.textContent = "Hata: " + (err.message || "Yanıt alınamadı.");
    }
  };

  async function openAgentGreetModal(agentName) {
    activeChatAgent = agentName;
    if (document.pointerLockElement === dom) document.exitPointerLock();
    compModal.style.display = "block";
    compDismiss.style.display = "none";
    compFollow.style.display = "none";
    compReply.textContent = `Merhaba! Ben ${agentName}. Görev başındayım; son raporumu yukarıda görebilir, aşağıdan bana soru sorabilirsin.`;
    compList.innerHTML = `<span class="hint">${agentName} raporları yükleniyor...</span>`;
    try {
      const st = await api("/api/gui/state");
      const outs = (st.recent_agent_outputs || []).filter(o => o.owner === agentName);
      compList.innerHTML = "";
      if (!outs.length) {
        compList.innerHTML = `<div class="list-item"><strong style="color:#4ade80">${agentName}</strong><br/><span class="hint">Şu an odada aktif devriye/çalışma modundayım. Henüz yazılı evrakım yok.</span></div>`;
      } else {
        outs.forEach(o => {
          const row = document.createElement("div");
          row.className = "list-item";
          const safe = (o.content || o.preview || "").replace(/</g, "&lt;");
          row.innerHTML = `<strong style="color:#4ade80">${o.owner}</strong> &bull; <span>${o.name.replace(/\.(txt|md)$/i, "")}</span><pre style="margin:6px 0 0;white-space:pre-wrap;font-family:monospace;font-size:11px;color:#e2e8f0;">${safe}</pre>`;
          compList.appendChild(row);
        });
      }
    } catch (err) {
      compList.innerHTML = `<span class="hint">${err.message}</span>`;
    }
  }

  const minimapEl = document.getElementById("twin3d-minimap");
  const mCtx = minimapEl.getContext("2d");
  let mapExpanded = false;
  function toggleMapSize() {
    mapExpanded = !mapExpanded;
    minimapEl.width = mapExpanded ? 360 : 150;
    minimapEl.height = mapExpanded ? 360 : 150;
    minimapEl.style.left = mapExpanded ? "50%" : "14px";
    minimapEl.style.bottom = mapExpanded ? "50%" : "48px";
    minimapEl.style.transform = mapExpanded ? "translate(-50%, 50%)" : "none";
  }
  minimapEl.onclick = toggleMapSize;
  document.getElementById("btn-map-3d").onclick = toggleMapSize;

  function openTarget(target) {
    if (!target) return;
    if (document.pointerLockElement === dom) document.exitPointerLock();
    if (target.userData.kind === "companion") {
      activeChatAgent = "Asistan Ajan";
      compDismiss.style.display = companionFollowing ? "inline-block" : "none";
      compFollow.style.display = companionFollowing ? "none" : "inline-block";
      openCompanionModal();
      return;
    }
    if (target.userData.kind === "agent") {
      const agName = (target.userData.label || "").replace("AI Personel: ", "");
      openAgentGreetModal(agName);
      return;
    }
    if (target.userData.kind === "masa") {
      openDeskModal(target);
      return;
    }
    switchTab("spaces");
    load(target.userData.targetId);
  }

  const onKeyDown = (e) => {
    if (document.getElementById("twin3d-view").style.display === "none") return;
    if (e.key === "Tab") {
      e.preventDefault();
      toggleMapSize();
      return;
    }
    if (e.key === "Escape") {
      if (infoModal.style.display === "block") { infoModal.style.display = "none"; return; }
      if (document.getElementById("twin3d-bag-modal").style.display === "block") { document.getElementById("twin3d-bag-modal").style.display = "none"; return; }
      if (mapExpanded) { toggleMapSize(); return; }
      if (compModal.style.display === "block") { compModal.style.display = "none"; return; }
      if (sittingAt) { sittingAt = null; deskModal.style.display = "none"; return; }
    }
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
    const k = e.key.toLowerCase();
    keys[k] = true;
    if (k === "i") document.getElementById("btn-info-3d").click();
    if (k === "c") fishHud.click();
    if (k === "m") document.getElementById("exit-3d-btn").click();
    if (k === "v") setCamMode(camMode === "tps" ? "fps" : "tps");
    if (k === "f") document.getElementById("btn-fullscreen-3d").click();
    if (k === "t") document.getElementById("btn-teleport-3d").click();
    if (k === "b") document.getElementById("btn-decor-3d").click();
    if (k === "g") document.getElementById("btn-companion-3d").click();
    if (k === "h") toggleFishing();
    if (k === "e" && hoveredTarget) openTarget(hoveredTarget);
    if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(k)) e.preventDefault();
  };
  const onKeyUp = (e) => { keys[e.key.toLowerCase()] = false; };
  let lastFreeX = null, lastFreeY = null;
  let vmPointerFallback = false, pointerSpikeCount = 0;
  function anyModalOpen() {
    return (
      infoModal.style.display === "block" ||
      document.getElementById("twin3d-bag-modal").style.display === "block" ||
      tpModal.style.display === "block" ||
      decModal.style.display === "block" ||
      compModal.style.display === "block" ||
      deskModal.style.display === "block"
    );
  }
  dom.addEventListener("mouseenter", () => { lastFreeX = null; lastFreeY = null; });
  const onMouseDown = (e) => { dragging = true; moved = false; px = e.clientX; py = e.clientY; };
  const onMouseUp = () => { dragging = false; };
  const onMouseMove = (e) => {
    if (document.pointerLockElement === dom) {
      // Detect QEMU/Boxes usb-tablet warp spikes and switch to smooth absolute free-look
      if (Math.abs(e.movementX) > 65 || Math.abs(e.movementY) > 65) {
        pointerSpikeCount += 1;
        if (pointerSpikeCount >= 2) {
          vmPointerFallback = true;
          lastFreeX = null; lastFreeY = null;
          if (document.exitPointerLock) document.exitPointerLock();
        }
        return;
      }
      pointerSpikeCount = 0;
      const dx = Math.max(-22, Math.min(22, e.movementX));
      const dy = Math.max(-22, Math.min(22, e.movementY));
      yaw -= dx * 0.0017;
      pitch = Math.max(-1.2, Math.min(1.0, pitch - dy * 0.0017));
      return;
    }
    if (anyModalOpen()) { lastFreeX = null; lastFreeY = null; return; }
    if (dragging) {
      moved = true;
      const dx = Math.max(-28, Math.min(28, e.clientX - px));
      const dy = Math.max(-28, Math.min(28, e.clientY - py));
      yaw -= dx * 0.0038;
      pitch = Math.max(-1.2, Math.min(1.0, pitch - dy * 0.0038));
      px = e.clientX; py = e.clientY;
      return;
    }
    // Free FPS look even if user walked with WASD before clicking/dragging
    if (camMode === "fps" && e.target === dom) {
      if (lastFreeX !== null && lastFreeY !== null) {
        const dx = Math.max(-24, Math.min(24, e.clientX - lastFreeX));
        const dy = Math.max(-24, Math.min(24, e.clientY - lastFreeY));
        yaw -= dx * 0.0024;
        pitch = Math.max(-1.2, Math.min(1.0, pitch - dy * 0.0024));
      }
      lastFreeX = e.clientX;
      lastFreeY = e.clientY;
    }
  };
  const onDblClick = () => {
    if (!vmPointerFallback && dom.requestPointerLock) dom.requestPointerLock();
  };
  const onWheel = (e) => {
    e.preventDefault();
    if (camMode === "tps") {
      tpsDist = Math.max(2.4, Math.min(14, tpsDist + e.deltaY * 0.006));
    }
  };
  const onClick = (e) => {
    if (moved) return;
    const rect = dom.getBoundingClientRect();
    const mouse = document.pointerLockElement === dom
      ? new THREE.Vector2(0, 0)
      : new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(mouse, camera);
    const hits = raycaster.intersectObjects(clickTargets);
    if (hits.length) {
      openTarget(hits[0].object);
    } else if (!vmPointerFallback && camMode === "fps" && document.pointerLockElement !== dom && dom.requestPointerLock) {
      dom.requestPointerLock();
    }
  };

  const onResize = () => {
    const nw = container.clientWidth || window.innerWidth;
    const nh = container.clientHeight || (window.innerHeight - 48);
    camera.aspect = nw / nh;
    camera.updateProjectionMatrix();
    renderer.setSize(nw, nh);
  };
  window.addEventListener("resize", onResize);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  dom.addEventListener("mousedown", onMouseDown);
  window.addEventListener("mouseup", onMouseUp);
  window.addEventListener("mousemove", onMouseMove);
  dom.addEventListener("dblclick", onDblClick);
  dom.addEventListener("wheel", onWheel, { passive: false });
  dom.addEventListener("click", onClick);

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

  const rayHUD = new THREE.Raycaster();
  let lastTime = performance.now();
  let walkPhase = 0;

  function animate(now) {
    const dt = Math.min(0.05, ((now || performance.now()) - lastTime) / 1000);
    lastTime = now || performance.now();

    // Clouds drift & river flows
    clouds.forEach(cg => {
      cg.position.x += cg.userData.speed * dt;
      if (cg.position.x > 130) cg.position.x = -130;
    });
    waterTex.offset.y -= dt * 0.45;

    const speed = (keys["shift"] ? 8.8 : 4.8) * dt;
    const fwdX = -Math.sin(yaw), fwdZ = -Math.cos(yaw);
    const rightX = Math.cos(yaw), rightZ = -Math.sin(yaw);

    let mx = 0, mz = 0;
    if (keys["w"] || keys["arrowup"]) { mx += fwdX; mz += fwdZ; }
    if (keys["s"] || keys["arrowdown"]) { mx -= fwdX; mz -= fwdZ; }
    if (keys["a"] || keys["arrowleft"]) { mx -= rightX; mz -= rightZ; }
    if (keys["d"] || keys["arrowright"]) { mx += rightX; mz += rightZ; }

    // WebXR thumbstick locomotion when headset is active
    if (renderer.xr.isPresenting && activeXRSession) {
      for (const src of activeXRSession.inputSources) {
        if (src.gamepad && src.gamepad.axes && src.gamepad.axes.length >= 4) {
          const ax = src.gamepad.axes[2] || 0;
          const ay = src.gamepad.axes[3] || 0;
          if (Math.abs(ax) > 0.15) { mx += rightX * ax; mz += rightZ * ax; }
          if (Math.abs(ay) > 0.15) { mx -= fwdX * ay; mz -= fwdZ * ay; }
        }
      }
    }

    const isMoving = !sittingAt && Math.hypot(mx, mz) > 0.001;
    if (!sittingAt) {
      if (isMoving) {
        const len = Math.hypot(mx, mz);
        const tx = Math.max(-95, Math.min(95, playerRig.position.x + (mx / len) * speed));
        const tz = Math.max(-95, Math.min(95, playerRig.position.z + (mz / len) * speed));
        const [rx, rz] = resolveXZ(tx, tz, playerRig.position.y);
        playerRig.position.x = rx;
        playerRig.position.z = rz;
      }
      // Real Gravity & Jumping (Space jumps, gravity pulls back to ground)
      const groundY = (Math.abs(playerRig.position.x) < 3.1 && Math.abs(playerRig.position.z + 15) < 4.1) ? 0.32 : 0;
      if (keys[" "] && playerRig.position.y <= groundY + 0.06) {
        velY = 7.0;
      }
      velY -= 18.5 * dt;
      playerRig.position.y += velY * dt;
      if (playerRig.position.y <= groundY) {
        playerRig.position.y = groundY;
        velY = 0;
      }
    }

    // Player walking limb animation (TPS)
    if (isMoving) walkPhase += dt * 10;
    else walkPhase = 0;
    const pLimbs = avatarGroup.userData.limbs;
    if (pLimbs) {
      const sw = isMoving ? Math.sin(walkPhase) * 0.55 : 0;
      pLimbs.legL.rotation.x = sw;
      pLimbs.legR.rotation.x = -sw;
      pLimbs.armL.rotation.x = -sw * 0.7;
      pLimbs.armR.rotation.x = sw * 0.7;
    }

    // Moving / Working AI Agent Humanoids inside their rooms
    agentAvatars.forEach(ag => {
      const p = ag.userData.patrol;
      const limbs = ag.userData.limbs;
      if (!p || !limbs) return;
      p.timer -= dt;
      if (p.timer <= 0) {
        p.targetX = p.minX + Math.random() * Math.max(0.4, p.maxX - p.minX);
        p.targetZ = p.minZ + Math.random() * Math.max(0.4, p.maxZ - p.minZ);
        p.timer = 2.5 + Math.random() * 3.5;
      }
      const dx = p.targetX - ag.position.x;
      const dz = p.targetZ - ag.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.12) {
        const step = Math.min(dist, 1.35 * dt);
        ag.position.x += (dx / dist) * step;
        ag.position.z += (dz / dist) * step;
        ag.rotation.y = Math.atan2(-dx, -dz);
        const w = Math.sin(now * 0.008 + p.baseX) * 0.5;
        limbs.legL.rotation.x = w;
        limbs.legR.rotation.x = -w;
        limbs.armL.rotation.x = -w * 0.6;
        limbs.armR.rotation.x = w * 0.6;
      } else {
        limbs.legL.rotation.x = 0;
        limbs.legR.rotation.x = 0;
        // Subtle typing/working arm motion when at desk
        limbs.armL.rotation.x = -0.6 + Math.sin(now * 0.012) * 0.15;
        limbs.armR.rotation.x = -0.6 - Math.sin(now * 0.012) * 0.15;
      }
    });

    // Companion AI Agent follow / standoff (stays ~1.6m away, never clips inside player)
    const cLimbs = companion.userData.limbs;
    if (companionFollowing) {
      const pDist = Math.hypot(playerRig.position.x - companion.position.x, playerRig.position.z - companion.position.z);
      const targetX = playerRig.position.x + Math.cos(yaw) * 1.4 + Math.sin(yaw) * 1.5;
      const targetZ = playerRig.position.z - Math.sin(yaw) * 1.4 + Math.cos(yaw) * 1.5;
      const cdx = targetX - companion.position.x;
      const cdz = targetZ - companion.position.z;
      const cDist = Math.hypot(cdx, cdz);
      if (pDist < 1.25) {
        // Gently step back if player walks too close
        const bx = companion.position.x - playerRig.position.x;
        const bz = companion.position.z - playerRig.position.z;
        const bLen = Math.max(0.01, Math.hypot(bx, bz));
        companion.position.x += (bx / bLen) * 3.5 * dt;
        companion.position.z += (bz / bLen) * 3.5 * dt;
        cLimbs.legL.rotation.x = 0; cLimbs.legR.rotation.x = 0;
      } else if (cDist > 0.5 && pDist > 1.9) {
        const cStep = Math.min(cDist, (cDist > 8 ? 7.5 : 4.0) * dt);
        companion.position.x += (cdx / cDist) * cStep;
        companion.position.z += (cdz / cDist) * cStep;
        companion.rotation.y = Math.atan2(-cdx, -cdz);
        const cw = Math.sin(now * 0.01) * 0.5;
        cLimbs.legL.rotation.x = cw; cLimbs.legR.rotation.x = -cw;
        cLimbs.armL.rotation.x = -cw * 0.6; cLimbs.armR.rotation.x = cw * 0.6;
      } else {
        companion.rotation.y = Math.atan2(-(playerRig.position.x - companion.position.x), -(playerRig.position.z - companion.position.z));
        cLimbs.legL.rotation.x = 0; cLimbs.legR.rotation.x = 0;
        cLimbs.armL.rotation.x = 0; cLimbs.armR.rotation.x = 0;
      }
      companion.position.y = playerRig.position.y;
    } else {
      cLimbs.legL.rotation.x = 0; cLimbs.legR.rotation.x = 0;
      cLimbs.armL.rotation.x = 0; cLimbs.armR.rotation.x = 0;
    }

    // Draw Live 2D Radar Minimap (Tab expands)
    if (mCtx) {
      const ms = minimapEl.width;
      const half = ms / 2;
      const sc = mapExpanded ? 2.2 : 1.1;
      mCtx.fillStyle = "#0b1422";
      mCtx.fillRect(0, 0, ms, ms);
      // River & bridge
      const rivY = half + (-15 - playerRig.position.z) * sc;
      mCtx.fillStyle = "#0284c7";
      mCtx.fillRect(0, rivY - 3 * sc, ms, 6 * sc);
      mCtx.fillStyle = "#92400e";
      mCtx.fillRect(half + (0 - playerRig.position.x) * sc - 3 * sc, rivY - 4 * sc, 6 * sc, 8 * sc);
      // Buildings
      bFootprints.forEach((fp, idx) => {
        const x1 = half + (fp.minX + 3.5 - playerRig.position.x) * sc;
        const z1 = half + (fp.minZ + 3.5 - playerRig.position.z) * sc;
        const bw = (fp.maxX - fp.minX - 7) * sc;
        const bh = (fp.maxZ - fp.minZ - 7) * sc;
        mCtx.fillStyle = idx === 0 ? "rgba(251,191,36,0.7)" : "rgba(96,165,250,0.7)";
        mCtx.fillRect(x1, z1, bw, bh);
      });
      // AI Agents (green) & Companion (purple)
      mCtx.fillStyle = "#10b981";
      agentAvatars.forEach(ag => {
        mCtx.beginPath();
        mCtx.arc(half + (ag.position.x - playerRig.position.x) * sc, half + (ag.position.z - playerRig.position.z) * sc, mapExpanded ? 4 : 2.5, 0, 6.28);
        mCtx.fill();
      });
      mCtx.fillStyle = "#c084fc";
      mCtx.beginPath();
      mCtx.arc(half + (companion.position.x - playerRig.position.x) * sc, half + (companion.position.z - playerRig.position.z) * sc, mapExpanded ? 5 : 3, 0, 6.28);
      mCtx.fill();
      // Player directional arrow at center
      mCtx.save();
      mCtx.translate(half, half);
      mCtx.rotate(-yaw);
      mCtx.fillStyle = "#5eead4";
      mCtx.beginPath();
      mCtx.moveTo(0, -6);
      mCtx.lineTo(4, 5);
      mCtx.lineTo(-4, 5);
      mCtx.closePath();
      mCtx.fill();
      mCtx.restore();
    }

    avatarGroup.rotation.y = yaw;

    if (!renderer.xr.isPresenting) {
      if (camMode === "fps") {
        camera.position.set(0, sittingAt ? 1.25 : 1.65, 0);
        camera.rotation.set(pitch, yaw, 0, "YXZ");
      } else {
        const camY = 1.6 - Math.sin(pitch) * tpsDist * 0.75;
        const horiz = Math.cos(pitch * 0.6) * tpsDist;
        camera.position.set(Math.sin(yaw) * horiz, Math.max(0.8, camY), Math.cos(yaw) * horiz);
        camera.lookAt(
          playerRig.position.x,
          playerRig.position.y + 1.35,
          playerRig.position.z
        );
      }
    }

    // Swimming river fish, 3D fishing line & Stardew Valley catching mini-game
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
      if (keys["r"] || dragging) fgBarVel += 640 * dt;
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

    // Contextual prompt (hidden when idle so screen stays clean like a game)
    rayHUD.setFromCamera(new THREE.Vector2(0, 0), camera);
    const hits = rayHUD.intersectObjects(clickTargets);
    hoveredTarget = hits.length && hits[0].distance < 12 ? hits[0].object : null;
    const onBridge = Math.abs(playerRig.position.x) < 3.5 && Math.abs(playerRig.position.z + 15) < 4.5;
    if (hoveredTarget) {
      hudEl.style.display = "block";
      hudEl.textContent = `${hoveredTarget.userData.label} [E]`;
    } else if (onBridge && fishState === "idle") {
      hudEl.style.display = "block";
      hudEl.textContent = "🌉 Köprüdesin • Olta At [H]";
    } else {
      hudEl.style.display = "none";
    }

    renderer.render(scene, camera);
  }

  renderer.setAnimationLoop(animate);
  twinCleanup = () => {
    renderer.setAnimationLoop(null);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
    window.removeEventListener("mouseup", onMouseUp);
    window.removeEventListener("mousemove", onMouseMove);
    renderer.dispose();
  };
}

