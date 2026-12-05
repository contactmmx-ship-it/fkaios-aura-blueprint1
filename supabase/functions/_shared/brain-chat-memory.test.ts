import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { chatTitle, chatTranscript, isMemorableQuestion, memorableTurns, redactIds, writeChatMemory, CHAT_PROJECT_REF } from "./brain-chat-memory.ts";

Deno.test("trivial and test questions are not remembered", () => {
  for (const q of ["hi", "HELLO", "what can you do", "What can you do?", "WHAT IS THE CAPITAL OF INDIA", "capital to india", "seed the database", "\"seed the database\"", "now is it ok"]) {
    assertEquals(isMemorableQuestion(q), false, q);
  }
});

Deno.test("real business questions are remembered", () => {
  assert(isMemorableQuestion("Should we expand Acme Foods to Pune?"));
  assert(isMemorableQuestion("Acme dealer scheme kya hai?"));
});

Deno.test("credential-looking messages are never remembered", () => {
  assertEquals(isMemorableQuestion('supabase secrets set AI_MODEL=llama for the dealer app'), false);
  assertEquals(isMemorableQuestion("my api key for the dealer portal is here"), false);
  assertEquals(isMemorableQuestion("use token sk-abcdefghijklmnop1234 for billing"), false);
});

Deno.test("long numbers and PAN-like ids are masked", () => {
  const out = redactIds("card 4111 1111 1111 1111 and id ABCDE1234F, fee ₹12 lakh");
  assert(!out.includes("4111"));
  assert(!out.includes("ABCDE1234F"));
  assert(out.includes("₹12 lakh"));
});

Deno.test("turns pair question with the following reply and skip junk", () => {
  const turns = memorableTurns([
    { role: "user", content: "hi" }, { role: "assistant", content: "Hello!" },
    { role: "user", content: "Should we expand Acme Foods to Pune?", created_at: "2026-12-05T10:00:00Z" },
    { role: "assistant", content: "Pune makes sense if unit economics hold." },
    { role: "user", content: "Revenue plan for Acme next quarter" }, // no reply yet
  ]);
  assertEquals(turns.length, 1);
  assertEquals(turns[0].q, "Should we expand Acme Foods to Pune?");
  const text = chatTranscript(turns, "2026-12-05");
  assert(text.includes("**Founder (2026-12-05):** Should we expand Acme Foods to Pune?"));
  assert(text.includes("**FK Brain:** Pune makes sense"));
  assertEquals(chatTitle(turns, "2026-12-05"), "Brain Chat: Should we expand Acme Foods to Pune? (2026-12-05)");
});

// Minimal fake of the supabase query builder for writeChatMemory.
function fakeDb(conv: any, msgs: any[], prev: any = null) {
  const calls: { table: string; op: string; payload?: any }[] = [];
  const builder = (table: string) => {
    const q: any = { _op: "select" };
    q.select = () => q; q.eq = () => q; q.order = () => q; q.limit = () => q; q.in = () => q;
    q.maybeSingle = async () => ({ data: table === "brain_conversations" ? conv : table === "fkaios_knowledge_sources" ? prev : null });
    q.single = async () => ({ data: { id: "src-1" }, error: null });
    q.insert = (payload: any) => { calls.push({ table, op: "insert", payload }); return Object.assign(Promise.resolve({ error: null }), q); };
    q.update = (payload: any) => { calls.push({ table, op: "update", payload }); return q; };
    q.delete = () => { calls.push({ table, op: "delete" }); return q; };
    q.then = (res: any) => res({ data: table === "brain_messages" ? msgs : null, error: null });
    return q;
  };
  return { db: { from: builder }, calls };
}

Deno.test("writeChatMemory writes one B01 source with pages", async () => {
  const { db, calls } = fakeDb({ id: "c1", title: "New Session", created_at: "2026-12-05T09:00:00Z" }, [
    { role: "user", content: "Should we expand Acme Foods to Pune?", created_at: "2026-12-05T10:00:00Z" },
    { role: "assistant", content: "Yes, if unit economics hold." },
  ]);
  const r = await writeChatMemory(db, "c1");
  assertEquals(r.error, undefined);
  assertEquals(r.turns, 1);
  const src = calls.find((c) => c.table === "fkaios_knowledge_sources" && c.op === "insert")!;
  assertEquals(src.payload.project_ref, CHAT_PROJECT_REF);
  assertEquals(src.payload.source_kind, "conversation");
  assertEquals(src.payload.storage_path, "brain-chat/c1");
  const pages = calls.find((c) => c.table === "fkaios_knowledge_pages" && c.op === "insert")!;
  assert(pages.payload.length >= 1 && pages.payload[0].text.includes("Acme Foods"));
});

Deno.test("writeChatMemory skips the internal monologue and junk-only chats", async () => {
  const mono = fakeDb({ id: "m", title: "Founder Brain Internal Monologue", created_at: "2026-09-22" }, []);
  assertEquals((await writeChatMemory(mono.db, "m")).skipped, "internal monologue");
  const junk = fakeDb({ id: "j", title: "HI", created_at: "2026-06-27" }, [{ role: "user", content: "HI" }, { role: "assistant", content: "Hello" }]);
  const r = await writeChatMemory(junk.db, "j");
  assertEquals(r.skipped, "nothing memorable");
  assertEquals(junk.calls.filter((c) => c.op === "insert").length, 0);
});
