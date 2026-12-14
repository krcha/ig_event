"use client";

import { Flag } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import type { Locale } from "@/i18n/config";
import { reasons, reportCopy } from "@/lib/reports/copy";
import { MAX_EVIDENCE, MIN_EVIDENCE, parseIssue, topics, type ReportKind } from "@/lib/reports/issues";

type Result = "idle" | "pending" | "done" | "failed" | "invalid" | "limited" | "unavailable";

export function ReportIssue({ kind, id, locale }: { kind: ReportKind; id: string; locale: Locale }) {
  const [result, setResult] = useState<Result>("idle");
  const hint = useId();
  const text = reportCopy[locale];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (result === "pending" || result === "done") return;
    const data = new FormData(event.currentTarget);
    const issue = parseIssue({ kind, id, reason: data.get("reason"), evidence: data.get("evidence") });
    if (!issue) return setResult("invalid");
    setResult("pending");
    try {
      const response = await fetch("/api/reports", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(issue), signal: AbortSignal.timeout(15_000),
      });
      setResult(response.status === 202 ? "done" : response.status === 429 ? "limited" :
        response.status === 404 ? "unavailable" : response.status === 400 ? "invalid" : "failed");
    } catch { setResult("failed"); }
  }

  return (
    <details className="max-w-xl text-sm">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary [&::-webkit-details-marker]:hidden">
        <Flag aria-hidden="true" className="h-4 w-4" />{text.report}
      </summary>
      {result !== "done" && result !== "unavailable" ? (
        <form className="space-y-3 py-2" onSubmit={submit}>
          <label className="block space-y-1.5 font-medium">
            <span>{text.reason}</span>
            <select name="reason" required className="block min-h-11 w-full rounded-lg border border-border bg-card px-3 text-base">
              {topics[kind].map(key => <option key={key} value={key}>{reasons[locale][key]}</option>)}
            </select>
          </label>
          <label className="block space-y-1.5 font-medium">
            <span>{text.detail}</span>
            <textarea aria-describedby={hint} name="evidence" minLength={MIN_EVIDENCE} maxLength={MAX_EVIDENCE} required
              className="block w-full rounded-lg border border-border bg-card px-3 py-2 text-base font-normal" rows={3} />
          </label>
          <p className="text-muted-foreground" id={hint}>{text.hint}</p>
          <button type="submit" className="button-secondary min-h-11" disabled={result === "pending"}>
            {result === "pending" ? text.pending : text.submit}
          </button>
        </form>
      ) : null}
      <p role="status" className="font-medium">{result !== "idle" && result !== "pending" ? text[result] : null}</p>
    </details>
  );
}
