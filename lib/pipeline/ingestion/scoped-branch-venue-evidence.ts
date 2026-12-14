import { toSearchableText } from "@/lib/pipeline/venue-normalization";

export type ScopedBranchVenueEvidence = {
  heading: string;
  source: "caption" | "alt_text";
  rowQuote: string;
};

function quoteComparable(value: string): string {
  return value.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

function isNamedPhysicalBranchHeading(value: string): boolean {
  const normalized = toSearchableText(value);
  return /^(?:legat|galerija|muzej|gallery|museum|biblioteka|library|bioskop|cinema|pozoriste|theatre|theater)\s+[a-z][a-z\d ]+$/u.test(normalized) &&
    normalized.split(" ").length >= 3;
}

export function findScopedBranchVenueEvidence(options: {
  venue: string;
  rowSourceText: string;
  rowDateText: string;
  source: "caption" | "alt_text";
  sourceText: string;
  declaredVenues: string[];
}): ScopedBranchVenueEvidence | null {
  const requested = toSearchableText(options.venue);
  const declared = new Set(options.declaredVenues.map(toSearchableText));
  const rowQuote = quoteComparable(options.rowSourceText);
  const dateQuote = quoteComparable(options.rowDateText);
  if (
    !requested ||
    !declared.has(requested) ||
    !isNamedPhysicalBranchHeading(options.venue) ||
    !rowQuote ||
    !dateQuote ||
    !rowQuote.includes(dateQuote)
  ) {
    return null;
  }

  let heading: string | null = null;
  let sectionLabel = "";
  const requestedHeadingAppearsExactly = options.sourceText.split(/\r?\n/u).some((line) =>
    quoteComparable(line) === quoteComparable(options.venue),
  );
  const matchedRows: Array<{ heading: string | null; rowQuote: string }> = [];
  for (const rawLine of options.sourceText.split(/\r?\n/u)) {
    const line = rawLine.trim();
    const normalizedLine = toSearchableText(line);
    if (
      isNamedPhysicalBranchHeading(line) ||
      (declared.has(normalizedLine) && normalizedLine)
    ) {
      heading = isNamedPhysicalBranchHeading(line) ? line : null;
      sectionLabel = "";
    } else if (/^[\p{L}][\p{L}\p{M}\s]{1,60}:$/u.test(line)) {
      sectionLabel = quoteComparable(line);
    } else if (/^[\p{L}][\p{L}\p{M}\s&'’()-]{0,70}$/u.test(line) && normalizedLine.split(" ").length <= 8) {
      heading = null;
      sectionLabel = "";
    }
    const sourceLine = quoteComparable(line);
    let actualRowQuote = rowQuote;
    if (requestedHeadingAppearsExactly && sectionLabel) {
      const prefix = `${quoteComparable(options.venue)} — ${sectionLabel} `;
      if (rowQuote.startsWith(prefix)) actualRowQuote = rowQuote.slice(prefix.length);
    }
    if (actualRowQuote.includes(dateQuote) && sourceLine.includes(actualRowQuote)) {
      matchedRows.push({ heading, rowQuote: actualRowQuote });
    }
  }

  if (
    matchedRows.length === 0 ||
    matchedRows.some((value) => !value.heading || toSearchableText(value.heading) !== requested || value.rowQuote !== matchedRows[0].rowQuote)
  ) {
    return null;
  }
  return {
    heading: matchedRows[0].heading!,
    source: options.source,
    rowQuote: matchedRows[0].rowQuote,
  };
}
