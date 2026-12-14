type Item = Record<string, unknown>;

function object(value: unknown): Item {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Item : {};
}

function items(value: unknown): Item[] {
  return Array.isArray(value) ? value.map(object) : [];
}

export function selectStructuredOutput(value: unknown, legacy: "joined" | "first" = "joined") {
  const envelope = object(value);
  const output = items(envelope.output);
  const messages = output.filter(item => item.type === "message" || item.phase != null ||
    (item.type == null && Array.isArray(item.content)));
  const refused = Boolean(envelope.refusal) || output.some(item => item.type === "refusal" || Boolean(item.refusal) ||
    items(item.content).some(part => part.type === "refusal" || Boolean(part.refusal)));
  const invalid = { text: "", parts: [] as Item[], refused };
  if (refused || (envelope.status != null && envelope.status !== "completed") || envelope.incomplete_details || envelope.error ||
      messages.some(item => (item.type != null && item.type !== "message") || item.incomplete_details ||
        (item.status != null && item.status !== "completed") ||
        (item.role != null && item.role !== "assistant"))) return invalid;

  const aggregate = typeof envelope.output_text === "string" ? envelope.output_text : undefined;
  const phased = messages.some(item => item.phase != null);
  if (phased) {
    // A Responses aggregate may include commentary. Only the final message can support structured claims.
    const final = messages.at(-1);
    if (final?.phase !== "final_answer" || messages.slice(0, -1).some(item => item.phase !== "commentary")) return invalid;
    const parts = items(final.content);
    if (!parts.length || parts.some(part => part.type !== "output_text" || typeof part.text !== "string")) return invalid;
    const text = parts.map(part => part.text).join("");
    if (aggregate && aggregate !== text) {
      const all = messages.flatMap(item => items(item.content)).filter(part => part.type === "output_text").map(part => part.text);
      if (aggregate !== all.join("") && aggregate !== all.join("\n")) return invalid;
    }
    return { text, parts, refused };
  }

  const groups = messages.map(item => items(item.content)
    .filter(part => part.type === "output_text" || (legacy === "first" && part.type == null)));
  if (groups.filter(group => group.some(part => typeof part.text === "string" && part.text.trim())).length > 1) return invalid;
  const parts = groups.flat();
  const texts = parts.map(part => typeof part.text === "string" ? part.text : "");
  if (aggregate && texts.length && aggregate !== texts.join("") && aggregate !== texts.join("\n")) return invalid;
  const text = aggregate ?? (legacy === "first" ? texts.find(part => part.trim()) ?? "" : texts.join(""));
  return { text, parts, refused };
}
