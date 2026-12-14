import { readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";

const files = ["api.d.ts", "api.js", "dataModel.d.ts", "server.d.ts", "server.js"];

for (const name of files) {
  const file = new URL(`../convex/_generated/${name}`, import.meta.url);
  const source = readFileSync(file, "utf8");
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, source);
  let output = "";
  let cursor = 0;
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (kind !== ts.SyntaxKind.MultiLineCommentTrivia) continue;
    const text = scanner.getTokenText();
    if (!text.startsWith("/**") && text !== "/* eslint-disable */") continue;
    if (/copyright|@license|@preserve|SPDX/i.test(text)) continue;
    const start = source.lastIndexOf("\n", scanner.getTokenPos() - 1) + 1;
    const end = source.indexOf("\n", scanner.getTextPos());
    if (end < 0 || source.slice(start, end).trim() !== text) continue;
    output += source.slice(cursor, start);
    cursor = end + 1;
  }
  if (cursor) writeFileSync(file, output + source.slice(cursor));
}
