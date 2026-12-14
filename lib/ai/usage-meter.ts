function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
}

export function usageSample(envelope: unknown, requestedModel: string) {
  const payload = record(envelope);
  const model = typeof payload.model === "string" ? payload.model : requestedModel;
  const usage = record(payload.usage);
  const input = Number(usage.input_tokens);
  const output = Number(usage.output_tokens);
  const details = record(usage.input_tokens_details);
  const cached = Number(details.cached_tokens ?? 0);
  const writes = Number(details.cache_creation_tokens ?? details.cache_write_tokens ?? 0);
  if (![input, output, cached, writes].every(n => Number.isSafeInteger(n) && n >= 0) ||
    cached + writes > input) return null;
  const tier = payload.service_tier ?? "default";
  const long = input > 272000;
  const multiplier = tier === "default" || tier === "auto" ? 1 : tier === "flex" ? 0.5 : null;
  // Standard token prices per million. Tool charges and contract-specific adjustments are excluded.
  const micros = /^gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/.test(model) && multiplier !== null
    ? ((0.10 * (input - cached - writes) + 0.01 * cached + 0.125 * writes) * (long ? 2 : 1)
      + 0.50 * output * (long ? 1.5 : 1)) * multiplier : null;
  return { input, cached, output, micros };
}

export function meterUsage(envelope: unknown, requestedModel: string): void {
  if (typeof process === "undefined" || !process.env.EVENTZEKA_USAGE_DIR) return;
  try {
    const sample = usageSample(envelope, requestedModel);
    const at = Date.now();
    const day = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Europe/Belgrade", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(at);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Invalid local date");
    process.getBuiltinModule("fs").appendFileSync(
      process.env.EVENTZEKA_USAGE_DIR + "/" + day + ".jsonl",
      JSON.stringify({ at, ...sample, missing: sample === null }) + "\n",
      { mode: 0o600 },
    );
  } catch {
    console.warn("Usage sample unavailable");
  }
}
