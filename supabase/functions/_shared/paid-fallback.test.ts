import { assertEquals, assert } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { DEFAULT_PAID_MONTHLY_CAP_USD, paidBudgetOpen, paidMonthlyCapUsd, paidSpendThisMonth, rankResources } from "./resource-selection.ts";

const policy = {
  id: "p1", task_class: "general", version: 6,
  resource_refs: ["model:gemini:gemini-3.5-flash-lite", "model:groq:openai/gpt-oss-120b", "model:gemini_paid:gemini-3.5-flash"],
};
const base = { taskClass: "general", catalog: [], policy, performance: [], configuredProviders: ["gemini", "groq", "gemini_paid"], unavailableProviders: [] };

Deno.test("paid key is not eligible unless the allowlist contains it", () => {
  const d = rankResources({ ...base, allowedProviders: ["gemini", "groq"] });
  assertEquals(d.resources.map((r) => r.ref), ["model:gemini:gemini-3.5-flash-lite", "model:groq:openai/gpt-oss-120b"]);
  assert(d.skipped.some((s) => s.ref === "model:gemini_paid:gemini-3.5-flash"));
});

Deno.test("when allowed, the paid key comes after the free models in the policy", () => {
  const d = rankResources({ ...base, allowedProviders: ["gemini", "groq", "gemini_paid"] });
  assertEquals(d.resources.map((r) => r.ref), ["model:gemini:gemini-3.5-flash-lite", "model:groq:openai/gpt-oss-120b", "model:gemini_paid:gemini-3.5-flash"]);
});

Deno.test("monthly cap: default $10, env override, bad values fall back", () => {
  assertEquals(paidMonthlyCapUsd(() => undefined), DEFAULT_PAID_MONTHLY_CAP_USD);
  assertEquals(paidMonthlyCapUsd((k) => k === "PAID_MONTHLY_CAP_USD" ? "5" : undefined), 5);
  assertEquals(paidMonthlyCapUsd((k) => k === "PAID_MONTHLY_CAP_USD" ? "abc" : undefined), DEFAULT_PAID_MONTHLY_CAP_USD);
  assertEquals(paidMonthlyCapUsd((k) => k === "PAID_MONTHLY_CAP_USD" ? "0" : undefined), 0);
  assert(paidBudgetOpen(9.99, 10));
  assert(!paidBudgetOpen(10, 10));
  assert(!paidBudgetOpen(0, 0)); // cap 0 = paid switched off
});

function fakeDb(rows: Array<{ cost_usd: number | null }> | null, error: unknown = null) {
  const q: any = {}; q.select = () => q; q.eq = () => q; q.gte = () => q;
  q.limit = async () => ({ data: rows, error });
  return { from: () => q };
}

Deno.test("spend this month sums recorded paid steps; a failed read counts as cap reached", async () => {
  assertEquals(await paidSpendThisMonth(fakeDb([{ cost_usd: 1.25 }, { cost_usd: null }, { cost_usd: 0.5 }])), 1.75);
  assertEquals(await paidSpendThisMonth(fakeDb(null, { message: "boom" })), Number.POSITIVE_INFINITY);
  assert(!paidBudgetOpen(await paidSpendThisMonth(fakeDb(null, { message: "boom" })), 10));
});
