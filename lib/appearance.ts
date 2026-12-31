// The same script handles first paint and changes while the app is open.
// All inputs to the inline script are build-time constants.
export const THEME_KEY = "eventzeka.appearance.v1";
export const THEME_CHANGED = "eventzeka:appearance";
export const THEME_MODES = ["system", "light", "dark", "schedule"] as const;
export type ThemeMode = typeof THEME_MODES[number];

export const appearanceScript = `(() => {
  const root = document.documentElement;
  const key = ${JSON.stringify(THEME_KEY)};
  const modes = ${JSON.stringify(THEME_MODES)};
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  const light = window.matchMedia("(prefers-color-scheme: light)");
  let timer;
  let mode = "system";
  function read() {
    try {
      const saved = localStorage.getItem(key);
      mode = modes.includes(saved) ? saved : "system";
    } catch {}
  }
  function apply() {
    clearTimeout(timer);
    const now = new Date();
    const hour = now.getHours();
    const scheduled = mode === "schedule" || (mode === "system" && !light.matches && !dark.matches);
    const day = scheduled ? hour >= 7 && hour < 19 : mode === "light" || (mode === "system" && !dark.matches);
    root.classList.toggle("light", day);
    root.classList.toggle("dark", !day);
    root.dataset.appearance = mode;
    const chrome = document.querySelector('meta[name="theme-color"]');
    if (chrome) chrome.content = day ? "#F5F5EF" : "#10141F";
    if (scheduled) {
      const boundary = new Date(now);
      boundary.setHours(hour < 7 ? 7 : hour < 19 ? 19 : 31, 0, 0, 0);
      timer = setTimeout(apply, Math.min(boundary.getTime() - now.getTime() + 30, 900000));
    }
    window.dispatchEvent(new Event(${JSON.stringify(THEME_CHANGED)}));
  }
  read();
  apply();
  window.addEventListener("eventzeka:set-appearance", event => {
    if (!modes.includes(event.detail)) return;
    mode = event.detail;
    try { localStorage.setItem(key, mode); } catch {}
    apply();
  });
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) { read(); apply(); }
  });
  if (dark.addEventListener) dark.addEventListener("change", apply);
  else dark.addListener(apply);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) apply(); });
  window.addEventListener("pageshow", apply);
})();`;
