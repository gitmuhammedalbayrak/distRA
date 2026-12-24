// The live connection to the city on screen. What happens there arrives on one stream; my position leaves about
// ten times a second while I move. No drawing here: the rest of the view listens on world.bus.
import { personName } from "./names.js";

const GAP = 90;            // ms between two positions while something changes
const IDLE = 2000;         // sign of life while standing still
const QUIET = 10000;       // after so long without one I answer a ping; after 30 s the city takes me for gone
const IN_FLIGHT = 3;       // requests on the way at the same time
const REPLACED = 4;        // so many positions in a row refused as old: a newer window plays under my name
const SILENCE = 12000;     // the server sends something every 3 s; longer silence means the line is dead
const TYPES = ["hello", "pose", "pose_gone", "presence", "seat", "act", "typing", "chat", "voice_state", "webrtc_signal",
  "moderation", "layout", "document", "ping", "bye"];

/** Milliseconds that never run backwards, also across page reloads. */
export const monotonic = () => Math.round(performance.timeOrigin + performance.now());

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const changed = (a, b) => a.room_id !== b.room_id || a.mode !== b.mode || a.seat !== b.seat || a.look !== b.look
  || Math.hypot(a.x - b.x, a.z - b.z) > 0.012 || Math.abs(a.y - b.y) > 0.03 || Math.abs(wrap(a.yaw - b.yaw)) > 0.04;

/**
 * Decides when to send my position. post(body) -> Promise(answer), rejects with .status.
 * onRefused(room_id, error): the city does not let me into that room.
 * onReplaced(): this window rests from now on.
 */
export function createPoseSender({ post, now = monotonic, onRefused = () => {}, onReplaced = () => {} }) {
  let seq = now();         // larger than every number of an earlier page, so the newest window counts
  let first = seq;         // the numbers after it are mine
  let olds = 0;
  let asleep = false;
  let here = null;         // where I am
  let last = null;         // the last position that the city got
  let lastAt = -Infinity;
  let flying = 0;
  let pauseUntil = 0;
  let inside;              // room in which the city knows me; undefined: nowhere yet
  let refused;             // room that was closed to me
  const stats = { sent: 0, errors: 0 };

  function send(pose, t) {
    const entering = pose.room_id !== inside;
    last = pose;
    lastAt = t;
    flying += 1;
    seq += 1;
    stats.sent += 1;
    post({ ...pose, seq, ct: t, ...(entering ? { enter: true } : {}) }).then((answer) => {
      flying -= 1;
      if (answer.accepted === false) {
        if (answer.reason === "rate" && last === pose) last = null;  // say it again
        const overtaken = answer.newest > first && answer.newest <= seq;  // by a later step of mine, on an uneven line
        if (answer.reason === "old" && !overtaken && ++olds >= REPLACED && !asleep) rest();
        return;
      }
      olds = 0;
      if (entering) inside = pose.room_id;
    }, (error) => {
      flying -= 1;
      stats.errors += 1;
      if (last === pose) last = null;
      if (error.status !== 403) {
        pauseUntil = now() + 1500;
      } else if (entering) {
        refused = pose.room_id;
        onRefused(pose.room_id, error);
      } else if (inside === pose.room_id) inside = undefined;  // the city forgot me: enter again
    });
  }

  /** The person moves in another window now: nothing is sent from here until takeOver(). */
  function rest() {
    asleep = true;
    onReplaced();
  }

  /** Say where I am, if that is news or if I have not said it for so long. */
  function tell(quiet) {
    const t = now();
    if (here.room_id !== refused) refused = undefined;
    else return;
    if (asleep || t < pauseUntil || flying >= IN_FLIGHT || t - lastAt < GAP) return;
    if (!last || changed(last, here) || t - lastAt > quiet) send(here, t);
  }

  return {
    stats,
    /** Call it every frame with {room_id, x, y, z, yaw, mode, seat, look}. */
    update(pose) {
      here = pose;
      tell(IDLE);
    },
    /** The city asks whether I am still there. In a hidden tab the browser hardly runs a timer, but it does pass this on. */
    answer() { if (here) tell(QUIET); },
    /** The city lost my presence (new connection): introduce me again. */
    forget() { inside = undefined; last = null; },
    rest,
    /** This window is the one that counts from now on. */
    takeOver() { asleep = false; olds = 0; first = seq = Math.max(seq, now()); inside = undefined; last = null; },
    get inside() { return inside; },
    /** Number of my last position. */
    get seq() { return seq; },
    get asleep() { return asleep; },
  };
}

const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));
export const shortId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

export function createSync(world, { Stream = globalThis.EventSource, now = monotonic } = {}) {
  const { bus } = world;
  let stream = null;
  let heard = 0;
  let clock = -Infinity;     // server time minus mine
  let told = 0;              // server time of the last thing that the city has told me
  let retry = null;
  let closed = false;
  const stats = { sent: 0, received: 0 };
  const sender = createPoseSender({
    now,
    post: (body) => { stats.sent += 1; return world.api("/api/gui/pose", body); },
    onRefused: (room, error) => bus.emit("refused", { roomId: room, text: error.message }),
    onReplaced: () => bus.emit("replaced", {}),
  });

  /** The city hears a moment later that I went through a door. Until then it refuses what I do in the new room. */
  async function known(roomId) {
    for (let i = 0; i < 75 && sender.inside !== roomId && !closed; i += 1) await pause(40);
  }

  const sync = {
    connected: false,
    silent: false,           // true: my positions stay here (I am leaving the city)
    you: world.me,
    presence: new Map(),     // room id -> [{actor, actor_kind, masa_id}]
    poses: new Map(),        // actor -> last position
    seats: new Map(),        // seat id -> actor
    voice: {},               // actor -> {actor, mic_on, ...}
    typists: new Set(),
    history: [],             // what I may read, oldest first
    stats,
    now: () => (clock === -Infinity ? Date.now() : now() + clock),
    pose: (p) => { if (!closed && !sync.silent) sender.update(p); },
    get room() { return sender.inside; },
    /** Somebody plays under my name in a newer window; this one keeps quiet until takeOver(). */
    get asleep() { return sender.asleep; },
    typing: (on) => { world.api("/api/gui/typing", { room_id: world.player?.roomId ?? null, on }).catch(() => {}); },
    async act(act) {
      const here = world.player?.roomId ?? null;
      await known(here);
      await world.api("/api/gui/act", { room_id: here, act }).catch(() => {});
    },
    /** mode: say | whisper (needs `to`) | shout. Resolves with the message as the city published it. */
    async say(text, { mode = "say", to = null, clientId = shortId() } = {}) {
      const here = world.player?.roomId ?? null;
      await known(here);
      const answer = await world.api("/api/gui/chat/send", { room_id: here, text, mode, to, client_id: clientId });
      return answer.message;
    },
    /** Reserves a seat in the room where I am. False if somebody else sits there. */
    async takeSeat(seat, roomId) {
      await known(roomId);
      named.delete(seat);
      try {
        await world.api("/api/gui/seat", { room_id: roomId, seat });
      } catch (error) {
        if (error.status !== 409) throw error;
        world.toast(`Burada ${error.data?.by ? personName(error.data.by) : "başka biri"} oturuyor.`);
        return false;
      }
      // Two people can ask at the same moment: whom the city has named since then is newer than this answer.
      const by = named.get(seat);
      if (by && by !== sync.you) {
        world.toast(`Bu yere ${personName(by)} oturdu.`);
        return false;
      }
      setSeat(seat, sync.you);
      return true;
    },
    async leaveSeat(roomId) {
      for (const [seat, actor] of sync.seats) if (actor === sync.you) setSeat(seat, null);
      await world.api("/api/gui/seat", { room_id: roomId, seat: null }).catch(() => {});
    },
    connect,
    /** This view takes the place of one that was at rest: so is this one, from the start. */
    rest: () => sender.rest(),
    /** After "replaced": go on in this window; the other one gets "replaced" then. */
    takeOver: () => sender.takeOver(),
    /** Tell the city that I closed the 3D view. Works while the page is being closed. */
    gone() {
      if (closed || sender.inside === undefined || sender.asleep) return;
      const body = JSON.stringify({ actor: world.localActor, gone: true, room_id: sender.inside, x: 0, y: 0, z: 0, yaw: 0,
        seq: sender.seq, ct: now(), ...(world.remote ? { remote: true } : {}) });
      sender.forget();
      fetch("/api/gui/pose", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
    },
    /** The visit is over: there is nothing more to say or to hear in this city. */
    end() {
      closed = true;
      clearTimeout(retry);
      stream?.close();
    },
    dispose() {
      sync.gone();
      sync.end();
      clearInterval(watch);
      globalThis.removeEventListener?.("pagehide", sync.gone);
    },
  };

  const named = new Map();     // seat -> who sits there by the last word of the city
  function setSeat(seat, actor) {
    if (actor) {
      for (const [other, who] of sync.seats) if (who === actor && other !== seat) sync.seats.delete(other);
      sync.seats.set(seat, actor);
    } else sync.seats.delete(seat);
  }
  function setConnected(on, reason = "") {
    if (sync.connected === on) return;
    sync.connected = on;
    bus.emit("sync", { connected: on, reason });
  }
  function remember(chat) {
    if (sync.history.some(m => m.id === chat.id)) return false;
    sync.history.push(chat);
    if (sync.history.length > 200) sync.history.shift();
    return true;
  }

  const handlers = {
    hello(e) {
      if (e.you) sync.you = world.me = e.you;
      sync.presence = new Map(Object.entries(e.presence || {}));
      sync.poses = new Map((e.poses || []).map(p => [p.actor, p]));
      sync.seats = new Map(Object.entries(e.seats || {}));
      for (const [seat, actor] of sync.seats) named.set(seat, actor);
      sync.voice = Object.assign({}, ...Object.values(e.voice || {}));
      sync.typists = new Set(Object.values(e.typing || {}).flat());
      (e.chat || []).forEach(remember);
      sender.forget();
      setConnected(true);
    },
    pose(e) {
      if (e.actor === sync.you) return false;
      stats.received += 1;
      sync.poses.set(e.actor, e);
      return true;
    },
    pose_gone(e) { sync.poses.delete(e.actor); },
    presence(e) {
      if (e.people.length) sync.presence.set(e.room_id, e.people);
      else sync.presence.delete(e.room_id);
    },
    seat(e) {
      named.set(e.seat, e.actor);
      setSeat(e.seat, e.actor);
    },
    typing(e) { if (e.on) sync.typists.add(e.actor); else sync.typists.delete(e.actor); },
    chat(e) {
      sync.typists.delete(e.actor);
      return remember(e);
    },
    voice_state(e) {
      const state = e.voice_states[e.actor];  // missing: this person has left the room
      if (state) sync.voice[e.actor] = state;
      else delete sync.voice[e.actor];
    },
    bye(e) {
      closed = true;
      stream?.close();
      sync.connected = false;
      bus.emit("sync", { connected: false, reason: e.reason });   // also if there was no connection: now it is not dialled again
    },
  };
  const NAMES = { voice_state: "voice", webrtc_signal: "signal" };

  function receive(type, data) {
    heard = now();
    const serverTime = data.now ?? data.t;
    if (serverTime) clock = Math.max(clock, serverTime - heard);
    if (type === "hello") data.since = told;                  // only what was said later than this have I missed
    told = Math.max(told, serverTime ?? data.ts ?? 0);
    if (type === "ping") {
      if (!closed && !sync.silent) sender.answer();
      return;
    }
    if (handlers[type]?.(data) !== false) bus.emit(NAMES[type] || type, data);
  }

  function connect() {
    clearTimeout(retry);
    stream?.close();
    if (closed) return;
    heard = now();
    const s = new Stream(`/api/gui/realtime/world?actor=${encodeURIComponent(world.localActor)}${world.remote ? "&remote=1" : ""}`);
    stream = s;
    TYPES.forEach(type => s.addEventListener(type, (e) => { if (s === stream) receive(type, JSON.parse(e.data)); }));
    s.onerror = () => {
      if (s !== stream || closed) return;
      setConnected(false, "lost");
      if (s.readyState === 2) retry = setTimeout(connect, 1000);  // refused; lost lines are redialled by the browser
    };
  }
  const watch = setInterval(() => {
    if (closed || !stream || now() - heard < SILENCE) return;
    setConnected(false, "silent");
    connect();
  }, 3000);
  globalThis.addEventListener?.("pagehide", sync.gone);

  return sync;
}
