/// <reference lib="deno.ns" />

import { blocksRequeue, isOrphanedTest, needsEvaluation, quotaCooldownHours } from "./capability-discovery.ts";

Deno.test("never-evaluated models need evaluation", () => {
  if (!needsEvaluation("discovered", null, 2)) throw new Error("discovered models must be tested");
  if (!needsEvaluation("available", {}, 2)) throw new Error("available models must be tested");
});

Deno.test("a model verified on an older suite is re-tested on the new one", () => {
  if (!needsEvaluation("verified", { last_eval: { suite: "fkaios_core@1" } }, 2)) throw new Error("v1 verdict is not evidence on v2");
  if (needsEvaluation("verified", { last_eval: { suite: "fkaios_core@2" } }, 2)) throw new Error("v2 verdict must not be re-tested");
  if (!needsEvaluation("verified", {}, 2)) throw new Error("verified without a recorded suite must be re-tested");
});

Deno.test("retired, degraded and testing models are not queued by discovery", () => {
  for (const l of ["retired", "degraded", "testing"]) if (needsEvaluation(l, null, 2)) throw new Error(`${l} must not be queued`);
});

Deno.test("only open tests or tests on the current suite block a re-queue", () => {
  if (!blocksRequeue("queued", null, 2) || !blocksRequeue("running", null, 2)) throw new Error("open tests must block");
  if (blocksRequeue("passed", { progress: { suite_version: 1 } }, 2)) throw new Error("a v1 pass must not block a v2 test");
  if (blocksRequeue("failed", null, 2)) throw new Error("a pre-versioning result counts as v1");
  if (!blocksRequeue("passed", { progress: { suite_version: 2 } }, 2)) throw new Error("a v2 result must block");
});

Deno.test("quota cool-down grows with repeated quota cancellations, capped at 7 days", () => {
  const got = [0, 1, 2, 3, 6, 20].map(quotaCooldownHours).join(",");
  if (got !== "0,6,12,24,168,168") throw new Error(`cool-down ${got}`);
});

Deno.test("an expired lease after the last attempt is an orphan; a live or retryable one is not", () => {
  const now = new Date("2026-12-05T00:00:00Z");
  if (!isOrphanedTest({ status: "running", lease_expires_at: "2026-11-19T14:00:00Z", attempt: 3, max_attempts: 3 }, now)) throw new Error("must be orphan");
  if (isOrphanedTest({ status: "running", lease_expires_at: "2026-11-19T14:00:00Z", attempt: 2, max_attempts: 3 }, now)) throw new Error("still retryable");
  if (isOrphanedTest({ status: "running", lease_expires_at: "2026-12-06T00:00:00Z", attempt: 3, max_attempts: 3 }, now)) throw new Error("lease still live");
  if (isOrphanedTest({ status: "queued", lease_expires_at: null, attempt: 0, max_attempts: 3 }, now)) throw new Error("queued is not orphan");
});
