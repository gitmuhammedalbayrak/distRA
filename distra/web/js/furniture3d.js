/* Procedural multi-model 3D furniture builders & catalog SVG thumbnails for distRA (#10) */

const FURNITURE_MATERIAL_COLORS = {
  mese: 0xb6895b,
  ceviz: 0x6b4423,
  beyaz: 0xe2e8f0,
  antrasit: 0x334155,
  lacivert: 0x1e3a8a,
  zumrut: 0x047857,
  bordo: 0x881337,
  altin: 0xd97706
};

function furnitureHex(materialKey, fallbackHex) {
  return FURNITURE_MATERIAL_COLORS[materialKey] || fallbackHex || 0x6b4423;
}

window.renderCatalogThumbnailSvg = function renderCatalogThumbnailSvg(spec, colorHex) {
  const fill = colorHex || "#6b4423";
  const shape = (spec && spec.shape) || "desk-exec";
  let body = "";
  if (shape === "desk-compact") {
    body = `<rect x="14" y="18" width="44" height="22" rx="3" fill="${fill}" stroke="#cbd5e1" stroke-width="1.5"/>` +
      `<line x1="18" y1="40" x2="18" y2="54" stroke="#94a3b8" stroke-width="3"/><line x1="54" y1="40" x2="54" y2="54" stroke="#94a3b8" stroke-width="3"/>`;
  } else if (shape === "desk-meeting") {
    body = `<rect x="6" y="16" width="60" height="28" rx="10" fill="${fill}" stroke="#f8fafc" stroke-width="1.5"/>` +
      `<rect x="18" y="25" width="36" height="6" rx="2" fill="#94a3b8"/>` +
      `<circle cx="16" cy="11" r="4" fill="#38bdf8"/><circle cx="36" cy="11" r="4" fill="#38bdf8"/><circle cx="56" cy="11" r="4" fill="#38bdf8"/>` +
      `<circle cx="16" cy="49" r="4" fill="#38bdf8"/><circle cx="36" cy="49" r="4" fill="#38bdf8"/><circle cx="56" cy="49" r="4" fill="#38bdf8"/>`;
  } else if (shape === "desk-exec") {
    body = `<rect x="8" y="16" width="56" height="26" rx="3" fill="${fill}" stroke="#5eead4" stroke-width="1.5"/>` +
      `<rect x="46" y="26" width="14" height="24" fill="#1e293b" stroke="#64748b"/>` +
      `<rect x="24" y="20" width="20" height="12" fill="#0f172a" stroke="#14b8a6" stroke-width="1.5"/>`;
  } else if (shape === "sofa-lshape") {
    body = `<path d="M10 12 H62 V32 H34 V56 H10 Z" fill="${fill}" stroke="#e2e8f0" stroke-width="1.5"/>`;
  } else if (shape === "sofa-loveseat" || shape === "sofa-armchair") {
    const w = shape === "sofa-loveseat" ? 54 : 36;
    const x = (72 - w) / 2;
    body = `<rect x="${x}" y="16" width="${w}" height="32" rx="6" fill="${fill}" stroke="#e2e8f0" stroke-width="1.5"/>` +
      `<rect x="${x + 4}" y="18" width="${w - 8}" height="8" rx="3" fill="rgba(255,255,255,0.2)"/>`;
  } else if (shape === "bed-single" || shape === "bed-double") {
    const w = shape === "bed-double" ? 48 : 30;
    const x = (72 - w) / 2;
    body = `<rect x="${x}" y="8" width="${w}" height="48" rx="4" fill="${fill}" stroke="#e2e8f0" stroke-width="1.5"/>` +
      `<rect x="${x + 4}" y="11" width="${w - 8}" height="10" rx="2" fill="#f8fafc"/>`;
  } else if (shape === "chair-swivel" || shape === "chair-wood") {
    body = `<rect x="22" y="14" width="28" height="24" rx="5" fill="${fill}" stroke="#cbd5e1" stroke-width="1.5"/>` +
      `<line x1="36" y1="38" x2="36" y2="52" stroke="#94a3b8" stroke-width="3"/><line x1="22" y1="52" x2="50" y2="52" stroke="#94a3b8" stroke-width="3"/>`;
  } else if (shape === "lamp-desk" || shape === "lamp-floor") {
    body = `<polygon points="22,26 50,26 42,10 30,10" fill="#fef08a" stroke="#f59e0b" stroke-width="1.5"/>` +
      `<line x1="36" y1="26" x2="36" y2="52" stroke="${fill}" stroke-width="4"/><ellipse cx="36" cy="54" rx="12" ry="4" fill="${fill}"/>`;
  } else if (shape.startsWith("cabinet-") || shape.startsWith("shelf-")) {
    const w = shape.endsWith("-wide") || shape.endsWith("-wardrobe") ? 50 : 34;
    const x = (72 - w) / 2;
    body = `<rect x="${x}" y="10" width="${w}" height="44" rx="2" fill="${fill}" stroke="#cbd5e1" stroke-width="1.5"/>` +
      `<line x1="${x}" y1="25" x2="${x + w}" y2="25" stroke="#cbd5e1"/><line x1="${x}" y1="40" x2="${x + w}" y2="40" stroke="#cbd5e1"/>`;
  } else {
    body = `<rect x="14" y="14" width="44" height="34" rx="6" fill="${fill}" stroke="#5eead4" stroke-width="1.5"/>`;
  }
  return `<svg viewBox="0 0 72 60" width="58" height="48" style="background:#0a101b;border:1px solid #25334a;border-radius:6px;flex-shrink:0;">${body}</svg>`;
};

/** Canvas texture of a task board: three columns with the first card titles of each (#28). */
window.taskBoardTexture = function taskBoardTexture(pano) {
  const c = document.createElement("canvas");
  c.width = 768;
  c.height = 460;
  const g = c.getContext("2d");
  g.fillStyle = "#e7d7b8";
  g.fillRect(0, 0, c.width, c.height);
  const cols = [["yapilacak", "Yapılacak", "#fde68a"], ["yapiliyor", "Yapılıyor", "#bfdbfe"], ["bitti", "Bitti", "#bbf7d0"]];
  cols.forEach(([key, title, color], i) => {
    const x = 12 + i * 252;
    g.fillStyle = "#334155";
    g.font = "bold 30px sans-serif";
    g.fillText(title, x + 8, 40);
    const cards = (pano && pano[key]) || [];
    cards.slice(0, 5).forEach((t, j) => {
      g.fillStyle = color;
      g.fillRect(x, 56 + j * 78, 236, 68);
      g.fillStyle = "#0f172a";
      g.font = "22px sans-serif";
      const text = String(t);
      g.fillText(text.length > 18 ? `${text.slice(0, 17)}…` : text, x + 10, 98 + j * 78);
    });
    if (cards.length > 5) {
      g.fillStyle = "#334155";
      g.font = "20px sans-serif";
      g.fillText(`+${cards.length - 5} kart`, x + 8, 450);
    }
  });
  const tex = new THREE.CanvasTexture(c);
  if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
};

window.buildFurnitureMesh = function buildFurnitureMesh(modelId, materialKey, spec, opts) {
  const options = opts || {};
  const grp = new THREE.Group();
  const baseColor = furnitureHex(materialKey, 0x6b4423);
  const mainMat = new THREE.MeshStandardMaterial({ color: baseColor, roughness: 0.65, metalness: 0.1 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6, metalness: 0.25 });
  const lightMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.8 });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, emissive: 0x14b8a6, emissiveIntensity: 0.55 });
  let hitMesh = null;

  const w = (spec && spec.width) || 1.2;
  const d = (spec && spec.depth) || 0.7;
  const h = (spec && spec.height) || 0.75;

  if (modelId === "masa-calisma-kucuk") {
    const top = new THREE.Mesh(new THREE.BoxGeometry(w, 0.07, d), mainMat);
    top.position.y = h - 0.035;
    grp.add(top);
    hitMesh = top;
    [[-w / 2 + 0.08, -d / 2 + 0.08], [w / 2 - 0.08, -d / 2 + 0.08], [-w / 2 + 0.08, d / 2 - 0.08], [w / 2 - 0.08, d / 2 - 0.08]].forEach(([lx, lz]) => {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, h - 0.05, 8), darkMat);
      leg.position.set(lx, (h - 0.05) / 2, lz);
      grp.add(leg);
    });
    const screen = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.36, 0.06), accentMat);
    screen.position.set(0, h + 0.26, -0.14);
    grp.add(screen);
    hitMesh = screen;
  } else if (modelId === "masa-toplanti") {
    const top = new THREE.Mesh(new THREE.BoxGeometry(w, 0.09, d), mainMat);
    top.position.y = h - 0.045;
    const spine = new THREE.Mesh(new THREE.BoxGeometry(w * 0.65, 0.03, 0.16), darkMat);
    spine.position.y = h + 0.015;
    const legL = new THREE.Mesh(new THREE.BoxGeometry(0.16, h - 0.06, d * 0.6), darkMat);
    legL.position.set(-w / 2 + 0.35, (h - 0.06) / 2, 0);
    const legR = new THREE.Mesh(new THREE.BoxGeometry(0.16, h - 0.06, d * 0.6), darkMat);
    legR.position.set(w / 2 - 0.35, (h - 0.06) / 2, 0);
    grp.add(top, spine, legL, legR);
    hitMesh = top;
  } else if (modelId === "masa-yonetici" || (spec && spec.node_type === "masa")) {
    const top = new THREE.Mesh(new THREE.BoxGeometry(w, 0.1, d), mainMat);
    top.position.y = h;
    const ped = new THREE.Mesh(new THREE.BoxGeometry(0.42, h - 0.12, d * 0.85), mainMat);
    ped.position.set(w / 2 - 0.28, (h - 0.12) / 2 + 0.04, 0);
    grp.add(top, ped);
    [[-w / 2 + 0.1, -d / 2 + 0.1], [-w / 2 + 0.1, d / 2 - 0.1], [w / 2 - 0.1, -d / 2 + 0.1], [w / 2 - 0.1, d / 2 - 0.1]].forEach(([lx, lz]) => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, h, 0.08), mainMat);
      leg.position.set(lx, h / 2, lz);
      grp.add(leg);
    });
    const stand = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.25, 0.12), darkMat);
    stand.position.set(0, h + 0.15, -0.2);
    const screen = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.52, 0.08), accentMat);
    screen.position.set(0, h + 0.4, -0.2);
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.08, 0.55), darkMat);
    seat.position.set(0, 0.45, d / 2 + 0.22);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.55, 0.08), darkMat);
    back.position.set(0, 0.75, d / 2 + 0.46);
    grp.add(stand, screen, seat, back);
    hitMesh = screen;
  } else if (modelId === "sandalye-ofis") {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.28, 0.06, 5), darkMat);
    base.position.y = 0.03;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.38, 8), darkMat);
    post.position.y = 0.24;
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.09, 0.48), mainMat);
    seat.position.y = 0.46;
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.46, 0.08), mainMat);
    back.position.set(0, 0.72, -0.22);
    grp.add(base, post, seat, back);
    hitMesh = seat;
  } else if (modelId === "sandalye-ahsap") {
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.06, 0.46), mainMat);
    seat.position.y = 0.45;
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.42, 0.06), mainMat);
    back.position.set(0, 0.68, -0.2);
    grp.add(seat, back);
    [[-0.19, -0.19], [0.19, -0.19], [-0.19, 0.19], [0.19, 0.19]].forEach(([lx, lz]) => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.45, 0.05), mainMat);
      leg.position.set(lx, 0.225, lz);
      grp.add(leg);
    });
    hitMesh = seat;
  } else if (modelId === "koltuk-tekli" || modelId === "koltuk-ikili") {
    const base = new THREE.Mesh(new THREE.BoxGeometry(w, 0.26, d), mainMat);
    base.position.y = 0.18;
    const cushion = new THREE.Mesh(new THREE.BoxGeometry(w - 0.24, 0.14, d - 0.16), mainMat);
    cushion.position.set(0, 0.36, 0.04);
    const back = new THREE.Mesh(new THREE.BoxGeometry(w, 0.56, 0.18), mainMat);
    back.position.set(0, 0.58, -d / 2 + 0.09);
    const armL = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.42, d), mainMat);
    armL.position.set(-w / 2 + 0.07, 0.42, 0);
    const armR = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.42, d), mainMat);
    armR.position.set(w / 2 - 0.07, 0.42, 0);
    grp.add(base, cushion, back, armL, armR);
    hitMesh = base;
  } else if (modelId === "koltuk-kose") {
    // True L-shaped sectional matching footprint (w=2.2, d=1.6)
    const segMain = new THREE.Mesh(new THREE.BoxGeometry(w, 0.42, 0.85), mainMat);
    segMain.position.set(0, 0.21, -d / 2 + 0.425);
    const backMain = new THREE.Mesh(new THREE.BoxGeometry(w, 0.55, 0.18), mainMat);
    backMain.position.set(0, 0.58, -d / 2 + 0.09);
    const segWing = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.42, d - 0.85), mainMat);
    segWing.position.set(-w / 2 + 0.45, 0.21, (d - 0.85) / 2 + 0.05);
    const armSide = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.45, d), mainMat);
    armSide.position.set(-w / 2 + 0.08, 0.42, 0);
    grp.add(segMain, backMain, segWing, armSide);
    hitMesh = segMain;
  } else if (modelId === "yatak-tek" || modelId === "yatak-cift") {
    const woodFrame = new THREE.Mesh(new THREE.BoxGeometry(w, 0.22, d), new THREE.MeshStandardMaterial({ color: 0x5c3a21, roughness: 0.7 }));
    woodFrame.position.y = 0.14;
    const headboard = new THREE.Mesh(new THREE.BoxGeometry(w, 0.72, 0.12), new THREE.MeshStandardMaterial({ color: 0x5c3a21, roughness: 0.7 }));
    headboard.position.set(0, 0.36, -d / 2 + 0.06);
    const mattress = new THREE.Mesh(new THREE.BoxGeometry(w - 0.08, 0.22, d - 0.16), lightMat);
    mattress.position.set(0, 0.34, 0.04);
    const blanket = new THREE.Mesh(new THREE.BoxGeometry(w - 0.06, 0.23, d * 0.58), mainMat);
    blanket.position.set(0, 0.345, d * 0.18);
    grp.add(woodFrame, headboard, mattress, blanket);
    if (modelId === "yatak-cift") {
      [-w * 0.22, w * 0.22].forEach(px => {
        const pil = new THREE.Mesh(new THREE.BoxGeometry(w * 0.36, 0.1, 0.34), lightMat);
        pil.position.set(px, 0.49, -d / 2 + 0.36);
        grp.add(pil);
      });
    } else {
      const pil = new THREE.Mesh(new THREE.BoxGeometry(w * 0.56, 0.1, 0.34), lightMat);
      pil.position.set(0, 0.49, -d / 2 + 0.36);
      grp.add(pil);
    }
    hitMesh = blanket;
  } else if (modelId === "dolap-gardrop") {
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mainMat);
    body.position.y = h / 2;
    const seam = new THREE.Mesh(new THREE.BoxGeometry(0.02, h - 0.1, 0.03), darkMat);
    seam.position.set(0, h / 2, d / 2 + 0.01);
    const hL = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.36, 0.05), lightMat);
    hL.position.set(-0.09, h * 0.52, d / 2 + 0.02);
    const hR = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.36, 0.05), lightMat);
    hR.position.set(0.09, h * 0.52, d / 2 + 0.02);
    grp.add(body, seam, hL, hR);
    hitMesh = body;
  } else if (modelId === "dolap-arsiv" || (spec && spec.node_type === "dolap")) {
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color: baseColor, metalness: 0.35, roughness: 0.55 }));
    body.position.y = h / 2;
    grp.add(body);
    [0.45, 1.0, 1.55].forEach(hy => {
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.06, 0.06), new THREE.MeshStandardMaterial({ color: 0x94a3b8 }));
      handle.position.set(0, hy, d / 2 + 0.02);
      grp.add(handle);
    });
    hitMesh = body;
  } else if (modelId === "raf" || modelId === "raf-genis") {
    const back = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.05), mainMat);
    back.position.set(0, h / 2, -d / 2 + 0.025);
    const sL = new THREE.Mesh(new THREE.BoxGeometry(0.05, h, d), mainMat);
    sL.position.set(-w / 2 + 0.025, h / 2, 0);
    const sR = new THREE.Mesh(new THREE.BoxGeometry(0.05, h, d), mainMat);
    sR.position.set(w / 2 - 0.025, h / 2, 0);
    grp.add(back, sL, sR);
    [0.08, h * 0.35, h * 0.66, h - 0.04].forEach((sy, si) => {
      const shelf = new THREE.Mesh(new THREE.BoxGeometry(w - 0.04, 0.04, d), mainMat);
      shelf.position.y = sy;
      grp.add(shelf);
      if (si < 3) {
        for (let bi = 0; bi < (modelId === "raf-genis" ? 6 : 3); bi++) {
          const bk = new THREE.Mesh(
            new THREE.BoxGeometry(0.08, 0.28, 0.22),
            new THREE.MeshStandardMaterial({ color: [0x2563eb, 0xdc2626, 0x16a34a, 0xd97706, 0x7c3aed, 0x0ea5e9][bi % 6] })
          );
          bk.position.set(-w / 2 + 0.22 + bi * 0.16, sy + 0.16, 0.02);
          grp.add(bk);
        }
      }
    });
    hitMesh = back;
  } else if (modelId === "lamba") {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.06, 10), mainMat);
    base.position.y = 0.03;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.04, h - 0.25, 8), darkMat);
    pole.position.y = (h - 0.25) / 2;
    const shade = new THREE.Mesh(
      new THREE.ConeGeometry(0.26, 0.3, 12),
      new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xfacc15, emissiveIntensity: 0.7 })
    );
    shade.position.y = h - 0.15;
    grp.add(base, pole, shade);
    hitMesh = shade;
  } else if (modelId === "lamba-masa") {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 0.04, 10), mainMat);
    base.position.y = 0.02;
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.02, 0.28, 8), darkMat);
    stem.position.y = 0.17;
    const shade = new THREE.Mesh(
      new THREE.ConeGeometry(0.13, 0.16, 12),
      new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xfde047, emissiveIntensity: 0.75 })
    );
    shade.position.y = 0.35;
    grp.add(base, stem, shade);
    hitMesh = shade;
  } else if (modelId === "bitki") {
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.16, 0.35, 8), new THREE.MeshStandardMaterial({ color: 0x9a3412 }));
    pot.position.y = 0.18;
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.32, 8, 8), mainMat);
    leaf.position.y = 0.55;
    grp.add(pot, leaf);
    hitMesh = pot;
  } else if (modelId === "kahve") {
    const tbl = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.75, 0.45), new THREE.MeshStandardMaterial({ color: 0x475569 }));
    tbl.position.y = 0.38;
    const mach = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.42, 0.3), mainMat);
    mach.position.y = 0.96;
    grp.add(tbl, mach);
    hitMesh = tbl;
  } else if (modelId === "evrak" || modelId === "evrak-yaprak") {
    const sheet = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.03, 0.26), new THREE.MeshStandardMaterial({ color: 0xfef9e7, roughness: 0.9 }));
    sheet.position.y = 0.015;
    const header = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.032, 0.04), new THREE.MeshStandardMaterial({ color: 0x1e3a8a }));
    header.position.set(0, 0.018, -0.08);
    grp.add(sheet, header);
    hitMesh = sheet;
  } else if (modelId === "evrak-defter-ciltli" || modelId === "evrak-defter-spiral") {
    // Notebooks (#49): a stack of pages between covers; bound ones get a spine, spiral ones rings.
    const spiral = modelId === "evrak-defter-spiral";
    const coverMat = new THREE.MeshStandardMaterial({ color: spiral ? 0x0f766e : 0x7f1d1d, roughness: 0.6 });
    const pages = new THREE.Mesh(new THREE.BoxGeometry(0.23, 0.028, 0.31), new THREE.MeshStandardMaterial({ color: 0xfdfbf3, roughness: 0.9 }));
    pages.position.y = 0.02;
    const bottomCover = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.006, 0.32), coverMat);
    bottomCover.position.y = 0.003;
    const topCover = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.006, 0.32), coverMat);
    topCover.position.y = 0.037;
    grp.add(pages, bottomCover, topCover);
    if (spiral) {
      for (let i = 0; i < 9; i++) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.014, 0.003, 6, 12), new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.8, roughness: 0.3 }));
        ring.rotation.y = Math.PI / 2;
        ring.position.set(-0.12, 0.02, -0.135 + i * 0.034);
        grp.add(ring);
      }
    } else {
      const spine = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.042, 0.32), coverMat);
      spine.position.set(-0.122, 0.021, 0);
      grp.add(spine);
    }
    hitMesh = topCover;
  } else if (modelId === "evrak-zarf-resmi") {
    // Official envelope (#60): the face is drawn from its fields; red capitals in the top right.
    const face = (spec && spec.zarf_yuzu) || { sol_ust: [], orta: [], sag_ust: [] };
    const cv = document.createElement("canvas");
    cv.width = 512; cv.height = 256;
    const ctx = cv.getContext("2d");
    ctx.fillStyle = "#fdf6e3"; ctx.fillRect(0, 0, 512, 256);
    ctx.fillStyle = "#0f172a"; ctx.font = "bold 13px Arial";
    face.sol_ust.slice(0, 5).forEach((l, i) => { ctx.font = (i < 2 ? "bold " : "") + "12px Arial"; ctx.fillText(String(l).slice(0, 40), 14, 24 + i * 15); });
    ctx.fillStyle = "#dc2626"; ctx.font = "bold 18px Arial"; ctx.textAlign = "right";
    face.sag_ust.forEach((l, i) => ctx.fillText(String(l), 498, 28 + i * 20));
    ctx.fillStyle = "#0f172a"; ctx.textAlign = "center";
    face.orta.slice(0, 3).forEach((l, i) => { ctx.font = (i === 0 ? "bold " : "") + "16px Arial"; ctx.fillText(String(l).slice(0, 44), 256, 140 + i * 20); });
    const tex = new THREE.CanvasTexture(cv);
    const env = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.012, 0.16), [
      new THREE.MeshStandardMaterial({ color: 0xfdf6e3 }), new THREE.MeshStandardMaterial({ color: 0xfdf6e3 }),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 }), new THREE.MeshStandardMaterial({ color: 0xf5ecd0 }),
      new THREE.MeshStandardMaterial({ color: 0xfdf6e3 }), new THREE.MeshStandardMaterial({ color: 0xfdf6e3 }),
    ]);
    env.position.y = 0.006;
    grp.add(env);
    hitMesh = env;
  } else if (modelId === "evrak-kareli" || modelId === "evrak-yazi") {
    // Work sheet (grid paper) or a typed document.
    const sheet = new THREE.Mesh(new THREE.BoxGeometry(modelId === "evrak-yazi" ? 0.24 : 0.34, 0.012, modelId === "evrak-yazi" ? 0.3 : 0.26), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 }));
    sheet.position.y = 0.006;
    grp.add(sheet);
    if (modelId === "evrak-kareli") {
      const lineMat = new THREE.MeshBasicMaterial({ color: 0x93c5fd });
      for (let i = -3; i <= 3; i++) {
        const v = new THREE.Mesh(new THREE.BoxGeometry(0.002, 0.002, 0.24), lineMat);
        v.position.set(i * 0.045, 0.013, 0);
        const hz = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.002, 0.002), lineMat);
        hz.position.set(0, 0.013, i * 0.034);
        grp.add(v, hz);
      }
    } else {
      const textMat = new THREE.MeshBasicMaterial({ color: 0x475569 });
      for (let i = 0; i < 7; i++) {
        const ln = new THREE.Mesh(new THREE.BoxGeometry(i === 0 ? 0.12 : 0.18, 0.002, 0.006), textMat);
        ln.position.set(i === 0 ? 0 : -0.01, 0.013, -0.11 + i * 0.03);
        grp.add(ln);
      }
    }
    hitMesh = sheet;
  } else if (modelId === "gorev-panosu") {
    // Task board (#28): a cork-like board whose face shows the card titles of each column.
    const frame = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.0, 0.05), mainMat);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.9),
      new THREE.MeshStandardMaterial({ map: window.taskBoardTexture((spec && spec.pano) || {}), roughness: 0.9 }));
    face.position.z = 0.027;
    face.name = "gorev-panosu-yuz";
    grp.add(frame, face);
    hitMesh = frame;
  } else if (String(modelId).startsWith("tablo-")) {
    const artColor = modelId === "tablo-manzara" ? 0x38bdf8 : (modelId === "tablo-teknoloji" ? 0x8b5cf6 : 0x14b8a6);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.85, 0.07), mainMat);
    const art = new THREE.Mesh(new THREE.BoxGeometry(1.14, 0.7, 0.08), new THREE.MeshStandardMaterial({ color: artColor, emissive: artColor, emissiveIntensity: 0.28 }));
    grp.add(frame, art);
    hitMesh = frame;
  } else {
    const box = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mainMat);
    box.position.y = h / 2;
    grp.add(box);
    hitMesh = box;
  }

  grp.userData.hitMesh = hitMesh || grp;
  if (options.ghost) {
    grp.traverse(obj => {
      if (obj.isMesh && obj.material) {
        obj.material = obj.material.clone();
        obj.material.transparent = true;
        obj.material.opacity = 0.55;
      }
    });
  }
  return grp;
};
