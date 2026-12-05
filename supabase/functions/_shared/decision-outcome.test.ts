import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { checkOutcome, lessonFor, recordOutcome } from "./decision-outcome.ts";

const D = { id: "11111111-1111-1111-1111-111111111111", title: "Open Acme outlet in Pune", description: "₹12 lakh capex", overall_score: 78.4, created_at: "2026-07-01T10:00:00Z", status: "analyzed" };

Deno.test("outcome needs a real decision id, a known result and one line", () => {
  assertEquals(checkOutcome({ decision_id: "x", result: "worked", note: "ok fine" }), { error: "decision_id required" });
  assertEquals(checkOutcome({ decision_id: D.id, result: "great", note: "ok fine" }), { error: "result must be worked, mixed or failed" });
  assertEquals(checkOutcome({ decision_id: D.id, result: "failed", note: "no" }), { error: "write one line on what actually happened" });
  assertEquals(checkOutcome({ decision_id: D.id, result: "failed", note: "Footfall half of plan" }), { decisionId: D.id, result: "failed", note: "Footfall half of plan" });
});

Deno.test("a high score that failed is flagged as a surprise and a high-impact loss", () => {
  const { insight, page, surprise } = lessonFor(D, "failed", "Footfall half of plan", "2026-12-05");
  assert(surprise);
  assertEquals(insight.type, "loss"); assertEquals(insight.impact, "high");
  assertEquals(insight.title, "Faisla: Open Acme outlet in Pune");
  assert(insight.description.includes("score galat nikla"));
  assert(page.includes("Outcome recorded 2026-12-05: nahi chala (the score was wrong)"));
  assert(page.includes("What happened: Footfall half of plan"));
});

Deno.test("a worked decision is a medium win", () => {
  const { insight, surprise } = lessonFor(D, "worked", "Broke even in 5 months", "2026-12-05");
  assertEquals([insight.type, insight.impact, surprise], ["win", "medium", false]);
});

function fake(existingLib: unknown = null) {
  const calls: Array<{ table: string; op: string; payload?: any }> = [];
  const from = (table: string) => {
    const q: any = {};
    q.select = () => q; q.eq = () => q;
    q.update = (p: any) => { calls.push({ table, op: "update", payload: p }); return Object.assign(Promise.resolve({ error: null }), q); };
    q.insert = (p: any) => { calls.push({ table, op: "insert", payload: p }); return Object.assign(Promise.resolve({ error: null }), q); };
    q.single = async () => ({ data: { id: "new-1", ...(calls.at(-1)?.payload ?? {}) }, error: null });
    q.maybeSingle = async () => ({ data: existingLib });
    return q;
  };
  return { db: { from }, calls };
}

Deno.test("recording writes decision status, a Self-Learning lesson and an L01 library page", async () => {
  const u = fake(), lib = fake();
  const r = await recordOutcome(u.db, lib.db, D, "failed", "Footfall half of plan", "user-1", new Date("2026-12-05T10:00:00Z"));
  assertEquals(r.ok, true); assertEquals(r.library, "written");
  assertEquals(u.calls[0], { table: "brain_decisions", op: "update", payload: { status: "outcome_failed" } });
  assertEquals(u.calls[1].table, "brain_learning_insights"); assertEquals(u.calls[1].payload.user_id, "user-1");
  const src = lib.calls.find((c) => c.table === "fkaios_knowledge_sources")!;
  assertEquals(src.payload.project_ref, "L01");
  assert(lib.calls.some((c) => c.table === "fkaios_knowledge_pages"));
});

Deno.test("the same outcome twice does not duplicate the library page", async () => {
  const u = fake(), lib = fake({ id: "old" });
  const r = await recordOutcome(u.db, lib.db, D, "worked", "Broke even in 5 months", "user-1");
  assertEquals(r.library, "duplicate");
  assertEquals(lib.calls.filter((c) => c.op === "insert").length, 0);
});
