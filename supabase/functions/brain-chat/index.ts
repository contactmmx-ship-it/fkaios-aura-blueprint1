// ONE BRAIN step 5 (5 Dec 2026): brain-chat is retired.
// It had no caller (the Brain Chat screen uses brain-engine, which now also writes the conversation into the
// shared recall — step 2). Kept as a stub so any forgotten caller gets a clear answer instead of a second,
// separate brain. The old implementation is in git history (before this commit) if it is ever needed again.
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey" };

Deno.serve((req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  return new Response(JSON.stringify({ error: "retired", message: "brain-chat is retired. Use brain-engine (action: message) — the one Brain Chat with shared memory.", use: "brain-engine" }), { status: 410, headers: { ...cors, "Content-Type": "application/json" } });
});
