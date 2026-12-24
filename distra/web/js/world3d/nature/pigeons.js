// Pigeons on the square: they walk about and peck, step aside for people, and fly off to another place when somebody
// comes too near. Each viewer has birds of his own; nothing in the city depends on them.
import { instead, patch } from "./shade.js";
import { clamp01, hash, lerp, smooth } from "./site.js";

const GREY = [0.2, 0.225, 0.262];
const PALE = [0.3, 0.325, 0.36];
const SLATE = [0.075, 0.09, 0.115];
const DARK = [0.028, 0.03, 0.036];
const GREEN = [0.05, 0.125, 0.085];
const VIOLET = [0.13, 0.09, 0.14];
const BEAK = [0.06, 0.055, 0.05];
const LEG = [0.36, 0.075, 0.06];
const SHADOW = [0.07, 0.066, 0.06];

/** Line from tail to beak: [z, height, half width, half height, colour above, colour below]; it looks towards -z. */
const BODY = [
  [0.192, 0.08, 0.026, 0.003, DARK, DARK], [0.168, 0.084, 0.03, 0.005, DARK, DARK], [0.16, 0.086, 0.029, 0.007, GREY, PALE], [0.11, 0.095, 0.03, 0.017, PALE, PALE],
  [0.07, 0.102, 0.044, 0.034, PALE, PALE], [0.02, 0.107, 0.055, 0.049, GREY, GREY], [-0.03, 0.114, 0.057, 0.054, GREY, GREY], [-0.066, 0.13, 0.048, 0.047, SLATE, VIOLET],
  [-0.086, 0.158, 0.033, 0.036, GREEN, VIOLET], [-0.093, 0.185, 0.022, 0.026, GREEN, GREEN], [-0.099, 0.206, 0.02, 0.0225, SLATE, SLATE], [-0.114, 0.216, 0.0185, 0.02, SLATE, SLATE],
  [-0.13, 0.214, 0.0125, 0.013, SLATE, SLATE], [-0.137, 0.211, 0.006, 0.0065, PALE, BEAK], [-0.157, 0.202, 0.0012, 0.0015, BEAK, BEAK],
];
/** Height, half width and half height of the body at a place between tail and neck. */
function bodyAt(z) {
  const k = Math.max(0, Math.min(5, BODY.findIndex((b, i) => z >= BODY[i + 1][0])));
  const [a, b] = [BODY[k], BODY[k + 1]];
  return [1, 2, 3].map(i => lerp(a[i], b[i], clamp01((a[0] - z) / (a[0] - b[0]))));
}
const SEG = 9;
/** Folded wing: along from shoulder to tip, across from the back down the side. Colours per strip: the two dark bars. */
const ALONG = [0, 0.3, 0.52, 0.6, 0.72, 0.8, 1];
const BARS = [GREY, PALE, PALE, DARK, PALE, DARK, SLATE];

function pigeon(shadow) {
  const out = { position: [], normal: [], color: [], aOpen: [], aPart: [] };
  const index = [];
  /** part: [share of the head's movements, 1 = wing / 2 = shadow, side of a leg]; open: place with spread wings. */
  const point = (p, n, c, part = [0, 0, 0], open = p) => {
    out.position.push(...p);
    out.normal.push(...n);
    out.color.push(...c);
    out.aOpen.push(...open);
    out.aPart.push(...part);
    return out.position.length / 3 - 1;
  };
  BODY.forEach(([z, y, rx, ry, above, below], k) => {
    const [a, b] = [BODY[Math.max(0, k - 1)], BODY[Math.min(BODY.length - 1, k + 1)]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [uz, uy] = [(b[1] - a[1]) / long, -(b[0] - a[0]) / long];     // upwards, square to the line
    for (let i = 0; i < SEG; i += 1) {
      const t = (i / SEG) * 2 * Math.PI;
      const [side, up] = [Math.sin(t), Math.cos(t)];
      point([side * rx, y + up * ry * uy, z + up * ry * uz], [side, up * uy, up * uz], up > -0.2 ? above : below, [smooth(-0.05, -0.095, z), 0, 0]);
    }
  });
  for (let k = 0; k + 1 < BODY.length; k += 1) {
    for (let i = 0; i < SEG; i += 1) {
      const [a, b] = [k * SEG + i, k * SEG + ((i + 1) % SEG)];
      index.push(a, b, a + SEG, b, b + SEG, a + SEG);
    }
  }
  for (const s of [-1, 1]) {
    const at = out.position.length / 3;
    ALONG.forEach((a, k) => {
      for (const across of [0, 0.5, 1]) {
        // Folded it lies on the body and crosses over the tail; spread it is a pointed wing swept back a little.
        const t = lerp(lerp(0.3, 0.04, a), lerp(1.8, 0.9, a), across);
        const z = lerp(-0.05, 0.166, a) - 0.016 * (1 - Math.abs(2 * across - 1)) * (1 - a);
        const [y, rx, ry] = bodyAt(z);
        const off = 0.0045 + 0.004 * Math.sin(a * Math.PI);
        const chord = 0.115 * (1 - 0.82 * a ** 2.2);
        const open = [s * (0.04 + 0.31 * a), 0.138, -0.052 + 0.085 * a * a - 0.02 * Math.sin(a * Math.PI) + chord * (1 - across)];
        point([s * Math.sin(t) * (rx + off), y + Math.cos(t) * (ry + off), z], [s * Math.sin(t), Math.cos(t), 0], BARS[k], [0, 1, a], open);
      }
    });
    for (let k = 0; k + 1 < ALONG.length; k += 1) {
      for (let i = 0; i < 2; i += 1) {
        const [a, b, c, d] = [0, 1, 3, 4].map(q => at + k * 3 + i + q);
        index.push(...(s > 0 ? [a, c, b, b, c, d] : [a, b, c, b, d, c]));
      }
    }
    // Eye, leg and foot.
    const eye = [[0, 0.003], [0.003, 0], [0, -0.003], [-0.003, 0]].map(([dz, dy]) => point([s * 0.0188, 0.2195 + dy, -0.1165 + dz], [s, 0, 0], DARK, [1, 0, 0]));
    index.push(eye[0], eye[1], eye[2], eye[0], eye[2], eye[3]);
    const [x, z] = [s * 0.021, 0.008];
    const leg = [[-0.0032, 0.0025], [0.0032, 0.0025], [0, -0.0035]].map(([dx, dz]) => [0.075, 0.004].map(y => point([x + dx, y, z + dz], [dx * 280, 0, dz * 280], LEG, [0, 0, s])));
    leg.forEach(([a, b], i) => { const [c, d] = leg[(i + 1) % 3]; index.push(a, c, b, c, d, b); });
    const heel = point([x, 0.004, z + 0.016], [0, 1, 0], LEG, [0, 0, s]);
    const toes = [-0.016, -0.005, 0.005, 0.016].map((dx, i) => point([x + dx, 0.004, z - (i % 3 ? 0.032 : 0.024)], [0, 1, 0], LEG, [0, 0, s]));
    index.push(heel, toes[1], toes[0], heel, toes[2], toes[1], heel, toes[3], toes[2]);
  }
  if (shadow) {
    const at = point([0, 0, 0.01], [0, 1, 0], SHADOW, [0, 2, 0]);
    for (let i = 0; i < 9; i += 1) { const t = (i / 9) * 2 * Math.PI; point([Math.sin(t) * 0.05, 0, 0.01 + Math.cos(t) * 0.14], [0, 1, 0], SHADOW, [0, 2, 0]); }
    for (let i = 0; i < 9; i += 1) index.push(at, at + 1 + i, at + 1 + ((i + 1) % 9));
  }
  const geo = new THREE.BufferGeometry();
  for (const [name, list] of Object.entries(out)) geo.setAttribute(name, new THREE.Float32BufferAttribute(list, 3));
  geo.setIndex(index);
  return geo;
}

const VERTEX = [
  ["", `attribute vec3 aOpen, aPart; attribute vec4 aMove; uniform vec3 uSun;
    // Turns what is ahead (-z) downwards around a point; x = z, y = height.
    vec2 nod(vec2 p, vec2 about, float angle) { p -= about; float c = cos(angle), s = sin(angle); return about + vec2(p.x * c - p.y * s, p.x * s + p.y * c); }`],
  instead("beginnormal_vertex", `
    // aMove: how deep it pecks 0..1, phase of the steps, how far the wings are spread 0..1, phase of the wing beat.
    float peck = aMove.x * 0.62, dip = aPart.x * aMove.x * 1.05;
    bool wing = aPart.y == 1.0, leg = aPart.z != 0.0 && !wing;
    vec3 objectNormal = wing ? mix(normal, vec3(0.0, 1.0, 0.0), aMove.z) : normal;
    if (!leg) objectNormal.zy = nod(objectNormal.zy, vec2(0.0), peck + dip);`),
  instead("begin_vertex", `
    vec3 transformed = wing ? mix(position, aOpen, aMove.z) : position;
    if (aPart.y == 2.0) {
      // Where there is no shadow map: a dark patch on the ground, moved away from the sun.
      vec3 foot = instanceMatrix[3].xyz;
      transformed += transpose(mat3(instanceMatrix)) * vec3(-uSun.x / uSun.y * (foot.y + 0.12), 0.004 - foot.y, -uSun.z / uSun.y * (foot.y + 0.12));
    } else if (leg) {
      transformed.zy = nod(transformed.zy, vec2(0.008, 0.078), aPart.z * sin(aMove.y) * 0.55 * (1.0 - aMove.z) + 1.35 * aMove.z);
    } else {
      if (wing) {
        float beat = aMove.z * (0.28 + 0.85 * sin(aMove.w - aPart.z * 0.7)), side = sign(aOpen.x);
        float reach = abs(transformed.x) - 0.04 * aMove.z;
        transformed.xy = mix(transformed.xy, vec2(side * (0.04 + reach * cos(beat)), transformed.y + reach * sin(beat)), aMove.z);
      }
      transformed.z -= aPart.x * 0.014 * sin(aMove.y * 2.0);
      transformed.zy = nod(transformed.zy, vec2(-0.055, 0.133), dip);
      transformed.zy = nod(transformed.zy, vec2(0.008, 0.078), peck);
    }`),
];

const AWAY = 2.1;      // metres: they step aside for people who come nearer than this
const FRIGHT = 0.95;   // and fly off, sooner if somebody comes fast
const HASTE = 0.3;     // metres sooner per metre per second
const HOPS = 5.2;      // metres per second in the air
const SEEN = 60;       // metres: nobody notices them further away

export function createPigeons(world, site, shared, solids) {
  const { core, quality: { settings: s } } = world;
  const group = new THREE.Group();
  group.name = "pigeons";
  const count = s.pbr ? 15 : 9;
  const geo = pigeon(!s.shadows);
  const move = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute("aMove", move);
  const params = { vertexColors: true, side: THREE.DoubleSide };
  const mat = s.pbr ? new THREE.MeshStandardMaterial({ ...params, roughness: 0.55, metalness: 0 }) : new THREE.MeshLambertMaterial({ ...params, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -12 });
  core.useEnvironment(mat, "day");
  patch(mat, "pigeons", { uSun: shared.uSun }, { vertexShader: VERTEX });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.name = "pigeons";
  mesh.castShadow = s.shadows > 0;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(mesh);

  // ---- where they can be: on the square, for the street belongs to the bus ----
  const { plaza, fountain, stop } = site;
  const field = { minX: plaza.minX + 1, maxX: plaza.maxX - 1, minZ: plaza.minZ + 0.4, maxZ: plaza.maxZ - 1 };
  const boxes = solids.filter(b => b.maxX > field.minX && b.minX < field.maxX && b.maxZ > field.minZ && b.minZ < field.maxZ);
  const free = (x, z, pad = 0.14) => x > field.minX && x < field.maxX && z > field.minZ && z < field.maxZ
    && !boxes.some(b => x > b.minX - pad && x < b.maxX + pad && z > b.minZ - pad && z < b.maxZ + pad);
  /** Straight way through the air, clear of the fountain house, the shelter and the trunks. */
  const open = (a, b) => {
    const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.5);
    for (let i = 0; i <= n; i += 1) {
      const [x, z] = [lerp(a.x, b.x, i / n), lerp(a.z, b.z, i / n)];
      if (Math.hypot(x - fountain.x, z - fountain.z) < 3.5 || Math.hypot(x - stop.x, z - stop.z) < 2.6 || !free(x, z, 0.4)) return false;
    }
    return true;
  };
  const around = (p, r) => {
    for (let k = 0; k < 12; k += 1) {
      const [a, d] = [Math.random() * 2 * Math.PI, Math.sqrt(Math.random()) * r];
      const q = { x: p.x + d * Math.sin(a), z: p.z + d * Math.cos(a) };
      if (free(q.x, q.z)) return q;
    }
    return { x: p.x, z: p.z };
  };
  const places = [[1.9, 1.6], [-2.9, 2.4], [5.6, 1.7], [-5.6, 5.2], [2.6, 9.4], [-7.4, 9]].map(([x, z]) => ({ x, z: plaza.minZ + z })).filter(p => free(p.x, p.z, 0.8));
  const flocks = [0, 1].map(k => ({ place: places[k], calm: 0 }));

  const birds = Array.from({ length: count }, (_, i) => {
    const flock = flocks[i < count * 0.6 ? 0 : 1];
    return { ...around(flock.place, 1.5), y: 0, flock, yaw: Math.random() * 6.28, pitch: 0, speed: 0, act: "look", left: Math.random() * 2, goal: null, flight: null, alarm: 0, near: null, distance: 0, step: 0, peck: 0, spread: 0, beat: 0, size: 0.94 + 0.12 * hash(i, 1, 401) };
  });
  const coats = [[1, 1, 1], [1, 1, 1], [0.6, 0.6, 0.64], [1.15, 1.12, 1.05], [0.9, 0.8, 0.72], [2.3, 2.15, 1.95]];
  birds.forEach((b, i) => mesh.setColorAt(i, new THREE.Color().setRGB(...coats[Math.floor(hash(i, 2, 401) * coats.length)])));

  /** False if there is no clear way to fly. */
  function takeOff(b, people) {
    const { flock } = b;
    if (flock.calm <= 0) {
      // The whole flock agrees on the place that is farthest from everybody.
      const away = (p) => Math.min(...people.map(o => Math.hypot(o.x - p.x, o.z - p.z))) + Math.random() * 3;
      flock.place = places.filter(p => p !== flock.place && open(b, p)).sort((p, q) => away(q) - away(p))[0] || flock.place;
      flock.calm = 3;
      birds.forEach((o) => { if (o !== b && o.flock === flock && !o.flight && Math.hypot(o.x - b.x, o.z - b.z) < 2.4 && Math.random() < 0.85) o.alarm = 0.05 + Math.random() * 0.4; });
    }
    b.alarm = 0;
    const to = Array.from({ length: 16 }, (_, k) => (k < 6 ? around(flock.place, 1.6) : around(b, 8))).find(p => open(b, p));
    if (!to) return false;
    const far = Math.hypot(to.x - b.x, to.z - b.z);
    b.flight = { from: { x: b.x, z: b.z }, to, time: 0, all: 0.7 + far / HOPS, high: 0.7 + Math.min(1.9, far * 0.2) + Math.random() * 0.5 };
    return true;
  }

  /** Turns towards a direction, at most `rate` radians per second. */
  const turnTo = (b, dx, dz, rate, dt) => {
    const want = Math.atan2(-dx, -dz);
    const d = Math.atan2(Math.sin(want - b.yaw), Math.cos(want - b.yaw));
    b.yaw += Math.sign(d) * Math.min(Math.abs(d), rate * dt);
    return Math.abs(d);
  };
  function fly(b, dt) {
    const f = b.flight;
    f.time += dt;
    const t = Math.min(1, f.time / f.all);
    const way = lerp(t, smooth(0, 1, t), 0.8);
    const [dx, dz] = [f.to.x - f.from.x, f.to.z - f.from.z];
    b.x = f.from.x + dx * way;
    b.z = f.from.z + dz * way;
    b.y = f.high * (1 - (1 - 2 * t ** 0.75) ** 2);
    turnTo(b, dx || 0.01, dz, 9, dt);
    b.pitch = lerp(0.75, -0.55, smooth(0, 0.35, t)) * (1 - smooth(0.12, 0.5, t)) + 0.5 * smooth(0.72, 0.95, t) * (1 - smooth(0.95, 1, t));
    b.spread = smooth(0, 0.09, f.time) * (1 - smooth(f.all - 0.14, f.all, f.time));
    b.beat += dt * (t > 0.45 && t < 0.72 ? 26 : 44);
    b.peck = 0;
    if (t >= 1) Object.assign(b, { flight: null, y: 0, pitch: 0, spread: 0, act: "look", left: 0.5 + Math.random() });
  }
  function live(b, dt, people) {
    let near = null;
    let d = Infinity;
    for (const o of people) {
      const far = Math.hypot(o.x - b.x, o.z - b.z);
      if (far < d && Math.abs(o.y || 0) < 2.5) [near, d] = [o, far];
    }
    const speed = near && near === b.near ? Math.max(0, Math.min(6, (b.distance - d) / dt)) : 0;
    [b.near, b.distance] = [near, d];
    const alarmed = b.alarm > 0 && (b.alarm -= dt) <= 0;
    if ((d < FRIGHT + HASTE * speed || alarmed) && takeOff(b, people)) return;
    let want = 0;
    if (d < AWAY) {
      // Out of the way, without hurry as long as there is room.
      want = lerp(1.25, 0.45, smooth(FRIGHT, AWAY, d));
      const side = b.size > 1 ? 0.5 : -0.5;
      const [ax, az] = [(b.x - near.x) / d, (b.z - near.z) / d];
      turnTo(b, ax - az * side, az + ax * side, 7, dt);
      b.act = "look";
      b.left = 0.6;
    } else if (b.act === "walk") {
      const [dx, dz] = [b.goal.x - b.x, b.goal.z - b.z];
      const off = turnTo(b, dx, dz, 4, dt);
      want = off > 0.9 ? 0 : 0.3;
      if (Math.hypot(dx, dz) < 0.06) b.left = 0;
    }
    b.left -= dt;
    if (b.left <= 0) {
      const next = Math.random();
      b.act = next < 0.5 ? "peck" : next < 0.85 ? "walk" : "look";
      b.left = b.act === "peck" ? 1 + Math.random() * 2.5 : b.act === "walk" ? 5 : 0.6 + Math.random() * 1.6;
      if (b.act === "walk") b.goal = around(Math.hypot(b.x - b.flock.place.x, b.z - b.flock.place.z) > 2.2 ? b.flock.place : b, 0.9);
    }
    b.speed += (want - b.speed) * Math.min(1, dt * 9);
    if (b.speed > 0.01) {
      const [x, z] = [b.x - Math.sin(b.yaw) * b.speed * dt, b.z - Math.cos(b.yaw) * b.speed * dt];
      if (free(x, z) || !free(b.x, b.z)) [b.x, b.z] = [x, z];
      else { b.yaw += 2.2 * dt * 4; b.left = Math.min(b.left, 0.2); }
      b.step += (b.speed * dt * 2 * Math.PI) / 0.19;
    }
    // Quick jabs with short stops at the ground, as they really do it.
    const t = b.left * 1.9;
    const jab = b.act === "peck" && want === 0 ? smooth(0.05, 0.3, t % 1) * (1 - smooth(0.62, 0.9, t % 1)) : 0;
    b.peck += (jab - b.peck) * Math.min(1, dt * 22);
  }

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler(0, 0, 0, "YXZ");
  return {
    group,
    update(dt, now, eye) {
      mesh.visible = birds.some(b => Math.hypot(b.x - eye.x, b.z - eye.z) < SEEN && shared.view.sees(b.x, b.y, b.z, 0.6));
      if (!mesh.visible) return;
      const people = world.people ? [world.player.position, ...world.people.near(30)] : [];
      flocks.forEach((f) => { f.calm -= dt; });
      birds.forEach((b, i) => {
        if (b.flight) fly(b, dt); else live(b, dt, people);
        q.setFromEuler(e.set(b.pitch, b.yaw, 0));
        mesh.setMatrixAt(i, m.compose({ x: b.x, y: b.y + 0.012, z: b.z }, q, { x: b.size, y: b.size, z: b.size }));
        move.setXYZW(i, b.peck, b.step, b.spread, b.beat);
      });
      mesh.instanceMatrix.needsUpdate = true;
      move.needsUpdate = true;
    },
    dispose() { geo.dispose(); mat.dispose(); mesh.dispose(); },
  };
}
