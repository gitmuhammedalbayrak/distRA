// The journey as one lives it in the city: the bus comes to the stop, I get on, and after the way home it stands there
// once more and drives off. In between plays the picture of the ride (journey/ride.js). places.js starts it.
import { turnTo, yawTo } from "./body.js";
import { el } from "./hud.js";
import { createBus, loadBus } from "./journey/bus.js";
import { BUS, freeAhead, inLane, isAside, laneOf, pace, solidsOf, stepsAt } from "./journey/drive.js";
import { prepareRide, ride } from "./journey/ride.js";
import { pathLength } from "./physics.js";

const LONGEST = 5600;                  // ms from the click until the ride covers the city, whatever happens on the way
const SHORTEST = 2600;                 // with less time than this left nobody waits for a bus
const REACH = 14;                      // metres to the stop: from further away the ride starts at once
const [OPENS, SHUTS] = [0.6, 0.5];     // seconds
const STEP = 0.04;                     // s, the bus is moved in steps of this length
const AWAY = 120;                      // metres after which the bus that drove off is forgotten

/** Somebody who does not want things to move on their own gets no scene. */
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = (rate, dt) => 1 - Math.exp(-rate * dt);
const smooth = (t) => { const k = Math.min(1, Math.max(0, t)); return k * k * (3 - 2 * k); };
/** How much less than usual the picture shows to both sides, 0..1: on a phone held upright there is room for me and the door only. */
const narrow = ({ aspect }) => smooth(1.6 - 1.6 * aspect);

/** Tells the city that is built next that a bus has just brought me: {shown} resolves when the ride has faded away. */
let brought = null;

export function createJourney(world) {
  const { player, plan, hud, sync } = world;
  const cars = [];                     // the buses on the street
  let lane = laneOf(plan.busStop);
  const offPlan = world.bus.on("plan", () => { if (!cars.length) lane = laneOf(plan.busStop); });      // a new house can shift the street
  const arrival = brought;
  brought = null;
  let due = !!arrival && !calm();      // the bus that brought me is still being loaded
  let over = false;                    // this city has been left
  let last = 0;
  let solidAt = "";                    // where buses are solid at the moment

  const people = () => [player.position, ...world.people.list(), ...(world.companion?.entry.human ? [world.companion.entry] : [])].filter(p => !p.roomId);
  const ground = () => world.terrain(lane.x, lane.zAt(lane.x));
  /** A place of the lane as others need it: with the height of the ground. */
  const on = ({ x, z }) => ({ x, y: world.terrain(x, z), z });
  /**
   * Which way I look at home while the bus that brought me is so many metres on its way: along the street. Beside me a narrow
   * picture has no room for the bus; there I look at its door and then after it.
   */
  const lookHome = (metres) => -Math.PI / 2 + narrow(world.camera) * (0.2 + 1.2 * smooth(1 - metres / 9));

  /** Nobody walks through a bus. The city sorts all its walls anew each time, so it hears of a bus only near people, and in steps. */
  function block() {
    const near = cars.filter(car => car.walls && people().some(p => Math.hypot(p.x - car.x, p.z - lane.zAt(car.x)) < 9));
    const places = near.map(car => `${Math.round(car.x * 3)} ${car.walls}`).join();
    if (places === solidAt) return;
    solidAt = places;
    world.solids.setGroup("journey", near.flatMap(car => solidsOf(lane, car.x, car.walls === "open", ground())));
  }

  /** A bus with its driver. x: where it is; v: how fast. act(dt): what it does now; walls: "", "shut" or with the doorway "open". */
  function drive(gltf, line, x, v) {
    const bus = createBus(world, gltf, line);
    let nod = 0;
    let door = 0;
    const car = {
      bus, x, v, walls: "", act: null,
      get door() { return door; },
      /** Rolls on for dt seconds towards `goal` (metres ahead), as far as nobody and no other bus is in the way. */
      go(dt, goal, top) {
        const before = car.v;
        const rears = cars.filter(other => other.x > car.x).map(other => ({ x: other.x - BUS.rear, z: lane.zAt(other.x) }));
        car.v = pace(car.v, Math.min(goal, freeAhead([...people(), ...rears], car.x, lane.zAt)), dt, top);
        car.x += car.v * dt;
        const slope = (d) => (lane.zAt(car.x + d + 0.5) - lane.zAt(car.x + d - 0.5));
        const yaw = -Math.atan(slope(0));
        bus.place(car.x, lane.zAt(car.x), yaw);
        bus.roll(car.v * dt, -Math.atan(slope(2.4)) - yaw);
        // It dips its nose when it brakes and lifts it when it pulls away.
        nod += ((car.v - before) / dt * 0.0032 - nod) * ease(7, dt);
        bus.sway(nod);
      },
      swing(dt, open) {
        door = Math.min(1, Math.max(0, door + (open ? dt / OPENS : -dt / SHUTS)));
        bus.door(door);
      },
      /** The driver looks at me, or at the road again. */
      look(atMe) {
        const head = atMe && player.entry?.human?.head(new THREE.Vector3());
        bus.driver.lookAt(head ? head.setY(head.y - 0.14) : null);
      },
    };
    car.go(1e-3, 0);
    cars.push(car);
    return car;
  }

  function remove(car) {
    cars.splice(cars.indexOf(car), 1);
    car.bus.dispose();
    block();
    if (!cars.length) lane = laneOf(plan.busStop);
  }

  /** The bus closes its door and drives off along the street. each(metres): called all the way. */
  function part(car, each = () => {}) {
    car.look(false);
    car.act = (dt) => {
      each(car.x - lane.x);
      car.swing(dt, false);
      if (car.door > 0) return;
      car.walls = "shut";
      car.go(dt, Infinity, 11);
      if (car.x - lane.x > AWAY) remove(car);
    };
  }

  // --- getting on ----------------------------------------------------------------------------------------------
  /** Does the bus pick me up for this trip? Only in the open and near the stop. */
  function boards({ ship }) {
    if (due || player.scene || ship || calm() || player.roomId || world.xr?.active) return false;
    const wait = on(lane.wait);
    if (Math.hypot(player.position.x - wait.x, player.position.z - wait.z) > REACH) return false;
    const way = player.seat ? [wait] : world.nav.path(player.position, wait, { reach: 0.4, farthest: REACH });
    return !!way && pathLength(player.position, way) < REACH;
  }

  /**
   * The bus comes and I get on, if I may. Resolves when the ride can cover the city. clicked: in the time of
   * performance.now(); answer: the other city may still be asked, and without its yes I do not get on.
   */
  async function board(trip, clicked, answer = Promise.resolve()) {
    const end = clicked + LONGEST;
    if (over || end - performance.now() < SHORTEST || !boards(trip)) return;
    let refused = false;
    answer.catch(() => { refused = true; });
    const gltf = await Promise.race([loadBus(), new Promise(done => setTimeout(done, 250))]).catch(() => null);
    if (gltf && !over && !refused) await getOn(gltf, trip.to, end, answer);
  }

  /** The scene at the stop: the bus comes, I step in, the door closes. Resolves at `end` at the latest. */
  function getOn(gltf, line, end, answer) {
    return new Promise((resolve) => {
      if (player.camMode === "topdown") player.setCamMode(player.settings.camera);
      const time = end - performance.now();
      const hint = el("button", { type: "button", class: "w3-btn w3-skip", title: "Beklemeden yola çık" }, "Geç");
      const freeKeys = world.input.block();
      let welcome = false;
      answer.then(() => { welcome = true; }, () => {});
      const finish = () => {
        clearInterval(late);
        removeEventListener("keydown", onKey, true);
        world.dom.removeEventListener("pointerdown", finish);
        hint.remove();
        if (!welcome) hud.root.classList.remove("w3-staged");      // the window comes back, in which one sees that the city is still being asked
        resolve();
      };
      const onKey = (e) => {
        if (e.repeat || /^(Tab|Shift|Control|Alt|Meta)/.test(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        finish();
      };
      const late = setInterval(() => { if (performance.now() >= end) finish(); }, 100);
      addEventListener("keydown", onKey, true);
      world.dom.addEventListener("pointerdown", finish);
      hint.onclick = finish;
      hud.root.classList.add("w3-staged");
      hud.root.append(hint);

      // A bus that has brought somebody and still stands at the stop takes me along. The less time is left, the nearer a new one already is.
      const there = cars.find(car => Math.abs(car.x - lane.x) < 0.3);
      const way = Math.min(18, Math.max(6, (time - 3200) / 135));
      const car = there ?? drive(gltf, line, lane.x - way, Math.min(10, way * 0.62));
      there?.bus.show(line);
      let waiting = false;
      player.walkTo(on(lane.wait), { run: true, reach: 0.4 }).then(() => { waiting = true; });
      /** Who waits looks at the bus that comes, and then into its door. */
      const watch = (dt) => {
        const { x, z } = player.position;
        if (waiting) player.yaw = player.body.yaw = turnTo(player.body.yaw, yawTo(car.x + BUS.door - x, lane.zAt(car.x) - z), 5, dt);
      };
      let rode = 0;                              // metres that the bus and I have gone together
      const acts = {
        comes(dt) {
          car.walls = "shut";
          car.go(dt, lane.x - car.x);
          watch(dt);
          if (lane.x - car.x > 0.4) return;           // it rolls out
          car.walls = "open";
          car.look(true);
          car.act = acts.opens;
        },
        opens(dt) {
          car.go(dt, lane.x - car.x);
          car.swing(dt, true);
          watch(dt);
          if (car.door < 0.7 || !waiting || !welcome) return;
          player.body.follow([on(lane.step), on(lane.inside)]);
          const street = ground();
          world.steps = (x, z) => {
            const at = stepsAt(lane, x - rode, z);
            return at && { ...at, way: street + at.way, top: street + at.top };
          };
          sync.silent = true;                    // the others see no bus: to them I leave from the stop and do not climb into the air
          sync.gone();
          car.bus.driver.act("nod");
          car.act = acts.boards;
        },
        boards(dt) {
          car.swing(dt, true);
          if (lane.step.z - player.position.z > 0.95) car.act = acts.shuts;
        },
        shuts(dt) {
          car.swing(dt, false);
          if (car.door > 0.12) return;
          car.walls = "";                        // I am inside
          car.look(false);
          car.act = acts.leaves;
          finish();
        },
        leaves(dt) {
          const before = car.x;
          car.swing(dt, false);
          car.go(dt, Infinity, 9);
          rode += car.x - before;
          player.body.x += car.x - before;
        },
      };
      car.act = acts.comes;
      player.scene = {
        lead: null,
        end() {
          finish();
          freeKeys();
          hud.root.classList.remove("w3-staged");
          world.steps = null;
          part(car);
        },
      };
      const jumped = world.companion?.giveWay(on(lane.wait));
      player.scene.lead = director(car, jumped);
    });
  }

  /** The camera of the scene: beside the stop, so that one sees the bus come, me and the door. cut: somebody has just changed places. */
  function director(car, cut) {
    const eye = world.camera;
    const from = { at: eye.position.clone(), turn: eye.quaternion.clone() };
    const at = new THREE.Vector3().copy(on(lane.eye));
    at.y += 1.62;
    const goal = new THREE.Vector3();
    const aim = new THREE.Object3D();
    // It glides there. But if I am looking to where a new bus starts, there is a cut: a bus does not appear out of nothing.
    const view = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse));
    const appears = lane.x - car.x > 1 && view.intersectsSphere(new THREE.Sphere(car.bus.group.position, 5));
    let k = cut || appears ? 1 : 0;
    return (camera, dt) => {
      k = Math.min(1, k + dt / 1.1);
      const near = smooth(1 - (lane.x - car.x) / 12);
      goal.set(plan.busStop.x - 6 + 5.2 * near, ground() + 1.55, plan.busStop.z - 3.1 + (0.25 + 0.75 * narrow(camera)) * near);
      aim.position.copy(at);
      aim.up.set(0, 1, 0);
      aim.lookAt(at.x * 2 - goal.x, at.y * 2 - goal.y, at.z * 2 - goal.z);     // a camera looks along -z
      camera.position.lerpVectors(from.at, at, smooth(k));
      camera.quaternion.slerpQuaternions(from.turn, aim.quaternion, smooth(k));
    };
  }

  /**
   * The ride, behind which the new city takes the place of this one. trip: {from, to, line, ship, home}. It throws if the new
   * city cannot be shown: then I stand at the stop as before. Who has gone to the 2D pages meanwhile travels without a picture.
   */
  async function leave(trip, ms) {
    if (over) return world.travel.enter(trip);
    sync.silent = true;
    sync.gone();
    let shown = null;
    if (trip.home && !trip.ship) brought = { line: trip.from, shown: new Promise((done) => { shown = done; }) };
    try {
      await ride(trip, player.scene ? Math.min(ms, 1200) : ms, () => world.travel.enter(trip));
    } catch (error) {
      sync.silent = false;
      stay();
      throw error;
    } finally {
      brought = null;                          // the new city has taken it, if there is one
    }
    shown?.();
  }

  /** The journey does not take place after all: I stand at the stop, and the bus drives on without me. */
  function stay() {
    if (!player.scene) return;
    const inside = !!world.steps;
    player.scene.end();
    player.scene = null;
    if (inside) player.teleport({ ...on(lane.wait), yaw: 0 });
  }

  // --- coming home ---------------------------------------------------------------------------------------------
  /** Where I stand when a bus has just brought me home. It stands on my left and drives off ahead of me. */
  const start = arrival && { ...on(lane.wait), yaw: lookHome(due ? 0 : Infinity) };

  /** The bus that brought me stands at the stop until the ride has faded away. */
  async function arrive() {
    const gltf = await loadBus();
    if (over) return;
    const car = drive(gltf, arrival.line, lane.x, 0);
    car.walls = "open";
    car.swing(OPENS, true);
    let wait = Infinity;
    arrival.shown.then(() => { wait = 0.3; });
    let look = start.yaw;
    const follow = (metres) => {
      const mine = player.yaw !== look || Math.hypot(player.position.x - start.x, player.position.z - start.z) > 0.2;
      look = mine ? null : lookHome(metres);     // whoever has turned or gone elsewhere keeps the view
      if (!mine) player.yaw = look;
    };
    car.act = (dt) => {
      wait -= dt;
      if (wait < 0) part(car, follow);
    };
  }
  if (due) arrive().catch(err => console.warn("bus", err.message)).finally(() => { due = false; });

  return {
    boards, board, leave, stay, start,
    /** Journeys that are likely now: fetches what they need. */
    prepare(trips) {
      if (trips.some(trip => !trip.ship)) loadBus().catch(err => console.warn("bus", err.message));
      trips.forEach(prepareRide);
    },
    /** Must the place p stay free, for a bus or for the scene in which one picks me up? */
    needs: (p) => (!!player.scene && !isAside(p, lane)) || (due ? [lane] : cars).some(({ x }) => inLane(p, x, lane)),
    /** Every frame. In real time, however slowly the pictures come. */
    update(now) {
      const passed = Math.min(1, (now - last) / 1000);
      last = now;
      if (!cars.length) return;
      const count = Math.max(1, Math.ceil(passed / STEP));
      for (let i = 0; i < count; i += 1) cars.slice().forEach(car => car.act(passed / count));
      block();
    },
    dispose() {
      over = true;
      offPlan();
      player.scene?.end();
      player.scene = null;
      cars.slice().forEach(remove);
    },
  };
}
