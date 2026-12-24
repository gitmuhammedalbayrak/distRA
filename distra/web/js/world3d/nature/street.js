// The bus stop as something to click on, and everything printed or written outdoors: timetable, poster, stop sign,
// and the boards that show the way to the lands behind the river.

const PICTURE = 1024;
/** Rectangles on the printed picture in pixels; tools/assets/nature/props.py uses the same. */
const AREA = { table: [0, 0, 384, 576], poster: [384, 0, 480, 720], sign: [864, 0, 160, 192], name: [0, 576, 384, 48] };
const BOARD = { x: 384, y: 724, w: 320, h: 100, columns: 2, rows: 3 };
const SANS = "'Segoe UI', 'Helvetica Neue', Arial, sans-serif";

function printPicture(rows) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = PICTURE;
  const g = canvas.getContext("2d");
  const inside = (area, draw) => {
    const [x, y, w, h] = area;
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    g.translate(x, y);
    draw(w, h);
    g.restore();
  };
  const text = (t, x, y, size, colour, { weight = 600, align = "left", width } = {}) => {
    g.font = `${weight} ${size}px ${SANS}`;
    g.fillStyle = colour;
    g.textAlign = align;
    g.fillText(t, x, y, width);
  };
  /** Bus from the side, s = length. */
  const bus = (x, y, s, body, glass) => {
    g.fillStyle = body;
    g.beginPath();
    g.roundRect(x, y, s, s * 0.42, s * 0.07);
    g.fill();
    g.fillStyle = glass;
    for (let i = 0; i < 4; i += 1) g.fillRect(x + s * (0.07 + 0.225 * i), y + s * 0.07, s * 0.19, s * 0.15);
    g.fillStyle = body;
    for (const k of [0.23, 0.77]) { g.beginPath(); g.arc(x + s * k, y + s * 0.43, s * 0.075, 0, 7); g.fill(); }
    g.fillStyle = glass;
    for (const k of [0.23, 0.77]) { g.beginPath(); g.arc(x + s * k, y + s * 0.43, s * 0.033, 0, 7); g.fill(); }
  };

  inside(AREA.table, (w, h) => {
    g.fillStyle = "#f7f5ef";
    g.fillRect(0, 0, w, h);
    g.fillStyle = "#17498a";
    g.fillRect(0, 0, w, 92);
    text("DURAK", 20, 62, 54, "#ffffff", { weight: 800 });
    bus(286, 26, 78, "#ffffff", "#17498a");
    text("Şehirlerarası seferler", 20, 124, 23, "#17498a", { weight: 700 });
    text("Kalkış saatleri", 20, 148, 16, "#55606b", { weight: 500 });
    const lines = [["Ege", "06.30", "09.15", "13.00", "17.45"], ["Marmara", "07.00", "10.30", "14.15", "19.00"], ["Karadeniz", "08.00", "12.00", "16.30", "21.00"], ["Akdeniz", "07.45", "11.15", "15.30", "20.15"], ["İç Anadolu", "06.45", "11.45", "16.00", "22.00"]];
    lines.forEach(([name, ...times], i) => {
      const y = 162 + i * 58;
      if (i % 2 === 0) { g.fillStyle = "#e6ebf1"; g.fillRect(0, y, w, 58); }
      text(name, 20, y + 24, 20, "#1d2730", { weight: 700 });
      times.forEach((t, k) => text(t, 20 + k * 88, y + 48, 20, "#1d2730", { weight: 500 }));
    });
    g.fillStyle = "#c8932f";
    g.fillRect(20, 470, w - 40, 3);
    text("Bir araziden ötekine yolculuk", 20, 500, 20, "#1d2730", { weight: 700 });
    text("Binmek için durağa yaklaşın.", 20, 526, 18, "#55606b", { weight: 500 });
    text("Tatil günlerinde de çalışır.", 20, 550, 18, "#55606b", { weight: 500 });
  });

  inside(AREA.poster, (w, h) => {
    const sky = g.createLinearGradient(0, 0, 0, h * 0.62);
    sky.addColorStop(0, "#1b4e7c");
    sky.addColorStop(0.55, "#e6a65b");
    sky.addColorStop(1, "#f6dca0");
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h);
    g.fillStyle = "#fff3d2";
    g.beginPath();
    g.arc(w * 0.66, h * 0.44, 46, 0, 7);
    g.fill();
    const hill = (y, a, colour, k) => {
      g.fillStyle = colour;
      g.beginPath();
      g.moveTo(0, h);
      for (let x = 0; x <= w; x += 6) g.lineTo(x, y + Math.sin(x * k + a) * 22 + Math.sin(x * k * 2.3 + a * 2) * 9);
      g.lineTo(w, h);
      g.fill();
    };
    hill(h * 0.5, 1, "#7f8a86", 0.012);
    // Skyline with domes and minarets.
    g.fillStyle = "#4d5a63";
    const dome = (x, r) => { g.beginPath(); g.arc(x, h * 0.565, r, Math.PI, 0); g.fill(); g.fillRect(x - r, h * 0.565, 2 * r, 40); g.fillRect(x - 1.5, h * 0.565 - r - 12, 3, 12); };
    dome(w * 0.3, 40);
    dome(w * 0.3 - 46, 20);
    dome(w * 0.3 + 46, 20);
    for (const x of [0.3 - 0.19, 0.3 + 0.19]) { g.fillRect(w * x - 3, h * 0.42, 6, 130); g.beginPath(); g.moveTo(w * x - 5, h * 0.42); g.lineTo(w * x, h * 0.42 - 28); g.lineTo(w * x + 5, h * 0.42); g.fill(); }
    hill(h * 0.62, 2.6, "#2f5a5a", 0.016);
    hill(h * 0.7, 0.4, "#1f4344", 0.011);
    g.fillStyle = "#d8cbb0";
    g.beginPath();
    g.moveTo(w * 0.38, h);
    g.quadraticCurveTo(w * 0.62, h * 0.82, w * 0.4, h * 0.7);
    g.lineTo(w * 0.43, h * 0.7);
    g.quadraticCurveTo(w * 0.74, h * 0.82, w * 0.66, h);
    g.fill();
    bus(w * 0.42, h * 0.77, 104, "#b3392b", "#f4e6cf");
    text("Yollar bizi", 30, 70, 44, "#ffffff", { weight: 800 });
    text("buluşturur", 30, 116, 44, "#ffffff", { weight: 800 });
    g.fillStyle = "#143038";
    g.fillRect(0, h - 64, w, 64);
    text("Ege · Marmara · Karadeniz", 30, h - 24, 26, "#f6ead2", { weight: 600 });
  });

  inside(AREA.sign, (w, h) => {
    g.fillStyle = "#17498a";
    g.fillRect(0, 0, w, h);
    g.strokeStyle = "#ffffff";
    g.lineWidth = 5;
    g.strokeRect(8, 8, w - 16, h - 16);
    bus(34, 34, 92, "#ffffff", "#17498a");
    text("DURAK", w / 2, 128, 36, "#ffffff", { weight: 800, align: "center" });
    text("Otobüs", w / 2, 164, 26, "#ffffff", { weight: 500, align: "center" });
  });
  inside(AREA.name, (w, h) => {
    g.fillStyle = "#1d4f91";
    g.fillRect(0, 0, w, h);
    text("OTOBÜS DURAĞI", 14, 36, 34, "#ffffff", { weight: 700 });
  });

  rows.forEach((row, i) => inside([BOARD.x + (i % BOARD.columns) * BOARD.w, BOARD.y + Math.floor(i / BOARD.columns) * BOARD.h, BOARD.w, BOARD.h], (w, h) => {
    g.fillStyle = "#6b4a2c";
    g.fillRect(0, 0, w, h);
    g.globalAlpha = 0.16;
    for (let k = 0; k < 60; k += 1) { g.fillStyle = k % 2 ? "#2a1a0c" : "#c79a66"; g.fillRect(0, (k * 37) % h, w, 1 + (k % 3)); }
    g.globalAlpha = 1;
    g.strokeStyle = "#f3e7cf";
    g.lineWidth = 4;
    g.strokeRect(9, 12, w - 18, h - 24);
    text(row, w / 2, h / 2 + 21, 56, "#f8efdc", { weight: 700, align: "center", width: w - 44 });
  }));

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** One pointed board with writing on both sides; it points along +x. */
function boardGeometry(slot) {
  const [l, h, t, tip] = [0.92, 0.17, 0.028, 0.1];
  const outline = [[0, -h / 2], [l - tip, -h / 2], [l, 0], [l - tip, h / 2], [0, h / 2]];
  const u0 = (BOARD.x + (slot % BOARD.columns) * BOARD.w) / PICTURE;
  const v1 = 1 - (BOARD.y + Math.floor(slot / BOARD.columns) * BOARD.h) / PICTURE;
  const [du, dv] = [BOARD.w / PICTURE, BOARD.h / PICTURE];
  const pos = [];
  const uv = [];
  const point = ([x, y], z, face) => {
    pos.push(x, y, z);
    // Seen from behind, the text has to run the other way.
    uv.push(u0 + du * (face > 0 ? x / l : 1 - x / l), v1 - dv * (0.5 - y / h));
  };
  for (const face of [1, -1]) {
    for (let i = 1; i + 1 < outline.length; i += 1) {
      const order = face > 0 ? [0, i, i + 1] : [0, i + 1, i];
      order.forEach(k => point(outline[k], (face * t) / 2, face));
    }
  }
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length];
    for (const [p, z] of [[a, t / 2], [a, -t / 2], [b, -t / 2], [a, t / 2], [b, -t / 2], [b, t / 2]]) { pos.push(p[0], p[1], z); uv.push(u0 + 0.004, v1 - 0.004); }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  return geo;
}

export function createStreet({ core, materials }, site) {
  const group = new THREE.Group();
  group.name = "street";
  const { stop, signpost } = site;

  // Boards on the sign post: the lands on the other bank, nearest first, and the way to square and bus stop.
  const lands = site.rows.filter(r => r.index && r.landName);
  const boards = [
    ...lands.slice(0, 4).map(r => ({ text: r.landName, x: r.minX + r.maxX, z: r.front })),
    { text: "Meydan", x: 0, z: site.fountain.z }, { text: "Durak", x: stop.x, z: stop.z },
  ];
  const print = printPicture(boards.map(b => b.text.replace(/^./, c => c.toLocaleUpperCase("tr"))));
  const mat = materials.copyOf(materials.plain({ color: 0xffffff, roughness: 0.65, variant: "boards" }), { map: print });
  core.useEnvironment(mat, "day");
  const signs = new THREE.Group();
  signs.position.set(signpost.x, 0, signpost.z);
  boards.forEach((b, i) => {
    const mesh = new THREE.Mesh(boardGeometry(i), mat);
    mesh.position.y = 2.55 - i * 0.2;
    mesh.rotation.y = Math.atan2(-(b.z - signpost.z), b.x - signpost.x);
    mesh.translateX(0.03);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    signs.add(mesh);
  });
  group.add(signs);

  const object = new THREE.Group();
  object.position.set(stop.x, 0, stop.z);
  const hit = new THREE.Mesh(new THREE.BoxGeometry(4.3, 2.7, 1.9).translate(0, 1.35, -0.1), new THREE.MeshBasicMaterial());
  hit.visible = false;
  hit.userData.target = { kind: "transit_stop", id: "durak", label: "Otobüs durağı", roomId: null };
  object.add(hit);
  group.add(object);

  return {
    group, print, busStop: { object, hit },
    dispose() { print.dispose(); group.traverse(o => o.geometry?.dispose()); hit.material.dispose(); },
  };
}
