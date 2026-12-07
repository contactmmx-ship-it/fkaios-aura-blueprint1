import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { checkTool, checkUpdate, inboxItems, recordToolApproval, safeText, updatePage, writeMirrorUpdate } from "./mirror-bridge.ts";
import { sha256Hex } from "./vault-document.ts";

Deno.test("safety: secrets, PAN, mobiles and patient data are refused; business talk passes", () => {
  assertEquals(safeText("OTP 4455"), false);
  assertEquals(safeText("PAN ABCDE1234F"), false);
  assertEquals(safeText("call 9876543210"), false);
  assertEquals(safeText("patient name Ramesh"), false);
  assert(safeText("OPD EMR for patients went live"));
  assert(safeText("Proposal sent for ₹12 lakh, 3 outlets"));
});

Deno.test("checkUpdate needs project, text and a date; only claude.ai links kept", () => {
  assertEquals(checkUpdate({ projectName: "Acme", text: "", day: "2026-12-05" }), { error: "projectName_and_text_required" });
  assertEquals(checkUpdate({ projectName: "Acme", text: "Discovery done", day: "5 Dec" }), { error: "day_required" });
  assertEquals(checkUpdate({ projectName: "Acme", text: "owner mobile 9876543210", day: "2026-12-05" }), { error: "unsafe_text" });
  const ok = checkUpdate({ projectName: "Acme", text: "Discovery done", day: "2026-12-05", link: "https://evil.example/x" });
  assertEquals(ok, { projectName: "Acme", text: "Discovery done", day: "2026-12-05", link: "" });
});

Deno.test("page text matches the nightly task's format", () => {
  assertEquals(updatePage({ projectName: "Acme", day: "2026-12-05", text: "Done", link: "https://claude.ai/chat/1" }), "# Acme — 2026-12-05\n\nDone\n\nSource: https://claude.ai/chat/1 (approved in MIRROR)");
});

function fakeDb(existing: unknown = null) {
  const calls: Array<{ table: string; op: string; payload?: any; eqs: Array<[string, unknown]> }> = [];
  const from = (table: string) => {
    const c = { table, op: "select", payload: undefined as any, eqs: [] as Array<[string, unknown]> };
    const q: any = {};
    q.select = () => q; q.eq = (k: string, v: unknown) => { c.eqs.push([k, v]); return q; }; q.limit = () => q;
    q.maybeSingle = async () => { calls.push({ ...c }); return { data: existing }; };
    q.insert = (p: any) => { c.op = "insert"; c.payload = p; calls.push({ ...c }); return Object.assign(Promise.resolve({ error: null }), q); };
    q.single = async () => ({ data: { id: "new-1" }, error: null });
    return q;
  };
  return { db: { from }, calls };
}

Deno.test("an approved update becomes one M01 source with the nightly task's sha256", async () => {
  const { db, calls } = fakeDb();
  const u = { projectName: "Acme", day: "2026-12-05", text: "Discovery done", link: "" };
  const r = await writeMirrorUpdate(db, u);
  assertEquals(r, { ok: true, source_id: "new-1" });
  const src = calls.find((c) => c.table === "fkaios_knowledge_sources" && c.op === "insert")!;
  assertEquals(src.payload.project_ref, "M01");
  assertEquals(src.payload.sha256, await sha256Hex("Acme|2026-12-05|Discovery done"));
  assert(calls.some((c) => c.table === "fkaios_knowledge_pages" && c.op === "insert"));
});

Deno.test("an update already synced (same sha) is not written twice", async () => {
  const { db, calls } = fakeDb({ id: "old-1" });
  assertEquals(await writeMirrorUpdate(db, { projectName: "Acme", day: "2026-12-05", text: "Discovery done", link: "" }), { ok: true, duplicate: true, source_id: "old-1" });
  assertEquals(calls.filter((c) => c.op === "insert").length, 0);
});

Deno.test("a tool approval is recorded once as an approved, low-risk mirror_tool_test", async () => {
  assertEquals(checkTool({ name: "" }), { error: "name_required" });
  const t = checkTool({ name: "OpenOCR", url: "https://github.com/example/openocr", why: "bill scanning", project: "Aura Tech" });
  assert(!("error" in t));
  const { db, calls } = fakeDb();
  const r = await recordToolApproval(db, t as any, new Date("2026-12-06T00:00:00Z"));
  assertEquals(r, { ok: true, approval_id: "new-1" });
  const ins = calls.find((c) => c.op === "insert")!;
  assertEquals([ins.payload.action_type, ins.payload.status, ins.payload.risk_level], ["mirror_tool_test", "approved", "low"]);
  const again = fakeDb({ id: "a-1" });
  assertEquals(await recordToolApproval(again.db, t as any), { ok: true, duplicate: true, approval_id: "a-1" });
});

Deno.test("inbox lines put objectives blocked on the founder first, with no ids", () => {
  const items = inboxItems(
    [{ action_type: "escalation_blocked_task", reason: "Task stuck", created_at: "2026-11-05T10:00:00Z" }],
    [{ objective: "Prepare Acme plan", blocked_reason: "Human decision required: approve fee slabs", updated_at: "2026-11-04T10:00:00Z" }],
  );
  assertEquals(items[0], { kind: "objective", title: "Prepare Acme plan — approve fee slabs", since: "2026-11-04" });
  assertEquals(items[1], { kind: "approval", title: "escalation blocked task: Task stuck", since: "2026-11-05" });
});

import { checkFinal, registerRow, writeFinal } from "./mirror-bridge.ts";

Deno.test("registerRow shapes a work_item and drops non-https links", () => {
  const r = registerRow({ master_key: "m-0123456789abcdef", brand: "Gio Paints", title: "Gio — Brand Blueprint", description: "Bana", tool: "Claude", is_final: "Pata nahi", link: "javascript:x", content: JSON.stringify({ kism: "Page", agla_kadam: "", kaun: "Claude" }) });
  assertEquals(r.key, "m-0123456789abcdef");
  assertEquals(r.link, "");
  assertEquals(r.kism, "Page");
  assertEquals(registerRow({ content: "not json" }).kism, "");
});

Deno.test("checkFinal accepts only Final / Purana / Pata nahi and a real key", () => {
  assertEquals(checkFinal({ key: "m-0123456789abcdef", is_final: "Final" }), { key: "m-0123456789abcdef", is_final: "Final" });
  assertEquals(checkFinal({ key: "m-0123456789abcdef", is_final: "Delete" }), { error: "is_final_must_be_Final_Purana_or_Pata_nahi" });
  assertEquals(checkFinal({ key: "x", is_final: "Final" }), { error: "key_required" });
});

Deno.test("writeFinal updates only is_final on a work_item row, never inserts", async () => {
  const calls: unknown[] = [];
  const chain = { update(v: unknown) { calls.push(["update", v]); return chain; }, eq(c: string, v: string) { calls.push(["eq", c, v]); return chain; }, select() { return Promise.resolve({ data: [{ id: "1" }], error: null }); }, insert() { throw new Error("no insert"); } };
  const db = { from(t: string) { calls.push(["from", t]); return chain; } };
  assertEquals(await writeFinal(db, { key: "m-0123456789abcdef", is_final: "Purana" }), { ok: true });
  assertEquals(calls[0], ["from", "project_hub"]);
  const upd = calls[1] as [string, Record<string, unknown>];
  assertEquals(Object.keys(upd[1]).sort(), ["is_final", "updated_at"]);
  assert(calls.some((c) => JSON.stringify(c) === JSON.stringify(["eq", "type", "work_item"])));
});
