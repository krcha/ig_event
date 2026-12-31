import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { appearanceScript, THEME_KEY } from "../lib/appearance.ts";

function simulate(saved, preference, hour, blocked = false) {
  const classes = new Set(["dark"]);
  let time = new Date(2026, 5, 12, hour, 0, 0);
  let next;
  const handlers = {};
  const media = { dark: { matches: preference === "dark" }, light: { matches: preference === "light" } };
  const listen = (type, handler) => { handlers[type] = handler; };
  const root = { dataset: {}, classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name) } };
  const meta = {};
  runInNewContext(appearanceScript, {
    Date: class extends Date { constructor(date) { super(date ?? time); } },
    Event, document: { documentElement: root, querySelector: () => meta, addEventListener: listen },
    window: {
      matchMedia: query => Object.assign(media[query.includes("dark") ? "dark" : "light"], { addEventListener: listen }),
      addEventListener: listen,
      dispatchEvent: () => {},
    },
    localStorage: {
      getItem: key => { if (blocked) throw Error(); assert.equal(key, THEME_KEY); return saved; },
      setItem: (key, mode) => { if (blocked) throw Error(); assert.equal(key, THEME_KEY); saved = mode; },
    },
    setTimeout: (handler, delay) => { next = handler; assert.ok(delay > 0 && delay <= 900000); return 1; },
    clearTimeout: () => { next = null; },
  });
  return {
    expect(theme, mode) {
      assert.deepEqual([...classes], [theme]);
      assert.equal(root.dataset.appearance, mode);
      assert.equal(meta.content, theme === "dark" ? "#10141F" : "#F5F5EF");
    },
    system(dark) { media.dark.matches = dark; media.light.matches = !dark; handlers.change(); },
    change(value) { handlers["eventzeka:set-appearance"]({ detail: value }); },
    otherTab(value) { saved = value; handlers.storage({ key: THEME_KEY }); },
    at(h, resume = false) { time.setHours(h); if (resume) handlers.visibilitychange(); else next(); },
  };
}

const ui = simulate(null, "dark", 15);
ui.expect("dark", "system");
ui.system(false);
ui.expect("light", "system");
ui.change("dark");
ui.system(false);
ui.expect("dark", "dark");
ui.otherTab("light");
ui.system(true);
ui.expect("light", "light");
ui.change("schedule");
ui.expect("light", "schedule");
ui.at(19);
ui.expect("dark", "schedule");
ui.at(6);
ui.expect("dark", "schedule");
ui.at(7, true);
ui.expect("light", "schedule");
ui.change("unknown");
ui.expect("light", "schedule");
simulate("schedule", "light", 22).expect("dark", "schedule");
simulate("light", "dark", 1).expect("light", "light");
simulate("dark", "light", 15).expect("dark", "dark");
simulate("bad", "", 18).expect("light", "system");
const privateTab = simulate(null, "dark", 15, true);
privateTab.change("light");
privateTab.expect("light", "light");

const css = readFileSync("app/globals.css", "utf8");
const palette = block => Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*#([0-9a-f]{6});/gi)].map(m => [m[1], m[2]]));
const luminance = hex => hex.match(/../g).reduce((sum, pair, i) => {
  const channel = parseInt(pair, 16) / 255;
  return sum + [0.2126,0.7152,0.0722][i] * (channel < 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
}, 0);
for (const selector of [":root", "html.light"]) {
  const colors = palette(css.split(selector + " {")[1].split("}")[0]);
  function readable(fg, bg, ratio = 4.5) {
    const scores = [fg, bg].map(key => luminance(colors[key]) + 0.05);
    assert.ok(Math.max(...scores) / Math.min(...scores) >= ratio, selector + " " + fg + " on " + bg);
  }
  for (const bg of ["card","background","raised"]) {
    for (const fg of ["foreground","muted-foreground","primary","detail","warning","info"]) readable(fg, bg);
  }
  readable("primary-foreground","primary");
  readable("primary-foreground","primary-hover");
}
console.log("Theme QA passed for device, manual, scheduling, cross-tab, restricted storage and palette contrast.");
