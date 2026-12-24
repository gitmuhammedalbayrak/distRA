// Map of the city: a small one in the corner around the player, and a large one (Tab) to look around and travel.
// Walls, rooms and furniture are drawn once into a picture; only people and the view cone move, 15 times a second.
import { el, pretty } from "./hud.js";
import { glyph, segment } from "./glyphs.js";
import { FLOOR_H, OUTER_T, PLINTH, wayThrough } from "./layout.js";
import { personName } from "./names.js";

const SIZE = 176;             // px, small map
const TILE = SIZE * 2.4;      // px, cached picture around the player
const TICK = 1 / 15;
const ZOOM = { indoor: 9, outdoor: 3.7 };       // px per metre
const REACH = { near: 5, far: 40 };             // px per metre, large map
const INK = {
  land: "#36453d", water: "#3f7896", shore: "#567f86", road: "#5d656d", path: "#4a574f", bridge: "#9a8f7e", stop: "#6fb7dd",
  wall: "#363d47", glass: "#a9cbdc", stair: "#cfc8ba", text: "#2d3036", title: "#f3ead7",
  saray: "#ecdfc3", kafe: "#ecdcc8", kutuphane: "#e1e2d2", bina: "#e2e3e4", closed: "#8b938f",
};
const FONT = "Ubuntu, Inter, system-ui, sans-serif";
const WOOD = [
  [/^masa/, "#b89467"], [/^(sandalye|koltuk)/, "#8797a8"], [/^yatak/, "#a7b5c4"], [/^(dolap|raf)/, "#857868"],
  [/^bitki/, "#86a878"], [/^lamba/, "#dcb968"], [/^kahve/, "#94714f"],
];
export const PEOPLE = { me: "#ffd98f", human: "#86c5ff", visitor: "#ff9f63", agent: "#7fdcae" };

export const levelOf = (y) => Math.max(0, Math.round((y - PLINTH) / FLOOR_H));
/** Every building shows the wanted floor, or its top floor if it is lower. */
export const floorShown = (building, level) => Math.min(level, building.floors.length - 1);

const floorName = (index) => `Kat ${index + 1}`;

/** Room at a point of the map while `level` is on show. */
export function roomUnder(plan, level, x, z) {
  for (const b of plan.buildings) {
    if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
    const floor = floorShown(b, level);
    return b.rooms.find(r => r.floorIndex === floor && x >= r.minX && x <= r.maxX) || null;
  }
  return null;
}

/** The part of the city worth showing: buildings, street, river and bus stop with a little air. */
export function mapArea(plan) {
  const { river, spawn, busStop } = plan;
  const box = { minX: busStop.x - 3, maxX: 6, minZ: river.z - river.width / 2 - 2, maxZ: Math.max(spawn.z, busStop.z) + 2 };
  for (const b of plan.houses) {
    box.minX = Math.min(box.minX, b.minX);
    box.maxX = Math.max(box.maxX, (b.stairs || b).maxX);
    box.minZ = Math.min(box.minZ, b.minZ - 2);
    box.maxZ = Math.max(box.maxZ, b.maxZ);
  }
  return { minX: box.minX - 3, maxX: box.maxX + 3, minZ: box.minZ - 1, maxZ: box.maxZ + 1 };
}

/** View {x, z, scale} that shows the whole box in a picture of w x h px. */
export function fitView(box, w, h) {
  const scale = Math.min(w / (box.maxX - box.minX), h / (box.maxZ - box.minZ));
  return { x: (box.minX + box.maxX) / 2, z: (box.minZ + box.maxZ) / 2, scale };
}

/** Next room in the direction of an arrow key, judged by the middle of the rooms. */
export function neighbourRoom(rooms, from, dx, dz) {
  let best = null;
  let score = Infinity;
  for (const r of rooms) {
    const ahead = (r.x - from.x) * dx + (r.z - from.z) * dz;
    const aside = Math.abs((r.x - from.x) * dz) + Math.abs((r.z - from.z) * dx);
    if (ahead < 0.5) continue;
    const cost = ahead + aside * 2.5;
    if (cost < score) { score = cost; best = r; }
  }
  return best;
}

/** Pieces of a wall between its openings: [from, to] along the wall. */
export function wallPieces(wall, keepWindows = true) {
  const gaps = wall.openings.filter(o => !o.locked && (!keepWindows || o.type !== "window")).map(wayThrough).sort((a, b) => a[0] - b[0]);
  const out = [];
  let from = wall.from;
  for (const [a, b] of [...gaps, [wall.to, wall.to]]) {
    if (a - from > 0.01) out.push([from, a]);
    from = Math.max(from, b);
  }
  return out;
}

// --- drawing, in metres ----------------------------------------------------------------------------------------
function rounded(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
  else ctx.rect(x, y, w, h);
}
const block = (ctx, x0, z0, x1, z1, color) => { ctx.fillStyle = color; ctx.fillRect(x0, z0, x1 - x0, z1 - z0); };

function drawGround(ctx, plan) {
  const { bounds: b, river, road, bridge, busStop } = plan;
  block(ctx, b.minX, b.minZ, b.maxX, b.maxZ, INK.land);
  block(ctx, b.minX, river.z - river.width / 2 - 0.7, b.maxX, river.z + river.width / 2 + 0.7, INK.shore);
  block(ctx, b.minX, river.z - river.width / 2, b.maxX, river.z + river.width / 2, INK.water);
  ctx.strokeStyle = INK.path;
  ctx.lineWidth = 1.7;
  ctx.lineJoin = "round";
  for (const p of plan.houses) {
    const z = p.maxZ + OUTER_T + 2.4;
    ctx.beginPath();
    ctx.moveTo(p.door.x, p.maxZ);
    ctx.lineTo(p.door.x, z);
    ctx.lineTo(road.x, z);
    ctx.stroke();
  }
  ctx.fillStyle = INK.road;
  rounded(ctx, road.x - road.width / 2, road.minZ, road.width, road.maxZ - road.minZ, 1);
  ctx.fill();
  block(ctx, bridge.x - bridge.width / 2, bridge.z - bridge.length / 2, bridge.x + bridge.width / 2, bridge.z + bridge.length / 2, INK.bridge);
  ctx.fillStyle = INK.stop;
  rounded(ctx, busStop.x - 1.7, busStop.z - 0.8, 3.4, 1.6, 0.5);
  ctx.fill();
}

function drawItem(ctx, room, it) {
  ctx.save();
  ctx.translate(room.x + it.x, room.z + it.z);
  ctx.rotate((-(it.rot_y || 0) * Math.PI) / 180);
  const w = it.width;
  const d = Math.max(it.depth, 0.12);
  ctx.fillStyle = (WOOD.find(([re]) => re.test(it.model_id)) || [0, "#a99f90"])[1];
  if (/^bitki/.test(it.model_id)) {
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(0.24, w / 2), 0, Math.PI * 2);
  } else rounded(ctx, -w / 2, -d / 2, w, d, 0.12);
  ctx.fill();
  if (/^(sandalye|koltuk|yatak)/.test(it.model_id)) {   // the back rest shows which way one sits
    ctx.fillStyle = "rgba(38, 44, 54, 0.5)";
    rounded(ctx, -w / 2, -d / 2, w, Math.min(0.2, d * 0.28), 0.06);
    ctx.fill();
  }
  ctx.restore();
}

function drawBuilding(ctx, b, level) {
  const floor = floorShown(b, level);
  const parts = [b, ...(b.stairs ? [b.stairs] : [])];
  ctx.fillStyle = "rgba(10, 14, 16, 0.32)";
  parts.forEach(p => ctx.fillRect(p.minX - OUTER_T + 0.5, p.minZ - OUTER_T + 0.6, p.maxX - p.minX + 2 * OUTER_T, p.maxZ - p.minZ + 2 * OUTER_T));
  const ink = (p) => (b.closed ? INK.closed : p === b ? INK[b.style] : INK.stair);
  parts.forEach(p => block(ctx, p.minX - OUTER_T, p.minZ - OUTER_T, p.maxX + OUTER_T, p.maxZ + OUTER_T, ink(p)));
  if (b.closed) return;
  if (b.stairs) {
    const s = b.stairs;
    ctx.strokeStyle = "rgba(54, 61, 71, 0.45)";
    ctx.lineWidth = 0.06;
    ctx.beginPath();
    for (let z = s.landingZ; z < s.entryZ; z += 0.42) { ctx.moveTo(s.minX, z); ctx.lineTo(s.maxX, z); }
    ctx.moveTo((s.minX + s.maxX) / 2, s.landingZ);
    ctx.lineTo((s.minX + s.maxX) / 2, s.entryZ);
    ctx.stroke();
  }
  b.floors[floor].closed.forEach(p => block(ctx, p.minX, p.minZ, p.maxX, p.maxZ, INK.closed));
  for (const r of b.rooms) {
    if (r.floorIndex !== floor) continue;
    const all = [...(r.data.masas || []), ...(r.data.dolaps || []), ...(r.data.decor || [])];
    all.filter(it => it.surface !== "tabletop").forEach(it => drawItem(ctx, r, it));
  }
  for (const w of b.walls) {
    if (w.floorIndex !== floor) continue;
    const t = Math.max(w.thickness, 0.2);
    const line = (from, to, thick, color) => (w.axis === "x"
      ? block(ctx, from, w.at - thick / 2, to, w.at + thick / 2, color) : block(ctx, w.at - thick / 2, from, w.at + thick / 2, to, color));
    wallPieces(w).forEach(([a, c]) => line(a, c, t, INK.wall));
    w.openings.filter(o => o.type === "window").forEach(o => line(o.at - o.width / 2, o.at + o.width / 2, t * 0.42, INK.glass));
  }
}

/** Draws the plan so that view.x/view.z lies in the middle of a picture of w x h px (dpr: pixels per px). */
function drawPlan(ctx, plan, level, view, w, h, dpr) {
  const s = view.scale * dpr;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w * dpr, h * dpr);
  ctx.setTransform(s, 0, 0, s, (w / 2) * dpr - view.x * s, (h / 2) * dpr - view.z * s);
  drawGround(ctx, plan);
  plan.houses.forEach(b => drawBuilding(ctx, b, level));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

/** Lines of a name that is `width` px wide at most, in the largest of the given letter sizes; null if a word is wider. */
function wrapName(ctx, text, width, sizes) {
  for (const size of sizes) {
    ctx.font = `600 ${size}px ${FONT}`;
    const lines = [];
    for (const word of text.split(" ")) {
      const joined = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
      if (lines.length && ctx.measureText(joined).width <= width) lines[lines.length - 1] = joined;
      else lines.push(word);
    }
    if (lines.length < 4 && lines.every(l => ctx.measureText(l).width <= width)) return { lines, size };
  }
  return null;
}

/** Room name between the walls: across the room, or along it if the room is narrow. */
function drawRoomName(ctx, text, x, y, width, depth, halo) {
  const across = wrapName(ctx, text, width, [13, 12, 11, 10]);
  const fit = across || wrapName(ctx, text, depth, [12, 11, 10]);
  if (!fit) return;
  ctx.save();
  ctx.translate(x, y + (across ? depth * 0.2 : 0));
  if (!across) ctx.rotate(-Math.PI / 2);
  ctx.lineJoin = "round";
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = halo;
  ctx.fillStyle = INK.text;
  fit.lines.forEach((l, i, all) => {
    const at = (i - (all.length - 1) / 2) * fit.size * 1.15;
    ctx.strokeText(l, 0, at);
    ctx.fillText(l, 0, at);
  });
  ctx.restore();
}

function drawPerson(ctx, x, y, r, color, yaw, dim) {
  ctx.globalAlpha = dim ? 0.45 : 1;
  ctx.save();
  ctx.translate(x, y);
  if (yaw !== null) {
    ctx.rotate(-yaw);
    ctx.beginPath();
    ctx.moveTo(-r * 0.75, -r * 0.6);
    ctx.lineTo(0, -r * 2.05);
    ctx.lineTo(r * 0.75, -r * 0.6);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(16, 20, 26, 0.85)";
  ctx.stroke();
  ctx.restore();
  ctx.globalAlpha = 1;
}

/** Own arrow and what I look at. inside: [x, y, w, h] of the building, whose walls stop the view. */
function drawMe(ctx, x, y, yaw, fov, reach, inside) {
  ctx.save();
  if (inside) { ctx.beginPath(); ctx.rect(...inside); ctx.clip(); }
  ctx.translate(x, y);
  ctx.rotate(-yaw);
  const light = ctx.createRadialGradient(0, 0, 3, 0, 0, reach);
  light.addColorStop(0, "rgba(255, 217, 143, 0.62)");
  light.addColorStop(1, "rgba(255, 217, 143, 0)");
  ctx.fillStyle = light;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, reach, -Math.PI / 2 - fov / 2, -Math.PI / 2 + fov / 2);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-yaw);
  ctx.beginPath();
  ctx.moveTo(0, -9);
  ctx.lineTo(6.4, 6.6);
  ctx.lineTo(0, 3.4);
  ctx.lineTo(-6.4, 6.6);
  ctx.closePath();
  ctx.fillStyle = PEOPLE.me;
  ctx.strokeStyle = "rgba(16, 20, 26, 0.9)";
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.fill();
  ctx.restore();
}

export function createMinimap(world) {
  const { hud, input, bus } = world;
  const dpr = Math.min(2, Math.max(1, globalThis.devicePixelRatio || 1));
  const offs = [];
  let stamp = 0;                 // grows when furniture or walls changed

  const buildingOf = (room) => world.plan.buildings.find(b => b.id === room.buildingId);
  const walls = (b, at, scale) => [...at(b.minX, b.minZ), (b.maxX - b.minX) * scale, (b.maxZ - b.minZ) * scale];

  // --- who is where --------------------------------------------------------------------------------------------
  const me = () => {
    const p = world.player;
    const { camera } = world;
    const wide = 2 * Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect);
    return {
      x: p.position.x, y: p.position.y, z: p.position.z, roomId: p.roomId, level: p.roomId ? world.plan.rooms[p.roomId]?.floorIndex || 0 : 0,
      yaw: p.camMode === "topdown" ? p.body?.yaw ?? p.yaw : p.yaw, fov: Math.min(1.75, wide),
    };
  };
  const others = () => (world.people?.list() || []).map(e => ({
    x: e.x, z: e.z, color: PEOPLE[e.kind] || PEOPLE.human, name: personName(e.actor), roomId: e.roomId, live: e.live || e.kind === "agent",
    level: e.roomId ? world.plan.rooms[e.roomId]?.floorIndex || 0 : 0, yaw: e.human?.root ? e.human.root.rotation.y - Math.PI : null,
  }));

  // --- small map -----------------------------------------------------------------------------------------------
  const canvas = el("canvas", { id: "twin3d-minimap", width: SIZE * dpr, height: SIZE * dpr });
  const floorTag = el("span", { class: "w3-map-floor", hidden: true });
  const frame = el("button", {
    type: "button", class: "w3-minimap", title: "Haritayı büyüt (Tab)", "aria-label": "Haritayı büyüt",
    onclick: () => { frame.blur(); panel.open(); },
  }, canvas, floorTag);
  hud.slots["bottom-right"].append(frame);
  const ctx = canvas.getContext("2d");
  const tile = document.createElement("canvas");
  tile.width = tile.height = Math.round(TILE * dpr);
  const tileCtx = tile.getContext("2d");
  let cached = null;             // what `tile` shows
  let zoom = ZOOM.outdoor;
  let drawn = "";

  function drawSmall(self, people) {
    const goal = self.roomId ? ZOOM.indoor : ZOOM.outdoor;
    zoom = Math.abs(goal - zoom) < 0.06 ? goal : zoom + (goal - zoom) * 0.22;
    const key = `${stamp}|${self.x.toFixed(2)}|${self.z.toFixed(2)}|${self.yaw.toFixed(2)}|${self.level}|${zoom.toFixed(2)}|${self.fov.toFixed(1)}`
      + people.map(p => `${p.x.toFixed(1)},${p.z.toFixed(1)},${p.yaw === null ? "" : p.yaw.toFixed(1)},${p.live}`).join(";");
    if (key === drawn && cached?.plan === world.plan) return;
    drawn = key;

    const far = (TILE - SIZE) / 2 / zoom;
    if (!cached || cached.plan !== world.plan || cached.stamp !== stamp || cached.level !== self.level
      || (zoom === goal && cached.scale !== goal) || Math.abs(cached.x - self.x) > far || Math.abs(cached.z - self.z) > far) {
      cached = { plan: world.plan, stamp, level: self.level, scale: goal, x: Math.round(self.x), z: Math.round(self.z) };
      drawPlan(tileCtx, world.plan, self.level, cached, TILE, TILE, dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    const side = (TILE * zoom) / cached.scale;
    const at = (x, z) => [SIZE / 2 + (x - self.x) * zoom, SIZE / 2 + (z - self.z) * zoom];
    const [cx, cz] = at(cached.x, cached.z);
    ctx.drawImage(tile, cx - side / 2, cz - side / 2, side, side);
    const room = world.plan.rooms[self.roomId];
    if (room) {
      const [x0, z0] = at(room.minX, room.minZ);
      ctx.fillStyle = "rgba(255, 205, 116, 0.2)";
      ctx.fillRect(x0, z0, room.width * zoom, room.depth * zoom);
    }
    for (const p of people) {
      const [x, z] = at(p.x, p.z);
      if (x > -8 && x < SIZE + 8 && z > -8 && z < SIZE + 8) drawPerson(ctx, x, z, 3.6, p.color, p.yaw, !p.live || p.level !== self.level);
    }
    const b = room && buildingOf(room);
    drawMe(ctx, SIZE / 2, SIZE / 2, self.yaw, self.fov, 52, b && walls(b, at, zoom));
    floorTag.hidden = !(b?.floors.length > 1);
    if (!floorTag.hidden) floorTag.textContent = floorName(room.floorIndex);
  }

  // --- large map -----------------------------------------------------------------------------------------------
  const base = el("canvas");
  const live = el("canvas", { tabindex: 0, class: "w3-map-live", role: "application", "aria-label": "Şehir haritası. Ok tuşlarıyla oda seçin, Enter ile gidin." });
  const info = el("span", { role: "status" });
  let floors = 1;
  let levels = null;
  function countFloors() {
    floors = Math.max(1, ...world.plan.buildings.map(b => b.floors.length));
    const old = levels;
    levels = segment("Kat", Array.from({ length: floors > 1 ? floors : 0 }, (_, i) => [i, floorName(i)]), 0, n => setLevel(n));
    old?.replaceWith(levels);
  }
  countFloors();
  const tool = (name, title, run) => el("button", { type: "button", class: "w3-btn", title, "aria-label": title, onclick: run }, glyph(name));
  const box = el("div", { class: "w3-map" }, base, live,
    el("div", { class: "w3-map-tools" }, tool("plus", "Yakınlaştır (+)", () => zoomBy(1.35)), tool("minus", "Uzaklaştır (−)", () => zoomBy(1 / 1.35)), tool("pin", "Beni göster", () => showMe())));
  const dot = (color, text) => el("span", { class: "w3-map-key" }, el("i", { style: { background: color } }), text);
  const panel = hud.panel({
    id: "twin3d-map", title: "Şehir haritası", side: "center", width: 1080,
    onOpen: () => { openLarge(); frame.hidden = true; }, onClose: () => { frame.hidden = false; drawn = ""; },
  });
  panel.body.append(box, el("div", { class: "w3-map-foot" }, levels, info,
    el("span", { class: "w3-map-legend" }, dot(PEOPLE.me, "Siz"), dot(PEOPLE.human, "Kişi"), dot(PEOPLE.visitor, "Ziyaretçi"), dot(PEOPLE.agent, "YZ ekip"))));

  const view = { x: 0, z: 0, scale: 10 };
  const size = { w: 1, h: 1 };
  let level = 0;
  let stale = true;              // the plan has to be drawn again
  let picked = null;             // room under the pointer or chosen with the arrow keys
  const shownRooms = () => world.plan.buildings.flatMap(b => b.rooms.filter(r => r.floorIndex === floorShown(b, level)));

  function measure() {
    const w = box.clientWidth;
    const h = box.clientHeight;
    if (w === size.w && h === size.h) return;
    Object.assign(size, { w, h });
    for (const c of [base, live]) { c.width = w * dpr; c.height = h * dpr; }
    stale = true;
  }
  function clampView() {
    const area = mapArea(world.plan);
    view.scale = Math.min(REACH.far, Math.max(Math.min(REACH.near, fitView(area, size.w, size.h).scale), view.scale));
    const slack = (span, px) => Math.max(0, (span - px / view.scale) / 2);
    const mx = (area.minX + area.maxX) / 2;
    const mz = (area.minZ + area.maxZ) / 2;
    const dx = slack(area.maxX - area.minX, size.w);
    const dz = slack(area.maxZ - area.minZ, size.h);
    view.x = Math.min(mx + dx, Math.max(mx - dx, view.x));
    view.z = Math.min(mz + dz, Math.max(mz - dz, view.z));
    stale = true;
  }
  function zoomBy(factor, px = size.w / 2, py = size.h / 2) {
    const at = toWorld(px, py);
    view.scale *= factor;
    clampView();
    const now = toWorld(px, py);
    view.x += at.x - now.x;
    view.z += at.z - now.z;
    clampView();
  }
  const toWorld = (px, py) => ({ x: view.x + (px - size.w / 2) / view.scale, z: view.z + (py - size.h / 2) / view.scale });
  const toMap = (x, z) => [size.w / 2 + (x - view.x) * view.scale, size.h / 2 + (z - view.z) * view.scale];
  function showMe() {
    const self = me();
    setLevel(self.level);
    view.x = self.x;
    view.z = self.z;
    view.scale = Math.max(view.scale, 14);
    clampView();
  }
  function setLevel(n) {
    level = n;
    stale = true;
    levels.set(n);
  }
  function openLarge() {
    measure();
    const area = mapArea(world.plan);
    Object.assign(view, fitView(area, size.w, size.h));
    const self = me();
    if (view.scale < 12) Object.assign(view, { x: self.x, z: self.z, scale: 12 });   // small screen or large city
    clampView();
    setLevel(self.level);
    pick(world.plan.rooms[self.roomId] || null);
    live.focus({ preventScroll: true });
  }

  function pick(room) {
    picked = room;
    live.style.cursor = room ? "pointer" : "";
    const here = room && others().filter(p => p.roomId === room.id).map(p => p.name);
    info.textContent = room
      ? `${pretty(buildingOf(room).name)} · ${pretty(room.name)}${here.length ? ` · ${here.slice(0, 4).join(", ")}${here.length > 4 ? ` +${here.length - 4}` : ""}` : ""}`
      : "Gitmek istediğiniz odayı seçin";
  }
  async function go(room, point) {
    panel.close();
    if (room) await world.player.goToRoom(room.id);
    else if (point && world.player.walkTo && !(await world.player.walkTo({ x: point.x, y: 0, z: point.z }, { run: true }))) world.toast("Oraya giden bir yol yok.");
  }

  function drawLarge(self, people) {
    measure();
    if (stale) {
      stale = false;
      const c = base.getContext("2d");
      drawPlan(c, world.plan, level, view, size.w, size.h, dpr);
      c.textAlign = "center";
      c.textBaseline = "middle";
      for (const b of world.plan.buildings) {
        const [x, y] = toMap((b.minX + b.maxX) / 2, b.minZ - OUTER_T);
        c.font = `600 13px ${FONT}`;
        c.lineWidth = 3;
        c.strokeStyle = "rgba(22, 30, 27, 0.75)";
        c.fillStyle = INK.title;
        c.strokeText(pretty(b.name), x, y - 11);
        c.fillText(pretty(b.name), x, y - 11);
      }
      for (const r of shownRooms()) {
        const { style } = buildingOf(r);
        drawRoomName(c, pretty(r.name), ...toMap(r.x, r.z), r.width * view.scale - 9, r.depth * view.scale - 14, INK[style]);
      }
      const [sx, sy] = toMap(world.plan.busStop.x, world.plan.busStop.z);
      c.font = `600 11px ${FONT}`;
      c.fillStyle = "#d8edf8";
      c.fillText("Durak", sx, sy + view.scale * 0.8 + 9);
    }
    const c = live.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, size.w, size.h);
    if (picked && picked.floorIndex === floorShown(buildingOf(picked), level)) {
      const [x, y] = toMap(picked.minX, picked.minZ);
      c.fillStyle = "rgba(255, 200, 104, 0.13)";
      c.strokeStyle = "#ffcf7d";
      c.lineWidth = 2;
      rounded(c, x, y, picked.width * view.scale, picked.depth * view.scale, 5);
      c.fill();
      c.stroke();
    }
    for (const p of people) {
      const room = world.plan.rooms[p.roomId];
      if (!room || room.floorIndex === floorShown(buildingOf(room), level)) drawPerson(c, ...toMap(p.x, p.z), 4.6, p.color, p.yaw, !p.live);
    }
    const home = world.plan.rooms[self.roomId];
    drawMe(c, ...toMap(self.x, self.z), self.yaw, self.fov, 5 * view.scale, home && walls(buildingOf(home), toMap, view.scale));
  }

  // Dragging moves the map, the wheel or two fingers zoom, a click goes there.
  const fingers = new Map();
  let travelled = 0;
  const place = (e) => { const r = live.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  live.onpointerdown = (e) => {
    if (!fingers.size) travelled = 0;
    fingers.set(e.pointerId, place(e));
    try { live.setPointerCapture(e.pointerId); } catch (_) { /* synthetic event */ }
  };
  live.onpointermove = (e) => {
    const at = place(e);
    const from = fingers.get(e.pointerId);
    if (!from) {
      const p = toWorld(at.x, at.y);
      const room = roomUnder(world.plan, level, p.x, p.z);
      if (room !== picked) pick(room);
      return;
    }
    if (fingers.size === 2) {
      const [, other] = [...fingers.entries()].find(([id]) => id !== e.pointerId);
      const spread = Math.hypot(at.x - other.x, at.y - other.y) / Math.max(10, Math.hypot(from.x - other.x, from.y - other.y));
      zoomBy(spread, other.x, other.y);
      travelled += 20;
    } else {
      view.x -= (at.x - from.x) / view.scale;
      view.z -= (at.y - from.y) / view.scale;
      clampView();
    }
    travelled += Math.hypot(at.x - from.x, at.y - from.y);
    fingers.set(e.pointerId, at);
  };
  live.onpointerup = live.onpointercancel = (e) => {
    const at = fingers.get(e.pointerId);
    fingers.delete(e.pointerId);
    if (!at || fingers.size || travelled > 6 || e.type !== "pointerup") return;
    const p = toWorld(at.x, at.y);
    go(roomUnder(world.plan, level, p.x, p.z), p);
  };
  live.onpointerleave = () => { if (!fingers.size) pick(null); };
  live.onwheel = (e) => { e.preventDefault(); const at = place(e); zoomBy(Math.exp(-Math.max(-240, Math.min(240, e.deltaY)) * 0.0016), at.x, at.y); };
  const STEPS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  live.onkeydown = (e) => {
    const rooms = shownRooms();
    if (STEPS[e.key]) pick(neighbourRoom(rooms, picked || me(), ...STEPS[e.key]) || picked || rooms[0]);
    else if (e.key === "Enter" && picked) go(picked);
    else if (e.key === "PageUp" && level < floors - 1) setLevel(level + 1);
    else if (e.key === "PageDown" && level > 0) setLevel(level - 1);
    else if (e.key === "+") zoomBy(1.35);
    else if (e.key === "-") zoomBy(1 / 1.35);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  offs.push(
    input.bind("Tab", () => panel.toggle(), { label: "Harita", keys: "Tab", when: () => panel.isOpen || !hud.panelOpen }),
    bus.on("items", () => api.refresh()),
    bus.on("layout", () => api.refresh()),
    bus.on("plan", () => {
      countFloors();
      setLevel(Math.min(level, floors - 1));
      if (panel.isOpen) clampView();
      pick(world.plan.rooms[picked?.id] || null);
      api.refresh();
    }),
  );
  pick(null);

  let wait = 0;
  const api = {
    panel,
    /** Furniture or walls changed: draw the plan again. */
    refresh() { stamp += 1; stale = true; },
    update(dt) {
      wait -= dt;
      if (wait > 0) return;
      wait = Math.max(0, wait + TICK);
      if (!world.player || !world.plan) return;
      if (panel.isOpen) drawLarge(me(), others());
      else drawSmall(me(), others());
    },
    dispose() {
      offs.forEach(off => off());
      panel.close();
      panel.el.remove();
      frame.remove();
    },
  };
  return api;
}
