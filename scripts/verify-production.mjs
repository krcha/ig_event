import { execFileSync } from "node:child_process";

const commit = execFileSync("git", ["ls-remote", "--exit-code", "origin", "refs/heads/main"], {
  encoding: "utf8", timeout: 20_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
}).split(/\s/)[0];
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Could not resolve origin/main.");
console.log("origin/main", commit);
const sites = ["https://eventzeka.com", "https://ig-event.vercel.app"];
const checks = await Promise.allSettled(sites.map(async site => {
  const result = await fetch(site + "/api/health", {
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000),
  });
  if (!result.ok) throw new Error("HTTP " + result.status);
  const health = await result.json();
  if (health.ok !== true || health.service !== "ig-event") throw new Error("Invalid health response");
  const revision = result.headers.get("x-eventzeka-release");
  if (!revision || !/^[0-9a-f]{40}$/.test(revision)) throw new Error("Missing release identifier");
  return revision;
}));
for (const [index, check] of checks.entries()) {
  const match = check.status === "fulfilled" && check.value === commit;
  console.log(sites[index], check.status === "fulfilled" ? check.value : check.reason.message, match ? "OK" : "CHECK");
  if (!match) process.exitCode = 1;
}
