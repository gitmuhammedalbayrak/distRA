// DISTRA_GUI_TOKEN: open the page once as /?token=... ; the token is kept in sessionStorage, removed from the address bar and
// sent with every /api/gui call. Must be the first script of the page.
(() => {
  const url = new URL(window.location.href);
  const fromUrl = url.searchParams.get("token");
  if (fromUrl) {
    sessionStorage.setItem("distra_gui_token", fromUrl);
    url.searchParams.delete("token");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }
  const token = sessionStorage.getItem("distra_gui_token");
  if (!token) return;
  const isGuiApi = (u) => {
    try { const p = new URL(u, window.location.origin); return p.origin === window.location.origin && p.pathname.startsWith("/api/gui/"); }
    catch (_e) { return false; }
  };
  const origFetch = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const u = typeof input === "string" ? input : input.url;
    if (!isGuiApi(u)) return origFetch(input, init);
    const headers = new Headers(init.headers || (typeof input === "string" ? undefined : input.headers));
    headers.set("X-Distra-Token", token);
    return origFetch(input, { ...init, headers });
  };
  const OrigES = window.EventSource;
  if (OrigES) {
    window.EventSource = function (u, cfg) {
      if (isGuiApi(u)) { const p = new URL(u, window.location.origin); p.searchParams.set("token", token); u = p.pathname + p.search; }
      return new OrigES(u, cfg);
    };
    window.EventSource.prototype = OrigES.prototype;
  }
})();
