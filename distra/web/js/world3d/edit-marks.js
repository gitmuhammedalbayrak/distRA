// What furnishing draws into the city: the footprint of a thing and its distances to walls and neighbours.
import { el } from "./hud.js";
import { metres } from "./placement.js";

const TONES = { calm: 0xffffff, warm: 0xffd48a, ok: 0x77e2ab, bad: 0xff6a58 };
const ABOVE = 0.032;             // over the floor, so that carpets do not hide it

function roundedRect(path, w, d, r) {
  const [x, y] = [w / 2, d / 2];
  path.moveTo(-x + r, -y);
  path.lineTo(x - r, -y).absarc(x - r, -y + r, r, -Math.PI / 2, 0);
  path.lineTo(x, y - r).absarc(x - r, y - r, r, 0, Math.PI / 2);
  path.lineTo(-x + r, y).absarc(-x + r, y - r, r, Math.PI / 2, Math.PI);
  path.lineTo(-x, -y + r).absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5);
  return path;
}

/** Rounded frame with a light filling around a thing: on the floor, on a table or on a wall. */
export function createFootprint(scene) {
  const material = (opacity) => new THREE.MeshBasicMaterial({
    transparent: true, opacity, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });
  const frame = new THREE.Mesh(new THREE.BufferGeometry(), material(0.92));
  const fill = new THREE.Mesh(new THREE.BufferGeometry(), material(0.14));
  const flat = new THREE.Group();
  flat.add(frame, fill);
  const group = new THREE.Group();
  group.add(flat);
  group.visible = false;
  frame.renderOrder = fill.renderOrder = 3;
  scene.add(group);
  let made = "";

  return {
    /** size: {width, depth, height, surface}; at: {position, rotation} of the thing on screen; far: metres from the camera. */
    show(size, at, tone, far) {
      const wall = size.surface === "wall";
      const line = 0.022 * Math.max(1, Math.round(far / 5));     // stays visible from above
      const id = `${size.width}|${wall ? size.height : size.depth}|${line}`;
      if (id !== made) {
        made = id;
        const w = size.width + 0.08;
        const d = (wall ? size.height : size.depth) + 0.08;
        const outer = roundedRect(new THREE.Shape(), w + line * 2, d + line * 2, 0.05 + line);
        outer.holes.push(roundedRect(new THREE.Path(), w, d, 0.05));
        frame.geometry.dispose();
        fill.geometry.dispose();
        frame.geometry = new THREE.ShapeGeometry(outer, 6);
        fill.geometry = new THREE.ShapeGeometry(roundedRect(new THREE.Shape(), w, d, 0.05), 6);
      }
      flat.rotation.x = wall ? 0 : -Math.PI / 2;
      flat.position.set(0, wall ? 0 : size.surface === "tabletop" ? 0.006 : ABOVE, wall ? 0.012 - size.depth / 2 : 0);
      frame.material.color.setHex(TONES[tone]);
      fill.material.color.setHex(TONES[tone]);
      group.position.copy(at.position);
      group.rotation.y = at.rotation.y;
      group.visible = true;
    },
    hide() { group.visible = false; },
    dispose() {
      scene.remove(group);
      [frame, fill].forEach((m) => { m.geometry.dispose(); m.material.dispose(); });
    },
  };
}

/** Screen position of a point in the world, or null if it is behind the camera. */
export function onScreen(world, point, into) {
  into.copy(point).project(world.camera);
  if (into.z > 1) return null;
  const { size } = world.core;
  into.set(((into.x + 1) / 2) * size.x, ((1 - into.y) / 2) * size.y, 0);
  return into;
}

/** Thin lines from a thing to what is next to it, with the free space written on them. */
export function createMeasures(world) {
  const positions = new THREE.BufferAttribute(new Float32Array(4 * 2 * 3), 3);
  const lines = new THREE.LineSegments(
    new THREE.BufferGeometry().setAttribute("position", positions),
    new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false, toneMapped: false }),
  );
  lines.frustumCulled = false;
  lines.renderOrder = 4;
  lines.visible = false;
  world.scene.add(lines);
  const labels = Array.from({ length: 4 }, () => {
    const node = el("div", { class: "w3-measure", hidden: true });
    world.hud.root.append(node);
    return { node, at: new THREE.Vector3(), long: false };
  });
  const p = new THREE.Vector3();

  return {
    /** list: clearances() of placement.js. */
    show(list, room) {
      const y = room.y + ABOVE;
      list.forEach(({ from, to, length }, i) => {
        positions.setXYZ(i * 2, room.x + from.x, y, room.z + from.z);
        positions.setXYZ(i * 2 + 1, room.x + to.x, y, room.z + to.z);
        labels[i].at.set(room.x + (from.x + to.x) / 2, y, room.z + (from.z + to.z) / 2);
        labels[i].long = length >= 0.15;
        labels[i].node.textContent = metres(length);
      });
      positions.needsUpdate = true;
      lines.visible = true;
    },
    /** Every frame: the numbers follow the lines; at the edge of the picture they stay readable. */
    update() {
      if (!lines.visible) return;
      const { x: width } = world.core.size;
      for (const { node, at, long } of labels) {
        const s = long && onScreen(world, at, p);
        node.hidden = !s || s.x < -30 || s.x > width + 30;
        if (!node.hidden) node.style.transform = `translate(${Math.min(width - 28, Math.max(28, s.x)).toFixed(1)}px, ${s.y.toFixed(1)}px) translate(-50%, -50%)`;
      }
    },
    hide() {
      if (!lines.visible) return;
      lines.visible = false;
      labels.forEach(l => { l.node.hidden = true; });
    },
    dispose() {
      world.scene.remove(lines);
      lines.geometry.dispose();
      lines.material.dispose();
      labels.forEach(l => l.node.remove());
    },
  };
}
