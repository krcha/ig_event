export function artistKey(value: string) {
  const name = value
    .trim()
    .toLowerCase()
    .replace(/^@/, "")
    .normalize("NFC")
    .replace(/\s+/g, " ");
  if (
    name.length < 2 ||
    /^(dj|tba|tbd|unknown|guests?|gosti|bend|various artists|live|special guest)$/i.test(
      name,
    )
  )
    return "";
  let a = 2166136261,
    b = 5381;
  for (const ch of name) {
    const c = ch.codePointAt(0)!;
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b, 33) ^ c;
  }
  return (a >>> 0).toString(36) + "-" + (b >>> 0).toString(36);
}
