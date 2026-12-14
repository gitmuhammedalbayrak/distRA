// Split out of world3d.js (#44). Native ES module: no build step.

/** Who is in which room: avatars for other people, and our own presence heartbeat. */
export function createPresence({
  scene, agentAvatars, archLayers, clickTargets, presenceAvatars, roomLayoutMeta,
  viewerActor, playerRig, remoteVisit, addAgentPerson,
}) {
  function despawnPresenceAvatar(key) {
    const entry = presenceAvatars.get(key);
    if (!entry) return;
    scene.remove(entry.group);
    const ai = agentAvatars.indexOf(entry.group);
    if (ai >= 0) agentAvatars.splice(ai, 1);
    const ci = clickTargets.indexOf(entry.torso);
    if (ci >= 0) clickTargets.splice(ci, 1);
    const li = archLayers.floorItems.findIndex(it => it.obj === entry.group);
    if (li >= 0) archLayers.floorItems.splice(li, 1);
    presenceAvatars.delete(key);
  }

  function syncRoomPresence(roomId, people) {
    const meta = roomLayoutMeta[roomId];
    if (!meta || !meta.bounds) return;
    const wanted = new Map();
    people.forEach(p => {
      if (!p || !p.actor || p.actor === viewerActor) return;
      wanted.set(`${roomId}|${p.actor}`, p);
    });
    [...presenceAvatars.keys()].forEach(key => {
      if (key.startsWith(`${roomId}|`) && !wanted.has(key)) despawnPresenceAvatar(key);
    });
    let slot = 0;
    wanted.forEach((p, key) => {
      slot += 1;
      if (presenceAvatars.has(key)) return;
      const agX = meta.rx + (slot % 2 === 0 ? 0.65 : -0.65);
      const torso = addAgentPerson(
        agX, meta.ry, meta.rz + 0.4, p.actor, p.masa_id || meta.mainMasaId || roomId, meta.bounds, p.actor_kind || "agent"
      );
      const group = agentAvatars[agentAvatars.length - 1];
      clickTargets.push(torso);
      archLayers.floorItems.push({ obj: group, floorIndex: meta.floorIndex });
      presenceAvatars.set(key, { group, torso, floorIndex: meta.floorIndex });
    });
  }

  function applyPresenceSnapshot(rooms) {
    Object.keys(roomLayoutMeta).forEach(roomId => syncRoomPresence(roomId, (rooms || {})[roomId] || []));
  }

  function roomAtPlayer() {
    const p = playerRig.position;
    for (const meta of Object.values(roomLayoutMeta)) {
      if (Math.abs(p.y - meta.ry) > 1.9) continue;
      if (Math.abs(p.x - meta.rx) <= meta.width / 2 && Math.abs(p.z - meta.rz) <= meta.depth / 2) return meta.id;
    }
    return null;
  }

  // Remote visitors are already seated in their arrival room by the host; start there.
  let presenceRoomId = (remoteVisit && remoteVisit.active && remoteVisit.remote_oda) ? remoteVisit.remote_oda.id : null;
  let presenceSentAt = 0;
  let presenceBusy = false;
  async function presenceTick() {
    if (presenceBusy || document.hidden) return;
    presenceBusy = true;
    try {
      const here = roomAtPlayer();
      const now = Date.now();
      // Outdoors keeps the last room so a visitor stays visible at the venue they reached.
      if ((here && here !== presenceRoomId) || (presenceRoomId && now - presenceSentAt > 15000)) {
        if (here) presenceRoomId = here;
        await api("/api/gui/presence", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ room_id: presenceRoomId })
        });
        presenceSentAt = now;
      }
      const snap = await api("/api/gui/presence");
      applyPresenceSnapshot(snap.rooms);
    } catch (err) {
      // Network blips are expected while traveling; keep the last known avatars.
    } finally {
      presenceBusy = false;
    }
  }
  return { despawnPresenceAvatar, syncRoomPresence, applyPresenceSnapshot, roomAtPlayer, presenceTick };
}
