// Parse only enumerated calendar days. Never expand ranges, dates across
// paragraphs, trailing clock minutes, prices or parts of numeric dates.
const pattern = /(?<![\p{L}\p{N}_:./-])((?:\d{1,2}\.?[ \t]*(?:[,•·](?:[ \t]*(?:i|и|and|&))?|i|и|and|&)[ \t]*){1,7}\d{1,2}\.?)[ \t]+(\p{L}{3,14})(?!\p{L})(?:(?:[ \t]*,[ \t]*|[ \t]+)(20\d{2}|\d{2})(?![\d:hч]))?/giu;

export function printedDayLists(text: string) {
  return [...text.normalize("NFKC").matchAll(pattern)].flatMap(match => {
    const days = match[1].match(/\d{1,2}/gu) ?? [];
    if (days.some(day => !Number(day) || Number(day) > 31) || new Set(days.map(Number)).size !== days.length) return [];
    return [{ quote: match[0], days, month: match[2], year: match[3] }];
  });
}
