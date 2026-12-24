// Talking: what people say stands above their heads (labels.js) and in the log at the lower left. Enter starts
// writing, Enter on an empty line goes back to walking. People turn to whoever speaks.
import { plainPieces, whyNoAnswer } from "./companion3d.js";
import { fold } from "./glyphs.js";
import { el, pretty } from "./hud.js";
import { isTyping } from "./input.js";
import { ROLE_COLOR, personName } from "./labels.js";
import { ACTS, SIGNS, backToScene, freeMouse, line as drawing } from "./social3d.js";

const SAY_RANGE = 25;            // metres one is heard outdoors; a shout reaches everybody there
const MAX_TEXT = 500;            // the server cuts longer texts
const KEEP = 200;                // lines in the log
const LINGER = 12000;            // ms a new line stays on screen while nobody looks at the log
const STORE = "distra.chat";     // localStorage: "folded" if the log was put away

const MODES = {
  say: { label: "Söyle", hint: "Odadakiler duyar" },
  whisper: { label: "Fısılda", hint: "Yalnızca bir kişi duyar" },
  shout: { label: "Bağır", hint: "Bütün bina, dışarıda herkes duyar" },
};

/** What can be typed after "/". mode: how to speak; act: a movement of the body. */
export const COMMANDS = [
  { names: ["fısılda", "f"], mode: "whisper", hint: "Yalnızca bir kişiye: /f isim mesaj" },
  { names: ["bağır", "b"], mode: "shout", hint: MODES.shout.hint },
  { names: ["söyle", "s"], mode: "say", hint: MODES.say.hint },
  { names: ["yanıtla", "y"], reply: true, hint: "Son fısıldayana yanıt ver" },
  ...ACTS.map(a => ({ names: [a.command], act: a.act, hint: a.label })),
  { names: ["yardım"], help: true, hint: "Yazışma ve komutlar" },
];

// ---------------------------------------------------------------------------------------------- pure helpers

/** What one can write to mean somebody: "ali_veli" as well as "Ali Veli", and "Bob" for the visitor "bob@izmir". */
const namesOf = (actor) => [actor, actor.split("@")[0]].flatMap((name, i) => [name, personName(name)].map(n => ({ name: fold(n), written: n, short: i > 0 })));
/** Letter by letter the same, whatever is a capital: "AYŞE" is "Ayşe" and "Ayse" is not. */
const isSpelled = (text, name) => ["tr", "en"].some(lang => text.toLocaleLowerCase(lang) === name.toLocaleLowerCase(lang));

/**
 * Splits "bob merhaba" into the person and the rest. people: [{actor}]. partly: the beginning of a name is enough.
 * null if the text starts with no known name, or with one that several people have.
 */
export function takeName(text, people, { partly = false } = {}) {
  const plain = text.normalize("NFC").trimStart();
  const low = fold(plain);
  const split = (person, length) => ({ person, rest: plain.slice(length).replace(/^[\s,:;]+/, "") });
  const meant = people.flatMap(person => namesOf(person.actor).map(n => ({ ...n, person })))
    .filter(({ name }) => low.startsWith(name) && /^([\s,.:;!?]|$)/.test(low.slice(name.length)));
  if (meant.length) {
    const length = Math.max(...meant.map(m => m.name.length));
    const same = meant.filter(m => m.name.length === length);
    const only = (list) => (new Set(list.map(m => m.person)).size === 1 ? list[0].person : null);
    // Several people have a name like that: whoever lives here is meant before a visitor, if it is spelled like theirs.
    const person = only(same) || only(same.filter(m => !m.short && isSpelled(plain.slice(0, length), m.written)));
    return person && split(person, length);
  }
  const word = low.match(/^[^\s,:;]+/)?.[0];
  if (!partly || !word) return null;
  const close = people.filter(p => fold(p.actor).startsWith(word));
  return close.length === 1 ? split(close[0], word.length) : null;
}

function findCommand(word) {
  const w = fold(word);
  const exact = COMMANDS.find(c => c.names.some(n => fold(n) === w));
  if (exact) return exact;
  const close = COMMANDS.filter(c => fold(c.names[0]).startsWith(w));
  return w.length > 1 && close.length === 1 ? close[0] : null;
}

/**
 * What a typed line means: {type: "empty" | "error" | "help" | "act" | "mode" | "chat", ...}.
 * mode and to: how the person speaks at the moment; replyTo: who whispered to them last.
 */
export function parseInput(raw, { people = [], mode = "say", to = null, replyTo = null } = {}) {
  const text = raw.trim();
  if (!text) return { type: "empty" };
  if (text[0] !== "/") return { type: "chat", mode, to: mode === "whisper" ? to : null, text };
  const [, word, rest] = text.match(/^\/(\S*)\s*([\s\S]*)$/);
  const speak = (how, who, what) => (what ? { type: "chat", mode: how, to: who, text: what } : { type: "mode", mode: how, to: who });
  const cmd = findCommand(word);
  if (!cmd) return { type: "error", text: `/${word} diye bir komut yok. / yazınca liste açılır.` };
  if (cmd.help) return { type: "help" };
  if (cmd.act) return { type: "act", act: cmd.act };
  if (cmd.reply) return replyTo ? speak("whisper", replyTo, rest) : { type: "error", text: "Henüz size fısıldayan olmadı." };
  if (cmd.mode !== "whisper") return speak(cmd.mode, null, rest);
  if (!rest) return { type: "error", text: "Kime fısıldayacaksınız? Örnek: /f ayla merhaba" };
  const who = takeName(rest, people, { partly: true });
  if (who) return speak("whisper", who.person.actor, who.rest);
  const name = rest.split(/\s/)[0];
  return { type: "error", text: people.some(p => fold(p.actor).startsWith(fold(name))) ? `Adı ${name} ile başlayan birkaç kişi var, listeden seçin.` : `${name} adında birini bulamadım.` };
}

/** Completions for the end of the text: [{label, hint, text, now}]; now: nothing more to type, so it can run at once. */
export function suggest(text, people) {
  const command = text.match(/^\/(\S*)$/);
  if (command) {
    const w = fold(command[1]);
    return COMMANDS.filter(c => c.names.some(n => fold(n).startsWith(w)))
      .map(c => ({ label: `/${c.names[0]}`, hint: c.hint, act: c.act, text: `/${c.names[0]}${c.act || c.help ? "" : " "}`, now: !!(c.act || c.help) }));
  }
  const persons = (part, make) => people.filter(p => fold(p.actor).startsWith(fold(part))).slice(0, 8)
    .map(p => ({ label: personName(p.actor), hint: p.place, kind: p.kind, ...make(personName(p.actor), p.actor) }));
  const whisper = text.match(/^\/(\S+)\s+(\S*)$/);
  if (whisper && findCommand(whisper[1])?.mode === "whisper") return persons(whisper[2], (name, to) => ({ text: `/f ${name} `, to }));
  const mention = text.match(/(^|\s)@(\S*)$/);
  const found = mention ? persons(mention[2], name => ({ text: mention.index || mention[1] ? `${text.slice(0, mention.index)}${mention[1]}@${name} ` : `${name}, ` })) : [];
  return found.length === 1 && people.some(p => isSpelled(mention[2], p.actor)) ? [] : found;      // written in full: Enter sends it
}

/** Whom a text speaks to: by name at its beginning, by "@isim" anywhere. null: nobody of these people. */
export const addressed = (text, people) => [text.replace(/^\s*@/, ""), ...[...text.matchAll(/\s@/g)].map(m => text.slice(m.index + 2))]
  .map(part => takeName(part, people)?.person).find(Boolean) || null;

/** Who can hear me: people entries. me: {roomId, x, z}. */
export function hearers({ mode, to, me, people, plan }) {
  if (mode === "whisper") return people.filter(p => p.actor === to);
  if (!me.roomId) return people.filter(p => !p.roomId && (mode === "shout" || Math.hypot(p.x - me.x, p.z - me.z) <= SAY_RANGE));
  const building = plan.rooms[me.roomId]?.buildingId;
  return people.filter(p => p.roomId === me.roomId || (mode === "shout" && p.roomId && plan.rooms[p.roomId]?.buildingId === building));
}

const together = new Intl.ListFormat("tr");

/** "ayla ve bob duyar" */
export function hearingText(mode, names, outdoors = false) {
  if (mode === "whisper") return names.length ? `Yalnızca ${names[0]} duyar` : "Bu kişi artık burada değil";
  if (!names.length) return "Şu anda sizi duyan yok";
  if (mode === "shout") return `${outdoors ? "Dışarıdaki herkes" : "Bütün bina"} duyar: ${names.length} kişi`;
  return `${together.format(names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} kişi daha`] : names)} duyar`;
}

/** Whether a text calls somebody by name: "Deniz'e sor", "@deniz". */
export function calls(text, actor) {
  const plain = namesOf(actor).map(({ name }) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp(`(^|[^\\p{L}\\p{N}])(${plain})(?![\\p{L}\\p{N}])`, "u").test(fold(text));
}

/** Splits a text into plain parts and web addresses: [{text, href?}]. */
export function linkify(text) {
  const parts = [];
  let at = 0;
  for (const m of text.matchAll(/(?:https?:\/\/|www\.)[^\s<>"]+/gi)) {
    let url = m[0];
    // The punctuation behind an address is not part of it; a closing bracket is if it was opened inside.
    while (/[.,;:!?'"\]}…]$/.test(url) || (url.endsWith(")") && url.split(")").length > url.split("(").length)) url = url.slice(0, -1);
    let href;
    try { href = new URL(/^www/i.test(url) ? `https://${url}` : url).href; } catch (_) { continue; }
    if (m.index > at) parts.push({ text: text.slice(at, m.index) });
    parts.push({ text: url, href });
    at = m.index + url.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

const GESTURES = [                // words as fold() leaves them: without Turkish letters
  ["wave", /^(merhaba|selam|gunaydin|iyi (gunler|aksamlar|geceler)|hos ?geldin|gorusuruz|hosca ?kal|gule gule)/],
  ["nod", /^(evet|tamam|olur|tabii|elbette|aynen|anlastik|peki)(?!\p{L})/u],
  ["shake", /^(hayir|yok|olmaz|maalesef|asla)(?!\p{L})/u],
  ["clap", /^(tebrik|bravo|aferin)/],
  ["shrug", /^(bilmem|bilmiyorum|fark etmez)/],
  ["laugh", /(^|\s)((h[ae]){2,}h?|:-?\)|:d)(?!\p{L})|[\u{1F600}-\u{1F606}\u{1F923}]/u],
];
/** The movement that goes with some words: one waves with a greeting and nods with a yes. null for all other texts. */
export const gestureOf = (text) => GESTURES.find(([, words]) => words.test(fold(text).trim()))?.[0] || null;

/** How long a mouth moves for a text. */
export const talkTime = (text) => Math.min(9000, 900 + text.length * 55);

/** Tells the others that I am typing: at once, then at most every `every` ms, and when I stop. */
export function createTypingSignal(send, { every = 2500, idle = 5000, now = () => performance.now() } = {}) {
  let on = false;
  let sentAt = 0;
  let timer = null;
  function stop() {
    clearTimeout(timer);
    if (on) send(false);
    on = false;
  }
  return {
    touch() {
      clearTimeout(timer);
      timer = setTimeout(stop, idle);
      if (on && now() - sentAt < every) return;
      on = true;
      sentAt = now();
      send(true);
    },
    stop,
  };
}

/** Lets people look at each other for a while. Entries are those of the people list. */
export function createAttention() {
  const gazes = new Map();      // entry -> {at: entry, from, until, next, point}
  return {
    look(entry, at, now, wait, ms) {
      if (entry && at && entry !== at) gazes.set(entry, { at, from: now + wait, until: now + wait + ms, next: 0, point: new THREE.Vector3() });
    },
    update(now) {
      for (const [entry, g] of gazes) {
        if (now < g.from) continue;
        if (now > g.until || !entry.human || !g.at.human) {
          entry.human?.lookAt(null);
          gazes.delete(entry);
        } else if (now >= g.next) {
          g.next = now + 150;
          entry.busyUntil = now + 900;            // people3d.js leaves the eyes alone until then
          g.at.human.head(g.point).y -= 0.2;
          entry.human.lookAt(g.point);
        }
      }
    },
  };
}

// ----------------------------------------------------------------------------------------------- the log and the line

/** What somebody has said in pieces, every second one is bold: language models write Markdown. */
const piecesOf = (c) => (c.kind === "agent" ? plainPieces(c.text) : [c.text]);
const clock = (ts) => new Date(ts).toLocaleTimeString("tr", { hour: "2-digit", minute: "2-digit" });
const drop = (list, x) => { const i = list.indexOf(x); if (i >= 0) list.splice(i, 1); };
const shortId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

export function createChat(world) {
  const { bus, camera, core, hud, input, plan, sync } = world;
  const offs = [];
  const attention = createAttention();
  const lines = [];                 // {node, ts, until, chat}, oldest first
  const known = new Set();          // ids of messages in the log
  const waiting = [];               // my messages that the city has not confirmed yet
  const typists = new Map();        // actor -> time at which they began; the city tells when they stop
  let mode = "say";
  let to = null;                    // whisper partner
  let replyTo = null;
  let lastText = "";
  let lastSpoken = null;            // {actor, at}
  let joined = false;
  let place;                        // room of the newest line
  let folded = false;
  let unread = 0;
  let personal = false;             // one of the unread messages is meant for me
  let hover = false;
  let items = [];                   // completions on screen
  let chosen = 0;
  let nextCheck = 0;
  const touch = matchMedia("(pointer: coarse)").matches;
  try { folded = localStorage.getItem(STORE) === "folded"; } catch (_) { /* private mode */ }

  // --- elements ------------------------------------------------------------------------------------------------
  const button = (props, ...children) => el("button", { type: "button", "aria-label": props.title, ...props }, ...children);
  const hearing = el("span", { class: "w3-chat-hearing" });
  const log = el("div", { class: "w3-chat-log", role: "log", "aria-live": "polite", "aria-label": "Mesajlar", tabindex: 0 });
  const jump = button({ class: "w3-chat-jump", title: "Yeni mesajlara in", hidden: true, onclick: () => toEnd() });
  const typing = el("div", { class: "w3-chat-typing" });
  const list = el("div", { class: "w3-chat-list", id: "w3-chat-list", role: "listbox", "aria-label": "Öneriler", hidden: true });
  const chip = button({ class: "w3-chat-mode", title: "Nasıl konuşulsun?", onclick: () => {
    const shown = !list.hidden && items[0].mode;
    field.focus();
    offer(shown ? [] : Object.entries(MODES).map(([m, x]) => ({ ...x, mode: m })));
  } });
  const field = el("textarea", { class: "w3-chat-input", id: "twin3d-chat-input", rows: 1, maxlength: MAX_TEXT, autocomplete: "off", enterkeyhint: "send",
    "aria-autocomplete": "list", "aria-controls": "w3-chat-list" });
  const count = el("span", { class: "w3-chat-count", hidden: true });
  const send = button({ class: "w3-chat-send", title: "Gönder (Enter)", icon: "send", hidden: true });
  const badge = el("span", { class: "w3-chat-badge", hidden: true });
  const opener = button({ class: "w3-btn w3-chat-open", title: "Sohbeti aç (Enter)", icon: "chat", onclick: () => open() }, badge);
  const tools = el("div", { class: "w3-chat-tools" });   // microphone and gestures put their buttons here
  const card = el("div", { class: "w3-chat-card" },
    el("div", { class: "w3-chat-head" }, hearing, button({ class: "w3-x", title: "Sohbeti küçült", icon: "down", onclick: () => setFolded(true) })),
    log, jump, typing);
  const root = el("section", { class: "w3-chat", id: "twin3d-chat", "aria-label": "Sohbet" }, card,
    el("div", { class: "w3-chat-bar" }, list, opener, el("div", { class: "w3-chat-field" }, chip, field, count, send), tools));
  hud.slots["bottom-left"].append(root);

  // --- people --------------------------------------------------------------------------------------------------
  const entryOf = (actor) => (actor === world.me ? world.player.entry : world.people.find(actor));
  const placeName = (roomId) => (plan.rooms[roomId] ? pretty(plan.rooms[roomId].name) : "Açık hava");

  /** Everybody but me, each name once, the nearest first. Also who has no body yet: they hear what is said. */
  function everybody() {
    const here = world.player.roomId;
    const seen = new Set([world.me]);
    return [...world.people.list(), ...world.people.coming()]
      .sort((a, b) => (a.roomId !== here) - (b.roomId !== here) || (a.kind === "agent") - (b.kind === "agent") || a.distance - b.distance)
      .filter(p => !seen.has(p.actor) && seen.add(p.actor))
      .map(p => ({ actor: p.actor, kind: p.kind, roomId: p.roomId, x: p.x, z: p.z, place: placeName(p.roomId) }));
  }
  const me = () => ({ roomId: world.player.roomId, x: world.player.position.x, z: world.player.position.z });
  const agentHere = (text) => addressed(text, everybody().filter(p => p.kind === "agent" && p.roomId === world.player.roomId && p.roomId));

  const early = new Map();          // actor -> {chat, until}: words of people whose bodies are still on their way
  /** Lets a message happen in the world: bubble, moving lips, a gesture, heads that turn. Returns the bubble. */
  function perform(c) {
    const speaker = entryOf(c.actor);
    const now = performance.now();
    if (!speaker?.human) {
      early.set(c.actor, { chat: c, until: now + 8000 });
      return null;
    }
    const ms = talkTime(c.text);
    speaker.human.talk(ms);
    const partner = c.mode === "whisper" ? entryOf(c.to) : null;
    const audience = partner ? [partner] : around(speaker);
    audience.forEach(p => attention.look(p, speaker, now, 150 + Math.random() * 500, ms + 1200 + Math.random() * 1500));
    const before = lastSpoken && now - lastSpoken.at < 30000 && audience.find(p => p.actor === lastSpoken.actor);
    const called = takeName(c.text, audience);
    attention.look(speaker, partner || called?.person || before || audience[0], now, 100, ms + 700);
    const gesture = c.mode !== "whisper" && gestureOf(called?.rest || c.text);
    if (gesture) speaker.human.act(gesture);
    lastSpoken = { actor: c.actor, at: now };
    return speaker.label?.say(piecesOf(c).join(""), { mode: c.mode });
  }
  /** People who notice what somebody says, the nearest first. */
  function around(speaker) {
    const far = (p) => Math.hypot(p.x - speaker.x, p.z - speaker.z);
    return [world.player.entry, ...world.people.list()]
      .filter(p => p && p !== speaker && (p.roomId ?? null) === (speaker.roomId ?? null) && far(p) < 12).sort((a, b) => far(a) - far(b));
  }

  // --- log -----------------------------------------------------------------------------------------------------
  const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 28;
  let follow = true;                // stay at the newest line
  let over = "";                    // why there is no talk in this city any more
  /** Brings the newest line into view, from its beginning if it is longer than the log. */
  function showNewest() {
    const node = lines.at(-1)?.node;
    if (node?.offsetHeight > log.clientHeight) log.scrollTop += node.getBoundingClientRect().top - log.getBoundingClientRect().top;
    else log.scrollTop = log.scrollHeight;
  }
  function toEnd() {
    follow = true;
    showNewest();
    if (!folded) setUnread(0);
  }
  function setUnread(n, forMe = false) {
    unread = n;
    personal = n > 0 && (personal || forMe);
    jump.hidden = folded || !n;
    jump.textContent = `${n} yeni mesaj`;
    badge.hidden = !folded || !n;
    badge.textContent = n > 99 ? "99+" : n;
    badge.classList.toggle("w3-warm", personal);
    opener.setAttribute("aria-label", n ? `Sohbeti aç, ${n} yeni mesaj` : "Sohbeti aç");
  }

  /** live: happens now, so it stands last and stays on screen for a while; others are sorted in by time. */
  function insert(node, ts, { chat = null, live = true, linger = LINGER } = {}) {
    const entry = { node, ts: live ? Math.max(ts, lines.at(-1)?.ts || 0) : ts, chat, until: live ? performance.now() + linger : 0 };
    node.classList.toggle("w3-old", !live);
    let i = lines.length;
    while (i > 0 && lines[i - 1].ts > entry.ts) i -= 1;
    log.insertBefore(node, lines[i]?.node || null);
    lines.splice(i, 0, entry);
    while (lines.length > KEEP) lines.shift().node.remove();
    if (follow) showNewest();
    return entry;
  }
  function erase(entry) {
    entry.node.remove();
    drop(lines, entry);
  }
  const system = (text) => insert(el("div", { class: "w3-chat-system" }, text), sync.now(), { linger: 6000 });
  const rule = (text, ts) => insert(el("div", { class: "w3-chat-divider" }, el("span", {}, text)), ts, { live: false });

  /** Thin line with the name of the room in which the following lines were said. */
  function divide(roomId, ts) {
    if (lines.at(-1)?.divider) erase(lines.at(-1));
    const said = lines.findLast(l => l.chat);
    if (said && said.place !== roomId) rule(placeName(roomId), ts).divider = true;
    place = roomId;
  }

  function textOf(text) {
    return linkify(text).map(p => (p.href
      ? el("a", { href: p.href, target: "_blank", rel: "noopener noreferrer", title: p.href }, p.text.length > 46 ? `${p.text.slice(0, 45)}…` : p.text)
      : p.text));
  }

  function addChat(c, { live = true } = {}) {
    const own = c.actor === world.me;
    const ts = +new Date(c.ts) || Date.now();
    const room = live ? world.player.roomId ?? null : c.mode === "say" || place === undefined ? c.room_id ?? null : place;
    divide(room, ts);
    const elsewhere = c.mode === "shout" && live && (c.room_id ?? null) !== room ? ` · ${placeName(c.room_id)}` : "";
    const who = personName(c.actor);
    const tag = c.mode === "whisper" ? (own ? `→ ${personName(c.to)}` : "fısıldadı") : c.mode === "shout" ? `bağırdı${elsewhere}` : "";
    const name = own ? el("span", { class: "w3-chat-name" }, who) : button({
      class: "w3-chat-name", title: `${who}: seçenekler`, style: { color: ROLE_COLOR[c.kind] || ROLE_COLOR.human },
      onclick: (e) => world.social.menu(c.actor, e.currentTarget),
    }, who);
    const reply = c.mode === "whisper" && !own && button({ class: "w3-chat-reply", title: "Fısıltıya yanıt ver (Y)", onclick: () => whisper(c.actor) }, "Yanıtla");
    const node = el("div", { class: `w3-chat-line${own ? " w3-own" : calls(c.text, world.me) ? " w3-called" : ""}`, dataset: { mode: c.mode } },
      el("time", { title: new Date(ts).toLocaleString("tr") }, clock(ts)), reply,
      el("div", { class: "w3-chat-said" }, name, tag && el("span", { class: "w3-chat-tag" }, tag), " ",
        el("span", { class: "w3-chat-text" }, ...piecesOf(c).flatMap((text, i) => (i % 2 ? el("strong", {}, ...textOf(text)) : textOf(text))))));
    const entry = insert(node, ts, { chat: c, live });
    entry.place = room;
    return entry;
  }

  /** A message of the city, also my own ones when they come back. */
  function receive(c) {
    if (c.id && known.has(c.id)) return;
    const mine = c.actor === world.me && waiting.find(l => (c.client_id ? l.chat.client_id === c.client_id : l.chat.text === c.text));
    if (mine) { settle(mine, c); return; }
    if (c.id) known.add(c.id);
    if (joined) { watchCompany(performance.now()); announce(c.actor); }   // who has just come in is greeted before their first word
    setTyping(c.actor, false);
    const entry = addChat(c);
    perform(c);
    if (c.actor !== world.me && notice(entry)) {
      world.voice?.chime();
      if (folded) world.toast(`${personName(c.actor)} size ${toldMe(c)}.`);
    }
  }
  const toldMe = (c) => (c.mode === "whisper" ? "fısıldadı" : "seslendi");
  /** Notes that there is something new to read. Returns whether it is meant for me. */
  function notice(entry) {
    const c = entry.chat;
    if (document.hidden) {
      missed.push(entry);
      document.title = `(${missed.length}) ${title}`;
    }
    const forMe = c.mode === "whisper" || calls(c.text, world.me);
    if (c.mode === "whisper") replyTo = c.actor;
    if (folded || !follow) setUnread(unread + 1, forMe);
    return forMe;
  }

  /** Shows a line for as long as a new one. */
  function linger(entry) {
    entry.until = performance.now() + LINGER;
    entry.node.classList.remove("w3-old");
  }
  // Nobody sees a page in the background: its tab counts the messages, and they are shown afresh when one comes back.
  const title = document.title;
  const missed = [];
  const onReturn = () => {
    if (document.hidden) return;
    document.title = title;
    missed.splice(0).forEach(linger);
  };
  document.addEventListener("visibilitychange", onReturn);

  const waves = new Map();          // actor -> time of their last wave, mine included
  /** A wave wants an answer, and whoever looks elsewhere has not seen it. */
  function waved(actor) {
    const now = performance.now();
    const lately = (who, ms) => now - (waves.get(who) ?? -Infinity) < ms;
    const again = lately(actor, 15000);
    waves.set(actor, now);
    const e = actor !== world.me && world.people.find(actor);
    if (!e || again || !hearers({ mode: "say", me: me(), people: [e], plan }).length) return;
    const back = !lately(world.me, 20000) && button({ class: "w3-chat-reply", title: "Siz de el sallayın", onclick: () => { back.remove(); world.social.greet(e); } }, "El salla");
    insert(el("div", { class: "w3-chat-system" }, back, `${personName(actor)} el sallıyor`), sync.now());
  }

  // --- sending -------------------------------------------------------------------------------------------------
  function settle(entry, c) {
    drop(waiting, entry);
    if (c?.id) known.add(c.id);
    entry.node.classList.remove("w3-sending", "w3-failed");
    entry.node.querySelector(".w3-chat-error")?.remove();
    entry.until = performance.now() + LINGER;
  }
  function fail(entry, why) {
    entry.bubble?.drop();
    entry.node.classList.replace("w3-sending", "w3-failed");
    entry.node.classList.remove("w3-old");
    entry.until = Infinity;                       // stays on screen until something is done about it
    const undo = (next) => () => { drop(waiting, entry); erase(entry); field.focus(); next?.(); };
    entry.node.append(el("span", { class: "w3-chat-error" }, `Gönderilemedi: ${why}`,
      button({ title: "Yeniden dene", onclick: undo(() => say(entry.chat)) }, "Yeniden dene"),
      button({ title: "Bu mesajı sil", onclick: undo() }, "Sil")));
    toEnd();
  }

  async function say({ text, mode: how, to: partner }) {
    const c = { id: null, client_id: shortId(), actor: world.me, kind: world.remote ? "visitor" : "human", text, mode: how, to: partner, ts: sync.now(), room_id: world.player.roomId ?? null };
    const entry = addChat(c);
    entry.node.classList.add("w3-sending");
    waiting.push(entry);
    toEnd();
    entry.bubble = perform(c);
    const people = everybody();
    const agent = how === "whisper" ? people.find(p => p.actor === partner && p.kind === "agent") : how === "say" && agentHere(text);
    try {
      if (how === "whisper" && !people.some(p => p.actor === partner)) throw Object.assign(new Error(`${personName(partner)} şu anda bu şehirde değil.`), { status: 404 });
      if (agent) await ask(agent, c, entry);
      else {
        const message = await sync.say(text, { mode: how, to: partner, clientId: c.client_id });
        if (waiting.includes(entry)) settle(entry, message);
      }
      if (waiting.includes(entry)) settle(entry);
    } catch (error) {
      const why = !error.status ? "sunucuya ulaşılamadı." : world.social.isSilenced() ? "bu mekânda susturuldunuz." : agent ? whyNoAnswer(error.message) : error.message;
      if (waiting.includes(entry)) fail(entry, why);
      else if (agent) remark(`${personName(agent.actor)} yanıt veremedi: ${why}`);     // the room has heard the question
    }
  }
  /** AI staff answer when they are called by name or whispered to. In public the city sends both texts to the room. */
  async function ask(agent, c, entry) {
    const secret = c.mode === "whisper";
    setTyping(agent.actor, true);
    const heard = secret && setTimeout(() => settle(entry), 1500);       // a refusal comes at once, the answer may take two minutes
    try {
      const { reply } = await world.api("/api/gui/agent-chat", { agent: agent.actor, question: c.text, ...(secret ? {} : { room_id: c.room_id, client_id: c.client_id }) });
      if (secret && reply) receive({ id: null, actor: agent.actor, kind: "agent", text: reply, mode: "whisper", to: world.me, ts: sync.now(), room_id: c.room_id });
    } finally {
      clearTimeout(heard);
      setTyping(agent.actor, false);
    }
  }

  // --- who is typing -------------------------------------------------------------------------------------------
  function markTyping(actor, on) {
    const entry = entryOf(actor);
    entry?.label?.setState({ typing: on });
    // Whoever stands and types holds a phone.
    if (entry?.human && !entry.seat && entry.kind !== "agent") entry.human.work(on ? "phone" : null);
  }
  function setTyping(actor, on) {
    if (on) typists.set(actor, performance.now());
    else if (!typists.delete(actor)) return;
    markTyping(actor, on);
    showTyping();
  }
  function showTyping() {
    const here = [...typists.keys()].filter(a => a !== world.me && (entryOf(a)?.roomId ?? null) === (world.player.roomId ?? null)).map(personName);
    typing.textContent = !here.length ? "" : here.length > 2 ? `${here.length} kişi yazıyor…` : `${here.join(" ve ")} yazıyor…`;
  }
  const signal = createTypingSignal(on => sync.typing(on));

  // --- writing -------------------------------------------------------------------------------------------------
  function setMode(next, partner = null) {
    mode = next;
    to = next === "whisper" ? partner : null;
    chip.replaceChildren(...(next === "say" ? [] : [drawing(next === "shout" ? SIGNS.shout : SIGNS.lock)]), el("span", {}, next === "whisper" ? personName(to) : MODES[next].label));
    root.dataset.mode = next;
    showHearing();
  }
  function showHearing() {
    const writing = document.activeElement === field;
    const silenced = !!world.social?.isSilenced();
    const them = silenced || !sync.connected ? [] : hearers({ mode, to, me: me(), people: everybody(), plan }).map(p => p.actor);
    for (const e of world.people.list()) e.label?.setState({ hears: writing && them.includes(e.actor) });
    const names = them.map(personName);
    const text = over === "host_too_old" ? "Bu şehirde canlı sohbet yok" : over ? "Ziyaret sona erdi" : !sync.connected ? "Bağlantı yok, yeniden deneniyor…" : silenced ? "Bu mekânda susturuldunuz" : hearingText(mode, names, !world.player.roomId);
    if (hearing.textContent !== text) {
      hearing.textContent = text;
      hearing.title = names.join(", ");
      field.setAttribute("aria-label", `Mesaj. ${text}`);
    }
    field.placeholder = writing ? "Mesaj ya da / ile komut" : touch ? "Mesaj yazın" : "Enter ile yazın";
  }

  function offer(next) {
    items = next;
    chosen = 0;
    list.hidden = !items.length;
    list.replaceChildren(...items.map((item, i) => {
      const act = ACTS.find(a => a.act === item.act);
      return el("div", {
        class: "w3-chat-option", role: "option", id: `w3-chat-option-${i}`,
        onpointerdown: (e) => { e.preventDefault(); pick(item); },   // the field keeps the focus
        onpointermove: () => choose(i),
      }, act ? drawing(act.d) : item.kind ? el("i", { style: { background: ROLE_COLOR[item.kind] } }) : null, el("b", {}, item.label), el("span", {}, item.hint));
    }));
    if (items.length) choose(0);
    else field.removeAttribute("aria-activedescendant");
    root.classList.toggle("w3-covered", items.length > 0 && list.offsetHeight > card.offsetHeight - card.firstChild.offsetHeight);
  }
  function choose(i) {
    chosen = (i + items.length) % items.length;
    [...list.children].forEach((node, n) => node.setAttribute("aria-selected", String(n === chosen)));
    list.children[chosen].scrollIntoView({ block: "nearest" });
    field.setAttribute("aria-activedescendant", list.children[chosen].id);
  }
  function pick(item) {
    offer([]);
    field.focus();
    if (item.mode === "whisper") field.value = "/f ";
    else if (item.mode) setMode(item.mode);
    else if (item.to) { setMode("whisper", item.to); field.value = ""; }       // this person, whoever else has a name like that
    else field.value = item.text;
    if (item.now) submit();
    else changed();
  }

  /** The text in the field has changed. */
  function changed() {
    const { value } = field;
    field.style.height = "";
    if (value) field.style.height = `${field.scrollHeight}px`;
    count.hidden = value.length < MAX_TEXT * 0.8;
    count.textContent = `${value.length}/${MAX_TEXT}`;
    send.hidden = !value.trim();
    offer(field.selectionEnd === value.length ? suggest(value, everybody()) : []);
    // Whispers and commands are nobody else's business, and the words of a silenced person reach nobody.
    const open_ = value.trim() && value[0] !== "/" && mode !== "whisper" && !world.social?.isSilenced();
    if (open_) signal.touch(); else signal.stop();
    markTyping(world.me, !!value.trim() && value[0] !== "/");
  }
  function clear() {
    field.value = "";
    changed();
  }

  let note = null;
  /** A remark only I see, e.g. about a command that does not exist. The next one takes its place. */
  function remark(...content) {
    if (note) erase(note);
    note = insert(el("div", { class: "w3-chat-system w3-chat-note" }, ...content), sync.now());
    toEnd();
  }
  function help() {
    remark(el("div", { class: "w3-chat-help" }, ...[
      ["/f isim mesaj", "Yalnızca bir kişiye fısılda"], ["/b mesaj", "Bütün binaya bağır"], ["/y mesaj", "Son fısıltıya yanıt ver"],
      ["@isim", "Birine adıyla seslen; YZ ekip böyle yanıtlar"], [ACTS.slice(0, 3).map(a => `/${a.command}`).join(" "), "Hareketler; / yazınca hepsi görünür"],
      ["Yukarı ok", "Son yazdığınızı geri getir"], ["Shift+Enter", "Yeni satır"],
    ].flatMap(([keys, text]) => [el("b", {}, keys), el("span", {}, text)])));
  }

  function submit() {
    const got = parseInput(field.value, { people: everybody(), mode, to, replyTo });
    if (got.type === "empty") { leave(); return; }
    if (got.type === "error") { remark(got.text); return; }
    lastText = field.value;
    clear();
    if (got.type === "act") world.player.act(got.act);
    else if (got.type === "help") help();
    else {
      // Whispering goes on until it is ended, so that nothing private slips into the room; one shouts once.
      setMode(got.type === "chat" && got.mode === "shout" ? "say" : got.mode, got.to);
      if (got.type === "chat") say(got);
    }
  }

  function setFolded(on) {
    folded = on;
    root.classList.toggle("w3-folded", on);
    try { localStorage.setItem(STORE, on ? "folded" : ""); } catch (_) { /* private mode */ }
    setUnread(on ? unread : 0);
    if (on && root.contains(document.activeElement)) leave();
    if (!on) toEnd();
    show();
  }
  /** Shows the whole log while the mouse is on it or something in it has the focus. */
  function show() {
    const on = !folded && (hover || root.contains(document.activeElement));
    if (root.classList.contains("w3-on") === on) return;
    root.classList.toggle("w3-on", on);
    if (on) return;
    root.classList.remove("w3-wide");
    toEnd();
  }

  function open(text) {
    freeMouse(world.dom);
    if (folded) setFolded(false);
    field.focus({ preventScroll: true });
    if (text !== undefined) { field.value = text; changed(); }
  }
  /** Back to walking. */
  function leave() {
    if (field.value === "/") clear();
    offer([]);
    field.blur();
    backToScene(world.dom);
  }
  function whisper(actor) {
    setMode("whisper", actor);
    open();
  }
  function speak(text) {
    setMode("say");
    open(text);
  }

  field.oninput = changed;
  field.onkeydown = (e) => {
    e.stopPropagation();                          // letters are text here, not steps
    if (e.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (items.length && step) choose(chosen + step);
    else if (items.length && e.key === "Escape") offer([]);
    else if (items.length && (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey))) {
      const item = items[chosen];
      if (e.key === "Tab" && item.now) { field.value = item.text; offer([]); } else pick(item);
    } else if (e.key === "Enter" && !e.shiftKey) submit();
    else if (e.key === "Escape") leave();
    else if (e.key === "ArrowUp" && !field.value && lastText) { field.value = lastText; changed(); }
    else if (e.key === "Backspace" && !field.value && mode !== "say") setMode("say");
    else return;
    e.preventDefault();
  };
  send.onclick = () => { submit(); field.focus(); };
  // On a phone a tap beside the line puts the keyboard away; nobody walks there because of it.
  const onTap = (e) => {
    if (e.pointerType !== "touch" || e.target !== world.dom || document.activeElement !== field) return;
    e.preventDefault();
    leave();
  };
  window.addEventListener("pointerdown", onTap, true);
  root.addEventListener("focusin", (e) => {
    show();
    if (e.target === field) root.classList.add("w3-wide");
    showHearing();
  });
  root.addEventListener("focusout", (e) => {
    if (root.contains(e.relatedTarget)) return;
    offer([]);
    signal.stop();
    markTyping(world.me, false);
    setTimeout(() => { show(); showHearing(); });
  });
  // What takes the focus opens the whole log, and before the tap has ended it is no longer under the finger.
  log.addEventListener("pointerdown", (e) => { if (e.target.closest("button, a")) e.preventDefault(); });
  let hoverTimer = null;
  const onHover = (on, wait) => (e) => {
    if (e.pointerType !== "mouse") return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      if (on && log.querySelector("button:hover")) onHover(on, wait)(e);       // the opening log would take it away from the mouse, too
      else { hover = on; show(); }
    }, wait);
  };
  root.addEventListener("pointerenter", onHover(true, 120));
  root.addEventListener("pointerleave", onHover(false, 500));
  log.onkeydown = (e) => { if (/^(Arrow(Up|Down)|Page|Home|End)/.test(e.key)) e.stopPropagation(); };   // scrolls, does not walk
  log.addEventListener("scroll", () => {
    if (!root.classList.contains("w3-on")) return;
    follow = atEnd();
    if (follow && unread) setUnread(0);
  });
  // The log grows and shrinks with its surroundings; the newest line stays in view.
  const resize = new ResizeObserver(() => { if (follow) showNewest(); });
  resize.observe(log);

  // The keyboard of a phone covers the lower part of the page: the line stands above it, and the scene moves up as
  // well, so that the people one writes to stay in sight.
  const screenView = window.visualViewport;
  const onKeyboard = () => {
    const hidden = document.activeElement === field ? window.innerHeight - screenView.height - screenView.offsetTop : 0;
    const up = hidden > 40;
    if (up && core.size.x < 760 && !root.classList.contains("w3-tight")) hud.closeTop();      // a panel would lie over the line
    root.style.transform = up ? `translateY(${-Math.round(hidden)}px)` : "";
    root.style.setProperty("--room", `${Math.round(screenView.height)}px`);
    root.classList.toggle("w3-tight", up);
    const { x: w, y: h } = core.size;
    if (up) camera.setViewOffset(w, h, 0, hidden * 0.42, w, h);
    else if (camera.view?.enabled) camera.clearViewOffset();
  };
  screenView?.addEventListener("resize", onKeyboard);
  screenView?.addEventListener("scroll", onKeyboard);

  // --- keys of the 3D view -------------------------------------------------------------------------------------
  /** Enter belongs to a button that has the focus and to open dialogs. */
  const free = () => {
    const a = document.activeElement;
    return (!a || a === document.body || a === world.dom || a === log) && !hud.root.querySelector(".w3-panel-center:not([hidden])");
  };
  offs.push(input.bind("Enter", () => open(), { label: "Yaz, gönder; boş satırda yürüyüşe dön", keys: "Enter", when: free }));
  offs.push(input.bind("NumpadEnter", () => open(), { when: free }));
  offs.push(input.bind("KeyY", () => whisper(replyTo), { label: "Son fısıltıya yanıt ver", when: () => !!replyTo && free() }));
  const onSlash = (e) => {                        // "/" is another key on every keyboard, so the letter decides
    if (world.arriving || e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target) || !free()) return;
    e.preventDefault();
    open("/");
  };
  window.addEventListener("keydown", onSlash);

  // --- what happens in the city --------------------------------------------------------------------------------
  /** Messages from before I came, and those I missed while the connection was down: only these are new to me. */
  function catchUp({ since = 0 } = {}) {
    const mail = [];
    if (!joined) log.setAttribute("aria-live", "off");       // nobody wants to hear all of it on arrival
    for (const c of sync.history) {
      if (known.has(c.id)) continue;
      const mine = c.actor === world.me && c.client_id && waiting.find(l => l.chat.client_id === c.client_id);
      if (mine) { settle(mine, c); continue; }
      known.add(c.id);
      const entry = addChat(c, { live: false });
      if (c.actor === world.me) continue;
      if (c.mode === "whisper") replyTo = c.actor;
      if (!joined || c.ts < since) continue;                 // said in this room before I came in
      linger(entry);
      if (notice(entry)) mail.push(c);
    }
    if (mail.length) {
      world.voice?.chime();
      const last = mail.at(-1);
      world.toast(`Bağlantı yokken ${personName(last.actor)} size ${toldMe(last)}${mail.length > 1 ? `, ${mail.length - 1} mesaj daha var` : ""}.`);
    }
    if (!joined && lines.length) rule("Buradan katıldınız", sync.now());
    if (!joined) setTimeout(() => log.setAttribute("aria-live", "polite"), 500);
    joined = true;
    for (const actor of [...typists.keys()]) if (!sync.typists.has(actor)) setTyping(actor, false);
    for (const actor of sync.typists) setTyping(actor, true);
    divide(world.player.roomId ?? null, sync.now());
    showHearing();
  }

  let company = null;               // people in my room: null means count anew
  const news = new Map();           // actor -> {came, at}: told a little later, so that a step out and in is not reported
  const inRoom = () => new Set(world.people.list().filter(p => p.kind !== "agent" && p.roomId && p.roomId === world.player.roomId).map(p => p.actor));
  function watchCompany(now) {
    const present = inRoom();
    if (!company) { company = present; news.clear(); return; }
    for (const [set, other, came] of [[present, company, true], [company, present, false]]) {
      for (const actor of set) {
        if (other.has(actor)) continue;
        if (news.has(actor) && news.get(actor).came !== came) news.delete(actor);
        else news.set(actor, { came, at: now + 1800 });
      }
    }
    company = present;
    for (const [actor, n] of news) if (now >= n.at) announce(actor);
  }
  function announce(actor) {
    const n = news.get(actor);
    if (!n) return;
    news.delete(actor);
    const gone = entryOf(actor) ? "odadan çıktı" : "ayrıldı";     // still in the city, or not
    system(`${personName(actor)} ${n.came ? "geldi" : gone}`);
  }

  offs.push(
    bus.on("chat", receive),
    bus.on("hello", catchUp),
    bus.on("act", ({ actor, act }) => { if (act === "wave") waved(actor); }),
    bus.on("typing", ({ actor, on }) => { if (actor !== world.me) setTyping(actor, on); }),
    bus.on("speaking", ({ actor }) => {
      const speaker = entryOf(actor);
      if (speaker) around(speaker).forEach(p => attention.look(p, speaker, performance.now(), Math.random() * 400, 3200));
    }),
    bus.on("room", ({ roomId }) => {
      company = null;
      if (joined) divide(roomId ?? null, sync.now());
      showTyping();
      showHearing();
    }),
    bus.on("sync", ({ connected, reason }) => {
      over = connected || reason === "lost" || reason === "silent" ? "" : reason || "closed";
      if (!connected) for (const actor of [...typists.keys()]) setTyping(actor, false);        // nobody will tell when they stop
      showHearing();
    }),
    bus.on("moderation", ({ action, target_actor: who, room_id: id }) => {
      if (id !== world.player.roomId) return;     // every room of the house is told
      const text = { mute: "susturuldu", unmute: "yeniden konuşabilir", kick: "mekândan çıkarıldı" }[action];
      if (text) system(who === world.me ? { mute: "Susturuldunuz.", unmute: "Yeniden konuşabilirsiniz.", kick: "Mekândan çıkarıldınız." }[action] : `${personName(who)} ${text}`);
    }),
  );

  setMode("say");
  setFolded(folded);
  setUnread(0);
  if (sync.connected) catchUp();

  return {
    tools,
    /** Starts writing, with `text` in the line if given. */
    open,
    /** Starts writing to one person. */
    whisper,
    /** Starts writing to everybody here. */
    speak,
    get unread() { return unread; },
    get typists() { return [...typists.keys()]; },
    update(dt, now = performance.now()) {
      attention.update(now);
      if (now < nextCheck) return;
      nextCheck = now + 400;
      for (const l of lines) if (now > l.until) l.node.classList.add("w3-old");
      for (const [actor, since] of typists) {
        const e = entryOf(actor);
        if (e) e.label?.setState({ typing: true });
        else if (now - since > 5000) setTyping(actor, false);          // has gone
      }
      for (const [actor, { chat, until }] of early) {
        if (now < until && !entryOf(actor)?.human) continue;
        early.delete(actor);
        if (now < until) perform(chat);
      }
      if (joined) watchCompany(now);
      showHearing();
    },
    dispose() {
      offs.forEach(off => off());
      signal.stop();
      clearTimeout(hoverTimer);
      resize.disconnect();
      document.title = title;
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("keydown", onSlash);
      window.removeEventListener("pointerdown", onTap, true);
      camera.clearViewOffset();
      screenView?.removeEventListener("resize", onKeyboard);
      screenView?.removeEventListener("scroll", onKeyboard);
      root.remove();
    },
  };
}
