// The 3D view: builds the city on screen from the server's state, keeps it running and in step with the server.
// This file only decides the order and the life time of the parts. ../world3d.js loads it after three.js.
import { onProgress } from "./assets.js";
import { createArchive } from "./archive3d.js";
import { createChat } from "./chat3d.js";
import { changedRooms, cityOf, doing, news, sameOpenings, sameStructure, startPlace, travelled } from "./city.js";
import { createCompanion } from "./companion3d.js";
import { createCrew } from "./crew3d.js";
import { createDesk } from "./desk3d.js";
import { createEdit } from "./edit.js";
import { createFishing } from "./fishing3d.js";
import { createNews } from "./found3d.js";
import { createFurniture } from "./furniture-models.js";
import { createHumans } from "./humans.js";
import { createInteract } from "./interact.js";
import { createLabels } from "./labels.js";
import { planWorld, roomAt } from "./layout.js";
import { createLibrary } from "./library3d.js";
import { createMaterials } from "./materials.js";
import { createMinimap } from "./minimap.js";
import { createPeople } from "./people3d.js";
import { createNav, createSolids } from "./physics.js";
import { createPlaces } from "./places.js";
import { arrivalSpot, createPlayer } from "./player.js";
import { createRenderCore } from "./render.js";
import { createSocial } from "./social3d.js";
import { createTopView } from "./topview.js";
import { createTown } from "./town.js";
import { createVoice } from "./voice3d.js";
import { createWindows } from "./windows3d.js";
import { createWorld } from "./world.js";
import { createSync } from "./worldsync.js";
import { createXR } from "./xr.js";
import { el, pretty } from "./hud.js";

/** Why a city ends the live connection for good. */
const ENDINGS = {
  expired: "Ziyaret süreniz doldu.",
  kicked: "Bu şehirden çıkarıldınız.",
  host_too_old: "Bu şehir eski bir sürüm çalıştırıyor; insanlar canlı görünmez.",
};
/**
 * Tells that there is no live connection, for as long as there is none: nobody sees then where one goes. A lost one is told
 * after a moment, because most are back at once, and so is one that never came up; one that the city has ended is told with
 * its reason, as soon as somebody can read it (`open`: the loading screen has gone).
 */
export function tellOfLine({ bus, toast, sync }, open) {
  let waiting = 0;
  let told = null;
  let over = false;
  function soon(text) {
    clearTimeout(waiting);
    waiting = setTimeout(() => { told = toast(text, "error", Infinity); }, 2500);
  }
  open.then(() => { if (!sync.connected && !over && !told) soon("Bağlantı yok, yeniden deneniyor."); });
  return bus.on("sync", ({ connected, reason }) => {
    clearTimeout(waiting);
    told?.remove();
    if (connected && told) toast("Bağlantı yeniden kuruldu.", "ok");
    told = null;
    if (connected) return;
    over = reason !== "lost" && reason !== "silent";
    if (over) open.then(() => toast(ENDINGS[reason] || "Bağlantı kapandı.", "error", 8000));
    else soon("Bağlantı koptu, yeniden deneniyor.");
  });
}

const SILENCE = 12;            // seconds without a new file: then the city is shown as far as it is there
const FILES = 120;             // that a small city loads at the start, less on low; how many it will be is only known at the end

let running = null;            // {place(), dispose()} of the view on screen
let generation = 0;            // a newer start or stop makes older ones give up
let left = null;               // where I stood when the view was closed: {city, roomId, x, y, z, yaw}

function loadingScreen(container) {
  const bar = el("i");
  const text = el("span", {}, "Şehir yükleniyor");
  const box = el("div", { class: "w3-loading", role: "status" }, el("div", {}, el("strong", {}, "distRA"), text, el("div", { class: "w3-bar" }, bar)));
  container.append(box);
  let share = 0;
  const off = onProgress(({ loaded, total }) => {
    if (!box.isConnected) { off(); return; }                     // the view was closed meanwhile
    share = Math.max(share, loaded / Math.max(FILES, total));    // it does not go back when more files turn up on the way
    bar.style.width = `${Math.round(share * 100)}%`;
  });
  return {
    say(t) { text.textContent = t; },
    fail(t) {
      text.textContent = t;
      box.classList.add("w3-failed");
      const button = (name, run, kind = "") => el("button", { class: `w3-btn ${kind}`, type: "button", onclick: run }, name);
      bar.parentElement.replaceWith(el("div", { class: "w3-row" },
        button("Yeniden dene", () => start(), "w3-primary"),
        running?.state.remote_visit?.active ? button("Eve dön", giveUp) : null,
        button("2B masaüstü", () => window.switchTab("spaces"))));
      off();
    },
    /** Fades out; resolves with the first picture that nothing covers. */
    done() {
      off();
      box.classList.add("w3-gone");
      return new Promise(resolve => setTimeout(() => { box.remove(); requestAnimationFrame(resolve); }, 600));
    },
  };
}

/** Resolves when files have stopped to arrive, or when the view that waits for them is no longer current(). */
const silence = (current) => new Promise((resolve) => {
  let quiet = 0;
  const off = onProgress(() => { quiet = 0; });
  const clock = setInterval(() => {
    quiet += 1;
    if (quiet < SILENCE && current()) return;
    clearInterval(clock);
    off();
    resolve();
  }, 1000);
});

/** Tells once per browser how to get around, until one opens a window. */
function firstSteps(world) {
  if (world.player.settings.welcomed) return;
  world.player.remember({ welcomed: true });
  const hint = world.toast(matchMedia("(pointer: coarse)").matches
    ? "Yürümek için ekranın solunda, bakmak için sağında parmağınızı sürükleyin. Bir yere ya da eşyaya dokunursanız oraya gider, onu kullanırsınız."
    : "Yürümek için W A S D ya da yere tıklayın, bakmak için fareyi sürükleyin. E: otur, aç, konuş. Enter: yaz.", "info", 14000);
  world.bus.on("ui:panel", ({ open }) => { if (open) hint.remove(); });
}

/** Ends a part of a view. One that fails must not keep the others, nor the view that comes next. */
function end(part) {
  try {
    part.dispose();
  } catch (error) {
    console.error(error);
  }
}

/**
 * Builds the view anew. why: what the loading screen says meanwhile, else the name of the city. seen: the state to show, if it
 * is there already. rest: a newer window plays under my name, and nobody has asked this one to take over.
 */
export async function start(why = "", { seen = null, rest = false } = {}) {
  stop();
  const mine = generation;
  const container = document.getElementById("twin3d-canvas");
  const loading = loadingScreen(container);
  const current = () => mine === generation;
  try {
    // The city of my visit could not be shown (desktop.js, places.js): nobody is taken there from home without asking for it.
    const state = seen || await window.api(`/api/gui/state${window.visitMissed ? "?home=1" : ""}`);
    if (!current()) return;
    window.visitMissed = Boolean(state.remote_visit) && !state.remote_visit.active;
    loading.say(why || `${pretty(state.sovereignty?.arazi || "Şehir")} yükleniyor`);
    running = { state, parts: [], dispose() { this.parts.reverse().forEach(end); } };
    build(running, { state, rest, container, loading, current });
  } catch (error) {
    console.error(error);
    if (current()) loading.fail(/webgl/i.test(error.message) ? "Bu tarayıcıda 3B çizim (WebGL) kapalı." : `3B dünya açılamadı: ${error.message}`);
  }
}

/** Home without the ride, because the city of my visit cannot be shown. */
async function giveUp() {
  try {
    await window.api("/api/gui/travel/return", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  } catch (error) {
    console.error(error);
  }
  window.load?.(null)?.catch(() => {});
  await start();
}

/** The other city has me already when its first picture is asked for: a request that gets lost is repeated for 8 seconds. */
async function patiently(job) {
  const last = performance.now() + 8000;
  for (let pause = 500; ; pause *= 2) {
    try {
      return await job();
    } catch (error) {
      if (performance.now() + pause > last) throw error;
      await new Promise((resolve) => { setTimeout(resolve, pause); });
    }
  }
}

/**
 * The city to which the trip {to, home} leads takes the place of the open view, also if that was closed and opened again on
 * the way. While none is open, only the 2D page hears of the journey. Throws if the city cannot be shown to the view that is
 * current().
 */
async function arrive(trip, current) {
  const seen = await patiently(async () => {
    const state = await window.api("/api/gui/state");
    if (!trip.home && !state.remote_visit?.active && current()) throw new Error(`no answer from ${trip.to}`);
    return state;
  });
  window.visitMissed = false;
  window.load?.(null)?.catch(() => {});
  if (running && travelled(running.state, seen)) await start("", { seen });
}

/** Fills view.parts (newest last; they are taken apart in the opposite order, also after a failure half way). */
function build(view, { state, rest, container, loading, current }) {
  const { parts } = view;
  const keep = (part) => { parts.push(part); return part; };
  // After a reset of the graphics card (sleep, a driver that crashed) nothing drawn so far is left: build it all again.
  let blind = null;
  const onLost = () => {
    const wait = loadingScreen(container);
    wait.say("Görüntü kesildi, yeniden kuruluyor");
    blind = setTimeout(() => wait.fail("Ekran kartı yanıt vermiyor."), 8000);
  };
  const core = keep(createRenderCore(container, { onLost, onBack: () => start("", { rest: world.sync.asleep }) }));
  const materials = keep(createMaterials({ quality: core.quality, core }));
  const world = createWorld({ core, materials, state, container });
  const { bus } = world;
  keep(world.hud);
  keep(world.input);
  world.plan = planWorld(state.world_map, state.terrain);
  world.walls = createSolids();
  world.solids = createSolids();
  // steps(x, z): something to climb that is there for a moment only, like the way into a bus (journey/drive.js: stepsAt).
  world.terrain = (x, z) => world.steps?.(x, z)?.way ?? world.nature.heightAt(x, z);
  // going: a journey has begun in this window, and its ride takes me to the other city, not reload().
  world.travel = { going: false, enter: (trip) => arrive(trip, current) };

  const add = (name, part) => { world[name] = keep(part); };
  add("furniture", createFurniture(world));
  add("town", createTown(world));          // world.nature, world.buildings and world.items
  world.furnitureChanged = world.town.furnitureChanged;
  world.nav = createNav(world.plan, world.solids, world.terrain);
  add("humans", createHumans(world));
  add("sync", createSync(world));
  add("player", createPlayer(world));
  add("labels", createLabels(world));
  add("people", createPeople(world));
  add("interact", createInteract(world));
  add("chat", createChat(world));
  add("voice", createVoice(world));
  add("social", createSocial(world));
  add("windows", createWindows(world));
  add("library", createLibrary(world));
  add("crew", createCrew(world));
  add("desk", createDesk(world));
  add("archive", createArchive(world));
  add("companion", createCompanion(world));
  add("edit", createEdit(world));
  add("minimap", createMinimap(world));
  add("places", createPlaces(world));
  add("news", createNews(world));
  add("fishing", createFishing(world));
  add("topview", createTopView(world));
  add("xr", createXR(world));

  // --- where I start ---------------------------------------------------------------------------------------------
  const { player, plan } = world;
  player.teleport(world.places.start || startPlace(state, plan, left));
  // Behind the loading screen the city tells who stands there already: then I come in beside them.
  world.arriving = true;
  bus.on("hello", () => {
    const room = plan.rooms[player.roomId];
    if (!world.arriving || !room) return;
    const others = [...world.sync.poses.values()].filter(p => p.room_id === room.id && p.actor !== world.me)
      .map(p => ({ x: room.x + p.x, y: room.y + p.y, z: room.z + p.z }));
    if (others.some(o => Math.hypot(o.x - player.position.x, o.z - player.position.z) < 0.9)) player.teleport(arrivalSpot(plan, room, others));
  });
  view.place = () => ({
    city: cityOf(state), roomId: player.roomId, x: player.position.x, y: player.position.y, z: player.position.z, yaw: player.yaw,
  });

  // --- me --------------------------------------------------------------------------------------------------------
  // The first time I get a look that nobody around me has, so I have to know who is here.
  const heard = player.look ? null : new Promise((resolve) => { bus.on("hello", resolve); setTimeout(resolve, 2000); });
  const embodied = Promise.all([world.humans.ready, heard]).then(() => {
    if (!current()) return null;
    const kind = world.remote ? "visitor" : "human";
    if (!player.look) player.setLook(world.people.freeLook(world.me));
    const human = world.humans.spawn({ actor: world.me, kind, look: player.look });
    player.setHuman(human);
    player.entry = {
      key: "me", actor: world.me, kind, live: true, human, distance: 0, label: null,
      get roomId() { return player.roomId; },
      get x() { return player.position.x; },
      get y() { return player.position.y; },
      get z() { return player.position.z; },
      get yaw() { return player.body.yaw; },
      get seat() { return player.seat; },
    };
    player.entry.label = world.labels.attach(player.entry, { own: true });
    return human.ready;
  });

  // --- messages of the city --------------------------------------------------------------------------------------
  let reloading = null;
  let settling = 0;
  /**
   * Walls, floors or names have changed: the new town (made: its plan) takes the place of the old one while life goes on.
   * told: whether that is worth a word. A window that opens or closes behind furniture is not.
   */
  async function rebuild(next, made, told) {
    const list = news(world.state, next);
    world.state = next;
    if (told) world.news.working(list);
    try {
      if (await world.town.renew(made) && told) world.news.finished(list);
    } catch (error) {
      console.error(error);
      if (current()) start(doing(list), { rest: world.sync.asleep });
    }
  }
  async function reload({ settled = false } = {}) {
    // Several changes in a row lead to one more reload, not to many.
    if (reloading) { Object.assign(reloading, { again: true, settled }); return reloading.promise; }
    clearTimeout(settling);
    reloading = { again: false, settled };
    reloading.promise = (async () => {
      do {
        reloading.again = false;
        // Who is at home gets to see home, also if a visit goes on whose city can be shown again.
        const next = await world.api(`/api/gui/state${world.remote ? "" : "?home=1"}`);
        if (!current()) return;
        if (travelled(world.state, next)) {       // in another window: this one follows, unless it is at rest
          window.visitMissed = false;
          if (!world.travel.going && !world.sync.asleep) start();
          return;
        }
        if (world.remote && !next.remote_visit.active) return;      // it cannot be shown now: it stays as it was the last time
        const made = planWorld(next.world_map, next.terrain);
        const [moved, fits] = [!sameStructure(world.state, next), sameOpenings(plan, made)];
        if (moved || (!fits && reloading.settled)) {
          await rebuild(next, made, moved);
          if (!current()) return;
          continue;
        }
        for (const data of changedRooms(plan, next)) {
          world.items.rebuildRoom(data.id, data);
          world.people.roomChanged(data.id);
        }
        world.state = next;
        world.furnitureChanged();
        bus.emit("items", null);
        // The walls follow the furniture when it has come to rest, not at every step of a wardrobe along the wall.
        clearTimeout(settling);
        if (!fits) settling = setTimeout(() => { if (current()) reload({ settled: true }); }, 1500);
      } while (reloading.again);
    })().catch((error) => {
      console.warn("reload", error.message);
      setTimeout(() => { if (current() && world.sync.connected) reload(); }, 3000);      // after a new connection "hello" sees to it
    }).finally(() => { reloading = null; });
    return reloading.promise;
  }
  world.reload = () => reload();
  bus.on("layout", () => reload());
  bus.on("hello", (e) => { if (e.layout_rev !== world.state.layout_rev) reload(); });   // changed while I was not listening
  let uncover;
  const uncovered = new Promise((resolve) => { uncover = resolve; });      // the first picture that the loading screen does not cover
  uncovered.then(() => { if (current()) firstSteps(world); });
  tellOfLine(world, uncovered);
  const elsewhere = world.hud.panel({ title: "Başka bir pencerede açık", side: "center", width: 380, modal: true, onClose: () => {
    world.sync.takeOver();
    reload();
  } });
  elsewhere.body.append(
    el("p", {}, "Şehirde aynı anda tek bir yerde olabilirsiniz. Şu an başka bir pencerede ya da cihazda dolaşıyorsunuz."),
    el("div", { class: "w3-row" }, el("button", { class: "w3-btn w3-primary", type: "button", onclick: () => elsewhere.close() }, "Burada devam et")));
  bus.on("replaced", () => elsewhere.open());
  if (rest) world.sync.rest();
  const showPlace = () => {
    const room = plan.rooms[player.roomId];
    world.hud.setPlace(room ? pretty(room.name) : pretty(world.state.sovereignty?.arazi || "Dışarısı"),
      room ? pretty(plan.buildings.find(b => b.id === room.buildingId).name) : "Açık hava");
  };
  bus.on("room", showPlace);
  bus.on("plan", showPlace);
  showPlace();
  world.sync.connect();

  // --- buttons ---------------------------------------------------------------------------------------------------
  const { hud, dom } = world;
  const lock = hud.button({ id: "btn-pointer-lock", icon: "target", minor: true, title: "Fareyi sahneye kilitle (Esc bırakır)", onClick: () => {
    if (player.camMode === "topdown") player.setCamMode(player.settings.camera);
    Promise.resolve(dom.requestPointerLock()).catch(() => world.toast("Tarayıcı fareyi kilitlemeye izin vermedi.", "error"));
  } });
  const camera = hud.button({ icon: "camera", title: "Kamera", key: "V", onClick: () => player.setCamMode(player.camMode === "fps" ? "tps" : "fps") });
  hud.button({ id: "btn-fullscreen-3d", icon: "full", minor: true, title: "Tam ekran", onClick: () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});  // the whole page: boards and the view button stay visible
  } });
  const onLock = () => lock.setPressed(document.pointerLockElement === dom);
  document.addEventListener("pointerlockchange", onLock);
  const showCamera = ({ mode }) => {
    camera.setPressed(mode === "fps");
    hud.root.dataset.cam = mode;
  };
  bus.on("cam", showCamera);
  showCamera({ mode: player.camMode });
  world.input.bind("Escape", () => hud.closeTop());
  world.input.bind("KeyM", () => window.switchTab("spaces"), { label: "2B masaüstü", early: true });

  // --- picture ---------------------------------------------------------------------------------------------------
  const eye = new THREE.Vector3();
  const focus = new THREE.Vector3();
  let last = performance.now();
  let frames = 0;
  let broken = 0;
  const moving = [world.town, world.interact, world.labels, world.chat, world.voice, world.social, world.crew, world.minimap,
    world.places, world.library, world.desk, world.archive, world.companion, world.fishing, world.topview, world.xr].filter(p => p.update);
  /** Moves me on to `now`, in real time however slowly the pictures come. Returns the seconds since the last time. */
  function live(now) {
    const passed = Math.min(1.5, Math.max(0, (now - last) / 1000));  // after a long pause nobody dashes through the city
    last = now;
    player.update(passed, now);
    return passed;
  }
  function frame(stamp) {
    const now = stamp || performance.now();
    try {
      const passed = live(now);
      const dt = Math.min(0.1, passed);
      world.edit.update(dt, now);          // before the people: whoever sits on a chair that I carry goes along
      world.people.update(passed, now);
      eye.copy(core.camera.position);
      world.humans.update(passed, now, eye);
      const others = [player.position, ...world.people.near(30)];
      for (const part of moving) part.update(dt, now, eye, others);
      const top = player.camMode === "topdown";
      const inside = !top && !!roomAt(plan, eye.x, player.position.y, eye.z);
      core.setIndoor(inside ? 1 : 0);
      player.entry?.human?.setIndoor(!!player.roomId);
      if (top) focus.set(player.top.x, 0, player.top.z); else focus.copy(player.position);
      if (!world.arriving) core.render(dt, focus, now);    // behind the loading screen a picture would only take time from it
      broken = 0;
    } catch (error) {
      // One bad frame must not stop the city; many in a row are a real fault.
      broken += 1;
      if (broken === 1) console.error(error);
      if (broken > 60) {
        core.renderer.setAnimationLoop(null);
        loadingScreen(container).fail(`3B dünya durdu: ${error.message}`);
      }
    }
    world.input.next();
    frames += 1;
  }

  // While the tab is hidden it draws nothing, but I am still there for the others and finish my way.
  const beat = setInterval(() => { if (document.hidden) live(performance.now()); }, 1000);

  window.__distraScene = {
    get ready() { return frames > 0; },
    get frames() { return frames; },
    world,
    people: () => world.people.list().map(p => ({ room: p.roomId, actor: p.actor, kind: p.kind, x: p.x, z: p.z, live: p.live, seat: p.seat?.id || null })),
    meshes: () => { let n = 0; core.scene.traverse(o => { if (o.isMesh) n += 1; }); return n; },
    rooms: () => Object.values(plan.rooms).map(r => ({ id: r.id, x: r.x, y: r.y, z: r.z })),
    player: () => ({ x: player.position.x, y: player.position.y, z: player.position.z, yaw: player.yaw, room: player.roomId }),
    movePlayer: (x, y, z) => player.teleport({ x, y: Math.max(0, y - 1.6), z }),
    poseStats: () => ({ ...world.sync.stats }),
    taskBoards: () => world.items.boards.map(b => ({ id: b.id, room: b.room })),
    openTaskBoard: (id) => world.items.boards.some(b => b.id === id) && world.interact.use({ kind: "gorev_panosu", id }),
    desks: () => [...world.items.byId.values()].filter(i => i.kind === "masa").map(i => i.id),
    openDesk: (id) => {
      const item = world.items.byId.get(id);
      if (item) world.desk.open(item.group.userData.target);
      return !!item;
    },
  };
  window.show3DChatBubble = (actor, text, ttlMs) => {
    const entry = actor === world.me || !actor ? player.entry : world.people.find(actor);
    entry?.label?.say(text, { ttl: ttlMs });
  };
  window.__distraSetCamMode = player.setCamMode;

  core.renderer.setAnimationLoop(frame);
  // The first picture is a furnished room with everybody who is in it. The shaders of a part are made while others still load.
  const lit = Promise.allSettled([core.ready, materials.ready]);
  const furnished = Promise.all([world.buildings.ready, world.nature.ready, world.furniture.ready, world.items.ready, embodied]
    .map(part => Promise.allSettled([lit, part]).then(() => { if (world.arriving && current()) core.compile(); })))
    .then(() => Promise.all(world.people.list().filter(p => p.roomId === player.roomId).map(p => p.human?.ready)));
  Promise.race([silence(current), furnished])
    .then(() => (current() ? Promise.race([core.compile(), new Promise(resolve => setTimeout(resolve, SILENCE * 1000))]) : null))
    .then(() => requestAnimationFrame(() => {
      world.arriving = false;
      const open = loading.done();    // the page shows it only after the picture below
      if (!current()) return;
      // This one brings the textures to the graphics card. Eyes and lamps take no time to get used to the light, and its pace says nothing.
      core.render(10, focus, NaN);
      open.then(uncover);
    }));

  keep({
    dispose() {
      core.renderer.setAnimationLoop(null);
      clearInterval(beat);
      clearTimeout(blind);
      document.removeEventListener("pointerlockchange", onLock);
      window.__distraScene = null;
      window.show3DChatBubble = null;
      window.__distraSetCamMode = null;
    },
  });
}

export function stop() {
  generation += 1;
  left = running?.place?.() || left;
  running?.dispose();
  running = null;
  document.getElementById("twin3d-canvas").replaceChildren();
}
