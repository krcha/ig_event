import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { usageSample, meterUsage } from "../lib/ai/usage-meter.ts";

const model = "gpt-6-luna";
const sample = { usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 400 }, output_tokens: 150 } };
assert.equal(usageSample(sample, model).micros, 139);
assert.equal(usageSample({ ...sample, service_tier: "flex" }, model).micros, 69.5);
assert.equal(usageSample(sample, "unknown").micros, null);
assert.equal(usageSample({ usage: { input_tokens: -1, output_tokens: 150 } }, model), null);
assert.equal(usageSample({}, model), null);
const folder = mkdtempSync(join(tmpdir(), "eventzeka-meter-"));
try {
  process.env.EVENTZEKA_USAGE_DIR = folder;
  meterUsage({ ...sample, id: "secret", output: "private" }, model);
  const [name] = readdirSync(folder);
  const row = JSON.parse(readFileSync(join(folder, name)));
  assert.deepEqual(Object.keys(row).sort(), ["at", "cached", "input", "micros", "missing", "output"]);
  assert.equal(row.micros, 139);
  if (process.platform !== "win32") {
    execFileSync("python3", ["-B", "ops/vps/test_runtime.py", join(folder, name)], { stdio: "inherit" });
  }
} finally {
  delete process.env.EVENTZEKA_USAGE_DIR;
  rmSync(folder, { recursive: true, force: true });
}
console.log("Usage metering, offline provider checks, recovery integrity and release protections passed.");
