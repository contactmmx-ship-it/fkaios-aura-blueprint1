// ONE BRAIN step 2 — Brain Chat messages into the shared recall (one memory).
// After every Brain Chat reply, the conversation's real founder turns (question + answer) are written as ONE
// knowledge-library source (project_ref B01, source_kind conversation). recall() / fkaios_memory_search already
// read that library, so Brain Chat, My Brain, Decision Engine and Self-Learning all remember what was said here.
// No new tables or columns: same writer pattern as the daily World Radar (W01).
// Not written: trivial/test turns ("hi", "what can you do", "capital of india", "seed the database"),
// turns that look like credentials or commands, and the internal-monologue conversation.
import { toPages } from "./world-digest.ts";
import { recallTerms } from "./brain-recall.ts";

type Db = any;
export const CHAT_PROJECT_REF = "B01";
export const CHAT_BRAND = "Brain Chat";
export const MAX_TURNS = 60;
const MONOLOGUE_TITLE = "Founder Brain Internal Monologue";

export interface ChatMsg { role: string; content: string; created_at?: string }
export interface ChatTurn { q: string; a: string; at?: string }

const TRIVIAL = /^(hi+|hello+|hey|ok(ay)?|thanks?|thank you|test(ing)?|now is it ok|how (do )?you work|what (can|do) you do\??|what you can do|seed the +database|(what is |do (you|upu) know )?(the )?capital (of|to) india\s*\??)$/i;
const SECRETISH = /(secrets? set\b|api[_ -]?key|password|passwd|\botp\b|bearer\s+[a-z0-9._-]{12,}|\b(sk|gsk|pk|rk)[-_][a-z0-9]{12,}|AIza[0-9a-z_-]{20,}|eyJ[a-z0-9_-]{20,}\.)/i;

/** Pure: mask long digit runs (card/account/Aadhaar-like) and PAN-like ids before anything is stored. */
export function redactIds(text: string): string {
  return String(text ?? "")
    .replace(/\b(?:\d[ -]?){12,19}\b/g, "[number removed]")
    .replace(/\b[A-Z]{5}[0-9]{4}[A-Z]\b/g, "[id removed]");
}

/** Pure: is this founder message worth remembering? */
export function isMemorableQuestion(q: string): boolean {
  const s = String(q ?? "").trim().replace(/^["']|["']$/g, "").trim();
  if (s.length < 12 || TRIVIAL.test(s)) return false;
  if (SECRETISH.test(s)) return false;
  return recallTerms(s).length >= 2;
}

/** Pure: pair founder questions with the reply that follows; keep memorable turns only (newest MAX_TURNS). */
export function memorableTurns(msgs: ChatMsg[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role !== "user") continue;
    const next = msgs[i + 1];
    const a = next && next.role === "assistant" ? next.content : "";
    if (!a) continue;
    if (!isMemorableQuestion(m.content)) continue;
    turns.push({ q: redactIds(m.content).slice(0, 2000), a: redactIds(a).slice(0, 6000), at: m.created_at });
  }
  return turns.slice(-MAX_TURNS);
}

/** Pure: the text written to the library. */
export function chatTranscript(turns: ChatTurn[], started: string): string {
  const lines = [`# Brain Chat with the founder (started ${started})`, ""];
  for (const t of turns) {
    lines.push(`**Founder${t.at ? ` (${t.at.slice(0, 10)})` : ""}:** ${t.q.replace(/\n+/g, " ")}`, "");
    lines.push(`**FK Brain:** ${t.a}`, "");
  }
  return lines.join("\n");
}

/** Pure: a readable, stable title from the first memorable question. */
export function chatTitle(turns: ChatTurn[], started: string): string {
  const first = (turns[0]?.q || "conversation").replace(/\s+/g, " ").replace(/^["']|["']$/g, "").trim();
  return `Brain Chat: ${first.length > 70 ? first.slice(0, 67) + "…" : first} (${started})`;
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Write (or replace) one conversation as one B01 source. Never throws; returns what happened. */
export async function writeChatMemory(db: Db, conversationId: string): Promise<{ sourceId: string | null; turns: number; skipped?: string; error?: string }> {
  try {
    const { data: conv } = await db.from("brain_conversations").select("id, title, created_at").eq("id", conversationId).maybeSingle();
    if (!conv) return { sourceId: null, turns: 0, skipped: "conversation not found" };
    if (conv.title === MONOLOGUE_TITLE) return { sourceId: null, turns: 0, skipped: "internal monologue" };
    const { data: msgs } = await db.from("brain_messages").select("role, content, created_at").eq("conversation_id", conversationId).order("created_at", { ascending: true }).limit(400);
    const turns = memorableTurns((msgs || []) as ChatMsg[]);
    const storagePath = `brain-chat/${conversationId}`;
    const { data: prev } = await db.from("fkaios_knowledge_sources").select("id, sha256").eq("project_ref", CHAT_PROJECT_REF).eq("storage_path", storagePath).maybeSingle();
    if (!turns.length) return { sourceId: prev?.id ?? null, turns: 0, skipped: "nothing memorable" };

    const started = String(conv.created_at || new Date().toISOString()).slice(0, 10);
    const text = chatTranscript(turns, started);
    const title = chatTitle(turns, started);
    const sha = await sha256Hex(`${CHAT_PROJECT_REF}|${conversationId}|${text}`);
    if (prev?.sha256 === sha) return { sourceId: prev.id, turns: turns.length };

    let sourceId: string | null = prev?.id ?? null;
    if (sourceId) {
      await db.from("fkaios_knowledge_pages").delete().eq("source_id", sourceId);
      await db.from("fkaios_knowledge_sources").update({ title, sha256: sha, ingestion_status: "ingesting", updated_at: new Date().toISOString() }).eq("id", sourceId);
    } else {
      const { data: src, error } = await db.from("fkaios_knowledge_sources").insert({
        title, author: "Founder + FK Brain", source_kind: "conversation", filename: `brain-chat-${conversationId}.md`, storage_bucket: "generated",
        storage_path: storagePath, provenance: "Brain Chat conversation (B01), written after each reply by brain-engine", sha256: sha, mime_type: "text/markdown",
        page_label_basis: "line_ranges", copyright_class: "owned", brand: CHAT_BRAND, project_ref: CHAT_PROJECT_REF, ingestion_status: "ingesting",
        ingestion_report: { domain: "brain_chat", conversation_id: conversationId, generated_by: "brain-chat-memory" },
      }).select("id").single();
      if (error || !src) return { sourceId: null, turns: turns.length, error: error?.message ?? "insert failed" };
      sourceId = src.id;
    }
    const rows = toPages(text).map((p, i) => ({ source_id: sourceId, pdf_page: i + 1, printed_label: `lines ${p.line_start}-${p.line_end}`, label_basis: "line_range",
      line_start: p.line_start, line_end: p.line_end, text: p.text, char_count: p.text.length, extraction: "plain_text", needs_ocr: false, completeness: "complete" }));
    const { error: pageErr } = await db.from("fkaios_knowledge_pages").insert(rows);
    await db.from("fkaios_knowledge_sources").update({ page_count: pageErr ? 0 : rows.length, ingestion_status: pageErr ? "failed" : "complete", updated_at: new Date().toISOString() }).eq("id", sourceId);
    return { sourceId, turns: turns.length, error: pageErr?.message };
  } catch (e) {
    return { sourceId: null, turns: 0, error: e instanceof Error ? e.message : String(e) };
  }
}
