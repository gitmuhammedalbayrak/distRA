// The object that all parts of the 3D view share: drawing core, data, message bus, server access, keyboard, HUD.
import { createHud } from "./hud.js";
import { createInput } from "./input.js";

export function createBus() {
  const handlers = new Map();
  return {
    on(type, cb) {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type).add(cb);
      return () => handlers.get(type).delete(cb);
    },
    emit(type, data) {
      handlers.get(type)?.forEach(cb => cb(data));
    },
  };
}

/** container: element that holds the canvas and the HUD. state: answer of /api/gui/state. */
export function createWorld({ core, materials, state, container }) {
  const world = {
    core, materials, quality: core.quality, scene: core.scene, camera: core.camera, dom: core.renderer.domElement,
    state,
    localActor: state.local_actor || state.viewer_actor || "egemen",  // name on this computer
    me: state.viewer_actor || "egemen",                               // name in the world on screen (differs on visits)
    remote: !!state.remote_visit?.active,
    plan: null,
    bus: createBus(),
    /** GET without a body, POST with one (actor and remote are filled in). Throws Error with .status and .data. */
    async api(url, body) {
      const options = body === undefined ? {} : {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actor: world.localActor, ...(world.remote ? { remote: true } : {}), ...body }),
      };
      const res = await fetch(url, options).catch(() => { throw new Error("Sunucuya ulaşılamadı."); });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) throw Object.assign(new Error(data.error || `Sunucu yanıtı: ${res.status}`), { status: res.status, data });
      return data;
    },
    toast: (text, kind, ms) => world.hud.toast(text, kind, ms),
  };
  world.input = createInput(globalThis, () => world.arriving);
  world.hud = createHud(world, container);
  return world;
}
