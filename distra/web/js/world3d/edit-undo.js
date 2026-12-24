// The changes of edit mode that can be taken back: a list of entries {text, steps}, newest last. A step is a request
// {url, body}; a text can be made of the answer. Without a text the city tells what has happened. What others have put
// in or on a thing in the meantime stays: the city refuses to take that away.
import { nameOf } from "./placement.js";
import { shortId } from "./worldsync.js";

export const API = "/api/gui/layout/";

/** Request that brings a thing somewhere. What stands on a table goes with it. */
export const moveTo = (it, roomId, more) => ({
  url: `${API}item/move`,
  body: { item_kind: it.kind, item_id: it.id, target_room_id: roomId, x: it.x, y: it.y, z: it.z, rot_y: it.rot_y, support_id: it.support_id || null, ...more },
});
/** Request that takes a thing away. Desks, cabinets and documents are part of the archive, the rest is decoration. */
export const takeAway = (it, more) => (it.kind === "decor"
  ? { url: `${API}item/remove`, body: { item_id: it.id, ...more } } : { url: "/api/gui/delete", body: { node_id: it.id, ...more } });

/** Brings a thing back to where it was. If nobody had put it there, the city finds the place by itself again. */
export const moveBack = (it, roomId) => ({
  text: "Taşıma geri alındı.",
  steps: [moveTo(it, roomId, it.kind === "decor" ? {} : { name: it.name, laid_out: !it.explicit_placement })],
});
/** Takes a new thing away again, as long as nobody has put anything in it or on it. */
export const unplace = (it) => ({ text: `${nameOf(it)} kaldırıldı.`, steps: [takeAway(it, { only_empty: true })] });
/** Places removed things again: a table first, then what stood on it. `was` is the id that a thing had before. */
export const placeBack = (things, roomId) => ({
  text: `${nameOf(things[0])} geri geldi.`,
  steps: things.map(it => ({
    url: `${API}item/place`, was: it.id,
    body: { room_id: roomId, model_id: it.model_id, material: it.material, x: it.x, y: it.y, z: it.z, rot_y: it.rot_y, support_id: it.support_id || null, create_node: false },
  })),
});
/**
 * Pulls the walls of a building as from one floor plan to the other, from where they stand by then: what others have pulled stays.
 * By its id the city knows a request that is sent again because the answer got lost: the walls do not move twice.
 */
export const pullWalls = (buildingId, from, to) => ({
  url: `${API}building/resize`,
  body: { building_id: buildingId, by: Object.fromEntries(Object.keys(from).map(wall => [wall, to[wall] - from[wall]])), request_id: shortId() },
});
/** Takes the furniture away again that a room or building got at once, and brings the desks back that made room for it. */
export const unfurnish = ({ items, moved }, where) => ({
  text: ({ left }) => (left ? `Döşeme geri alındı. Kullanılmaya başlanan ${left} eşya yerinde kaldı.` : "Döşeme geri alındı."),
  steps: [{ url: `${API}unfurnish`, body: { ...where, items: items.map(({ id, room_id, x, z, rot_y }) => ({ id, room_id, x, z, rot_y })), moved } }],
});

/** A thing that was taken away and came back has a new id; other entries mean the new one from now on. */
export function renamed(entries, was, id) {
  entries.flatMap(e => e.steps).forEach(({ body }) => {
    ["item_id", "support_id"].forEach((k) => { if (body[k] === was) body[k] = id; });
    ["items", "aside"].forEach(k => (body[k] || []).forEach((it) => { if (it.id === was) it.id = id; }));
    if (body.along) body.along = body.along.map(i => (i === was ? id : i));
  });
}
/** Things and places that are gone for good: nothing with them can be taken back any more. */
export function forget(entries, gone) {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    entries[i].steps = entries[i].steps.filter(({ body }) => !["item_id", "node_id", "support_id", "room_id", "target_room_id", "building_id"].some(k => gone.includes(body[k])));
    if (!entries[i].steps.length) entries.splice(i, 1);
  }
}
/** Takes one entry off the list. */
export function strike(entries, entry) {
  const i = entries.indexOf(entry);
  if (i >= 0) entries.splice(i, 1);
}

/**
 * Takes a change back: sends the steps of its entry one after another. If the city refuses the first, nothing has changed
 * and the error tells why; the others are each worth having for themselves. What is done leaves the entry, so that after a
 * break of the line the next try goes on with the rest. ask(step) -> Promise; entries: the list, for things that get new ids.
 */
export async function takeBack(entry, ask, entries) {
  while (entry.steps.length) {
    const step = entry.steps[0];
    try {
      const answer = await ask(step);
      entry.answer = entry.answer || answer;
      if (step.was) renamed([entry, ...entries], step.was, answer.item.id);
    } catch (error) {
      if (!entry.answer || !error.status) throw error;
      entry.stuck = (entry.stuck || 0) + 1;
    }
    entry.steps.shift();
  }
}
/** What people read when a change was taken back; empty if the city tells it. */
export const told = ({ text, answer, stuck }) => [typeof text === "function" ? text(answer) : text, stuck && `${stuck} eşya eski yerine dönemedi.`].filter(Boolean).join(" ");
