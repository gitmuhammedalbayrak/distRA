// Names and speech bubbles above people's heads. They are elements of the page that follow the heads, so their text
// is as sharp as the rest of the page, whatever the resolution of the scene is. People behind a wall have none.
// Somebody who speaks outside the picture is shown at the edge of the page, on the side to which one has to turn.
// A headset does not show the page: there names and words are pictures in the scene.
import { wrapText } from "./boards.js";
import { el, icon } from "./hud.js";
import { wayThrough } from "./layout.js";
import { personName } from "./names.js";

const NAME_H = 21;                     // pixels
const ASIDE = 18;                      // pixels that a name gives way to its neighbour
const TAIL = 7;                        // pixels between a bubble and what it points to
const GAP = 5;                         // pixels between two bubbles of one person
const TOP = 58;                        // pixels at the top of the page that belong to the buttons
const EDGE = 0.4;                      // height at which speakers outside the picture stand, from the upper edge
const NAME_RANGE = [14, 19];           // metres: fully visible up to, gone from
const BUBBLE_RANGE = { say: [21, 27], whisper: [11, 15], shout: [45, 60] };
const FAR = 8;                         // metres from which on names and bubbles are a little smaller
const SMALL = 0.86;                    // the same number stands in the style sheet
const SIGHT_MS = 140;
/** Colour of a person's dot and name: people of this city, visitors, AI staff. */
export const ROLE_COLOR = { human: "#a9c8f2", visitor: "#f3b886", agent: "#93dcbc" };

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const fade = (d, [near, far]) => clamp((far - d) / (far - near), 0, 1);
const reachOf = (bubble) => BUBBLE_RANGE[bubble.mode] || BUBBLE_RANGE.say;

// ---------------------------------------------------------------------------------------------- pure helpers

export { personName };

/** How long a text stays above the head: time to notice it plus time to read it. */
export const readingTime = (text) => clamp(2400 + String(text).length * 62, 3600, 13000);

/** Web addresses are long and nobody can click them in a bubble: "trt.net.tr/haber/gundem/…". Their hyphens do not break. */
export const shortUrls = (text) => String(text).replace(/https?:\/\/\S+/g, (u) => {
  const s = u.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "").replaceAll("-", "\u2011");
  return s.length > 30 ? `${s.slice(0, 29)}…` : s;
});

/**
 * True when a wall, a ceiling or a locked door of the plan stands between two points, or a door leaf: free(a, d, max) is the
 * distance from a along d (unit vector) before the next one. Arches and windows do not hide.
 */
export function sightBlocked(plan, a, b, free = null) {
  const at = (t, k) => a[k] + (b[k] - a[k]) * t;
  const far = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  if (free && far > 0.2 && free(a, { x: (b.x - a.x) / far, y: (b.y - a.y) / far, z: (b.z - a.z) / far }, far) < far - 0.1) return true;
  return (plan?.houses || []).some((h) => {
    const maxX = h.stairs ? h.stairs.maxX : h.maxX;
    if (Math.max(a.x, b.x) < h.minX - 0.5 || Math.min(a.x, b.x) > maxX + 0.5
      || Math.max(a.z, b.z) < h.minZ - 0.5 || Math.min(a.z, b.z) > h.maxZ + 0.5) return false;
    const wall = h.walls.some((w) => {
      const n = w.axis === "x" ? "z" : "x";
      if ((a[n] - w.at) * (b[n] - w.at) >= 0) return false;
      const t = (w.at - a[n]) / (b[n] - a[n]);
      const s = at(t, w.axis);
      const y = at(t, "y") - w.y;
      return s > w.from && s < w.to && y > 0 && y < w.height
        && !w.openings.some((o) => {
          const [from, to] = wayThrough(o);
          return !o.locked && s > from && s < to && y > o.sill && y < o.sill + o.height;
        });
    });
    if (wall) return true;
    const slabs = [...h.floors.slice(1).map(f => f.y), h.height];
    return slabs.some((y) => {
      if ((a.y - y) * (b.y - y) >= 0) return false;
      const t = (y - a.y) / (b.y - a.y);
      const x = at(t, "x");
      const z = at(t, "z");
      return x > h.minX && x < h.maxX && z > h.minZ && z < h.maxZ;
    });
  });
}

/** Makes `need` more pixels of room between p and its right neighbour q, each as far as lo and hi let it. False: both were at the end. */
function slideApart(p, q, need) {
  const left = p.dx - p.lo;
  const right = q.hi - q.dx;
  const take = Math.min(left, Math.max(need / 2, need - right));
  p.dx -= take;
  q.dx += Math.min(right, need - take);
  return left + right > 0.01;
}

/**
 * Finds room for bubbles that would cover each other: neighbours slide apart as far as their tails reach, and
 * where that is not enough the one farther away moves up. boxes: [{x, y, w, h, far, tail, up}]; (x, y) is the middle
 * of the lower edge, y upwards; far: distance of the speaker; tail: how far it can slide (default: by its width);
 * up: was raised before (it comes down a little later, so that nothing flickers). Returns [{dx, dy, fits}]; fits:
 * false if it had to move up beyond `height`.
 */
export function placeBubbles(boxes, { width = Infinity, height = Infinity, gap = 6 } = {}) {
  const all = boxes.map((b) => {
    const most = Math.max(0, (b.tail ?? b.w / 2 - 20) - (b.up ? 10 : 0));
    const lo = clamp(b.w / 2 + 8 - b.x, -most, most);        // so far left and right without leaving the page
    const hi = Math.max(lo, clamp(width - b.w / 2 - 8 - b.x, -most, most));
    return { b, lo, hi, home: clamp(0, lo, hi), dx: clamp(0, lo, hi), dy: 0 };
  });
  const row = [...all].sort((p, q) => p.b.x - q.b.x);
  const clash = (p, q) => Math.abs(p.b.x + p.dx - q.b.x - q.dx) < (p.b.w + q.b.w) / 2 + gap - 0.5
    && p.b.y + p.dy < q.b.y + q.dy + q.b.h + gap - 0.5 && q.b.y + q.dy < p.b.y + p.dy + p.b.h + gap - 0.5;
  const pairs = (visit) => row.forEach((p, i) => row.slice(i + 1).forEach((q) => { if (clash(p, q)) visit(p, q); }));
  for (let round = 0; round <= all.length; round += 1) {
    for (let n = 0, moved = true; moved && n < 60; n += 1) {
      moved = false;
      pairs((p, q) => { moved = slideApart(p, q, (p.b.w + q.b.w) / 2 + gap - (q.b.x + q.dx - p.b.x - p.dx)) || moved; });
    }
    let raised = null;
    pairs((p, q) => {
      if (raised) return;
      const [stay, up] = (p.b.far ?? 0) <= (q.b.far ?? 0) ? [p, q] : [q, p];
      up.dy = stay.b.y + stay.dy + stay.b.h + gap - up.b.y;
      raised = up;
    });
    if (!raised) break;
    all.forEach((p) => { p.dx = p.home; });
  }
  return all.map(({ b, dx, dy }) => ({ dx, dy, fits: !dy || b.y + dy + b.h <= height }));
}

/**
 * Where a label stands on a page of `width` x `height`. x, y: the head on the page; ahead: it lies in front of the
 * viewer; right: how far to the right of the viewer it is (metres, only the sign counts). loud: this person speaks
 * to me and must be seen; close: stands so near that the head may be above the page; mine: my own words, which stay
 * on the page when I stand beside it; half, tall: size of the label; upper: where the free part of the page begins.
 * A name is whole as long as the head is on the page, then it leaves with it.
 * Returns {x, y, away}; away: -1 left, 1 right of the page.
 */
export function anchor({ x, y, ahead, right }, { width, height, loud, close, mine, half, tall, upper = TOP }) {
  if (!loud) {
    const whole = clamp(x, half, width - half) + 2 * (x - clamp(x, 0, width));
    return { x: mine ? clamp(x, 24, width - 24) : whole, y: close && y > -height / 2 ? Math.max(y, upper + tall) : y, away: 0 };
  }
  if (ahead && x > 0 && x < width) return { x: clamp(x, half, width - half), y: clamp(y, TOP + tall, Math.max(TOP + tall, height - 130)), away: 0 };
  const away = (ahead ? x - width / 2 : right) < 0 ? -1 : 1;
  return { x: away < 0 ? half : width - half, y: Math.max(TOP + tall, height * EDGE), away };
}

/**
 * Those who speak outside the picture stand on top of each other at the edge, the newest lowest. at: [{y, tall, since}]
 * of one side. Returns their y; null: no room, the chat log has to do.
 */
export function lineUp(at) {
  const out = new Map();
  let y = null;
  for (const a of [...at].sort((p, q) => q.since - p.since)) {
    y = y === null ? a.y : y;
    out.set(a, y - a.tall < TOP - 0.5 ? null : y);
    if (out.get(a) !== null) y -= a.tall + 14;
  }
  return at.map(a => out.get(a));
}

/**
 * Which names are left out because a nearer one or somebody's words lie there. tags: [{x, y, half, far, keep, was}]:
 * middle and half width, distance; keep: has to be seen; was: is left out now (it comes back a little later, so
 * nothing flickers). words: [{x, y, half, tall}], the bubbles, (x, y) in the middle.
 */
export function coveredNames(tags, words = []) {
  const shown = [];
  const out = new Map();
  for (const t of [...tags].sort((a, b) => !!b.keep - !!a.keep || a.far - b.far)) {
    const over = (s, tall) => Math.abs(s.y - t.y) < tall && s.half + t.half - Math.abs(s.x - t.x) > t.half * (t.was ? 0.3 : 0.7);
    const hidden = !t.keep && (shown.some(s => over(s, NAME_H - 5)) || words.some(s => over(s, s.tall / 2 + NAME_H / 2 - 3)));
    out.set(t, hidden);
    if (!hidden) shown.push(t);
  }
  return tags.map(t => out.get(t));
}

/**
 * Names side by side that touch each other give way to both sides a little, so that each can be read.
 * tags: [{x, y, half, fixed}]; fixed: it stays, because words stand above it. Returns how far each one moves.
 */
export function spreadNames(tags, width = Infinity) {
  const all = tags.map(t => ({ t, dx: 0, lo: t.fixed ? 0 : clamp(t.half + 4 - t.x, -ASIDE, 0), hi: t.fixed ? 0 : clamp(width - t.half - 4 - t.x, 0, ASIDE) }));
  const row = [...all].sort((p, q) => p.t.x - q.t.x);
  for (let round = 0; round < 3; round += 1) {
    row.forEach((p, i) => row.slice(i + 1).forEach((q) => {
      const need = p.t.half + q.t.half + 3 - (q.t.x + q.dx - p.t.x - p.dx);
      if (need > 0 && Math.abs(p.t.y - q.t.y) < NAME_H) slideApart(p, q, need);
    }));
  }
  return all.map(p => p.dx);
}

/**
 * Whose head is hidden behind somebody nearer: there a name would seem to belong to the wrong person.
 * heads: [{x, y, far, metre, was}]: the point just above the head on the page, distance, pixels per metre there (0: not
 * in the picture); was: is hidden now (it takes a little more to come back, so nothing flickers).
 */
export function hiddenHeads(heads) {
  return heads.map(t => heads.some((s) => {
    const more = t.was ? 0.05 : 0;
    if (s.far > t.far - 0.3 + more * 3) return false;
    const beside = Math.abs(t.x - s.x) / s.metre;
    const below = (t.y + 0.24 * t.metre - s.y) / s.metre;       // the eyes of the one behind, in metres of the nearer one
    return below > 0.12 - more && below < 1.9 && beside < (below < 0.4 ? 0.09 : 0.21) + more;
  }));
}

// ------------------------------------------------------------------------------------------- names and bubbles

const SIGN = { w: 640, h: 400, name: 54, row: 46, wide: 560 };       // pixels of the picture, of the name, of a line of words
const PAPER = { say: ["#fcfaf6", "#1d2129", "500 36px"], whisper: ["#dfdaf0", "#494462", "italic 500 34px"], shout: ["#fcfaf6", "#1d2129", "700 40px"] };

/** Name and newest words of a person as a picture in the scene, for a headset. */
function createSign(scene, font) {
  const canvas = Object.assign(document.createElement("canvas"), { width: SIGN.w, height: SIGN.h });
  const g = canvas.getContext("2d");
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({ map, depthWrite: false, toneMapped: false, fog: false });
  const sprite = new THREE.Sprite(material);
  sprite.center.set(0.5, 0);
  scene.add(sprite);
  let drawn = "";
  function plate(w, y, h, r, fill) {
    g.fillStyle = fill;
    g.beginPath();
    g.roundRect((SIGN.w - w) / 2, y, w, h, r);
    g.fill();
  }
  function draw(name, dot, words, mode) {
    g.clearRect(0, 0, SIGN.w, SIGN.h);
    g.textAlign = "center";
    g.textBaseline = "middle";
    const top = SIGN.h - SIGN.name;
    g.font = `600 32px ${font}`;
    const half = g.measureText(name).width / 2;
    plate(half * 2 + 72, top, SIGN.name - 2, 26, "rgba(17, 20, 26, 0.8)");
    g.fillStyle = "#fff";
    g.fillText(name, SIGN.w / 2 + 12, top + 27);
    g.fillStyle = dot;
    g.beginPath();
    g.arc(SIGN.w / 2 - half - 8, top + 26, 8, 0, 7);
    g.fill();
    if (words) {
      const [fill, ink, letters] = PAPER[mode] || PAPER.say;
      g.font = `${letters} ${font}`;
      const rows = wrapText(words, SIGN.wide, 5, t => g.measureText(t).width);
      const tall = rows.length * SIGN.row + 26;
      const y = top - 20 - tall;
      plate(Math.max(...rows.map(t => g.measureText(t).width)) + 48, y, tall, 24, fill);
      g.beginPath();
      g.moveTo(SIGN.w / 2 - 14, top - 21);
      g.lineTo(SIGN.w / 2 + 14, top - 21);
      g.lineTo(SIGN.w / 2, top - 5);
      g.fill();
      g.fillStyle = ink;
      rows.forEach((t, i) => g.fillText(t, SIGN.w / 2, y + 14 + (i + 0.5) * SIGN.row));
    }
    map.needsUpdate = true;
  }
  return {
    show(at, distance, alpha, ...what) {
      sprite.visible = alpha > 0.02;
      if (!sprite.visible) return;
      if (drawn !== what.join("|")) { drawn = what.join("|"); draw(...what); }
      material.opacity = alpha;
      sprite.position.copy(at);
      const size = 0.00055 * clamp(distance, 1.8, 14);                 // metres per pixel: the letters look equally tall
      sprite.scale.set(SIGN.w * size, SIGN.h * size, 1);
    },
    dispose() {
      sprite.removeFromParent();
      map.dispose();
      material.dispose();
    },
  };
}

export function createLabels(world) {
  const { camera, core } = world;
  const layer = el("div", { class: "w3-labels", "aria-hidden": "true" });   // the chat log is the readable copy
  world.hud.root.prepend(layer);
  const labels = new Set();
  const eye = new THREE.Vector3();
  const head = new THREE.Vector3();
  const seen = new THREE.Vector3();
  const leaves = (a, d, max) => world.buildings?.ray(a, d, max, false) ?? max;
  let top = false;               // seen from above
  let upper = TOP;               // where the free part of the page begins
  let measureAt = 0;
  let words = [];                // where the bubbles stand: [{x, y, half, tall}]
  const signs = new Map();       // label -> picture in the scene, while a headset is in use

  /** Moves an element by whole screen pixels, because text between two pixels is blurred. */
  function move(node, x, y) {
    const k = window.devicePixelRatio || 1;
    const to = `translate(${Math.round(x * k) / k}px, ${Math.round(y * k) / k}px)`;
    if (node.style.transform !== to) node.style.transform = to;
  }
  function show(node, alpha) {
    const to = String(Math.round(alpha * 20) / 20);
    if (node.style.opacity !== to) node.style.opacity = to;
  }

  function attach(entry, { own = false } = {}) {
    const name = el("span");
    const sign = el("em");
    const tag = el("div", { class: "w3-tag" }, el("i", { style: { color: ROLE_COLOR[entry.kind] || ROLE_COLOR.human } }, el("b"), el("b"), el("b")), name, sign);
    const stack = el("div", { class: "w3-stack" }, el("div", { class: "w3-lead" }), tag, el("div", { class: "w3-dots" }, el("b"), el("b"), el("b")));
    const node = el("div", { class: `w3-label w3-off${own ? " w3-mine" : ""}` }, stack);
    layer.append(node);
    const l = {
      entry, own, node, name, tag, stack, bubbles: [], state: { typing: false, speaking: false, hears: false, mic: false, muted: false, working: false },
      half: 0,                   // half the width of the name in pixels; 0: has to be measured again
      pos: new THREE.Vector3(), placed: false, sight: false, sightAt: 0, small: false, zoom: 1, named: 0, covered: false, foot: 0, distance: 0,
      body: false,               // the body has been loaded
      head: null, behind: false, // see hiddenHeads()
      on: false, x: 0, y: 0, away: 0, slipX: 0, slipY: 0,
      up: 0,                     // so far the name and the bubble are raised, because somebody nearer speaks as well
      aside: 0,                  // so far the name stands beside the head, because of a neighbour
    };
    labels.add(l);
    const api = {
      setName(text) {
        const [first, origin] = String(text).split("@");
        name.replaceChildren(personName(first), origin ? el("small", {}, `@${origin}`) : "");
        l.half = 0;
      },
      /** typing, speaking; mic: microphone is on; muted: silenced by the owner of the place; hears: would hear me now; working: staff at a task. */
      setState(change) {
        const { state } = l;
        for (const [k, v] of Object.entries(change)) {
          if (state[k] === !!v) continue;
          state[k] = !!v;
          node.classList.toggle(`w3-${k}`, !!v);
          if (k !== "mic" && k !== "muted" && k !== "working") continue;
          sign.innerHTML = state.muted ? icon("micOff") : state.mic ? icon("mic") : "";
          if (state.working) sign.append("çalışıyor");
          l.half = 0;
        }
      },
      /** mode: say | whisper | shout; ttl: milliseconds on screen (default: by length). Returns {drop()} to take it back. */
      say(text, { mode = "say", ttl } = {}) {
        const clean = shortUrls(text).trim();
        if (!clean) return null;
        const words = el("span", {}, clean);
        const box = el("div", { class: "w3-bubble", dataset: { mode } }, words);
        box.insertAdjacentHTML("beforeend", `<svg><path d="M-7 -1Q-1 2 0 ${TAIL}Q1 2 7 -1Z"/></svg>`);
        stack.append(box);
        // As wide as the longest line, not as the widest box that was allowed.
        const range = document.createRange();
        range.selectNodeContents(words);
        const rects = [...range.getClientRects()];
        const k = l.small ? SMALL : 1;
        if (rects.length) box.style.width = `${Math.ceil((Math.max(...rects.map(r => r.right)) - Math.min(...rects.map(r => r.left))) / k / 2) * 2 + 24}px`;
        const now = performance.now();
        const b = { node: box, tail: box.lastChild, mode, w: box.offsetWidth, h: box.offsetHeight, born: now, until: now + (ttl || readingTime(clean)), gone: 0, fresh: true, dx: 0, lift: 0 };
        l.bubbles.unshift(b);
        l.bubbles.slice(2).forEach((old) => { old.until = 0; });
        return { drop() { b.until = 0; } };
      },
      dispose() {
        labels.delete(l);
        node.remove();
      },
    };
    api.setName(entry.actor || "");
    Promise.resolve(entry.human?.ready).then(() => { l.body = true; });
    return api;
  }

  /** Follows the head; small up and down movements of walking are left out so that the text stays calm. */
  function follow(l, dt) {
    l.entry.human.head(head);
    if (!l.placed || Math.abs(head.y - l.pos.y) > 0.7) l.pos.y = head.y;
    else l.pos.y += (head.y - l.pos.y) * (1 - Math.exp(-dt * 9));
    l.pos.x = head.x;
    l.pos.z = head.z;
    l.placed = true;
  }

  /** Old bubbles fade away and leave. */
  function tidy(l, now) {
    for (const b of l.bubbles) {
      if (now < b.until) continue;
      if (!b.gone) { b.gone = now; b.node.classList.add("w3-gone"); }
      if (now - b.gone > 260) b.node.remove();
    }
    l.bubbles = l.bubbles.filter(b => b.node.isConnected);
  }

  /** Where the label belongs now: {x, y, away, tall, since}; null if this person has none. */
  function locate(l, dt, now) {
    const { human, roomId } = l.entry;
    const floor = world.plan?.rooms[roomId]?.floorIndex;
    if (!human || human.root?.visible === false || (l.own && world.player.camMode === "fps")
      || (top && floor !== undefined && floor !== (world.topview?.floor ?? floor))) return null;
    follow(l, dt);
    l.distance = l.pos.distanceTo(eye);
    if (l.small ? l.distance < FAR - 0.8 : l.distance > FAR) {
      l.small = !l.small;
      l.node.classList.toggle("w3-far", l.small);
    }
    l.zoom = l.small ? SMALL : 1;
    if (!l.half) {
      l.half = Math.ceil(l.tag.offsetWidth / 2);
      l.tag.style.marginLeft = `${-l.half}px`;
    }

    const [b, older] = l.bubbles;
    const loud = !l.own && !top && l.distance < 27 && (roomId ?? null) === (world.player.roomId ?? null) && (!!b || l.state.speaking);
    if (!l.body && !loud) return null;                         // a name without a person would hang in the air
    seen.copy(l.pos).applyMatrix4(camera.matrixWorldInverse);
    const ahead = seen.z < -0.25;
    if (now >= l.sightAt) {
      l.sightAt = now + SIGHT_MS;
      l.sight = l.own || top || loud || !sightBlocked(world.plan, eye, l.pos, leaves);
    }
    if (!l.sight || (!ahead && !loud)) return null;

    const named = l.own ? top : world.settings?.names !== false;
    // Words come with the name of the speaker, however far away that is.
    l.named = !named ? 0 : top ? 1 : fade(l.distance, b ? reachOf(b) : NAME_RANGE) * clamp((l.distance - 0.35) / 0.4, 0, 1);
    l.foot = (l.named > 0.1 || l.away ? NAME_H + 5 : 4) + (l.state.typing ? 32 : 0);
    const { x: width, y: height } = core.size;
    const tall = (l.foot + (b ? TAIL + b.h + (older ? older.h + GAP : 0) : 0)) * l.zoom;
    head.copy(l.pos).project(camera);
    const x = (head.x * 0.5 + 0.5) * width;
    const y = (0.5 - head.y * 0.5) * height;
    l.head = { x, y, metre: ahead ? camera.projectionMatrix.elements[5] * height / 2 / -seen.z : 0 };
    const close = top ? !!b && y > 0 : l.distance < 4;
    return {
      ...anchor({ x, y, ahead, right: seen.x }, { width, height, loud, close, mine: l.own && !!b, half: l.half + 14, tall, upper }),
      tall, since: l.state.speaking ? now : b?.born || 0,
    };
  }

  function put(l, at, dt) {
    const on = !!at && at.y !== null;
    if (l.on !== on) l.node.classList.toggle("w3-off", !on);
    if (!on) { l.on = false; return; }
    const ease = 1 - Math.exp(-dt * 10);
    let { x, y } = at;
    if (!l.on) l.slipX = l.slipY = 0;
    else if (at.away) {
      x = l.x + (x - l.x) * ease;
      y = l.y + (y - l.y) * ease;
    } else {
      if (l.away) { l.slipX = l.x - x; l.slipY = l.y - y; }     // glides from the edge to the head
      l.slipX -= l.slipX * ease;
      l.slipY -= l.slipY * ease;
      x += l.slipX;
      y += l.slipY;
    }
    if (at.away !== l.away) {
      l.node.classList.toggle("w3-left", at.away < 0);
      l.node.classList.toggle("w3-right", at.away > 0);
    }
    Object.assign(l, { on, x, y, away: at.away });
    move(l.node, x, y);
    const depth = String(Math.round(1000 - Math.min(99, l.distance) * 10) + (l.bubbles.length ? 1000 : 0));     // nearer people's plates lie on top, and words on all names
    if (l.node.style.zIndex !== depth) l.node.style.zIndex = depth;
  }

  /** Names of people behind other people are left out, except those of people who speak or write. Neighbours give way. */
  function showNames(dt) {
    const all = [...labels].filter(l => l.on);
    const behind = top ? [] : hiddenHeads(all.map(l => ({ ...l.head, far: l.distance, was: l.behind })));
    all.forEach((l, i) => { l.behind = !!behind[i]; });
    const keep = (l) => !!l.away || l.bubbles.length > 0 || l.state.speaking || l.state.typing;
    const list = all.filter(l => l.away || (l.named > 0 && (!l.behind || keep(l))));
    const tags = list.map(l => ({ x: l.x, y: l.y - l.up * l.zoom, half: l.half * l.zoom, far: l.distance, was: l.covered, keep: keep(l), fixed: !!l.away || l.bubbles.length > 0 }));
    const covered = coveredNames(tags, words);
    const aside = spreadNames(tags.filter((t, i) => !covered[i]), core.size.x);
    list.forEach((l, i) => {
      const goal = covered[i] ? 0 : aside.shift() / l.zoom;
      l.aside += (goal - l.aside) * (l.covered ? 1 : Math.min(1, dt * 8));       // unseen it goes there at once
      l.covered = covered[i];
      const to = `${Math.round(l.aside)}px`;
      if (l.tag.style.getPropertyValue("--aside") !== to) l.tag.style.setProperty("--aside", to);
    });
    for (const l of all) show(l.tag, l.away ? 1 : l.covered || (l.behind && !keep(l)) ? 0 : l.named);
  }

  /** What a person says now, the newest first. Words that fade away need no room any more. */
  const wordsOf = (l) => l.bubbles.filter(b => b.until && !b.gone);

  /** The room on the page that the words of a person and the name below them need. */
  function boxOf(l) {
    const { x, y, foot, zoom } = l;
    const [b, older] = wordsOf(l);
    const name = l.named > 0.1 || l.away ? l.half * 2 : 0;
    const base = name ? 0 : foot + TAIL;
    const up = l.up > 1;
    return {
      x, y: core.size.y - y + base * zoom, w: Math.max(b.w, older?.w || 0, name) * zoom, tail: (b.w / 2 - 20) * zoom,
      h: (foot + TAIL + b.h + (older ? older.h + GAP : 0) - base) * zoom,
      up, far: Math.round(l.distance * 2) + (up ? 2 : 0) + b.born / 1e9,      // the same one stays above
    };
  }

  /** People who speak, with their boxes and places. Where not all words have room the oldest leave: the log has them all. */
  function arrange() {
    const { x: width, y: height } = core.size;
    for (;;) {
      const list = [...labels].filter(l => l.on && wordsOf(l).length);
      const boxes = list.map(boxOf);
      const places = placeBubbles(boxes, { width, height: height - upper });
      const lost = boxes[places.findIndex(p => !p.fits)];
      if (!lost) return { list, boxes, places };
      const column = list.filter((l, i) => Math.abs(boxes[i].x - lost.x) < (boxes[i].w + lost.w) / 2);
      column.flatMap(wordsOf).reduce((a, b) => (b.born < a.born ? b : a)).until = 0;
    }
  }

  /** Lays out all bubbles, each with the name below it, so that people who talk at the same time stay readable. */
  function layOut(dt) {
    const { list, boxes, places } = arrange();
    for (const l of labels) if (l.on && (l.bubbles.length || l.up)) raise(l, places[list.indexOf(l)]?.dy / l.zoom || 0, dt);
    words = boxes.map((b, i) => ({ x: b.x + places[i].dx, y: core.size.y - b.y - places[i].dy - b.h / 2, half: b.w / 2, tall: b.h }));
    list.forEach((l, i) => {
      const { foot, up, zoom, distance } = l;
      const [b, older] = wordsOf(l);
      b.dx += (places[i].dx / zoom - b.dx) * (b.fresh ? 1 : Math.min(1, dt * 10));
      b.fresh = false;
      const y = foot + TAIL + up;
      move(b.node, b.dx - b.w / 2, -y);
      move(b.tail, -b.dx, 0);
      show(b.node, top ? 1 : fade(distance, reachOf(b)));
      if (!older) return;
      older.lift += (b.h + GAP - older.lift) * Math.min(1, dt * 12);
      older.dx += (b.dx - older.dx) * Math.min(1, dt * 10);
      move(older.node, older.dx - older.w / 2, -y - older.lift);
    });
  }
  /** Moves the name and what is above it up, away from the head; a thin line keeps them together. */
  function raise(l, goal, dt) {
    // It comes down later than it goes up, and little ups and downs are left out, so that nothing flickers.
    if (goal > l.up || l.up - goal > 6 || !goal) l.up += (goal - l.up) * (l.bubbles[0]?.fresh ? 1 : Math.min(1, dt * 10));
    if (l.up < 0.5 && !goal) l.up = 0;
    l.stack.style.setProperty("--up", `${Math.round(l.up)}px`);
  }

  /** From above, the buttons for the floors take a second row on a narrow page. */
  function measure(now) {
    if (now < measureAt) return;
    measureAt = now + 500;
    const floors = top && world.hud.root.querySelector(".w3-topbar");
    upper = Math.max(TOP, floors ? floors.getBoundingClientRect().bottom + 6 : 0);
  }

  /** Names and words for a headset. Returns whether one is in use. */
  function showSigns(dt, now) {
    const on = !!world.xr?.active;
    for (const [l, sign] of signs) if (!on || !labels.has(l)) { sign.dispose(); signs.delete(l); }
    if (!on) return false;
    for (const l of labels) {
      tidy(l, now);
      if (l.own || !l.body || !l.entry.human) continue;
      if (!signs.has(l)) signs.set(l, createSign(world.scene, getComputedStyle(layer).fontFamily));
      follow(l, dt);
      l.distance = l.pos.distanceTo(eye);
      const [b] = wordsOf(l);
      const shown = l.entry.human.root?.visible !== false && (b || world.settings?.names !== false);
      signs.get(l).show(l.pos, l.distance, shown ? fade(l.distance, b ? reachOf(b) : NAME_RANGE) : 0,
        l.name.textContent, l.state.speaking ? "#9beac4" : ROLE_COLOR[l.entry.kind] || ROLE_COLOR.human, b?.node.textContent || "", b?.mode || "say");
    }
    return true;
  }

  return {
    attach,
    update(dt, now = performance.now()) {
      camera.updateMatrixWorld();
      eye.setFromMatrixPosition(camera.matrixWorld);
      if (showSigns(dt, now)) return;
      const above = world.player.camMode === "topdown";
      if (above !== top) measureAt = 0;
      top = above;
      measure(now);
      const spots = [...labels].map((l) => { tidy(l, now); return [l, locate(l, dt, now)]; });
      for (const side of [-1, 1]) {
        const there = spots.map(([, at]) => at).filter(at => at?.away === side);
        lineUp(there).forEach((y, i) => { there[i].y = y; });
      }
      spots.forEach(([l, at]) => put(l, at, dt));
      showNames(dt);
      layOut(dt);
    },
    dispose() {
      signs.forEach(sign => sign.dispose());
      labels.clear();
      layer.remove();
    },
  };
}
