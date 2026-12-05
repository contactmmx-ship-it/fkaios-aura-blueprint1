// ONE BRAIN step 3 (5 Dec 2026): decision → outcome → lesson, one loop.
// When the founder records how a scored decision actually turned out, three things happen:
//   1. brain_decisions.status becomes outcome_worked / outcome_mixed / outcome_failed (existing column);
//   2. a lesson row goes into brain_learning_insights (what the Self-Learning screen shows — step 4);
//   3. the same lesson goes into the shared knowledge library (project_ref L01), so recall() — used by Decision
//      Engine, Brain Chat, My Brain and MIRROR's bridge — remembers it the next time a similar decision comes up.
// No new tables or columns. Same pattern as MIRROR v1.9 outcome learning.
import { sha256Hex } from "./vault-document.ts";

// deno-lint-ignore no-explicit-any
type Db = any;

export type OutcomeResult = "worked" | "mixed" | "failed";
export const LESSON_PROJECT_REF = "L01";
const RESULTS: OutcomeResult[] = ["worked", "mixed", "failed"];
const LABEL: Record<OutcomeResult, string> = { worked: "kaam kiya", mixed: "mila-jula", failed: "nahi chala" };

export interface DecisionRow { id: string; title: string; description?: string | null; overall_score?: number | null; created_at?: string | null; status?: string | null }

/** Pure: validate the outcome request. */
export function checkOutcome(b: Record<string, unknown>): { decisionId: string; result: OutcomeResult; note: string } | { error: string } {
  const decisionId = String(b.decision_id ?? "");
  const result = String(b.result ?? "") as OutcomeResult;
  const note = String(b.note ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ").trim().slice(0, 600);
  if (!/^[0-9a-f-]{36}$/i.test(decisionId)) return { error: "decision_id required" };
  if (!RESULTS.includes(result)) return { error: "result must be worked, mixed or failed" };
  if (note.length < 5) return { error: "write one line on what actually happened" };
  return { decisionId, result, note };
}

/** Pure: the lesson, both as a Self-Learning row and as library text. */
export function lessonFor(d: DecisionRow, result: OutcomeResult, note: string, today: string) {
  const score = typeof d.overall_score === "number" ? Math.round(d.overall_score) : null;
  const surprise = score !== null && ((score >= 70 && result === "failed") || (score < 60 && result === "worked"));
  const insight = {
    type: result === "worked" ? "win" : "loss",
    title: `Faisla: ${d.title}`.slice(0, 200),
    description: `Nateeja: ${LABEL[result]}${score !== null ? ` (score tha ${score}/100${surprise ? " — score galat nikla" : ""})` : ""}. ${note}`.slice(0, 900),
    impact: surprise || result === "failed" ? "high" : "medium",
  };
  const page = [
    `# Lesson — ${d.title}`,
    "",
    `Decided: ${String(d.created_at ?? "").slice(0, 10) || "unknown"}${score !== null ? ` · Decision Engine score ${score}/100` : ""}`,
    `Outcome recorded ${today}: ${LABEL[result]}${surprise ? " (the score was wrong)" : ""}`,
    "",
    `What happened: ${note}`,
    d.description ? `\nOriginal context: ${String(d.description).slice(0, 600)}` : "",
  ].join("\n");
  return { insight, page, surprise };
}

/** Write the outcome: decision status, Self-Learning lesson, and the L01 library page. */
export async function recordOutcome(userDb: Db, libraryDb: Db, d: DecisionRow, result: OutcomeResult, note: string, userId: string, now = new Date()): Promise<{ ok: boolean; lesson?: Record<string, unknown>; library?: string; error?: string }> {
  const today = now.toISOString().slice(0, 10);
  const { insight, page } = lessonFor(d, result, note, today);
  const { error: e1 } = await userDb.from("brain_decisions").update({ status: `outcome_${result}` }).eq("id", d.id);
  if (e1) return { ok: false, error: e1.message };
  const { data: lesson, error: e2 } = await userDb.from("brain_learning_insights").insert({ user_id: userId, ...insight }).select("*").single();
  if (e2) return { ok: false, error: e2.message };
  let library = "skipped";
  try {
    const sha = await sha256Hex(`${LESSON_PROJECT_REF}|${d.id}|${result}|${note}`);
    const { data: dup } = await libraryDb.from("fkaios_knowledge_sources").select("id").eq("sha256", sha).maybeSingle();
    if (dup) library = "duplicate";
    else {
      const { data: src, error } = await libraryDb.from("fkaios_knowledge_sources").insert({
        title: `Lesson: ${d.title} — ${LABEL[result]} (${today})`.slice(0, 250), source_kind: "document", sha256: sha, page_count: 1,
        copyright_class: "owned", ingestion_status: "complete", project_ref: LESSON_PROJECT_REF, brand: null,
        provenance: "Founder recorded the outcome of a Decision Engine decision (One Brain step 3)", mime_type: "text/markdown", page_label_basis: "line_ranges",
        ingestion_report: { domain: "lesson", decision_id: d.id, result },
      }).select("id").single();
      if (!error && src) {
        const { error: pe } = await libraryDb.from("fkaios_knowledge_pages").insert({ source_id: src.id, pdf_page: 1, text: page, char_count: page.length, extraction: "plain_text", completeness: "complete", label_basis: "line_range" });
        library = pe ? `pages_failed: ${pe.message}` : "written";
      } else library = `failed: ${error?.message ?? "insert"}`;
    }
  } catch (e) { library = `failed: ${e instanceof Error ? e.message : String(e)}`; }
  return { ok: true, lesson, library };
}
