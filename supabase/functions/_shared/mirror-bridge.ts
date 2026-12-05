// MIRROR ↔ FKAIOS bridge v1.1 (founder approval 5 Dec 2026): the only write paths MIRROR has into FKAIOS.
//   mirror_update → one M01 knowledge source per update the founder approved in MIRROR (same format and sha256 as
//                   the nightly capture task, so the two never duplicate each other).
//   mirror_tool   → an `approvals` row (action_type mirror_tool_test) recording that the founder said
//                   "Haan, test karo" to a tool in MIRROR's Sunday report.
//   mirror_inbox  → read-only: what in FKAIOS waits for the founder (pending approvals, objectives blocked on him).
// Auth: a dedicated secret (MIRROR_BRIDGE_SECRET), separate from the read-only heartbeat secret.
// Nothing here can delete, update existing rows, or touch any other table.
import { sha256Hex } from "./vault-document.ts";

// deno-lint-ignore no-explicit-any
type Db = any;

export const MIRROR_PROJECT_REF = "M01";
const SECRET = /\b(otp|password|passcode|pin|cvv|card number|account number|ifsc|aadhaar|pan number)\b|\b\d{12,19}\b/i;
const PAN = /\b[A-Z]{5}[0-9]{4}[A-Z]\b/;
const MOBILE = /(?:\+91[\s-]?)?\b[6-9]\d{9}\b/;
const PATIENT = /\b(patient|marij|mareez|rogi)\w*\b[^.\n]{0,60}\b(name|naam|number|mobile|phone|age|umar|uhid|mrn|address|pata|dob)\b|\b(name|naam|mobile|phone|uhid|mrn)\b[^.\n]{0,40}\b(patient|marij|mareez|rogi)\w*\b|\b(uhid|mrn)\s*[:#-]?\s*\w*\d/i;

/** Same rule as MIRROR captures.js (v1.20.3): secrets, IDs, mobiles and patient data never enter FKAIOS. */
export function safeText(t: unknown): boolean {
  const s = String(t ?? "");
  return !SECRET.test(s) && !PAN.test(s) && !MOBILE.test(s) && !PATIENT.test(s);
}

const clean = (v: unknown, n: number) => String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ").trim().slice(0, n);

export interface MirrorUpdate { projectName: string; day: string; text: string; link: string }

/** Pure: validate one approved update. Returns the cleaned update or an error code. */
export function checkUpdate(b: Record<string, unknown>): MirrorUpdate | { error: string } {
  const projectName = clean(b.projectName, 60), text = clean(b.text, 400), day = clean(b.day, 10);
  const link = /^https:\/\/claude\.ai\//.test(String(b.link ?? "")) ? clean(b.link, 300) : "";
  if (!projectName || !text) return { error: "projectName_and_text_required" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { error: "day_required" };
  if (!safeText(`${projectName} ${text}`)) return { error: "unsafe_text" };
  return { projectName, day, text, link };
}

/** Pure: the page text, identical to what the nightly capture task writes. */
export function updatePage(u: MirrorUpdate): string {
  return `# ${u.projectName} — ${u.day}\n\n${u.text}\n\n${u.link ? `Source: ${u.link} (approved in MIRROR)` : "Source: approved in MIRROR"}`;
}

/** Write one approved update as an M01 source. Idempotent by sha256(projectName|day|text). */
export async function writeMirrorUpdate(db: Db, u: MirrorUpdate): Promise<{ ok: boolean; duplicate?: boolean; source_id?: string; error?: string }> {
  const sha = await sha256Hex(`${u.projectName}|${u.day}|${u.text}`);
  const { data: dup } = await db.from("fkaios_knowledge_sources").select("id").eq("sha256", sha).maybeSingle();
  if (dup) return { ok: true, duplicate: true, source_id: dup.id };
  const page = updatePage(u);
  const { data: src, error } = await db.from("fkaios_knowledge_sources").insert({
    title: `MIRROR approved: ${u.projectName} — ${u.day}`, source_kind: "conversation", sha256: sha, page_count: 1,
    copyright_class: "owned", ingestion_status: "complete", brand: u.projectName, project_ref: MIRROR_PROJECT_REF,
    provenance: `Approved by the founder in MIRROR${u.link ? ` from a Claude chat (${u.link})` : ""}, sent by the MIRROR bridge`,
    mime_type: "text/markdown", page_label_basis: "line_ranges",
  }).select("id").single();
  if (error || !src) return { ok: false, error: error?.message ?? "insert failed" };
  const { error: e2 } = await db.from("fkaios_knowledge_pages").insert({ source_id: src.id, pdf_page: 1, text: page, char_count: page.length, extraction: "plain_text", completeness: "complete", label_basis: "line_range" });
  if (e2) return { ok: false, source_id: src.id, error: e2.message };
  return { ok: true, source_id: src.id };
}

export interface MirrorTool { name: string; url: string; why: string; project: string }

/** Pure: validate a tool the founder said "Haan, test karo" to. */
export function checkTool(b: Record<string, unknown>): MirrorTool | { error: string } {
  const name = clean(b.name, 120), why = clean(b.why, 400), project = clean(b.project, 60);
  const url = /^https:\/\//.test(String(b.url ?? "")) ? clean(b.url, 300) : "";
  if (!name) return { error: "name_required" };
  if (!safeText(`${name} ${why}`)) return { error: "unsafe_text" };
  return { name, url, why, project };
}

/** Record the founder's MIRROR decision as an approved FKAIOS approval (idempotent per tool name + url). */
export async function recordToolApproval(db: Db, t: MirrorTool, now = new Date()): Promise<{ ok: boolean; duplicate?: boolean; approval_id?: string; error?: string }> {
  const { data: prev } = await db.from("approvals").select("id").eq("action_type", "mirror_tool_test").eq("payload->>name", t.name).eq("payload->>url", t.url).limit(1).maybeSingle();
  if (prev) return { ok: true, duplicate: true, approval_id: prev.id };
  const { data, error } = await db.from("approvals").insert({
    action_type: "mirror_tool_test", risk_level: "low", status: "approved", decided_by: "founder (in MIRROR)", decided_at: now.toISOString(),
    reason: `Founder said "Haan, test karo" in MIRROR's Sunday report${t.project ? ` for ${t.project}` : ""}.`,
    payload: { name: t.name, url: t.url, why: t.why, project: t.project, source: "mirror" },
  }).select("id").single();
  if (error || !data) return { ok: false, error: error?.message ?? "insert failed" };
  return { ok: true, approval_id: data.id };
}

export interface InboxItem { kind: "approval" | "objective"; title: string; since: string }

/** Pure: shape FKAIOS rows into short lines for MIRROR's morning brief (no ids, no payloads). */
export function inboxItems(approvals: Array<{ action_type?: string; reason?: string | null; created_at?: string }>, objectives: Array<{ objective?: string; blocked_reason?: string | null; updated_at?: string }>, limit = 5): InboxItem[] {
  const a = approvals.map((r) => ({ kind: "approval" as const, title: clean(`${String(r.action_type ?? "").replace(/_/g, " ")}: ${r.reason ?? ""}`, 160), since: String(r.created_at ?? "").slice(0, 10) }));
  const o = objectives.map((r) => ({ kind: "objective" as const, title: clean(`${clean(r.objective, 90)} — ${String(r.blocked_reason ?? "").replace(/^Human decision required:\s*/i, "")}`, 200), since: String(r.updated_at ?? "").slice(0, 10) }));
  return [...o, ...a].filter((x) => x.title.length > 3).slice(0, limit);
}

/** Read-only: what in FKAIOS waits for the founder. */
export async function readInbox(db: Db): Promise<{ items: InboxItem[]; pending_approvals: number; blocked_on_founder: number }> {
  const [ap, ob] = await Promise.all([
    db.from("approvals").select("action_type,reason,created_at").eq("status", "pending").order("created_at", { ascending: false }).limit(10),
    db.from("fkaios_objective_state").select("objective,blocked_reason,updated_at").eq("phase", "blocked").ilike("blocked_reason", "Human decision required%").order("updated_at", { ascending: false }).limit(10),
  ]);
  const approvals = ap.data ?? [], objectives = ob.data ?? [];
  return { items: inboxItems(approvals, objectives), pending_approvals: approvals.length, blocked_on_founder: objectives.length };
}
