// Serbian admissions are often quoted in Cyrillic while the extraction uses
// an ISO currency code. A suffix must not turn two tiers into three prices.
export function hasDinarMarker(value: string): boolean {
  return /(?:^|[^\p{L}])(?:rsd|din(?:ar(?:a|i)?)?|рсд|дин(?:ар(?:а|и)?)?)(?!\p{L})/iu.test(value);
}

export function programmeTicketLabel(value: string | undefined): string | undefined {
  if (!value || !/\sRSD$/iu.test(value)) return value;
  // Legacy normalized fields may already contain the extra code. Only
  // remove it after the last amount, when that amount already has a unit.
  const body = value.slice(0, -3).trimEnd();
  return /\d\s*(?:рсд|дин(?:ар(?:а|и)?)?)(?!\p{L})[^\d€$£]*$/iu.test(body) ? body : value;
}

// The identity cleaner removes outer punctuation. Recover an inner closing
// quote only when that exact quoted name occurs in the announcement. Never
// change occurrence keys, search credits or the stored extraction.
export function programmeName(value: string, caption?: string): string {
  const start = value.lastIndexOf("„");
  if (start === -1 || !caption) return value;
  const fragment = value.slice(start);
  if (fragment.length < 3 || /[”“"\n]/u.test(fragment)) return value;
  const text = caption.toLowerCase();
  const name = fragment.toLowerCase();
  for (const end of ["“", "”", '"']) {
    if (text.includes(name + end)) return value + end;
  }
  return value;
}

export function programmeCredits(names: string[], caption?: string) {
  return caption && names.some(name => name.includes("„"))
    ? names.map(name => programmeName(name, caption)) : names;
}
