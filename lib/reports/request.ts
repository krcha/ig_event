import { createHmac } from "node:crypto";

const MAX_BYTES = 4096;

export function reporterDigest(secret: string, visitorIp: string | null, now: Date) {
  return createHmac("sha256", secret).update(["report", now.toISOString().slice(0, 10), visitorIp ?? "shared"].join(":")).digest("hex");
}

export function sameOrigin(headers: Headers) {
  const origin = headers.get("origin");
  if (!origin || headers.get("sec-fetch-site") === "cross-site") return false;
  try {
    const url = new URL(origin);
    return url.origin === origin && url.host === headers.get("host") &&
      (url.protocol === "https:" || (process.env.NODE_ENV !== "production" && url.protocol === "http:"));
  } catch { return false; }
}

export async function readSmallJson(request: Request): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";")[0].toLowerCase().trim() !== "application/json" ||
      Number(request.headers.get("content-length")) > MAX_BYTES) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch { return null; }
}
