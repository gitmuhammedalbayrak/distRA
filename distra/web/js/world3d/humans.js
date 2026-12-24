// People: a skinned body with clothes, hair and a face for every actor, the way he walks, sits, works and talks.
// Others say where a person is and what he does; this module makes it look alive.
//
// world.humans = {
//   ready: Promise, looks() -> [{id, label, thumb}], defaultLook(actor) -> id,
//   spawn({actor, kind, look}) -> human, update(dt, now, eye), dispose()
// }
// human = {
//   root: Object3D (feet on the floor), look, setLook(id), hit: Object3D for picking,
//   place({x, y, z, yaw}, {carried: nobody has walked there, the walls have moved}), move({speed, mode}),
//   sit(seat | null, {instant}) -> Promise, seated,
//   act(name), talk(ms), work("type" | "read" | "phone" | null), lookAt(point | null): follows a head at that point,
//   head(target) -> target: the point above the head, setIndoor(bool), setVisible(bool), dispose()
// }
import { loadGLB, loadJSON } from "./assets.js";
import { hash, norm } from "./humans/math.js";
import { liftFeet } from "./humans/feet.js";
import { makeGround } from "./humans/ground.js";
import { thingOf } from "./humans/hands.js";
import { loadLook, makeSpots, readRig, wearLook } from "./humans/look.js";
import { liven, makeMind } from "./humans/mind.js";
import { sexOf } from "./humans/names.js";
import { makeSet } from "./humans/moves.js";
import {
  actPerson, embody, lookPerson, makePerson, placePerson, sitPerson, talkPerson, tallPerson, tickPerson,
} from "./humans/person.js";
import { makeFigure, posePerson } from "./humans/posing.js";
import { skinBones } from "./humans/rig.js";
import { tableAt } from "./humans/seat.js";
import { harden, makeSoftener } from "./humans/soften.js";
import { makeThings, placeThing } from "./humans/things.js";

const FAR = 12;              // metres; beyond this the simple body is enough
const SPOTS = 96;
const FEET = 14;             // metres; farther away the soles have no shadow of their own
const CARPET = 0.021;        // shadows lie on top of the carpets
const STRIDE = 0.1;          // seconds; longer frames are worked out in several steps
const LONGEST = 1.5;         // seconds of a frame that count; the player makes the same cut
const HEAD_ROOM = 0.12;      // from the crown to the point where labels stand
const NEAR_EYE = 0.8;        // metres before the camera behind me: from there the back of a head fills the picture

export function createHumans(world) {
  const { core, scene, quality } = world;
  const s = quality.settings;
  const people = new Set();
  const looks = new Map();       // id -> facts of the manifest
  const wardrobe = new Map();    // id -> promise of a loaded look
  const sets = new Map();        // "m" | "f" -> movements
  // Soft shadows on the floor. Where the sun does not reach, people would seem to float without them.
  const spots = makeSpots(SPOTS);
  scene.add(spots);
  const things = makeThings(core);
  const ground = makeGround(world);
  const hitShape = new THREE.CapsuleGeometry(0.28, 1.24, 2, 8).translate(0, 0.9, 0).scale(1, 1 / 1.8, 1);   // 1 m high
  const hitMaterial = new THREE.MeshBasicMaterial();
  let manifest = null;
  let gone = false;

  const ready = loadJSON("humans/manifest.json").then(async (m) => {
    m.looks.forEach(l => looks.set(l.id, l));
    await Promise.all(Object.entries(m.sets).map(async ([id, info]) => {
      const gltf = await loadGLB(`humans/${info.file}`);
      sets.set(id, makeSet(readRig(gltf.scene), gltf.animations, m.clips[id], info, m.bones));
    }));
    manifest = m;                  // from now on people can be dressed
    if (!gone) people.forEach(p => p.dress());
  }).catch(err => console.warn("people", err.message));

  function defaultLook(actor) {
    if (!manifest) return null;
    const sex = sexOf(actor);
    const suiting = manifest.looks.filter(l => !sex || l.set === sex);
    return suiting[hash(actor) % suiting.length].id;
  }

  function fetchLook(id) {
    if (!wardrobe.has(id)) {
      const facts = looks.get(id);
      const job = loadLook(facts, sets.get(facts.set), core);
      job.catch(() => wardrobe.delete(id));
      wardrobe.set(id, job);
    }
    return wardrobe.get(id);
  }

  function spawn({ actor, kind = "human", look }) {
    const me = Object.assign(makePerson(actor), { ground });
    const root = new THREE.Group();
    root.name = `person ${actor}`;
    scene.add(root);
    const hit = new THREE.Mesh(hitShape, hitMaterial);
    hit.visible = false;               // a ray finds it all the same
    hit.userData.person = { actor, kind };
    root.add(hit);
    let wanted = look || null;
    let outfit = null;
    let indoor = false;
    let shown = true;
    let alive = true;
    let dressed = null;
    const complete = new Promise((resolve) => { dressed = resolve; });

    const person = {
      me, root, hit, held: null, distance: 0, far: false, wait: 1, stale: true, seen: false,
      get indoor() { return indoor; },
      get outfit() { return outfit; },
      get visible() { return shown && outfit !== null; },      // seen: and in the picture
      /** Puts the wanted look on as soon as it is there; until then the old one stays. */
      dress() {
        if (!manifest || !alive) return;
        const id = looks.has(wanted) ? wanted : defaultLook(actor);
        if (outfit?.look.facts.id === id) return;
        fetchLook(id).then((l) => {
          const now = looks.has(wanted) ? wanted : defaultLook(actor);
          if (!alive || id !== now || outfit?.look === l) return;
          const set = sets.get(l.facts.set);
          outfit?.dispose();
          outfit = wearLook(l, indoor);
          outfit.setFar(person.far);
          outfit.fit.visible = false;  // until the first pose is worked out
          root.add(outfit.fit);
          if (me.set !== set) {
            makeFigure(me, set);
            me.soft = makeSoftener(set.rig);
            me.mind ||= makeMind(me);
          }
          embody(me, set, l.facts, l.lap);
          person.stale = true;
        }).catch(err => console.warn("look", id, err.message)).finally(dressed);
      },
    };
    people.add(person);

    const human = {
      actor, kind, root, hit,
      /** Resolves when the body is there, or when it is certain that none will come. */
      ready: complete,
      get look() { return wanted; },
      get seated() { return me.stage === "seated"; },
      setLook(id) { wanted = id; person.dress(); },
      place(pose, { carried = false } = {}) {
        placePerson(me, pose, carried);
        if (person.stale) show(person);
      },
      move({ mode }) {
        me.mode = mode;
        me.ownRod = actor === world.sync?.you;     // the game of fishing draws the rod of its player
      },
      sit(seat, { instant = false } = {}) { return sitPerson(me, seat, tableAt(seat, world.items), instant || !shown && !me.goal); },
      act(name) { actPerson(me, name); },
      talk(ms) { talkPerson(me, ms / 1000); },
      work(what) { me.work = what; },
      lookAt(point) { lookPerson(me, point, bodies()); },
      head(target) {
        return target.set(root.position.x, root.position.y + tallPerson(me) + HEAD_ROOM, root.position.z);
      },
      setIndoor(on) {
        if (on === indoor) return;
        indoor = on;
        outfit?.setRoom(on);
      },
      setVisible(on) {
        shown = on;
        root.visible = on;
        if (!on) person.stale = true;
      },
      dispose() {
        alive = false;
        outfit?.dispose();
        root.removeFromParent();
        people.delete(person);
        dressed();
      },
    };
    person.dress();
    ready.then(() => { if (!manifest) dressed(); });
    return human;
  }

  function* bodies() { for (const p of people) yield p.me; }

  /** Moves the picture of a person to where the animation has him. */
  function show(person) {
    const { me, root, hit } = person;
    root.position.set(me.x, me.y, me.z);
    root.rotation.y = me.yaw + Math.PI;
    hit.scale.y = tallPerson(me);
  }

  const order = [];
  const frustum = new THREE.Frustum();
  const view = new THREE.Matrix4();
  const sphere = new THREE.Sphere(new THREE.Vector3(), 2.4);
  const inView = (person) => {
    if (person.distance < 3 || core.renderer.xr?.isPresenting) return true;
    sphere.center.set(person.me.x, person.me.y + 1, person.me.z);
    return frustum.intersectsSphere(sphere);
  };

  /** Is the eye inside this body? There one would see the clothes from behind. The camera behind me keeps more room to other people. */
  function around({ me, root }, eye) {
    const { player } = world;
    const room = player?.camMode === "tps" && root !== player.entry?.human?.root ? NEAR_EYE : 0.3;
    return norm(me.x - eye.x, me.z - eye.z) < room && eye.y > me.y && eye.y < me.y + tallPerson(me) + 0.1;
  }

  /** Seconds between two poses: far people move a little less smoothly. */
  function pace(person) {
    if (person.distance < 7 && !person.far) return 0;
    const step = person.distance < 14 ? 1 / 30 : person.distance < 26 ? 1 / 20 : 1 / 12;
    return step * (s.humanFps < 30 ? 2 : 1);
  }

  function update(dt, now, eye) {
    dt = Math.min(dt, LONGEST);
    const steps = Math.max(1, Math.ceil(dt / STRIDE - 1e-6));  // rare pictures must not slow the movements down
    order.length = 0;
    const from = eye || world.camera.position;
    for (const p of people) {
      for (let left = steps; left > 0; left -= 1) tickPerson(p.me, dt / steps, left);
      p.distance = norm(p.me.x - from.x, p.me.y + 1 - from.y, p.me.z - from.z);
      // sorted while filling: the list is short and hardly changes
      let i = order.length;
      order.push(p);
      for (; i > 0 && order[i - 1].distance > p.distance; i -= 1) order[i] = order[i - 1];
      order[i] = p;
    }
    const { camera } = world;
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    let rank = 0;                    // among those in the picture, the nearest first
    for (const p of order) {
      p.wait += dt;
      const ready = p.visible && p.me.main.clip !== null;
      if (ready) p.root.visible = !around(p, from);
      p.seen = ready && p.root.visible && inView(p);
      const far = !p.seen || rank >= s.fullHumans || p.distance > (p.far ? FAR - 0.5 : FAR + 0.5);
      const nearer = p.far && !far;  // the face has not been worked out while the simple body was seen
      if (far !== p.far) { p.far = far; p.outfit?.setFar(far); }
      if (!p.seen) {                 // costs no pose, but goes along: no body may stay behind where it was seen last
        p.stale = true;
        show(p);
        continue;
      }
      rank += 1;
      if (p.stale || nearer || p.wait >= pace(p) * 0.9) pose(p);
    }
    drawSpots();
  }

  function pose(p) {
    const { me, outfit } = p;
    if (p.stale || p.wait > 0.4) {
      harden(me.soft);
      liftFeet(me.feet);
      p.wait = Math.min(p.wait, 0.1);
      p.stale = false;
    }
    liven(me, p.wait);
    posePerson(me, p.wait, !p.far);
    p.wait = 0;
    const { look } = outfit;
    skinBones(me.pose, look.bones, look.inverse, p.far ? look.farJoints : look.joints, outfit.matrices);
    outfit.touch();
    outfit.fit.visible = true;
    showThing(p);
    show(p);
  }

  const spot = new Float32Array(7);
  /** The phone, cup, page or rod in somebody's hands. */
  function showThing(p) {
    let name = thingOf(p.me);
    if (p.far && name !== "rod") name = null;
    if (!name && !p.held) return;
    p.held ||= Object.assign(new THREE.Mesh(), { name: "thing", castShadow: true, receiveShadow: true, raycast() {} });
    const { held, outfit } = p;
    const size = name ? placeThing(p.me, name, spot) : 0;
    held.visible = size > 0.02;
    if (!held.visible) return;
    if (held.parent !== outfit.fit) outfit.fit.add(held);
    held.geometry = things.shapes[name];
    held.material = p.indoor ? things.room : things.day;
    held.position.fromArray(spot);
    held.quaternion.fromArray(spot, 3);
    held.scale.setScalar(size);
  }

  const spotAt = new THREE.Matrix4();
  const spotSize = new THREE.Vector3();
  function drawSpots() {
    let n = 0;
    const draw = (x, y, z, wide, long, yaw, dark) => {
      if (n >= SPOTS || dark < 0.02) return;
      spots.setMatrixAt(n, spotAt.makeRotationY(yaw).scale(spotSize.set(wide, 1, long)).setPosition(x, y, z));
      spots.instanceColor.setX(n, dark);
      n += 1;
    };
    for (const p of order) {
      if (!p.seen || p.distance > 30) continue;
      const { me } = p;
      const up = me.y - me.floor;      // a body in the air: the shadow gets wider and fainter
      if (!ground.tread(me.x, me.z)) draw(me.x, me.floor + CARPET, me.z, 0.95 + up * 0.5, 0.95 + up * 0.5, 0, 0.36 / (1 + up * 4));
      if (p.distance > FEET) continue;
      for (const f of me.feet.both) {
        const dx = f.ballX - f.heelX, dz = f.ballZ - f.heelZ;      // the middle of the shoe is nearer to the ball
        const away = (f.high + up) * 9;
        draw(f.heelX + dx * 0.66, f.floor - up + CARPET, f.heelZ + dz * 0.66, 0.25 + away * 0.06, 0.45 + away * 0.06, Math.atan2(dx, dz), 0.72 / (1 + away * away));
      }
    }
    spots.count = n;
    spots.instanceMatrix.needsUpdate = true;
    spots.instanceColor.needsUpdate = true;
  }

  return {
    ready, defaultLook, spawn, update,
    looks: () => [...looks.values()].map(({ id, label, thumb }) => ({ id, label, thumb: `/web/assets/humans/${thumb}` })),
    dispose() {
      gone = true;
      for (const p of people) { p.outfit?.dispose(); p.root.removeFromParent(); }
      people.clear();
      for (const job of wardrobe.values()) job.then(l => l.dispose(), () => {});
      things.dispose();
      hitShape.dispose();
      hitMaterial.dispose();
      spots.removeFromParent();
      spots.geometry.dispose();
      spots.material.map.dispose();
      spots.material.dispose();
      spots.dispose();
    },
  };
}
