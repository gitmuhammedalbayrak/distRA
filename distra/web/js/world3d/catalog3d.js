// The catalogue: pictures of the real furniture in the chosen finish with search, categories and finishes, and beside it the
// page "Yapı" with rooms and buildings (found3d.js).
import { finePointer, fold, onEscape, segment } from "./glyphs.js";
import { el } from "./hud.js";

const WIDTH = 336;               // of a picture in pixels, twice its size on the page
const HEIGHT = 248;
const LAYER = 5;                 // things on it are only seen by the camera of the pictures
const EVERY = 90;                // ms between two pictures, so that the city keeps moving meanwhile
const PATIENCE = 5000;           // ms until a piece is pictured without all of its textures

/** Things of a category whose name, description or category has every word of the search. */
export function filterCatalog(items, { query = "", category = "" } = {}, categories = []) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const group = new Map(categories.map(c => [c.id, c.label]));
  return items.filter((it) => {
    if (category && it.category !== category) return false;
    const text = fold(`${it.label} ${it.description || ""} ${group.get(it.category) || ""}`);
    return words.every(w => text.includes(w));
  });
}

/** Width and depth, or width and height for what hangs on a wall: "1,8 × 1 m". */
export function sizeText({ surface, width, depth, height }) {
  const text = (v) => v.toLocaleString("tr-TR", { maximumFractionDigits: 2 });
  return `${text(width)} × ${text(surface === "wall" ? height : depth)} m`;
}

const PLACE = { wall: "Duvara asılır", tabletop: "Masa üstüne konur" };

/** Takes pictures of furniture with the lights and materials of the city, in a corner of its own canvas. */
function createStudio({ core, scene, furniture }) {
  const { renderer, sunDir } = core;
  const camera = new THREE.PerspectiveCamera(90, WIDTH / HEIGHT, 0.05, 40);
  // A narrow view from far away: calm lines. The zoom also keeps the models at their fine level of detail.
  camera.zoom = 4.4;
  camera.updateProjectionMatrix();
  camera.layers.set(LAYER);
  const stage = new THREE.Group();
  const middle = new THREE.Vector3();
  const back = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const corner = new THREE.Vector3();
  const color = new THREE.Color();
  const sun = Math.atan2(sunDir.x, sunDir.z);

  /** Places the camera so that a box of this size fills the picture. */
  function aim({ width: w, depth: d, height: h }, surface) {
    const wall = surface === "wall";
    const yaw = sun + 0.75;                       // the light comes from the front left
    stage.rotation.y = yaw - (wall ? 0.32 : 0.55);
    stage.position.set(0, -400, 0);
    stage.updateMatrixWorld();
    const pitch = wall ? 0.06 : 0.36;
    back.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    right.set(Math.cos(yaw), 0, -Math.sin(yaw));
    up.crossVectors(back, right);
    middle.set(0, wall ? 0 : h / 2, 0).applyMatrix4(stage.matrixWorld);
    const tanY = 1 / camera.zoom;
    const tanX = tanY * camera.aspect;
    let far = 0;
    for (let i = 0; i < 8; i += 1) {
      corner.set((i & 1 ? w : -w) / 2, (i & 2 ? h : 0) - (wall ? h / 2 : 0), (i & 4 ? d : -d) / 2).applyMatrix4(stage.matrixWorld).sub(middle);
      far = Math.max(far, corner.dot(back) + Math.max(Math.abs(corner.dot(right)) / tanX, Math.abs(corner.dot(up)) / tanY));
    }
    camera.position.copy(middle).addScaledVector(back, far * 1.14);
    camera.lookAt(middle);
  }

  return {
    build: (spec, key) => furniture.build(spec.model_id, key, { data: { ...spec, material: key } }),
    /** Draws a loaded model into a 2D canvas. */
    shoot(group, spec, canvas) {
      const ratio = renderer.getPixelRatio();
      const w = Math.min(WIDTH, renderer.domElement.width);      // a phone may have less room than the picture wants
      const h = Math.round((w * HEIGHT) / WIDTH);
      aim(group.userData.size || spec, spec.surface);
      stage.add(group);
      group.traverse(o => o.layers.set(LAYER));
      scene.traverse(o => { if (o.isLight) o.layers.enable(LAYER); });
      scene.add(stage);
      const { autoUpdate } = renderer.shadowMap;
      const alpha = renderer.getClearAlpha();
      renderer.getClearColor(color);
      renderer.shadowMap.autoUpdate = false;
      renderer.setRenderTarget(null);
      renderer.setViewport(0, 0, w / ratio, h / ratio);
      renderer.setScissor(0, 0, w / ratio, h / ratio);
      renderer.setScissorTest(true);
      renderer.setClearColor(0xd9d3c7, 1);
      renderer.clear();
      renderer.render(scene, camera);
      canvas.getContext("2d").drawImage(renderer.domElement, 0, renderer.domElement.height - h, w, h, 0, 0, WIDTH, HEIGHT);
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, core.size.x, core.size.y);
      renderer.setClearColor(color, alpha);
      renderer.shadowMap.autoUpdate = autoUpdate;
      scene.remove(stage);
      stage.remove(group);
    },
  };
}

/** onPick(spec, finish): somebody wants to place this thing. found: the page "Yapı". */
export function createCatalog(world, { onPick, found }) {
  const { hud } = world;
  const studio = createStudio(world);
  const pictures = new Map();      // "model|finish" -> canvas
  const finish = new Map();        // model -> chosen finish
  let queue = [];                  // [{spec, key, canvas, group, loaded, since}]
  let data = null;                 // answer of /api/gui/catalog
  let category = "";
  let chosen = null;
  let next = 0;
  let closed = false;

  const search = el("input", { type: "text", placeholder: "Eşya ara", "aria-label": "Eşya ara", autocomplete: "off", oninput: () => draw() });
  const chips = el("div", { class: "w3-cats", role: "group", "aria-label": "Türler" });
  const cards = el("div", { class: "w3-cards" });
  const name = el("strong");
  const about = el("span", { class: "w3-muted" });
  const swatches = el("div", { class: "w3-swatches", role: "radiogroup", "aria-label": "Renk ve malzeme" });
  const pick = el("button", { type: "button", class: "w3-btn w3-primary", id: "btn-catalog-place", onclick: () => take() }, "Yerleştir");
  const foot = el("div", { class: "w3-pick", hidden: true }, el("div", {}, name, about), swatches, pick);
  const things = el("div", { class: "w3-things" }, search, chips, cards, foot);
  const pages = segment("Ne eklensin", [["things", "Eşya"], ["places", "Yapı"]], "things", turnTo);
  const panel = hud.panel({
    id: "twin3d-decor-modal", title: "Ekle", side: "right", width: 392,
    onOpen: () => { search.value = ""; },        // whoever comes back looks for something else
    onClose: () => { queue = []; },
  });
  panel.el.classList.add("w3-tall", "w3-catalog");
  panel.body.append(pages, things, found.el);
  onEscape(panel);

  /** Turns to the page with furniture ("things") or with rooms and buildings ("places"). */
  function turnTo(page) {
    pages.set(page);
    things.hidden = page !== "things";
    found.el.hidden = page !== "places";
    if (page === "things") open(); else { queue = []; found.show(); }
  }

  const finishOf = (spec) => finish.get(spec.model_id) || spec.default_material;

  let loading = null;
  function load() {
    loading ||= Promise.all([world.api("/api/gui/catalog"), world.furniture.ready]).then(([answer]) => {
      data = answer;
      const used = data.categories.filter(c => data.items.some(it => it.category === c.id));
      chips.replaceChildren(...[{ id: "", label: "Tümü" }, ...used].map(c => el("button", {
        type: "button", dataset: { category: c.id }, onclick: () => { category = c.id; draw(); },
      }, c.label)));
    }).catch((error) => { loading = null; throw error; });
    return loading;
  }
  async function open() {
    if (finePointer()) search.focus({ preventScroll: true });
    if (!data) cards.replaceChildren(el("p", { class: "w3-muted" }, "Katalog açılıyor"));
    try {
      await load();
      if (!closed) draw();
    } catch (error) {
      if (!closed) cards.replaceChildren(el("p", { class: "w3-problem" }, `Katalog alınamadı: ${error.message}`));
    }
  }

  /** Canvas with the picture of a thing; it is drawn as soon as its model is there. */
  function picture(spec) {
    const key = finishOf(spec);
    const id = `${spec.model_id}|${key}`;
    if (!pictures.has(id)) {
      const canvas = el("canvas", { width: WIDTH, height: HEIGHT, "aria-hidden": "true" });
      pictures.set(id, canvas);
      queue.push({ spec, key, canvas, group: null, loaded: false, since: 0 });
    } else if (!pictures.get(id).dataset.done && !queue.some(q => q.canvas === pictures.get(id))) {
      queue.push({ spec, key, canvas: pictures.get(id), group: null, loaded: false, since: 0 });
    }
    return pictures.get(id);
  }

  function draw() {
    if (!data || !panel.isOpen) return;
    [...chips.children].forEach(c => c.setAttribute("aria-pressed", String(c.dataset.category === category)));
    const found = filterCatalog(data.items, { query: search.value, category }, data.categories);
    if (chosen && !found.includes(chosen)) choose(null);
    queue = [];
    cards.replaceChildren(...(found.length ? found.map(card) : [el("p", { class: "w3-muted" }, "Bu aramaya uyan eşya yok.")]));
  }
  function card(spec) {
    return el("button", {
      type: "button", class: "w3-card", dataset: { model: spec.model_id }, "aria-pressed": String(spec === chosen), title: spec.description || spec.label,
      onclick: () => choose(spec), ondblclick: () => { choose(spec); take(); },
    }, picture(spec), el("strong", {}, spec.label), el("small", {}, sizeText(spec)));
  }

  function choose(spec) {
    chosen = spec;
    foot.hidden = !spec;
    [...cards.children].forEach(c => c.setAttribute?.("aria-pressed", String(!!spec && c.dataset.model === spec.model_id)));
    if (!spec) return;
    name.textContent = spec.label;
    about.textContent = [sizeText(spec), PLACE[spec.surface]].filter(Boolean).join(" · ");
    fillSwatches(swatches, spec, data.materials, finishOf(spec), (key) => {
      finish.set(spec.model_id, key);
      cards.querySelector(`[data-model="${CSS.escape(spec.model_id)}"] canvas`)?.replaceWith(picture(spec));
    });
  }
  function take() {
    if (!chosen) return;
    const spec = chosen;
    panel.close();
    onPick(spec, finishOf(spec));
  }

  const dressed = (group) => {
    let bare = false;
    group.traverse((o) => { if (o.isMesh && o.material.name && !o.material.map) bare = true; });
    return !bare;
  };

  return {
    panel,
    /** Opens the catalogue: at the page of the last time, or outdoors, where no furniture can stand, at the places. */
    open(page = world.player.roomId || world.player.camMode === "topdown" ? pages.value : "places") {
      panel.open();
      turnTo(page);
    },
    toggle() { if (panel.isOpen) panel.close(); else this.open(); },
    /** Opens the form for a new place of this kind; parentId: the floor or building it belongs to. */
    ask(kind, parentId) {
      panel.open();
      turnTo("places");
      found.ask(kind, parentId);
    },
    /** What the server says about furniture, once it is loaded: {items, categories, materials}. */
    get data() { return data; },
    load,
    update(dt, now) {
      if (!queue.length || !panel.isOpen || now < next || world.core.renderer.xr.isPresenting) return;
      // A few models load at the same time; the first one that is complete gets its picture.
      for (const q of queue.slice(0, 6)) {
        if (q.group) continue;
        q.group = studio.build(q.spec, q.key);
        q.group.userData.loaded.then(() => { q.loaded = true; q.since = performance.now(); });
      }
      const at = queue.findIndex(q => q.loaded && (dressed(q.group) || now - q.since > PATIENCE));
      if (at < 0) return;
      const [q] = queue.splice(at, 1);
      studio.shoot(q.group, q.spec, q.canvas);
      q.canvas.dataset.done = "1";
      next = now + EVERY;
    },
    dispose() {
      closed = true;
      queue = [];
      found.dispose();
      panel.close();
      panel.el.remove();
    },
  };
}

/** Fills a radio group with the finishes that a thing comes in. */
export function fillSwatches(box, spec, materials, value, onChange) {
  const keys = spec.materials?.length ? spec.materials : Object.keys(materials);
  box.hidden = keys.length < 2;
  box.replaceChildren(...keys.filter(k => materials[k]).map(key => el("button", {
    type: "button", role: "radio", class: "w3-swatch", title: materials[key].label, "aria-label": materials[key].label, "aria-checked": String(key === value),
    dataset: { finish: key },
    onclick: (e) => {
      const { currentTarget } = e;
      [...box.children].forEach(b => b.setAttribute("aria-checked", String(b === currentTarget)));
      onChange(key);
    },
  })));
  // Object.assign on a style object does not set custom properties.
  [...box.children].forEach(b => b.style.setProperty("--c", materials[b.dataset.finish].hex));
}
