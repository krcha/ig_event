"use client";

import { ChevronDown, MonitorSmartphone, Moon, Sun, Sunrise } from "lucide-react";
import { useSyncExternalStore } from "react";
import { useLocale } from "@/i18n/client";
import { THEME_CHANGED, THEME_MODES, type ThemeMode } from "@/lib/appearance";
import styles from "./appearance-choice.module.css";

const words = {
  sr: ["Tema", "Uređaj", "Svetla", "Tamna", "Dan i noć"],
  en: ["Theme", "Device", "Light", "Dark", "Day and night"],
  ru: ["Тема", "Система", "Светлая", "Тёмная", "День и ночь"],
  de: ["Design", "Gerät", "Hell", "Dunkel", "Tag und Nacht"],
  fr: ["Thème", "Système", "Clair", "Sombre", "Jour et nuit"],
  es: ["Tema", "Sistema", "Claro", "Oscuro", "Día y noche"],
  it: ["Tema", "Sistema", "Chiaro", "Scuro", "Giorno e notte"],
};
const icons = { system: MonitorSmartphone, light: Sun, dark: Moon, schedule: Sunrise };
function subscribe(onChange: () => void) {
  window.addEventListener(THEME_CHANGED, onChange);
  return () => window.removeEventListener(THEME_CHANGED, onChange);
}
function current() {
  return THEME_MODES.find(item => item === document.documentElement.dataset.appearance) ?? "system";
}

function choose(mode: string) {
  window.dispatchEvent(new CustomEvent("eventzeka:set-appearance", { detail: mode }));
}

export function AppearanceOptions() {
  const [title, ...options] = words[useLocale()];
  const active = useSyncExternalStore<ThemeMode>(subscribe, current, () => "system");
  return <fieldset className={styles.options}>
    <legend>{title}</legend>
    <div>
      {THEME_MODES.map((mode, index) => {
        const Icon = icons[mode];
        return <label key={mode}>
          <input type="radio" name="appearance" value={mode} checked={mode === active} onChange={() => choose(mode)} />
          <Icon aria-hidden size={18}/>
          <span>{options[index]}{mode === "schedule" && <small>07:00–19:00</small>}</span>
        </label>;
      })}
    </div>
  </fieldset>;
}

export function AppearanceChoice() {
  const [title, ...options] = words[useLocale()];
  const mode = useSyncExternalStore<ThemeMode>(subscribe, current, () => "system");
  const Icon = icons[mode];
  return <label className={styles.choice} title={title + " · " + options[THEME_MODES.indexOf(mode)]}>
    <Icon size={16} aria-hidden />
    <span>{title}</span>
    <ChevronDown size={14} aria-hidden />
    <select data-appearance-choice aria-label={title} value={mode}
      onChange={e => choose(e.target.value)}>
      {THEME_MODES.map((value, index) =>
        <option key={value} value={value}>{options[index]}{value === "schedule" && " · 07:00–19:00"}</option>)}
    </select>
  </label>;
}
