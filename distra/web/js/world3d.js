// 3D digital twin entry point (native ES module, #44).
// Self-contained parts live in ./world3d/*.js; render3DTwin is exposed on window for desktop.js.
import { createWorldTextures, createNature } from "./world3d/scene.js";
import { makeLabelSprite, makeHumanoid, makeChatBubbleSprite, PERSON_STYLES, createPeople } from "./world3d/people.js";
import { createFurniturePlacer } from "./world3d/furniture.js";
import { createTransitModal } from "./world3d/travel.js";
import { createPresence } from "./world3d/presence.js";
import { createLivePose, followLivePose } from "./world3d/livepose.js";
import { createSceneLifecycle } from "./world3d/lifecycle.js";
import { createCameraState } from "./world3d/camera-state.js";
import { createFishing } from "./world3d/fishing.js";
import { createCollisionWorld } from "./world3d/collisions.js";
import { createDeskModal } from "./world3d/desk.js";
import { createCompanionModal } from "./world3d/companion.js";

const sceneLifecycle = createSceneLifecycle();
window.__distraStop3D = () => sceneLifecycle.stop();
window.__distraTwinView = window.__distraTwinView || {
  camMode: "fps",
  activeTopFloor: 0,
  wallViewMode: "cutaway",
  hideRoof: true,
  topdownZoom: 22,
  topdownTarget: null
};
async function render3DTwin() {
  const generation = sceneLifecycle.begin();
  const savedView = window.__distraTwinView;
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
  if (!sceneLifecycle.isCurrent(generation)) return;
  container.innerHTML = "";
  const data = await api("/api/gui/state");
  if (!sceneLifecycle.isCurrent(generation)) return;
  const map = data.world_map || [];
  const remoteVisit = data.remote_visit || null;
  statusEl.textContent = remoteVisit && remoteVisit.active
    ? `ZİYARETTE: ${remoteVisit.route_name || "Uzak"} (${data.sovereignty ? data.sovereignty.ulke + " • " + data.sovereignty.arazi : "Uzak"})`
    : `${data.sovereignty ? data.sovereignty.ulke + " • " + data.sovereignty.arazi : "Bölge"} (${map.length} yapı)`;
  const visitBannerEl = document.getElementById("twin3d-visit-banner");
  const visitLabelEl = document.getElementById("twin3d-visit-label");
  const returnHomeBtn = document.getElementById("twin3d-return-home-btn");
  if (visitBannerEl) {
    if (remoteVisit && remoteVisit.active) {
      visitBannerEl.style.display = "flex";
      visitLabelEl.textContent = `${remoteVisit.vehicle === "gemi" ? "⛴️" : "🚌"} Ziyarette: ${remoteVisit.route_name || "Uzak Bilgisayar"} (${data.sovereignty ? data.sovereignty.ulke + " • " + data.sovereignty.arazi : ""})`;
      returnHomeBtn.onclick = async () => {
        await api("/api/gui/travel/return", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        if (typeof load === "function") await load(null);
        render3DTwin();
      };
    } else {
      visitBannerEl.style.display = "none";
    }
  }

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
  const { makeTex, grassTex, roadTex, brickTex, sarayTex, woodTex, waterTex } = createWorldTextures();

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

  // 3D Otobüs Durağı (Transit Stop) when on home computer
  const transitModal = document.getElementById("twin3d-transit-modal");
  const transitListEl = document.getElementById("transit-3d-list");
  document.getElementById("close-transit-3d").onclick = () => { if (transitModal) transitModal.style.display = "none"; };
  const { openTransitModal3D } = createTransitModal({ getDom: () => dom, transitModal, transitListEl });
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

  const fishing = createFishing({ scene, camera, playerRig, dom: renderer.domElement });

  const plaza = new THREE.Mesh(
    new THREE.BoxGeometry(Math.max(26, map.length * 14), 0.06, 20),
    new THREE.MeshStandardMaterial({ map: roadTex, roughness: 0.85 })
  );
  plaza.position.set(0, 0.03, 4);
  scene.add(plaza);

  // Track building footprints & colliders so trees NEVER spawn inside buildings or roads
  const bFootprints = [];
  const { addCollider, resolveXZ } = createCollisionWorld();


  const { addOfficeDesk, addCabinet, addDecorMesh } = createFurniturePlacer({ scene });

  // Articulated Humanoid Builder (real head, torso, arms, legs, shoes)

  const agentAvatars = [];
  const { addAgentPerson } = createPeople({ scene, agentAvatars });


  const clickTargets = [];
  if (!remoteVisit) {
    const busStop = new THREE.Group();
    busStop.position.set(-10, 0, 14);
    const basePad = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.14, 2.2), new THREE.MeshStandardMaterial({ color: 0x334155 }));
    basePad.position.y = 0.07;
    busStop.add(basePad);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 2.6, 8), new THREE.MeshStandardMaterial({ color: 0x94a3b8 }));
    post.position.set(-1.3, 1.3, 0);
    busStop.add(post);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.12, 1.8), new THREE.MeshStandardMaterial({ color: 0x0ea5e9 }));
    roof.position.set(0, 2.5, 0);
    busStop.add(roof);
    const signHit = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.8, 0.25), new THREE.MeshStandardMaterial({ color: 0x0284c7, emissive: 0x0369a1, emissiveIntensity: 0.45 }));
    signHit.position.set(-0.2, 2.15, 0.85);
    signHit.userData = { kind: "transit_stop", label: "🚌 Otobüs Durağı — Başka Bilgisayara Git [E]" };
    busStop.add(signHit);
    clickTargets.push(signHit);
    scene.add(busStop);
  }
  const roomCenters = [];
  const roomLayoutMeta = {};
  const buildingRecords = [];
  const archLayers = { roofs: [], ceilings: [], walls: [], floorItems: [] };

  // ---- Live presence: people & agents per room, kept in sync with the server ----
  const viewerActor = data.viewer_actor || state.actor;
  if (data.viewer_actor) state.actor = data.viewer_actor;
  const presenceAvatars = new Map(); // `${roomId}|${actor}` -> { group, torso, floorIndex }
  // Read-only inspection for end-to-end tests (#46): what the 3D scene shows, not what the API says.
  window.__distraScene = {
    ready: false,
    frames: 0,
    people: () => [...presenceAvatars.keys()].map(k => {
      const [room, actor] = k.split("|");
      const g = presenceAvatars.get(k).group;
      return { room, actor, kind: g.userData.actorKind || "", x: g.position.x, z: g.position.z, live: !!g.userData.live };
    }),
    meshes: () => { let n = 0; scene.traverse(o => { if (o.isMesh) n += 1; }); return n; },
  };

  const { despawnPresenceAvatar, syncRoomPresence, applyPresenceSnapshot, roomAtPlayer, presenceTick } = createPresence({
    scene, agentAvatars, archLayers, clickTargets, presenceAvatars, roomLayoutMeta,
    viewerActor, playerRig, remoteVisit, addAgentPerson,
  });
  const presenceTimer = setInterval(presenceTick, 3000);
  const livePose = createLivePose({
    playerRig, getYaw: () => yaw, roomAtPlayer, roomLayoutMeta, presenceAvatars, remoteVisit, viewerActor,
  });
  if (window.__distraScene) {
    window.__distraScene.rooms = () => Object.values(roomLayoutMeta).map(m => ({ id: m.id, x: m.rx, y: m.ry, z: m.rz }));
    window.__distraScene.player = () => ({ x: playerRig.position.x, y: playerRig.position.y, z: playerRig.position.z, yaw, room: roomAtPlayer() });
    window.__distraScene.movePlayer = (x, y, z) => { playerRig.position.set(x, y, z); };
    window.__distraScene.poseStats = () => ({ ...livePose.stats });
    window.__distraScene.taskBoards = () => taskBoards.map(b => ({ id: b.id, room: b.room }));
    window.__distraScene.openTaskBoard = (id) => {
      const hit = clickTargets.find(c => c.userData.kind === "gorev_panosu" && c.userData.targetId === id);
      if (!hit) return false;
      openTarget(hit);
      return true;
    };
  }
  const movableGroups = [];
  const taskBoards = [];
  const floorHitTargets = [];
  const tableHitTargets = [];
  const teleportTargets = [];
  const landCounters = {};

  function trackWall(mesh, fi, baseH, baseY) {
    mesh.userData.baseScaleY = 1;
    mesh.userData.baseH = baseH;
    mesh.userData.baseY = baseY;
    archLayers.walls.push({ mesh, floorIndex: fi, baseH, baseY });
    return mesh;
  }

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

    const fp = b.floorplan || (() => {
      const maxRooms = Math.max(1, ...floors.map(fl => (fl.rooms || []).length));
      const defW = Math.max(12, maxRooms * 4.8);
      return { min_x: -defW / 2, max_x: defW / 2, min_z: -4.4, max_z: 4.4, width: defW, depth: 8.8, wall_height: 3.6 };
    })();
    const bWidth = fp.width;
    const bDepth = fp.depth;
    const wallH = fp.wall_height || 3.6;
    const fpCx = (fp.min_x + fp.max_x) / 2;
    const fpCz = (fp.min_z + fp.max_z) / 2;

    if (localIdx === 0 && li > 0) {
      const road = new THREE.Mesh(new THREE.BoxGeometry(5.8, 0.06, 36), new THREE.MeshStandardMaterial({ map: roadTex }));
      road.position.set(0, 0.03, bz + 18);
      scene.add(road);
      const lRoad = new THREE.Mesh(new THREE.BoxGeometry(40, 0.06, 16), new THREE.MeshStandardMaterial({ map: roadTex }));
      lRoad.position.set(0, 0.03, bz + 5);
      scene.add(lRoad);
      const sign = makeLabelSprite("Bölge: " + (b.arazi_name || "köy"), "#4ade80");
      sign.position.set(-10, 2.8, bz + 10);
      scene.add(sign);
    }

    const bLabel = makeLabelSprite(`${b.name} (${b.arazi_name || ""})`, isSaray ? "#fbbf24" : "#60a5fa");
    bLabel.position.set(bx + fpCx, floors.length * 3.8 + 3.2, bz + fpCz);
    scene.add(bLabel);
    archLayers.roofs.push(bLabel);
    teleportTargets.push({ label: `${b.arazi_name || "disk0"} → ${b.name}`, x: bx + fpCx, y: 0, z: bz + fp.max_z + 4.0 });
    buildingRecords.push({ id: b.id, name: b.name, bx, bz, fp, floorsCount: Math.max(1, floors.length) });

    bFootprints.push({
      minX: bx + fp.min_x - 3.5,
      maxX: bx + fp.max_x + 3.5,
      minZ: bz + fp.min_z - 3.5,
      maxZ: bz + fp.max_z + 3.5
    });

    floors.forEach((fl, fi) => {
      const fy = fi * 3.8 + 0.08;
      const rooms = fl.rooms || [];

      const floorSlab = new THREE.Mesh(new THREE.BoxGeometry(bWidth, 0.16, bDepth), woodFloorMat);
      floorSlab.position.set(bx + fpCx, fy, bz + fpCz);
      scene.add(floorSlab);
      archLayers.floorItems.push({ obj: floorSlab, floorIndex: fi });

      const ceiling = new THREE.Mesh(new THREE.BoxGeometry(bWidth + 0.5, 0.24, bDepth + 0.5), new THREE.MeshStandardMaterial({ color: wallColor }));
      ceiling.position.set(bx + fpCx, fy + 3.65, bz + fpCz);
      scene.add(ceiling);
      archLayers.ceilings.push({ mesh: ceiling, floorIndex: fi });

      // Solid walls + colliders built from persisted floorplan extents
      const backWall = trackWall(new THREE.Mesh(new THREE.BoxGeometry(bWidth, wallH, 0.28), wallMat), fi, wallH, fy + wallH / 2);
      backWall.position.set(bx + fpCx, fy + wallH / 2, bz + fp.min_z);
      addCollider(bx + fp.min_x, bx + fp.max_x, bz + fp.min_z - 0.35, bz + fp.min_z + 0.35, fy, fy + wallH);

      const leftWall = trackWall(new THREE.Mesh(new THREE.BoxGeometry(0.28, wallH, bDepth), wallMat), fi, wallH, fy + wallH / 2);
      leftWall.position.set(bx + fp.min_x, fy + wallH / 2, bz + fpCz);
      addCollider(bx + fp.min_x - 0.35, bx + fp.min_x + 0.35, bz + fp.min_z, bz + fp.max_z, fy, fy + wallH);

      const rightWall = trackWall(new THREE.Mesh(new THREE.BoxGeometry(0.28, wallH, bDepth), wallMat), fi, wallH, fy + wallH / 2);
      rightWall.position.set(bx + fp.max_x, fy + wallH / 2, bz + fpCz);
      addCollider(bx + fp.max_x - 0.35, bx + fp.max_x + 0.35, bz + fp.min_z, bz + fp.max_z, fy, fy + wallH);
      scene.add(backWall, leftWall, rightWall);

      const doorW = Math.min(2.8, bWidth * 0.35);
      const sideFrontW = (bWidth - doorW) / 2;
      if (sideFrontW > 0.2) {
        const flWall = trackWall(new THREE.Mesh(new THREE.BoxGeometry(sideFrontW, wallH, 0.26), wallMat), fi, wallH, fy + wallH / 2);
        flWall.position.set(bx + fp.min_x + sideFrontW / 2, fy + wallH / 2, bz + fp.max_z);
        const frWall = trackWall(new THREE.Mesh(new THREE.BoxGeometry(sideFrontW, wallH, 0.26), wallMat), fi, wallH, fy + wallH / 2);
        frWall.position.set(bx + fp.max_x - sideFrontW / 2, fy + wallH / 2, bz + fp.max_z);
        scene.add(flWall, frWall);
        addCollider(bx + fp.min_x, bx + fpCx - doorW / 2, bz + fp.max_z - 0.35, bz + fp.max_z + 0.35, fy, fy + wallH);
        addCollider(bx + fpCx + doorW / 2, bx + fp.max_x, bz + fp.max_z - 0.35, bz + fp.max_z + 0.35, fy, fy + wallH);
        const winL = trackWall(new THREE.Mesh(new THREE.BoxGeometry(Math.min(2.2, sideFrontW * 0.6), 1.4, 0.32), glassMat), fi, 1.4, fy + 1.9);
        winL.position.set(bx + fp.min_x + sideFrontW / 2, fy + 1.9, bz + fp.max_z);
        const winR = trackWall(new THREE.Mesh(new THREE.BoxGeometry(Math.min(2.2, sideFrontW * 0.6), 1.4, 0.32), glassMat), fi, 1.4, fy + 1.9);
        winR.position.set(bx + fp.max_x - sideFrontW / 2, fy + 1.9, bz + fp.max_z);
        scene.add(winL, winR);
      }
      const doorHeader = trackWall(new THREE.Mesh(new THREE.BoxGeometry(doorW + 0.3, 0.9, 0.28), wallMat), fi, 0.9, fy + 3.15);
      doorHeader.position.set(bx + fpCx, fy + 3.15, bz + fp.max_z);
      const doorLeaf = trackWall(new THREE.Mesh(new THREE.BoxGeometry(1.2, 2.6, 0.1), woodFloorMat), fi, 2.6, fy + 1.35);
      doorLeaf.position.set(bx + fpCx - doorW / 2 + 0.15, fy + 1.35, bz + fp.max_z - 0.55);
      doorLeaf.rotation.y = 1.25;
      scene.add(doorHeader, doorLeaf);

      rooms.forEach((rm, ri) => {
        const roomSpan = bWidth / Math.max(1, rooms.length);
        const rx = bx + fp.min_x + roomSpan * (ri + 0.5);
        const rz = bz + fpCz;
        if (ri > 0) {
          const divX = bx + fp.min_x + roomSpan * ri;
          const divWall = trackWall(new THREE.Mesh(new THREE.BoxGeometry(0.18, wallH - 0.2, bDepth * 0.62), wallMat), fi, wallH - 0.2, fy + (wallH - 0.2) / 2);
          divWall.position.set(divX, fy + (wallH - 0.2) / 2, rz - bDepth * 0.18);
          scene.add(divWall);
          addCollider(divX - 0.25, divX + 0.25, bz + fp.min_z, bz + fp.max_z * 0.2 + fpCz * 0.8, fy, fy + wallH);
        }

        const roomTitle = `${b.name} / ${rm.name}`;
        roomCenters.push({ id: rm.id, name: rm.name, label: roomTitle, x: rx, y: fy + 0.08, z: rz, floorIndex: fi });
        roomLayoutMeta[rm.id] = {
          id: rm.id,
          name: rm.name,
          label: roomTitle,
          buildingId: b.id,
          floorIndex: fi,
          rx,
          ry: fy + 0.08,
          rz,
          width: roomSpan,
          depth: bDepth
        };
        teleportTargets.push({ label: `  ↳ ${b.name} / ${rm.name}`, x: rx, y: fy, z: rz + Math.min(2.8, bDepth / 2 - 0.8) });

        // Invisible room floor collider plane for accurate Top-Down & Move raycasting
        const hitFloor = new THREE.Mesh(
          new THREE.PlaneGeometry(roomSpan, bDepth),
          new THREE.MeshBasicMaterial({ visible: false })
        );
        hitFloor.rotation.x = -Math.PI / 2;
        hitFloor.position.set(rx, fy + 0.085, rz);
        hitFloor.userData.roomMeta = roomLayoutMeta[rm.id];
        scene.add(hitFloor);
        floorHitTargets.push(hitFloor);

        const masas = rm.masas || [];
        const dolaps = rm.dolaps || [];
        masas.forEach((ms, mi) => {
          const dx = ms.x !== undefined ? ms.x : (mi - (masas.length - 1) / 2) * 2.1;
          const dy = ms.y !== undefined ? ms.y : 0;
          const dz = ms.z !== undefined ? ms.z : -1.4;
          const drot = ms.rot_y || 0;
          const mId = ms.model_id || "masa-yonetici";
          const mMat = ms.material || "ceviz";
          let deskGroup;
          let hitMesh;
          if (window.buildFurnitureMesh) {
            deskGroup = window.buildFurnitureMesh(mId, mMat, ms, {});
            deskGroup.position.set(rx + dx, fy + 0.08 + dy, rz + dz);
            deskGroup.rotation.y = (drot * Math.PI) / 180;
            scene.add(deskGroup);
            hitMesh = deskGroup.userData.hitMesh || deskGroup;
          } else {
            hitMesh = addOfficeDesk(rx + dx, fy + 0.08 + dy, rz + dz, `${roomTitle} (${ms.name})`, ms.id);
            deskGroup = hitMesh.parent;
          }
          hitMesh.userData = {
            kind: "masa",
            targetId: ms.id,
            label: `${roomTitle} (${ms.name}) (Otur & Yaz)`,
            sitPos: { x: rx + dx, y: fy + 0.08 + dy, z: rz + dz + 0.95 }
          };
          clickTargets.push(hitMesh);

          const mHeight = ms.height || 0.75;
          const topPlane = new THREE.Mesh(
            new THREE.PlaneGeometry(ms.width || 1.8, ms.depth || 1.0),
            new THREE.MeshBasicMaterial({ visible: false })
          );
          topPlane.rotation.x = -Math.PI / 2;
          topPlane.position.y = mHeight + 0.01;
          topPlane.userData.deskTarget = {
            roomId: rm.id,
            supportId: ms.id,
            rx,
            ry: fy + 0.08,
            rz,
            height: mHeight
          };
          deskGroup.add(topPlane);
          tableHitTargets.push(topPlane);

          deskGroup.userData.movable = {
            itemKind: "masa",
            itemId: ms.id,
            name: ms.name,
            roomId: rm.id,
            floorIndex: fi,
            modelId: mId,
            material: mMat,
            surface: "floor",
            supportId: null,
            width: ms.width || 1.8,
            depth: ms.depth || 1.0,
            height: mHeight,
            x: dx,
            y: dy,
            z: dz,
            rotY: drot
          };
          movableGroups.push(deskGroup);
          archLayers.floorItems.push({ obj: deskGroup, floorIndex: fi });
        });

        dolaps.forEach((dl, di) => {
          const dx = dl.x !== undefined ? dl.x : (masas.length ? 1.5 : (di - (dolaps.length - 1) / 2) * 1.6);
          const dy = dl.y !== undefined ? dl.y : 0;
          const dz = dl.z !== undefined ? dl.z : (masas.length ? -3.3 : -1.5);
          const drot = dl.rot_y || 0;
          const dId = dl.model_id || "dolap-arsiv";
          const dMat = dl.material || "antrasit";
          let cabGroup;
          let hitMesh;
          if (window.buildFurnitureMesh) {
            cabGroup = window.buildFurnitureMesh(dId, dMat, dl, {});
            cabGroup.position.set(rx + dx, fy + 0.08 + dy, rz + dz);
            cabGroup.rotation.y = (drot * Math.PI) / 180;
            scene.add(cabGroup);
            hitMesh = cabGroup.userData.hitMesh || cabGroup;
          } else {
            hitMesh = addCabinet(rx + dx, fy + 0.08 + dy, rz + dz, `${roomTitle} (${dl.name})`, dl.id);
            cabGroup = hitMesh.parent;
          }
          hitMesh.userData = { kind: "dolap", targetId: dl.id, label: `${roomTitle} (${dl.name}) (Dolabı Aç)` };
          clickTargets.push(hitMesh);
          cabGroup.userData.movable = {
            itemKind: "dolap",
            itemId: dl.id,
            name: dl.name,
            roomId: rm.id,
            floorIndex: fi,
            modelId: dId,
            material: dMat,
            surface: "floor",
            supportId: null,
            width: dl.width || 1.3,
            depth: dl.depth || 0.65,
            height: dl.height || 2.0,
            x: dx,
            y: dy,
            z: dz,
            rotY: drot
          };
          movableGroups.push(cabGroup);
          archLayers.floorItems.push({ obj: cabGroup, floorIndex: fi });
        });

        (rm.evraks || []).forEach((ev) => {
          const eg = window.buildFurnitureMesh
            ? window.buildFurnitureMesh(ev.model_id || "evrak-yaprak", ev.material || "beyaz", ev, {})
            : new THREE.Group();
          eg.position.set(rx + (ev.x || 0), fy + 0.08 + (ev.y || 0.75), rz + (ev.z || 0));
          eg.rotation.y = ((ev.rot_y || 0) * Math.PI) / 180;
          scene.add(eg);
          const eh = eg.userData.hitMesh || eg;
          eh.userData = { kind: "evrak", targetId: ev.id, label: `${ev.name} (Evrak)` };
          clickTargets.push(eh);
          eg.userData.movable = {
            itemKind: "evrak",
            itemId: ev.id,
            name: ev.name,
            roomId: rm.id,
            floorIndex: fi,
            modelId: ev.model_id || "evrak-yaprak",
            material: ev.material || "beyaz",
            surface: "tabletop",
            supportId: ev.support_id || null,
            width: ev.width || 0.35,
            depth: ev.depth || 0.28,
            height: ev.height || 0.05,
            x: ev.x || 0,
            y: ev.y || 0.75,
            z: ev.z || 0,
            rotY: ev.rot_y || 0
          };
          movableGroups.push(eg);
          archLayers.floorItems.push({ obj: eg, floorIndex: fi });
        });

        roomLayoutMeta[rm.id].bounds = { minX: rx - roomSpan / 2 + 0.4, maxX: rx + roomSpan / 2 - 0.4, minZ: bz + fp.min_z + 0.5, maxZ: bz + fp.max_z - 0.8 };
        roomLayoutMeta[rm.id].mainMasaId = rm.main_masa_id || null;
        syncRoomPresence(rm.id, rm.agents || []);

        (rm.decor || []).forEach((dec) => {
          const dg = addDecorMesh(rx, fy + 0.08, rz, dec);
          dg.userData.movable = {
            itemKind: "decor",
            itemId: dec.id,
            name: dec.name || dec.label || dec.type,
            roomId: rm.id,
            floorIndex: fi,
            modelId: dec.model_id || dec.type,
            material: dec.material || "ceviz",
            surface: dec.surface || "floor",
            supportId: dec.support_id || null,
            width: dec.width || 0.8,
            depth: dec.depth || 0.6,
            height: dec.height || 0.9,
            x: dec.x || 0,
            y: dec.y || 0,
            z: dec.z || 0,
            rotY: dec.rot_y || 0
          };
          movableGroups.push(dg);
          archLayers.floorItems.push({ obj: dg, floorIndex: fi });
          if ((dec.model_id || dec.type) === "gorev-panosu" && dg.userData.hitMesh) {
            const hit = dg.userData.hitMesh;
            Object.assign(hit.userData, { kind: "gorev_panosu", targetId: dec.id, label: `${rm.name}: Görev Panosu (Aç)` });
            clickTargets.push(hit);
            taskBoards.push({ id: dec.id, room: rm.id, group: dg });
          }
        });

        const rLabel = makeLabelSprite(rm.name, "#5eead4");
        rLabel.scale.set(2.4, 0.55, 1);
        rLabel.position.set(rx, fy + 2.55, rz - 1.2);
        scene.add(rLabel);
        archLayers.ceilings.push({ mesh: rLabel, floorIndex: fi });
      });
    });

    if (isSaray) {
      const dome = new THREE.Mesh(
        new THREE.ConeGeometry(Math.max(3.4, Math.min(bWidth, bDepth) * 0.4), 2.5, 12),
        new THREE.MeshStandardMaterial({ color: 0xfbbf24, metalness: 0.35, roughness: 0.35 })
      );
      dome.position.set(bx + fpCx, floors.length * 3.8 + 1.35, bz + fpCz);
      scene.add(dome);
      archLayers.roofs.push(dome);
    } else {
      const roof = new THREE.Mesh(
        new THREE.ConeGeometry(Math.max(bWidth, bDepth) * 0.58, 2.2, 4),
        new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.8 })
      );
      roof.rotation.y = Math.PI / 4;
      roof.position.set(bx + fpCx, floors.length * 3.8 + 1.2, bz + fpCz);
      scene.add(roof);
      archLayers.roofs.push(roof);
    }
  });

  // Varied Trees, Bushes & Grass Tufts (strictly outside building footprints, roads & river)
  const { isClearNature, addVariedTree } = createNature({ scene, bFootprints });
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

  // Camera, Cutaway & Sims Build Mode State
  const cameraState = createCameraState(savedView, buildingRecords[0]);
  let { camMode, activeTopFloor, wallViewMode, hideRoof, topdownZoom, topdownTarget } = cameraState;
  let yaw = 0, pitch = -0.05, tpsDist = 5.4;
  let velY = 0;
  const keys = {};
  let dragging = false, moved = false, px = 0, py = 0;
  let hoveredTarget = null;
  const dom = renderer.domElement;

  const hudFps = document.getElementById("hud-fps-btn");
  const hudTps = document.getElementById("hud-tps-btn");
  const hudTop = document.getElementById("hud-top-btn");
  const hudRoof = document.getElementById("hud-roof-btn");
  const hudCut = document.getElementById("hud-cutaway-btn");
  const hudFull = document.getElementById("hud-fullwall-btn");
  const hudFloorDown = document.getElementById("hud-floor-down");
  const hudFloorUp = document.getElementById("hud-floor-up");
  const hudFloorLbl = document.getElementById("hud-floor-label");
  const hudEditBldg = document.getElementById("hud-edit-building");
  const hudEditMove = document.getElementById("hud-edit-move");
  const hudRotateBtn = document.getElementById("hud-rotate-btn");
  const hudOpenCat = document.getElementById("hud-open-catalog");
  const hudEditCancel = document.getElementById("hud-edit-cancel");
  const editBanner = document.getElementById("twin3d-edit-banner");

  let editMode = null; // null | "building" | "move"
  const buildingHandleGroup = new THREE.Group();
  scene.add(buildingHandleGroup);
  const cornerHandleMeshes = [];
  let activeEditBuilding = null;
  let activeCornerDrag = null;
  let draftFloorplan = null;
  let previewBoxGroup = null;
  let previewFillMesh = null;
  let previewWireLine = null;
  let previewValid = true;
  let previewReason = "";
  let validateTimer = null;
  let validateSeq = 0;
  let lastValidatedKey = "";
  window.__distraDragMetrics = window.__distraDragMetrics || {
    dragFrames: 0,
    validateCalls: 0,
    lastValidateMs: 0,
    lastPreviewMs: 0
  };

  function maxFloorsCount() {
    return Math.max(1, ...buildingRecords.map(b => b.floorsCount || 1));
  }

  function applyViewVisibility() {
    const isTop = camMode === "topdown";
    const hideRoofsNow = isTop ? true : !hideRoof; // in FPS/TPS keep roof visible unless explicitly hidden? No: show roofs in FPS/TPS, hide in topdown when hideRoof!
    const roofsVisible = isTop ? !hideRoof : true;
    archLayers.roofs.forEach(r => { r.visible = roofsVisible; });
    archLayers.ceilings.forEach(c => {
      c.mesh.visible = isTop ? (c.floorIndex < activeTopFloor) : true;
    });
    archLayers.floorItems.forEach(it => {
      it.obj.visible = isTop ? (it.floorIndex <= activeTopFloor) : true;
    });
    archLayers.walls.forEach(w => {
      const vis = isTop ? (w.floorIndex <= activeTopFloor) : true;
      w.mesh.visible = vis;
      if (isTop && wallViewMode === "cutaway" && w.floorIndex === activeTopFloor) {
        const fy = w.floorIndex * 3.8 + 0.08;
        w.mesh.scale.y = 0.25;
        w.mesh.position.y = fy + (w.baseH * 0.25) / 2;
      } else {
        w.mesh.scale.y = 1;
        w.mesh.position.y = w.baseY;
      }
    });

    if (hudFloorLbl) hudFloorLbl.textContent = `Kat ${activeTopFloor + 1}`;
    if (hudRoof) hudRoof.classList.toggle("active", hideRoof);
    if (hudCut) hudCut.classList.toggle("active", wallViewMode === "cutaway");
    if (hudFull) hudFull.classList.toggle("active", wallViewMode === "full");
  }

  function updateHudButtons() {
    if (hudFps) hudFps.classList.toggle("active", camMode === "fps");
    if (hudTps) hudTps.classList.toggle("active", camMode === "tps");
    if (hudTop) hudTop.classList.toggle("active", camMode === "topdown");
    if (hudEditBldg) hudEditBldg.classList.toggle("active", editMode === "building");
    if (hudEditMove) hudEditMove.classList.toggle("active", editMode === "move");
    if (hudEditCancel) hudEditCancel.style.display = editMode ? "inline-block" : "none";
  }

  window.__distraSetCamMode = (mode) => setCamMode(mode);
  function setCamMode(mode) {
    camMode = mode;
    savedView.camMode = mode;
    if (typeof window.updateViewCycleButton === "function") window.updateViewCycleButton();
    const isFps = mode === "fps";
    const isTop = mode === "topdown";
    avatarGroup.visible = !isFps;
    crosshairEl.style.display = isFps ? "block" : "none";
    btnTps.style.borderColor = mode === "tps" ? "var(--accent)" : "var(--border)";
    btnTps.style.color = mode === "tps" ? "var(--accent)" : "var(--text)";
    btnFps.style.borderColor = isFps ? "var(--accent)" : "var(--border)";
    btnFps.style.color = isFps ? "var(--accent)" : "var(--text)";
    if (isFps && pitch < -0.6) pitch = -0.05;
    if (isTop && document.pointerLockElement === dom && document.exitPointerLock) {
      document.exitPointerLock();
    }
    if (isTop) {
      let nearest = buildingRecords[0] || null;
      let bestD = 9999;
      buildingRecords.forEach(b => {
        const d = Math.hypot(playerRig.position.x - b.bx, playerRig.position.z - b.bz);
        if (d < bestD) { bestD = d; nearest = b; }
      });
      if (nearest && !savedView.topdownTarget) {
        topdownTarget = { x: nearest.bx, z: nearest.bz };
        savedView.topdownTarget = topdownTarget;
      }
    }
    applyViewVisibility();
    updateHudButtons();
  }

  function clearBuildingHandles() {
    clearTimeout(validateTimer);
    validateSeq += 1;
    lastValidatedKey = "";
    buildingHandleGroup.traverse(obj => {
      if (obj.geometry && typeof obj.geometry.dispose === "function") obj.geometry.dispose();
      if (obj.material && typeof obj.material.dispose === "function") obj.material.dispose();
    });
    while (buildingHandleGroup.children.length) {
      buildingHandleGroup.remove(buildingHandleGroup.children[0]);
    }
    cornerHandleMeshes.length = 0;
    previewBoxGroup = null;
    previewFillMesh = null;
    previewWireLine = null;
    activeCornerDrag = null;
    draftFloorplan = null;
  }

  function refreshBuildingPreviewVisual(rec, fp, valid, reasonText) {
    const t0 = performance.now();
    const w = Math.max(0.5, fp.max_x - fp.min_x);
    const d = Math.max(0.5, fp.max_z - fp.min_z);
    const cx = rec.bx + (fp.min_x + fp.max_x) / 2;
    const cz = rec.bz + (fp.min_z + fp.max_z) / 2;
    const fy = activeTopFloor * 3.8 + 0.18;
    const col = valid ? 0x4ade80 : 0xf87171;

    if (!previewBoxGroup || !previewFillMesh || !previewWireLine) {
      const grp = new THREE.Group();
      previewFillMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.28, side: THREE.DoubleSide })
      );
      previewFillMesh.rotation.x = -Math.PI / 2;
      previewWireLine = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 3.6, 1)),
        new THREE.LineBasicMaterial({ color: col })
      );
      grp.add(previewFillMesh, previewWireLine);
      buildingHandleGroup.add(grp);
      previewBoxGroup = grp;
    }

    previewFillMesh.scale.set(w, d, 1);
    previewFillMesh.position.set(cx, fy + 0.04, cz);
    previewFillMesh.material.color.setHex(col);
    previewWireLine.scale.set(w, 1, d);
    previewWireLine.position.set(cx, fy + 1.8, cz);
    previewWireLine.material.color.setHex(col);

    // Position the 4 corner handles accurately
    const corners = [
      ["nw", rec.bx + fp.min_x, rec.bz + fp.min_z],
      ["ne", rec.bx + fp.max_x, rec.bz + fp.min_z],
      ["sw", rec.bx + fp.min_x, rec.bz + fp.max_z],
      ["se", rec.bx + fp.max_x, rec.bz + fp.max_z]
    ];
    if (cornerHandleMeshes.length === 4) {
      corners.forEach(([tag, hx, hz], idx) => {
        cornerHandleMeshes[idx].position.set(hx, fy + 1.4, hz);
        cornerHandleMeshes[idx].material.color.setHex(valid ? 0xfbbf24 : 0xf87171);
      });
    }
    if (editBanner) {
      editBanner.style.display = "block";
      editBanner.style.borderColor = valid ? "#4ade80" : "#f87171";
      editBanner.textContent = `Bina Düzenle (${rec.name}): ${w.toFixed(1)}m × ${d.toFixed(1)}m — ${reasonText || (valid ? "Köşeleri sürükleyip bırakın" : "Geçersiz boyut")}`;
    }
    if (window.__distraDragMetrics) {
      window.__distraDragMetrics.lastPreviewMs = Number((performance.now() - t0).toFixed(3));
    }
  }

  function startBuildingEdit() {
    clearBuildingHandles();
    if (typeof window.__distraCancelItemMove === "function") window.__distraCancelItemMove();
    editMode = "building";
    if (camMode !== "topdown") setCamMode("topdown");

    let targetB = buildingRecords[0] || null;
    let bestD = 9999;
    buildingRecords.forEach(b => {
      const d = Math.hypot(topdownTarget.x - b.bx, topdownTarget.z - b.bz);
      if (d < bestD) { bestD = d; targetB = b; }
    });
    if (!targetB) {
      alert("Düzenlenecek bina bulunamadı.");
      editMode = null;
      updateHudButtons();
      return;
    }
    activeEditBuilding = targetB;
    draftFloorplan = { ...targetB.fp };
    previewValid = true;
    previewReason = "Köşe tutamacını sürükleyip bırakın";
    const fy = activeTopFloor * 3.8 + 0.18;
    const cornerDefs = [
      ["nw", targetB.bx + draftFloorplan.min_x, targetB.bz + draftFloorplan.min_z],
      ["ne", targetB.bx + draftFloorplan.max_x, targetB.bz + draftFloorplan.min_z],
      ["sw", targetB.bx + draftFloorplan.min_x, targetB.bz + draftFloorplan.max_z],
      ["se", targetB.bx + draftFloorplan.max_x, targetB.bz + draftFloorplan.max_z]
    ];
    cornerDefs.forEach(([tag, hx, hz]) => {
      const hMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.75, 1.4, 0.75),
        new THREE.MeshBasicMaterial({ color: 0xfbbf24 })
      );
      hMesh.position.set(hx, fy + 1.4, hz);
      hMesh.userData.cornerTag = tag;
      buildingHandleGroup.add(hMesh);
      cornerHandleMeshes.push(hMesh);
    });
    refreshBuildingPreviewVisual(targetB, draftFloorplan, true, previewReason);
    updateHudButtons();
  }

  function cancelEditMode() {
    clearBuildingHandles();
    activeEditBuilding = null;
    if (typeof window.__distraCancelItemMove === "function") window.__distraCancelItemMove();
    editMode = null;
    if (editBanner) editBanner.style.display = "none";
    updateHudButtons();
  }

  setCamMode(camMode);

  btnTps.onclick = () => setCamMode("tps");
  btnFps.onclick = () => setCamMode("fps");
  if (hudFps) hudFps.onclick = () => setCamMode("fps");
  if (hudTps) hudTps.onclick = () => setCamMode("tps");
  if (hudTop) hudTop.onclick = () => setCamMode(camMode === "topdown" ? "fps" : "topdown");
  if (hudRoof) hudRoof.onclick = () => {
    hideRoof = !hideRoof;
    savedView.hideRoof = hideRoof;
    applyViewVisibility();
  };
  if (hudCut) hudCut.onclick = () => {
    wallViewMode = "cutaway";
    savedView.wallViewMode = "cutaway";
    applyViewVisibility();
  };
  if (hudFull) hudFull.onclick = () => {
    wallViewMode = "full";
    savedView.wallViewMode = "full";
    applyViewVisibility();
  };
  if (hudFloorDown) hudFloorDown.onclick = () => {
    activeTopFloor = Math.max(0, activeTopFloor - 1);
    savedView.activeTopFloor = activeTopFloor;
    applyViewVisibility();
  };
  if (hudFloorUp) hudFloorUp.onclick = () => {
    activeTopFloor = Math.min(maxFloorsCount() - 1, activeTopFloor + 1);
    savedView.activeTopFloor = activeTopFloor;
    applyViewVisibility();
  };
  if (hudEditBldg) hudEditBldg.onclick = () => {
    if (editMode === "building") cancelEditMode();
    else startBuildingEdit();
  };
  if (hudOpenCat) hudOpenCat.onclick = () => document.getElementById("btn-decor-3d").click();
  if (hudEditCancel) hudEditCancel.onclick = cancelEditMode;

  // Interactive 3D Item Move, Rotate & Catalog Placement Controller (#9)
  let moveState = null;
  let moveValidateTimer = null;

  function cleanupMoveGhost() {
    clearTimeout(moveValidateTimer);
    if (moveState) {
      if (moveState.ghostGroup) scene.remove(moveState.ghostGroup);
      if (moveState.footprintRing) scene.remove(moveState.footprintRing);
      if (moveState.origGroup) moveState.origGroup.visible = true;
      moveState = null;
    }
  }
  window.__distraCancelItemMove = cleanupMoveGhost;

  function setGhostVisualValidity(valid) {
    if (!moveState || !moveState.footprintRing) return;
    const col = valid ? 0x4ade80 : 0xf87171;
    moveState.footprintRing.material.color.setHex(col);
    if (moveState.ghostGroup) {
      moveState.ghostGroup.traverse(obj => {
        if (obj.isMesh && obj.material && obj.material.emissive) {
          obj.material.emissive.setHex(valid ? 0x065f46 : 0x7f1d1d);
          obj.material.emissiveIntensity = 0.45;
        }
      });
    }
  }

  function buildMoveGhost(stateObj) {
    if (stateObj.ghostGroup) scene.remove(stateObj.ghostGroup);
    if (stateObj.footprintRing) scene.remove(stateObj.footprintRing);
    const spec = {
      width: stateObj.width || 1.0,
      depth: stateObj.depth || 0.8,
      height: stateObj.height || 0.8,
      node_type: stateObj.itemKind === "masa" || stateObj.itemKind === "dolap" ? stateObj.itemKind : null
    };
    const g = window.buildFurnitureMesh
      ? window.buildFurnitureMesh(stateObj.modelId, stateObj.material, spec, { ghost: true })
      : new THREE.Mesh(new THREE.BoxGeometry(spec.width, spec.height, spec.depth), new THREE.MeshBasicMaterial({ color: 0x4ade80, wireframe: true }));
    const ring = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(spec.width, 0.08, spec.depth)),
      new THREE.LineBasicMaterial({ color: stateObj.valid ? 0x4ade80 : 0xf87171 })
    );
    scene.add(g);
    scene.add(ring);
    stateObj.ghostGroup = g;
    stateObj.footprintRing = ring;
  }

  function updateMoveBanner() {
    if (!editBanner) return;
    if (editMode !== "move") return;
    editBanner.style.display = "block";
    if (!moveState) {
      editBanner.style.borderColor = "#38bdf8";
      editBanner.textContent = "Eşya Taşıma: Taşımak istediğiniz eşyaya tıklayın [R: 90° Döndür, Esc / Sağ Tık: İptal]";
      return;
    }
    const rm = roomLayoutMeta[moveState.targetRoomId];
    const rmName = rm ? rm.name : "Oda seçin";
    editBanner.style.borderColor = moveState.valid ? "#4ade80" : "#f87171";
    const statusTxt = moveState.valid ? "Tıkla & Bırak" : (moveState.reason || "Geçersiz Konum");
    editBanner.textContent = `${moveState.name} (${rmName} • ${moveState.rotY}°) — ${statusTxt}`;
  }

  function syncGhostPosition() {
    if (!moveState || !moveState.ghostGroup || !moveState.footprintRing) return;
    const rm = roomLayoutMeta[moveState.targetRoomId];
    if (!rm) return;
    const wx = rm.rx + moveState.x;
    const wy = rm.ry + moveState.y;
    const wz = rm.rz + moveState.z;
    const rad = (moveState.rotY * Math.PI) / 180;
    moveState.ghostGroup.position.set(wx, wy, wz);
    moveState.ghostGroup.rotation.y = rad;
    moveState.footprintRing.position.set(wx, wy + 0.05, wz);
    moveState.footprintRing.rotation.y = rad;
    setGhostVisualValidity(moveState.valid);
    updateMoveBanner();
  }

  function triggerMoveValidation() {
    if (!moveState || !moveState.targetRoomId) return;
    const stRef = moveState;
    clearTimeout(moveValidateTimer);
    moveValidateTimer = setTimeout(async () => {
      if (moveState !== stRef) return;
      try {
        const res = await api("/api/gui/layout/item/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            item_kind: stRef.itemKind,
            item_id: stRef.itemId,
            target_room_id: stRef.targetRoomId,
            model_id: stRef.modelId,
            x: stRef.x,
            y: stRef.y,
            z: stRef.z,
            rot_y: stRef.rotY,
            support_id: stRef.supportId
          })
        });
        if (moveState !== stRef) return;
        stRef.valid = !!res.valid;
        stRef.reason = res.reason || "";
        if (res.valid && res.y !== undefined) stRef.y = res.y;
        syncGhostPosition();
      } catch (err) {
        if (moveState === stRef) {
          stRef.valid = false;
          stRef.reason = err.message;
          syncGhostPosition();
        }
      }
    }, 55);
  }

  function startMoveMode() {
    clearBuildingHandles();
    activeEditBuilding = null;
    cleanupMoveGhost();
    editMode = "move";
    updateHudButtons();
    updateMoveBanner();
  }

  window.__distraStartCatalogPreview = function startCatalogPreview(spec, matKey) {
    clearBuildingHandles();
    activeEditBuilding = null;
    cleanupMoveGhost();
    editMode = "move";
    const nearRm = findNearestRoom();
    moveState = {
      mode: "place",
      itemKind: spec.node_type || "decor",
      itemId: null,
      name: spec.label,
      roomId: nearRm ? nearRm.id : null,
      targetRoomId: nearRm ? nearRm.id : null,
      modelId: spec.model_id,
      material: matKey || spec.default_material,
      surface: spec.surface || "floor",
      width: spec.width || 0.8,
      depth: spec.depth || 0.6,
      height: spec.height || 0.8,
      x: 0,
      y: spec.surface === "wall" ? 2.0 : 0,
      z: spec.surface === "wall" ? -4.0 : 0.4,
      rotY: 0,
      supportId: null,
      origGroup: null,
      valid: false,
      reason: "Hedef oda veya masa üzerine getirin"
    };
    buildMoveGhost(moveState);
    if (moveState.targetRoomId) {
      syncGhostPosition();
      triggerMoveValidation();
    } else {
      updateMoveBanner();
    }
    updateHudButtons();
  };

  function pickMovableFromRay(rc) {
    const hits = rc.intersectObjects(movableGroups, true);
    if (!hits.length) return false;
    let obj = hits[0].object;
    while (obj && !obj.userData.movable) obj = obj.parent;
    if (!obj || !obj.userData.movable) return false;
    const mv = obj.userData.movable;
    cleanupMoveGhost();
    moveState = {
      mode: "move",
      ...mv,
      targetRoomId: mv.roomId,
      origGroup: obj,
      valid: true,
      reason: "Yeni konuma tıklayın [R: Döndür]"
    };
    obj.visible = false;
    buildMoveGhost(moveState);
    syncGhostPosition();
    updateMoveBanner();
    return true;
  }

  function updateMovePreviewAtPointer(e) {
    if (!moveState) return;
    const rc = pointerToRay(e);
    if (moveState.surface === "tabletop") {
      const tHits = rc.intersectObjects(tableHitTargets, false);
      if (tHits.length) {
        const dt = tHits[0].object.userData.deskTarget;
        const rm = roomLayoutMeta[dt.roomId];
        if (rm) {
          moveState.targetRoomId = dt.roomId;
          moveState.supportId = dt.supportId;
          moveState.x = Math.round((tHits[0].point.x - rm.rx) * 10) / 10;
          moveState.y = dt.height;
          moveState.z = Math.round((tHits[0].point.z - rm.rz) * 10) / 10;
          syncGhostPosition();
          triggerMoveValidation();
          return;
        }
      }
      const fHits = rc.intersectObjects(floorHitTargets, false);
      if (fHits.length) {
        const rm = fHits[0].object.userData.roomMeta;
        moveState.targetRoomId = rm.id;
        moveState.supportId = null;
        moveState.x = Math.round((fHits[0].point.x - rm.rx) * 5) / 5;
        moveState.y = 0;
        moveState.z = Math.round((fHits[0].point.z - rm.rz) * 5) / 5;
        moveState.valid = false;
        moveState.reason = "Masaüstü nesnesi yalnızca masa yüzeyine konabilir.";
        syncGhostPosition();
      }
      return;
    }

    const fHits = rc.intersectObjects(floorHitTargets, false);
    if (!fHits.length) return;
    const rm = fHits[0].object.userData.roomMeta;
    moveState.targetRoomId = rm.id;
    moveState.supportId = null;
    if (moveState.surface === "wall") {
      moveState.x = Math.max(-rm.width / 2 + 0.75, Math.min(rm.width / 2 - 0.75, Math.round((fHits[0].point.x - rm.rx) * 5) / 5));
      moveState.z = Math.round((-rm.depth / 2 + 0.12) * 10) / 10;
      moveState.y = 2.0;
    } else {
      moveState.x = Math.round((fHits[0].point.x - rm.rx) * 5) / 5;
      moveState.z = Math.round((fHits[0].point.z - rm.rz) * 5) / 5;
      moveState.y = 0;
    }
    syncGhostPosition();
    triggerMoveValidation();
  }

  function rotateActiveItem() {
    if (!moveState) return;
    moveState.rotY = (moveState.rotY + 90) % 360;
    syncGhostPosition();
    triggerMoveValidation();
  }

  async function commitActiveMove() {
    if (!moveState || !moveState.targetRoomId) return;
    const stRef = moveState;
    try {
      const val = await api("/api/gui/layout/item/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          item_kind: stRef.itemKind,
          item_id: stRef.itemId,
          target_room_id: stRef.targetRoomId,
          model_id: stRef.modelId,
          x: stRef.x,
          y: stRef.y,
          z: stRef.z,
          rot_y: stRef.rotY,
          support_id: stRef.supportId
        })
      });
      if (!val.valid) {
        stRef.valid = false;
        stRef.reason = val.reason || "Geçersiz yerleştirme.";
        syncGhostPosition();
        return;
      }
      if (stRef.mode === "place") {
        await api("/api/gui/layout/item/place", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            room_id: stRef.targetRoomId,
            model_id: stRef.modelId,
            material: stRef.material,
            x: stRef.x,
            y: val.y !== undefined ? val.y : stRef.y,
            z: stRef.z,
            rot_y: stRef.rotY,
            support_id: stRef.supportId,
            actor: state.actor
          })
        });
      } else {
        await api("/api/gui/layout/item/move", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            item_kind: stRef.itemKind,
            item_id: stRef.itemId,
            target_room_id: stRef.targetRoomId,
            x: stRef.x,
            y: val.y !== undefined ? val.y : stRef.y,
            z: stRef.z,
            rot_y: stRef.rotY,
            support_id: stRef.supportId,
            actor: state.actor
          })
        });
      }
      cleanupMoveGhost();
      editMode = null;
      if (editBanner) editBanner.style.display = "none";
      render3DTwin();
    } catch (err) {
      stRef.valid = false;
      stRef.reason = err.message;
      syncGhostPosition();
    }
  }

  if (hudEditMove) hudEditMove.onclick = () => {
    if (editMode === "move") cancelEditMode();
    else startMoveMode();
  };
  if (hudRotateBtn) hudRotateBtn.onclick = rotateActiveItem;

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

  if (window.__distraScene) {
    // Sit at a desk by node id, as pressing E at it would (#46 end-to-end tests).
    window.__distraScene.desks = () => clickTargets.filter(t => t.userData.kind === "masa").map(t => t.userData.targetId);
    window.__distraScene.openDesk = (nodeId) => {
      const t = clickTargets.find(c => c.userData.kind === "masa" && c.userData.targetId === nodeId);
      if (!t) return false;
      openDeskModal(t);
      return true;
    };
  }
  const { openDeskModal } = createDeskModal({
    dom, deskModal, remoteVisit,
    setSeat(position) {
      sittingAt = position;
      if (position) {
        playerRig.position.set(position.x, position.y, position.z);
        yaw = 0;
        pitch = -0.15;
      }
    },
  });

  const { compModal, greetCompanion, openAgentGreetModal, isFollowing } = createCompanionModal({ dom });
  const infoModal = document.getElementById("twin3d-info-modal");
  document.getElementById("btn-info-3d").onclick = () => {
    if (document.pointerLockElement === dom) document.exitPointerLock();
    infoModal.style.display = infoModal.style.display === "block" ? "none" : "block";
  };
  document.getElementById("close-info-3d").onclick = () => { infoModal.style.display = "none"; };
  document.getElementById("btn-desktop-3d").onclick = () => { infoModal.style.display = "none"; document.getElementById("exit-3d-btn").click(); };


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
      greetCompanion();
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
    if (target.userData.kind === "gorev_panosu") {
      if (window.openGorevPanosu) window.openGorevPanosu(target.userData.targetId, {
        onChange: (pano) => {
          const b = taskBoards.find(t => t.id === target.userData.targetId);
          const face = b && b.group.getObjectByName("gorev-panosu-yuz");
          if (face && window.taskBoardTexture) {
            face.material.map.dispose();
            face.material.map = window.taskBoardTexture(pano);
            face.material.needsUpdate = true;
          }
        },
      });
      return;
    }
    if (target.userData.kind === "transit_stop") {
      openTransitModal3D();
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
      if (editMode) { cancelEditMode(); return; }
      if (infoModal.style.display === "block") { infoModal.style.display = "none"; return; }
      if (document.getElementById("twin3d-bag-modal").style.display === "block") { document.getElementById("twin3d-bag-modal").style.display = "none"; return; }
      if (transitModal && transitModal.style.display === "block") { transitModal.style.display = "none"; return; }
      if (mapExpanded) { toggleMapSize(); return; }
      if (compModal.style.display === "block") { compModal.style.display = "none"; return; }
      if (sittingAt) { sittingAt = null; deskModal.style.display = "none"; return; }
    }
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
    const k = e.key.toLowerCase();
    keys[k] = true;
    if (k === "i") document.getElementById("btn-info-3d").click();
    if (k === "c") fishing.fishHud.click();
    if (k === "m") document.getElementById("exit-3d-btn").click();
    if (k === "v") setCamMode(camMode === "tps" ? "fps" : "tps");
    if (k === "u") setCamMode(camMode === "topdown" ? "fps" : "topdown");
    if (k === "x") { if (editMode === "move") cancelEditMode(); else startMoveMode(); }
    if (k === "r" && editMode === "move" && moveState) rotateActiveItem();
    if (k === "f") document.getElementById("btn-fullscreen-3d").click();
    if (k === "t") document.getElementById("btn-teleport-3d").click();
    if (k === "b") document.getElementById("btn-decor-3d").click();
    if (k === "g") document.getElementById("btn-companion-3d").click();
    if (k === "h") fishing.toggleFishing();
    if (k === "e" && hoveredTarget && !editMode) openTarget(hoveredTarget);
    if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(k)) e.preventDefault();
  };
  const onKeyUp = (e) => { keys[e.key.toLowerCase()] = false; };
  let lastFreeX = null, lastFreeY = null;
  const pointerButton = document.getElementById("btn-pointer-lock");
  function pointerStatus() {
    pointerButton.textContent = document.pointerLockElement === dom ? "Fare kilitli · Esc" : "Fareyi kilitle";
  }
  function lockPointer() {
    if (editMode || camMode === "topdown" || !dom.requestPointerLock || document.pointerLockElement === dom) return;
    try {
      const result = dom.requestPointerLock();
      if (result && result.catch) result.catch(() => { pointerButton.textContent = "Fareyi kilitle (tekrar dene)"; });
    } catch (_) { pointerButton.textContent = "Fareyi kilitle (tekrar dene)"; }
  }
  pointerButton.onclick = lockPointer;
  document.addEventListener("pointerlockchange", pointerStatus);
  pointerStatus();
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

  function pointerToRay(e) {
    const rect = dom.getBoundingClientRect();
    const mouse = document.pointerLockElement === dom
      ? new THREE.Vector2(0, 0)
      : new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(mouse, camera);
    return rc;
  }

  function intersectFloorPlane(e, planeY) {
    const rc = pointerToRay(e);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -planeY);
    const pt = new THREE.Vector3();
    return rc.ray.intersectPlane(plane, pt) ? pt : null;
  }

  dom.addEventListener("mouseenter", () => { lastFreeX = null; lastFreeY = null; });
  const onMouseDown = (e) => {
    if (editMode === "building" && e.button === 0 && cornerHandleMeshes.length) {
      const rc = pointerToRay(e);
      const hits = rc.intersectObjects(cornerHandleMeshes);
      if (hits.length) {
        activeCornerDrag = { tag: hits[0].object.userData.cornerTag };
        dragging = true;
        moved = true;
        px = e.clientX; py = e.clientY;
        return;
      }
    }
    dragging = true; moved = false; px = e.clientX; py = e.clientY;
  };
  const onMouseUp = async () => {
    if (editMode === "building" && activeCornerDrag && activeEditBuilding && draftFloorplan) {
      clearTimeout(validateTimer);
      validateSeq += 1;
      const dragRef = activeEditBuilding;
      const fp = { ...draftFloorplan };
      activeCornerDrag = null;
      dragging = false;
      try {
        const val = await api("/api/gui/layout/building/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            building_id: dragRef.id,
            min_x: fp.min_x,
            max_x: fp.max_x,
            min_z: fp.min_z,
            max_z: fp.max_z
          })
        });
        if (!val.valid) {
          previewValid = false;
          previewReason = val.reason || "Geçersiz bina boyutu.";
          draftFloorplan = { ...dragRef.fp };
          lastValidatedKey = "";
          refreshBuildingPreviewVisual(dragRef, draftFloorplan, false, previewReason);
          return;
        }
        await api("/api/gui/layout/building/resize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            building_id: dragRef.id,
            min_x: fp.min_x,
            max_x: fp.max_x,
            min_z: fp.min_z,
            max_z: fp.max_z,
            actor: state.actor
          })
        });
        editMode = null;
        if (editBanner) editBanner.style.display = "none";
        render3DTwin();
      } catch (err) {
        draftFloorplan = { ...dragRef.fp };
        lastValidatedKey = "";
        refreshBuildingPreviewVisual(dragRef, draftFloorplan, false, err.message);
      }
      return;
    }
    dragging = false;
  };
  const onMouseMove = (e) => {
    if (document.pointerLockElement === dom) {
      // Clamp large relative movements without abandoning pointer lock.
      const dx = Math.max(-22, Math.min(22, e.movementX));
      const dy = Math.max(-22, Math.min(22, e.movementY));
      yaw -= dx * 0.0017;
      pitch = Math.max(-1.2, Math.min(1.0, pitch - dy * 0.0017));
      return;
    }
    if (anyModalOpen()) { lastFreeX = null; lastFreeY = null; return; }

    if (editMode === "building" && activeCornerDrag && activeEditBuilding && draftFloorplan) {
      const hitPt = intersectFloorPlane(e, activeTopFloor * 3.8 + 0.18);
      if (hitPt) {
        if (window.__distraDragMetrics) window.__distraDragMetrics.dragFrames += 1;
        const lx = Math.round((hitPt.x - activeEditBuilding.bx) * 2) / 2;
        const lz = Math.round((hitPt.z - activeEditBuilding.bz) * 2) / 2;
        const tag = activeCornerDrag.tag;
        if (tag.includes("w")) draftFloorplan.min_x = Math.min(draftFloorplan.max_x - 3.0, lx);
        if (tag.includes("e")) draftFloorplan.max_x = Math.max(draftFloorplan.min_x + 3.0, lx);
        if (tag.includes("n")) draftFloorplan.min_z = Math.min(draftFloorplan.max_z - 3.0, lz);
        if (tag.includes("s")) draftFloorplan.max_z = Math.max(draftFloorplan.min_z + 3.0, lz);
        const key = `${draftFloorplan.min_x},${draftFloorplan.max_x},${draftFloorplan.min_z},${draftFloorplan.max_z}`;
        if (key === lastValidatedKey) return;
        lastValidatedKey = key;
        const w = draftFloorplan.max_x - draftFloorplan.min_x;
        const d = draftFloorplan.max_z - draftFloorplan.min_z;
        const localOk = w >= 6.0 && d >= 5.0;
        previewValid = localOk;
        previewReason = localOk ? "Bırakınca kaydedilir" : "Minimum 6m × 5m gerekir";
        refreshBuildingPreviewVisual(activeEditBuilding, draftFloorplan, previewValid, previewReason);
        clearTimeout(validateTimer);
        const seq = ++validateSeq;
        validateTimer = setTimeout(async () => {
          if (!activeEditBuilding || !draftFloorplan || seq !== validateSeq) return;
          const tv0 = performance.now();
          try {
            if (window.__distraDragMetrics) window.__distraDragMetrics.validateCalls += 1;
            const res = await api("/api/gui/layout/building/validate", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                building_id: activeEditBuilding.id,
                min_x: draftFloorplan.min_x,
                max_x: draftFloorplan.max_x,
                min_z: draftFloorplan.min_z,
                max_z: draftFloorplan.max_z
              })
            });
            if (seq !== validateSeq || !activeEditBuilding || !draftFloorplan) return;
            if (window.__distraDragMetrics) {
              window.__distraDragMetrics.lastValidateMs = Number((performance.now() - tv0).toFixed(3));
            }
            previewValid = !!res.valid;
            previewReason = res.reason || "";
            refreshBuildingPreviewVisual(activeEditBuilding, draftFloorplan, previewValid, previewReason);
          } catch (_) {}
        }, 70);
      }
      return;
    }

    if (editMode === "move" && moveState && !dragging) {
      updateMovePreviewAtPointer(e);
      return;
    }

    if (dragging) {
      moved = true;
      if (camMode === "topdown") {
        const dx = e.clientX - px;
        const dy = e.clientY - py;
        topdownTarget.x -= dx * (topdownZoom * 0.0022);
        topdownTarget.z -= dy * (topdownZoom * 0.0022);
        savedView.topdownTarget = topdownTarget;
        px = e.clientX; py = e.clientY;
        return;
      }
      const dx = Math.max(-28, Math.min(28, e.clientX - px));
      const dy = Math.max(-28, Math.min(28, e.clientY - py));
      yaw -= dx * 0.0038;
      pitch = Math.max(-1.2, Math.min(1.0, pitch - dy * 0.0038));
      px = e.clientX; py = e.clientY;
      return;
    }
    // Free FPS look even if user walked with WASD before clicking/dragging
    if (camMode === "fps" && e.target === dom && !editMode) {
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
    lockPointer();
  };
  const onWheel = (e) => {
    e.preventDefault();
    if (camMode === "topdown") {
      topdownZoom = Math.max(8, Math.min(55, topdownZoom + e.deltaY * 0.015));
      savedView.topdownZoom = topdownZoom;
    } else if (camMode === "tps") {
      tpsDist = Math.max(2.4, Math.min(14, tpsDist + e.deltaY * 0.006));
    }
  };
  const onClick = (e) => {
    if (moved) return;
    if (editMode === "move") {
      if (!moveState) {
        pickMovableFromRay(pointerToRay(e));
      } else {
        commitActiveMove();
      }
      return;
    }
    if (editMode) return;
    const rc = pointerToRay(e);
    const hits = rc.intersectObjects(clickTargets);
    if (hits.length) {
      openTarget(hits[0].object);
    } else if (camMode === "fps") {
      lockPointer();
    }
  };
  const onContextMenu = (e) => {
    if (editMode) {
      e.preventDefault();
      cancelEditMode();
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
  dom.addEventListener("contextmenu", onContextMenu);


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
    let isMoving = false;
    if (camMode === "topdown") {
      const panSpeed = (keys["shift"] ? 18.0 : 10.5) * dt;
      let pxPan = 0, pzPan = 0;
      if (keys["w"] || keys["arrowup"]) pzPan -= 1;
      if (keys["s"] || keys["arrowdown"]) pzPan += 1;
      if (keys["a"] || keys["arrowleft"]) pxPan -= 1;
      if (keys["d"] || keys["arrowright"]) pxPan += 1;
      if (pxPan !== 0 || pzPan !== 0) {
        topdownTarget.x = Math.max(-95, Math.min(95, topdownTarget.x + pxPan * panSpeed));
        topdownTarget.z = Math.max(-95, Math.min(95, topdownTarget.z + pzPan * panSpeed));
        savedView.topdownTarget = topdownTarget;
      }
    } else {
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

      isMoving = !sittingAt && Math.hypot(mx, mz) > 0.001;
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
      if (followLivePose(ag, dt, now)) return;  // a real person sharing their position (#47)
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
    if (isFollowing()) {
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
      if (camMode === "topdown") {
        camera.position.set(
          topdownTarget.x - playerRig.position.x,
          topdownZoom - playerRig.position.y,
          topdownTarget.z + topdownZoom * 0.48 - playerRig.position.z
        );
        camera.lookAt(
          topdownTarget.x,
          activeTopFloor * 3.8,
          topdownTarget.z
        );
      } else if (camMode === "fps") {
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

    fishing.update(now, dt, keys["r"] || dragging);

    // Contextual prompt (hidden when idle so screen stays clean like a game)
    rayHUD.setFromCamera(new THREE.Vector2(0, 0), camera);
    const hits = rayHUD.intersectObjects(clickTargets);
    hoveredTarget = hits.length && hits[0].distance < 12 ? hits[0].object : null;
    const onBridge = Math.abs(playerRig.position.x) < 3.5 && Math.abs(playerRig.position.z + 15) < 4.5;
    if (hoveredTarget) {
      hudEl.style.display = "block";
      hudEl.textContent = `${hoveredTarget.userData.label} [E]`;
    } else if (onBridge && fishing.isIdle()) {
      hudEl.style.display = "block";
      hudEl.textContent = "🌉 Köprüdesin • Olta At [H]";
    } else {
      hudEl.style.display = "none";
    }

    renderer.render(scene, camera);
    if (window.__distraScene) { window.__distraScene.frames += 1; window.__distraScene.ready = true; }
  }

  const activeChatBubbles = new Map();

  window.show3DChatBubble = (actor, text, ttlMs = 7000) => {
    const cleanText = String(text || "").trim();
    if (!cleanText) return;
    const cleanActor = String(actor || "");
    const targetAvatar = agentAvatars.find(
      ag => ag.userData.actor === cleanActor || ag.userData.limbs?.torso?.userData?.label === `AI Personel: ${cleanActor}`
    ) || playerRig;
    const prev = activeChatBubbles.get(targetAvatar);
    if (prev) {
      clearTimeout(prev.timerId);
      targetAvatar.remove(prev.sprite);
      if (prev.sprite.material && prev.sprite.material.map) prev.sprite.material.map.dispose();
      if (prev.sprite.material) prev.sprite.material.dispose();
    }
    const sp = makeChatBubbleSprite(cleanActor, cleanText);
    sp.position.set(0, 2.75, 0);
    targetAvatar.add(sp);
    const timerId = setTimeout(() => {
      targetAvatar.remove(sp);
      if (sp.material && sp.material.map) sp.material.map.dispose();
      if (sp.material) sp.material.dispose();
      activeChatBubbles.delete(targetAvatar);
    }, Math.max(1200, Number(ttlMs) || 7000));
    activeChatBubbles.set(targetAvatar, { sprite: sp, timerId });
  };

  // Spawn in a real room, so a newly connected person immediately joins presence.
  // A host starts in the public entrance when available, and a visitor in the arrival room.
  const existingRoom = map.flatMap(b => b.floors.flatMap(f => f.rooms))
    .find(r => (r.agents || []).some(a => a.actor === viewerActor));
  const publicEntrance = map.flatMap(b => b.floors.flatMap(f => f.rooms))
    .find(r => r.name === "giris");
  const spawnId = remoteVisit?.active ? (existingRoom?.id || remoteVisit.remote_oda?.id)
    : (existingRoom?.id || publicEntrance?.id || data.active_oda?.id);
  const spawnRoom = roomLayoutMeta[spawnId];
  if (spawnRoom) {
    playerRig.position.set(spawnRoom.rx, spawnRoom.ry - 0.08,
      spawnRoom.rz + Math.min(2.8, spawnRoom.depth / 2 - 0.8));
  }
  presenceTick();

  renderer.setAnimationLoop(animate);
  sceneLifecycle.setCleanup(generation, () => {
    clearInterval(presenceTimer);
    livePose.stop();
    clearTimeout(validateTimer);
    clearTimeout(moveValidateTimer);
    window.__distraScene = null;
    activeChatBubbles.forEach((entry, target) => {
      clearTimeout(entry.timerId);
      target.remove(entry.sprite);
    });
    activeChatBubbles.clear();
    window.show3DChatBubble = null;
    renderer.setAnimationLoop(null);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
    window.removeEventListener("mouseup", onMouseUp);
    window.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("pointerlockchange", pointerStatus);
    pointerButton.onclick = null;
    dom.removeEventListener("mousedown", onMouseDown);
    dom.removeEventListener("dblclick", onDblClick);
    dom.removeEventListener("wheel", onWheel);
    dom.removeEventListener("click", onClick);
    dom.removeEventListener("contextmenu", onContextMenu);
    if (document.pointerLockElement === dom && document.exitPointerLock) document.exitPointerLock();
    renderer.domElement.remove();
    renderer.dispose();
  });
}


window.render3DTwin = render3DTwin;
