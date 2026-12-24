// Decides what of the buildings is drawn: rooms only near the viewer and only the storey that can be seen, curtains
// behind the windows of all others, and the cut walls of one storey in the view from above. It also builds the parts
// that are not there yet, the nearest first, a few milliseconds per frame.
import { FLOOR_H } from "../layout.js";

const REACH = { low: 15, medium: 25, high: 34 };   // metres from which rooms are drawn behind the windows
const EYE = 1.6;
// For building: least milliseconds per frame, and the share of its time, so that slow machines do not take much longer.
const WORK = { least: 5, share: 0.12 };
const FIRST = { least: 60, share: 0.5 };            // the same while the loading screen is still there
const BEHIND = { least: 10, share: 0.3 };           // and for houses that are made ready behind the picture (town.js)
const MOST = 250;

/** houses: [{d, exterior, interior}]; unseen(): others are still on screen instead of these. */
export function createViews(houses, { quality, unseen = () => false }) {
  const reach = REACH[quality.settings.name];
  const states = houses.map(house => ({ ...house, parts: [...house.interior.storeys, house.interior.tower].filter(Boolean), distance: 0, near: false }));
  const waiting = states.flatMap(state => state.parts.filter(part => !part.done).map(part => ({ state, part })));
  let view = { mode: "walk" };
  let begun = false;
  let settled = null;
  let last = 0;
  const ready = new Promise(resolve => { settled = resolve; });

  function measure(state, eye) {
    const { outer, tower } = state.d;
    const [right, back] = [tower ? tower.x1 : outer.x1, tower ? Math.min(outer.z0, tower.z0) : outer.z0];
    state.distance = Math.hypot(Math.max(outer.x0 - eye.x, 0, eye.x - right), Math.max(back - eye.z, 0, eye.z - outer.z1));
    state.within = state.distance === 0 && eye.y < state.d.top;
  }

  /** Shows the wanted bins of a part as soon as it is finished; `now`: also when only its shape is there. upper: see part.show(). */
  function show(part, bins, now = false, upper = false) {
    part.wanted = bins > 0;
    const n = part.done || now ? bins : 0;
    if (part.bins !== n || part.upper !== upper) part.show(n, upper);
    return part.done;
  }

  function walk(state, eye, inside) {
    const { d, interior, exterior } = state;
    const { storeys, tower } = interior;
    exterior.showStoreys(Infinity);
    exterior.setInside(state.within);
    if (state.within) {
      const inTower = tower && eye.x > d.outer.x1 - 0.1;
      const floor = Math.max(0, Math.min(storeys.length - 1, Math.floor((eye.y - storeys[0].y + 0.1) / FLOOR_H)));
      storeys.forEach((part, i) => show(part, i === floor || (inTower && Math.abs(part.y - (eye.y - EYE)) < FLOOR_H + 0.4) ? Infinity : 0, i === floor));
      if (tower) show(tower, Infinity, inTower);
      exterior.setFar(false);
      return;
    }
    state.near = !inside && state.distance < (state.near ? reach + 3 : reach);
    let done = state.near;
    for (const part of state.parts) {
      const seen = state.near && (part !== tower || eye.x > d.tower.x1);  // the stairs have windows on this side only
      if (!show(part, seen ? Infinity : 0, false, eye.y < part.y) && seen) done = false;
    }
    exterior.setFar(!done);
  }

  function top({ interior, exterior, parts, distance }, { floor, cutaway, roof }) {
    const f = Math.min(floor || 0, interior.storeys.length - 1);
    const n = cutaway ? 1 : 2;
    const open = !roof && interior.storeys[f].done && (!interior.tower || interior.tower.done);
    exterior.showStoreys(open ? f * 2 + n : Infinity);
    exterior.setInside(false);
    exterior.setFar(!open);
    for (const part of parts) {
      const below = distance < reach * 2 && interior.storeys.indexOf(part) < f;   // seen through the windows and doorways
      const mine = part === interior.tower ? f * 2 + n : part === interior.storeys[f] ? n : below ? Infinity : 0;
      show(part, roof ? 0 : mine);
      if (!open) part.show(0);
    }
  }

  /** Is the viewer in a part that has no walls yet? */
  const missing = ({ part }) => part.bins > 0 && !part.group.visible;
  const rank = (q) => (missing(q) ? -1 : q.state.distance + (q.part.wanted ? 0 : 1000));

  function build() {
    const now = performance.now();
    const { least, share } = !settled ? WORK : unseen() ? BEHIND : FIRST;
    const end = now + Math.min(MOST, Math.max(least, (now - last) * share));
    last = now;
    while (waiting.length) {
      let next = 0;
      for (let i = 1; i < waiting.length; i += 1) if (rank(waiting[i]) < rank(waiting[next])) next = i;
      // Missing walls cannot wait for the next frame.
      if (performance.now() > end && (unseen() || !missing(waiting[next]))) return;
      if (waiting[next].part.work.next().done) waiting.splice(next, 1);   // done: also after an error
    }
  }

  return {
    ready,
    set(v) { view = v; },
    update(eye) {
      let inside = false;
      for (const state of states) { measure(state, eye); inside = inside || state.within; }
      for (const state of states) if (view.mode === "top") top(state, view); else walk(state, eye, inside);
      build();
      if (settled && begun && !waiting.some(({ part }) => part.wanted)) { settled(); settled = null; }
      begun = true;
    },
  };
}
