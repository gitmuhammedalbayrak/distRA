// A graphics card for tests without a browser: as much of WebGL 2 as three.js needs to go through all its motions. It draws
// nothing, but counts what lies on it and knows what was still there when the page gave it back. Call openPage() before.
import { createRequire } from "node:module";

globalThis.self = globalThis;      // where three.js looks for requestAnimationFrame
globalThis.THREE = createRequire(import.meta.url)("../../distra/three.min.js");

/** What has no answer of its own below: a constant is a number that no other one has, and a call does nothing. */
const constants = new Map();
const anything = new Proxy({}, {
  get(_, name) {
    if (typeof name !== "string") return undefined;
    if (name !== name.toUpperCase()) return () => null;
    if (!constants.has(name)) constants.set(name, 100000 + constants.size);
    return constants.get(name);
  },
});

class WebGL2RenderingContext {
  things = { Texture: new Set(), Buffer: new Set(), Shader: new Set(), Program: new Set(), Framebuffer: new Set(), Renderbuffer: new Set() };
  lost = false;
  left = null;                     // what count() said when the card was given back or taken away
  constructor(canvas) {
    this.canvas = canvas;
    for (const [kind, all] of Object.entries(this.things)) {
      this[`create${kind}`] = () => {
        if (this.lost) return null;
        const thing = { kind };
        all.add(thing);
        return thing;
      };
      this[`delete${kind}`] = (thing) => { all.delete(thing); };
    }
  }
  count() { return Object.fromEntries(Object.entries(this.things).map(([kind, all]) => [kind, all.size])); }
  /** Everything on the card is gone, because the page wants it or because the driver has crashed. The page hears of it a moment later. */
  lose() {
    this.left = this.count();
    this.lost = true;
    Object.values(this.things).forEach(all => all.clear());
    setImmediate(() => this.canvas.dispatchEvent({ type: "webglcontextlost", preventDefault() {} }));
  }
  comeBack() {
    this.lost = false;
    setImmediate(() => this.canvas.dispatchEvent({ type: "webglcontextrestored" }));
  }
  isContextLost() { return this.lost; }
  getExtension(name) {
    if (name === "WEBGL_lose_context") return { loseContext: () => this.lose() };
    return name === "EXT_color_buffer_float" ? {} : null;
  }
  getParameter(name) {
    if (name === this.VERSION) return "WebGL 2.0";
    return name === this.VIEWPORT || name === this.SCISSOR_BOX ? [0, 0, 1, 1] : 4096;
  }
  getShaderPrecisionFormat() { return { precision: 23 }; }
  shaderSource(shader) { if (!shader) throw new TypeError("shaderSource: parameter 1 is not of type 'WebGLShader'"); }
  getProgramParameter(_, name) { return name === this.ACTIVE_ATTRIBUTES ? 0 : 1; }
  getActiveUniform() { return { name: "map", type: 0x8b5e, size: 1 }; }      // every shader wants one picture
  checkFramebufferStatus() { return this.FRAMEBUFFER_COMPLETE; }
}
Object.setPrototypeOf(WebGL2RenderingContext.prototype, anything);
globalThis.WebGL2RenderingContext = WebGL2RenderingContext;

/** Gives every canvas that three.js makes a card of its own; returns the list in which they turn up. */
export function plugIn() {
  const cards = [];
  document.createElementNS = (_, tag) => Object.assign(document.createElement(tag), {
    getContext() {
      if (!this.card) cards.push(this.card = new WebGL2RenderingContext(this));
      return this.card;
    },
  });
  return cards;
}
