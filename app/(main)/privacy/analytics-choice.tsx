"use client";

import { useEffect, useState } from "react";
import { allowsAnalytics, browserOptOut, setAnalytics } from "@/lib/analytics/consent";
import styles from "./privacy.module.css";

export function AnalyticsChoice({ labels }: { labels: readonly [string, string, string] }) {
  const [enabled, setEnabled] = useState<boolean>();
  const [locked, setLocked] = useState(false);
  const [temporary, setTemporary] = useState(false);
  useEffect(() => {
    function sync() { setEnabled(allowsAnalytics()); setLocked(browserOptOut()); }
    sync();
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  return <label className={styles.choice}>
    <span>{labels[0]}{(locked || temporary) && <small role="status">{labels[locked ? 1 : 2]}</small>}</span>
    <input type="checkbox" role="switch" checked={!!enabled} disabled={locked || enabled === undefined}
      onChange={e => {
        setTemporary(!setAnalytics(e.currentTarget.checked));
        setEnabled(allowsAnalytics());
      }} />
  </label>;
}
