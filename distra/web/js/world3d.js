// Door to the 3D view. three.js and the modules of ./world3d/ are loaded when the view is opened for the first time,
// so that the 2D pages stay light. render3DTwin and __distraStop3D are used by desktop.js.
let main = null;
let wanted = false;

function loadThree() {
  if (window.THREE) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/three.min.js";
    s.onload = resolve;
    s.onerror = () => reject(new Error("three.js yüklenemedi"));
    document.head.append(s);
  });
}

window.render3DTwin = async () => {
  wanted = true;
  try {
    if (!main) {
      await loadThree();
      main = await import("./world3d/main.js");
    }
    if (wanted) await main.start();
  } catch (error) {
    console.error(error);
    const text = Object.assign(document.createElement("span"), { textContent: `3B dünya açılamadı: ${error.message}` });
    const again = Object.assign(document.createElement("button"), { className: "w3-btn w3-primary", type: "button", textContent: "Yeniden dene" });
    again.onclick = () => location.reload();
    const box = Object.assign(document.createElement("div"), { className: "w3-loading w3-failed" });
    box.append(document.createElement("div"));
    box.firstChild.append(text, again);
    document.getElementById("twin3d-canvas").replaceChildren(box);
  }
};
window.__distraStop3D = () => {
  wanted = false;
  main?.stop();
};
