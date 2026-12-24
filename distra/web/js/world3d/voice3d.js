// Talking with the microphone. The browsers of the people in a room send each other their voices directly (WebRTC);
// the city only passes on the introductions. Every voice comes from the place where its owner stands. Nothing is
// recorded, and a microphone never opens without a key or a click of its owner.
import { hearingText } from "./chat3d.js";
import { el, icon } from "./hud.js";
import { personName } from "./labels.js";

const MAX_LINES = 8;           // a voice is sent to each listener on its own, so there is a limit
const HOLD = 350;              // ms: the key held longer than this is push-to-talk
const ANSWER_IN = 8000;        // ms without a sign of the other side, then a call is given up and tried again
const LISTEN_EVERY = 100;      // ms between two looks at who speaks

// ---------------------------------------------------------------------------------------------- pure helpers

/** Tells speech from silence: (level 0..1, now ms) -> speaking. Short pauses between words do not count as silence. */
export function createGate({ open = 0.02, close = 0.011, pause = 550 } = {}) {
  let on = false;
  let heard = -Infinity;
  return (level, now) => {
    if (level > (on ? close : open)) { on = true; heard = now; } else if (now - heard > pause) on = false;
    return on;
  };
}

/**
 * Whom to be connected with: whoever has the microphone on, and everybody who can listen if mine is on. A line that
 * exists stays, so that the next word gets through at once. people: [{actor, live, x, z}] of my room; voice:
 * actor -> {mic_on}; me: {x, z}. Returns names, the most important first.
 */
export function chooseLines({ me, people, voice, micOn, lines = new Set(), max = MAX_LINES }) {
  const rank = (p) => (voice[p.actor]?.mic_on ? 0 : lines.has(p.actor) ? 1 : 2);
  return people.filter(p => rank(p) < 2 || (micOn && p.live))
    .sort((a, b) => rank(a) - rank(b) || Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))
    .slice(0, max).map(p => p.actor);
}

/** What went wrong with the microphone, for people. */
export function micProblem(error) {
  const name = error?.name || "";
  if (name === "InsecureContext") return "Tarayıcı mikrofonu yalnızca güvenli adreslerde açar (https ya da localhost).";
  if (/NotAllowed|Security/.test(name)) return "Mikrofon izni verilmedi. Adres çubuğundaki simgeden izin verebilirsiniz.";
  if (/NotFound|Overconstrained/.test(name)) return "Mikrofon bulunamadı. Takılı olduğundan emin olun.";
  if (/NotReadable|Abort/.test(name)) return "Mikrofonu başka bir uygulama kullanıyor.";
  if (name === "NotSupportedError") return "Bu tarayıcı mikrofonu desteklemiyor.";
  return `Mikrofon açılamadı: ${error?.message || "bilinmeyen hata"}`;
}

/** How long to wait before the next try, in ms. */
export const waitAfter = (tries) => Math.min(30000, 1500 * 2 ** tries);

export function createVoice(world) {
  const { bus, input, sync } = world;
  const offs = [];
  const links = new Map();       // actor -> connection
  const patience = new Map();    // actor -> {since, tries, next}: when to call them (again)
  const speaking = new Set();
  let work = Promise.resolve();  // introductions are handled strictly one after the other
  let room = null;               // room whose people I am connected with
  let wanted = false;            // I want to be heard
  let asking = false;            // the browser asks for permission
  let wish = 0;                  // number of my latest switching on or off
  let pressed = null;            // time at which the key opened the microphone, while it is held
  let mic = null;                // {track, meter, gate}
  let told = { room: null, on: false };  // what the city knows about my microphone
  let telling = false;
  let ctx = null;
  let master = null;
  let spoken = 0;                // when the others were last told that somebody speaks

  // --- button ----------------------------------------------------------------------------------------------------
  const button = el("button", { class: "w3-btn w3-mic", id: "btn-mic", type: "button", onclick: () => { button.blur(); setMic(!wanted); } });
  world.chat.tools.append(button);
  function show() {
    const title = asking ? "Mikrofon izni bekleniyor" : wanted ? "Mikrofonu kapat (N)" : "Mikrofonu aç (N; basılı tutunca bırakana kadar). Ses kaydedilmez.";
    button.innerHTML = icon(wanted ? "mic" : "micOff");
    button.title = title;
    button.setAttribute("aria-label", title);
    button.setAttribute("aria-pressed", String(wanted));
    button.classList.toggle("w3-wait", asking);
  }

  // --- sound -----------------------------------------------------------------------------------------------------
  /** Browsers play sound only after a first click or key. */
  function wake() {
    if (!ctx) {
      if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
      ctx = new AudioContext();
      master = ctx.createGain();
      master.connect(ctx.destination);
    }
    if (ctx.state === "suspended") ctx.resume();
    links.forEach(hear);
  }
  function meterOf(source) {
    const meter = ctx.createAnalyser();
    meter.fftSize = 512;
    source.connect(meter);
    return meter;
  }
  const samples = new Float32Array(512);
  function level(meter) {
    meter.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const v of samples) sum += v * v;
    return Math.sqrt(sum / samples.length);
  }
  /** Lets the voice of a person come from where they are. */
  function hear(link) {
    if (!ctx || !link.track || link.panner) return;
    const stream = new MediaStream([link.track]);
    // Chrome feeds Web Audio from a remote stream only while an audio element plays it too.
    link.player = Object.assign(new Audio(), { srcObject: stream, muted: true });
    link.player.play().catch(() => {});
    link.source = ctx.createMediaStreamSource(stream);
    link.meter = meterOf(link.source);
    link.panner = new PannerNode(ctx, { panningModel: "HRTF", distanceModel: "inverse", refDistance: 1.6, rolloffFactor: 0.65 });
    link.source.connect(link.panner).connect(master);
  }

  /** Two soft notes: somebody speaks to me. */
  function chime() {
    const loudness = 0.06 * (world.settings?.volume ?? 1);
    if (ctx?.state !== "running" || !loudness) return;
    [660, 880].forEach((frequency, i) => {
      const at = ctx.currentTime + i * 0.1;
      const tone = new OscillatorNode(ctx, { frequency });
      const gain = new GainNode(ctx, { gain: 0 });
      gain.gain.setTargetAtTime(loudness, at, 0.008);
      gain.gain.setTargetAtTime(0, at + 0.05, 0.1);
      tone.connect(gain).connect(ctx.destination);
      tone.start(at);
      tone.stop(at + 0.8);
    });
  }

  // --- connections -----------------------------------------------------------------------------------------------
  const later = (job) => { work = work.then(job).catch(error => console.warn("voice", error)); };
  const myTrack = () => (wanted ? mic?.track : null) || null;

  function createLink(actor, sid) {
    const pc = new RTCPeerConnection({ iceServers: [] });
    const link = { actor, sid, pc, calling: false, until: Infinity, ice: [], out: Promise.resolve(), gate: createGate(), track: null, panner: null };
    links.set(actor, link);
    pc.onicecandidate = (e) => { if (e.candidate) signal(link, "ice", e.candidate.toJSON()); };
    pc.ontrack = (e) => { link.track = e.track; wake(); };
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === "connected") { link.until = Infinity; patience.delete(actor); }
      if (state === "disconnected") link.until = performance.now() + 6000;   // often comes back by itself
      if (state === "failed") giveUp(link);
    };
    return link;
  }
  /** Sends one introduction after the other, so that they arrive in this order. */
  function signal(link, type, payload) {
    link.out = link.out.then(async () => {
      if (links.get(link.actor) !== link) return;
      await world.api("/api/gui/voice/signal", { room_id: room, to_actor: link.actor, signal_type: type, payload: { ...payload, sid: link.sid } });
      goesOn(link);
    }).catch(() => giveUp(link));                // e.g. the city does not know yet that one of us is here
  }
  /** Slow computers need their time: a call is given up only when nothing happens any more. */
  function goesOn(link) {
    if (link.until < Infinity) link.until = performance.now() + ANSWER_IN;
  }
  function drop(link) {
    if (links.get(link.actor) === link) links.delete(link.actor);
    speaking.delete(link.actor);
    link.pc.onconnectionstatechange = null;
    link.pc.close();
    link.source?.disconnect();
    link.panner?.disconnect();
    if (link.player) link.player.srcObject = null;
  }
  function giveUp(link) {
    if (links.get(link.actor) !== link) return;
    drop(link);
    const { tries } = patience.get(link.actor) || { tries: 0 };
    patience.set(link.actor, { since: 0, tries: tries + 1, next: performance.now() + waitAfter(tries) });
    // Browsers in different networks cannot always reach each other. Without a word one would wait for a voice.
    if (tries === 1) world.toast(`${personName(link.actor)} ile ses bağlantısı kurulamıyor. Farklı ağlarda olabilirsiniz; yazışabilirsiniz.`, "error", 8000);
  }
  const useTrack = (link) => link.pc.getTransceivers()[0]?.sender.replaceTrack(myTrack());

  async function call(actor) {
    if (links.has(actor)) return;
    const link = createLink(actor, Math.random().toString(36).slice(2, 12));
    link.calling = true;
    link.until = performance.now() + ANSWER_IN;
    link.pc.addTransceiver("audio", { direction: "sendrecv" });   // the track can follow at any time
    await useTrack(link);
    await link.pc.setLocalDescription(await link.pc.createOffer());
    signal(link, "offer", link.pc.localDescription.toJSON());
  }
  async function onSignal({ from_actor: from, signal_type: type, payload }) {
    let link = links.get(from);
    if (type === "offer") {
      // Both called at the same time: the call of the one whose name comes first counts.
      if (link?.calling && sync.you < from) return;
      if (link) drop(link);
      link = createLink(from, payload.sid);
      link.until = performance.now() + ANSWER_IN;
      await link.pc.setRemoteDescription({ type: "offer", sdp: payload.sdp });
      link.pc.getTransceivers()[0].direction = "sendrecv";
      await useTrack(link);
      await link.pc.setLocalDescription(await link.pc.createAnswer());
      signal(link, "answer", link.pc.localDescription.toJSON());
    } else if (!link || (payload.sid && payload.sid !== link.sid)) return;
    goesOn(link);
    if (type === "answer") {
      if (!link.calling) return;
      link.calling = false;
      await link.pc.setRemoteDescription({ type: "answer", sdp: payload.sdp });
    } else if (type === "ice") link.ice.push(payload);
    if (link.pc.remoteDescription) for (const candidate of link.ice.splice(0)) await link.pc.addIceCandidate(candidate).catch(() => {});
  }

  /** Whether I am in this room. Somebody may call me there before the city has told me that I have come in. */
  async function amIn(id) {
    for (let i = 0; i < 40 && room !== id && world.player.roomId === id; i += 1) {
      await new Promise(done => setTimeout(done, 50));
      keepLines();
    }
    return room === id;
  }

  /** People in my room who could have a microphone, with their places. */
  function company() {
    return (sync.presence.get(room) || []).filter(p => p.actor !== sync.you && p.actor_kind !== "agent").map((p) => {
      const e = world.people.find(p.actor);
      return { actor: p.actor, live: !!e?.live, x: e?.x ?? 0, z: e?.z ?? 0 };
    });
  }
  function leaveRoom() {
    [...links.values()].forEach(drop);
    patience.clear();
  }

  /** Opens and closes connections as people come, go and use their microphones. */
  function keepLines() {
    const here = sync.connected && !sync.asleep ? sync.room || null : null;
    if (here !== room) {
      leaveRoom();
      room = here;
    }
    const outdoors = sync.connected && sync.room === null && !world.player.roomId;
    if (wanted && (outdoors || sync.asleep)) {
      setMic(false);
      if (outdoors) world.toast("Dışarıda sesli konuşma yok, mikrofonunuz kapandı.");
    }
    tell();
    if (!room) return;
    const now = performance.now();
    for (const link of [...links.values()]) if (now > link.until) giveUp(link);
    const people = company();
    const names = chooseLines({ me: world.player.position, people, voice: sync.voice, micOn: wanted && !!mic, lines: new Set(links.keys()) });
    for (const link of [...links.values()]) if (!names.includes(link.actor)) drop(link);
    for (const actor of names) {
      if (links.has(actor)) continue;
      if (!patience.has(actor)) patience.set(actor, { since: now, tries: 0, next: 0 });
      const p = patience.get(actor);
      // One of the two calls. If that one does not, the other does: a page of the 2D desktop only answers.
      if (now >= p.next && (sync.you < actor || p.tries || now - p.since > 3000)) later(() => call(actor));
    }
  }

  // --- my microphone ---------------------------------------------------------------------------------------------
  async function askBrowser() {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: "InsecureContext" });
    return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  }
  function openMic(stream) {
    const [track] = stream.getAudioTracks();
    track.onended = () => { setMic(false); world.toast("Mikrofonun bağlantısı kesildi.", "error"); };
    wake();
    mic = { track, meter: ctx ? meterOf(ctx.createMediaStreamSource(stream)) : null, gate: createGate() };
  }
  function closeMic() {
    if (!mic) return;
    mic.track.onended = null;
    mic.track.stop();                             // the browser's sign for an open microphone goes out
    mic = null;
  }
  async function setMic(on) {
    if (on === wanted || (on && sync.asleep)) return;
    if (on && !(sync.connected && world.player.roomId)) {
      world.toast(sync.connected ? "Sesli konuşma odaların içinde çalışır." : "Bağlantı yok, mikrofon açılamadı.");
      return;
    }
    wanted = asking = on;
    const mine = ++wish;
    if (!on) closeMic();
    else {
      show();
      let stream = null;
      let problem = null;
      try { stream = await askBrowser(); } catch (error) { problem = error; }
      if (mine !== wish) { stream?.getTracks().forEach(t => t.stop()); return; }   // I have changed my mind meanwhile
      asking = false;
      wanted = !!stream;
      if (stream) {
        openMic(stream);
        // Whoever only holds the key for a sentence knows what they are doing.
        setTimeout(async () => { if (await amIn(world.player.roomId) && mine === wish && pressed === null) sayWhoHears(); }, HOLD);
      } else world.toast(micProblem(problem), "error", 7000);
    }
    show();
    links.forEach(useTrack);
    keepLines();
  }

  function sayWhoHears() {
    const names = chooseLines({ me: world.player.position, people: company().filter(p => p.live), voice: sync.voice, micOn: true });
    world.toast(names.length ? `Mikrofonunuz açık, ${hearingText("say", names.map(personName))}.` : "Mikrofonunuz açık, ama odada sizi duyan yok.");
  }

  /** Tells the city whether my microphone is on; the others connect themselves because of that. */
  async function tell() {
    const on = wanted && !!mic && !!room;
    if (telling || (told.room === room && told.on === on)) return;
    if (!on && !(told.on && told.room === room)) { told = { room, on: false }; return; }   // who comes in is silent anyway
    telling = true;
    const news = { room, on };
    try {
      await world.api("/api/gui/voice/state", { room_id: room, mic_on: on });
      told = news;
    } catch (error) {
      if (on && error.status) {
        setMic(false);
        const why = world.social.isSilenced() ? "bu mekânda susturuldunuz." : error.status === 403 ? error.message : "sunucu yanıt vermedi.";
        world.toast(`Mikrofon açılamadı: ${why}`, "error", 6000);
      }
    }
    telling = false;
  }

  // --- keys: a tap switches, holding talks until the key is let go -------------------------------------------------
  // The time of the event counts, not the time at which a slow computer gets to it: else a tap would look like holding.
  offs.push(input.bind("KeyN", (e) => {
    pressed = wanted ? null : e.timeStamp;
    setMic(!wanted);
  }, {
    label: "Mikrofon; basılı tutunca bırakana kadar",
    end(e) {
      if (pressed !== null && e.timeStamp - pressed > HOLD) setMic(false);
      pressed = null;
    },
  }));
  window.addEventListener("pointerdown", wake);
  window.addEventListener("keydown", wake);

  // --- who speaks --------------------------------------------------------------------------------------------------
  let warned = false;
  function listen() {
    const now = performance.now();
    const before = new Set(speaking);
    speaking.clear();
    let mine = 0;
    if (wanted && mic?.meter && ctx.state === "running") {
      mine = level(mic.meter);
      if (mic.gate(mine, now) && room) speaking.add(sync.you);
    }
    button.style.setProperty("--level", Math.min(1, mine * 7).toFixed(2));
    for (const link of links.values()) {
      if (link.meter && sync.voice[link.actor]?.mic_on && link.gate(level(link.meter), now)) speaking.add(link.actor);
      if (!ctx && link.track && sync.voice[link.actor]?.mic_on && !warned) {
        warned = true;
        world.toast("Odada konuşan var; duymak için sahneye tıklayın.");
      }
    }
    if (master) master.gain.value = world.settings?.volume ?? 1;
    const again = now - spoken > 2500;             // heads stay turned to somebody who goes on speaking
    if (again) spoken = now;
    for (const e of [world.player.entry, ...world.people.list()]) {
      if (!e?.label) continue;
      const on = speaking.has(e.actor);
      e.label.setState({ mic: !!sync.voice[e.actor]?.mic_on, speaking: on, muted: !!world.social?.isSilenced(e) });
      if (!on) continue;
      e.human?.talk(500);
      if (again || !before.has(e.actor)) bus.emit("speaking", { actor: e.actor });
    }
  }

  offs.push(
    bus.on("signal", (e) => { if (e.to_actor === sync.you) later(async () => { if (await amIn(e.room_id)) await onSignal(e); }); }),
    bus.on("voice", keepLines),
    bus.on("presence", ({ room_id: id }) => { if (id === room || id === world.player.roomId) keepLines(); }),
    bus.on("hello", () => { told = { room: null, on: false }; }),   // the city may have forgotten me
    bus.on("moderation", ({ action, target_actor: who, room_id: id }) => {   // every room of the house is told
      if (id !== room || (action !== "mute" && action !== "kick")) return;
      if (sync.voice[who]) sync.voice[who] = { ...sync.voice[who], mic_on: false };
      if (who === sync.you) { told = { room, on: false }; setMic(false); }
    }),
  );
  const lineTimer = setInterval(keepLines, 500);   // not in update(): voices go on while the tab is hidden
  const speechTimer = setInterval(listen, LISTEN_EVERY);
  show();

  const at = new THREE.Vector3();
  const to = new THREE.Vector3();
  return {
    get on() { return wanted && !!mic; },
    setMic,
    chime,
    isSpeaking: (actor) => speaking.has(actor),
    /** Connections by name, for tests: "new" | "connecting" | "connected" ... */
    lines: () => Object.fromEntries([...links].map(([actor, l]) => [actor, l.pc.connectionState])),
    update() {
      if (!ctx || !links.size) return;
      const { camera, player } = world;
      const ear = ctx.listener;
      if (player.camMode === "topdown") player.entry?.human?.head(at); else at.setFromMatrixPosition(camera.matrixWorld);
      camera.getWorldDirection(to);
      const up = Math.abs(to.y) > 0.98 ? [0, 0, -1] : [0, 1, 0];
      if (ear.positionX) {
        [ear.positionX.value, ear.positionY.value, ear.positionZ.value] = at.toArray();
        [ear.forwardX.value, ear.forwardY.value, ear.forwardZ.value] = to.toArray();
        [ear.upX.value, ear.upY.value, ear.upZ.value] = up;
      } else {                                     // Firefox
        ear.setPosition(at.x, at.y, at.z);
        ear.setOrientation(to.x, to.y, to.z, ...up);
      }
      for (const link of links.values()) {
        const e = link.panner && world.people.find(link.actor);
        if (!e) continue;
        if (e.human) e.human.head(at); else at.set(e.x, e.y + 1.6, e.z);
        [link.panner.positionX.value, link.panner.positionY.value, link.panner.positionZ.value] = at.toArray();
      }
    },
    dispose() {
      clearInterval(lineTimer);
      clearInterval(speechTimer);
      offs.forEach(off => off());
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
      if (told.on) world.api("/api/gui/voice/state", { room_id: told.room, mic_on: false }).catch(() => {});
      leaveRoom();
      wish += 1;                                   // a microphone that opens from now on is closed at once
      closeMic();
      ctx?.close();
      button.remove();
    },
  };
}
