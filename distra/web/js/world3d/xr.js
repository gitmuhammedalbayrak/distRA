// VR headset (WebXR): the headset moves the camera inside a rig that stands where the player stands; the thumb
// sticks walk and turn. The button only appears if this browser has a headset.

export function createXR(world) {
  const { core, scene, camera, player, hud } = world;
  const { renderer } = core;
  const rig = new THREE.Group();
  let session = null;
  let button = null;
  let turned = false;
  let closed = false;

  async function toggle() {
    if (session) { session.end(); return; }
    try {
      renderer.xr.enabled = true;
      renderer.xr.setReferenceSpaceType("local-floor");
      session = await navigator.xr.requestSession("immersive-vr", { optionalFeatures: ["local-floor"] });
      session.addEventListener("end", () => {
        session = null;
        renderer.xr.enabled = false;
        scene.remove(rig);
        rig.remove(camera);
        player.stick = null;
        button.setPressed(false);
      });
      rig.add(camera);
      rig.rotation.y = player.yaw;
      scene.add(rig);
      await renderer.xr.setSession(session);
      button.setPressed(true);
    } catch (error) {
      world.toast(`VR başlatılamadı: ${error.message}`, "error");
    }
  }
  navigator.xr?.isSessionSupported("immersive-vr").then((ok) => {
    if (ok && !closed) button = hud.button({ id: "btn-vr-mode", icon: "vr", minor: true, title: "VR başlığı", onClick: toggle });
  }).catch(() => {});

  return {
    get active() { return session !== null; },
    update() {
      if (!session) return;
      const stick = { x: 0, y: 0 };
      for (const source of session.inputSources) {
        const axes = source.gamepad?.axes || [];
        const x = axes[2] || 0;
        const y = axes[3] || 0;
        if (source.handedness === "right") {
          if (Math.abs(x) > 0.6 && !turned) { rig.rotation.y -= Math.sign(x) * (Math.PI / 6); turned = true; }
          if (Math.abs(x) < 0.3) turned = false;
        } else if (Math.hypot(x, y) > 0.15) Object.assign(stick, { x, y: -y });
      }
      player.stick = stick;
      player.yaw = rig.rotation.y + camera.rotation.y;
      rig.position.copy(player.position);
    },
    dispose() {
      closed = true;
      session?.end();
    },
  };
}
