// Both public clicks and mobile route timings use this device preference.
// Check again at send time so a change in a second tab takes effect immediately.
const key = "eventzeka.analytics.disabled";
let inMemory: boolean | undefined;

export function browserOptOut() {
  return navigator.doNotTrack === "1" || !!(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl;
}

export function allowsAnalytics() {
  if (browserOptOut()) return false;
  try { return inMemory ?? localStorage.getItem(key) !== "1"; }
  catch { return inMemory ?? true; }
}

export function setAnalytics(enabled: boolean) {
  inMemory = enabled;
  try {
    if (enabled) localStorage.removeItem(key);
    else localStorage.setItem(key, "1");
    inMemory = undefined;
  } catch { /* Respect this choice for the lifetime of the current page. */ }
  if (!enabled) {
    try { localStorage.removeItem("eventzeka.analytics.visitor"); } catch {}
    try { sessionStorage.removeItem("eventzeka.analytics.session"); } catch {}
  }
  return inMemory === undefined;
}
