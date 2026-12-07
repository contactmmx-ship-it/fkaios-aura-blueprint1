// memory-search — ONE BRAIN step 2 (28 Oct 2026). Lets the founder see and search the one memory
// (fkaios_knowledge_sources/pages: 622 ChatGPT work chats + future documents) from the Knowledge Vault tab.
// Same recall the brain uses (SQL fkaios_recall via _shared/brain-recall.ts). Signed-in users only.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { recallTerms, recallWithStatus, sourceLink } from '../_shared/brain-recall.ts';
import { checkDocument, sha256Hex, splitPages } from '../_shared/vault-document.ts';
import { checkFinal, checkTool, checkUpdate, readInbox, readRegister, recordToolApproval, writeFinal, writeMirrorUpdate } from '../_shared/mirror-bridge.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey, x-heartbeat-secret, x-mirror-bridge-secret' };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

function userId(auth: string | null): string | null {
  try { return JSON.parse(atob(auth!.slice(7).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub ?? null; } catch { return null; }
}

function signedIn(auth: string | null, supabaseUrl: string): boolean {
  if (!auth?.startsWith('Bearer ')) return false;
  try {
    const p = JSON.parse(atob(auth.slice(7).split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return p.iss === `${supabaseUrl}/auth/v1` && (!p.exp || p.exp > Date.now() / 1000);
  } catch { return false; }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  const url = Deno.env.get('SUPABASE_URL')!;
  // 29 Oct 2026: also the server-side heartbeat secret (same check as my-brain-engine), so retrieval acceptance
  // tests can run through this deployed service without a founder session. Read-only actions only.
  const hb = Deno.env.get('HEARTBEAT_SECRET');
  const serverTest = !!hb && req.headers.get('x-heartbeat-secret') === hb;
  // 5 Dec 2026 (bridge v1.1, founder approval): MIRROR's bridge gets its own secret and ONLY the mirror_* actions.
  // 7 Dec 2026 (founder approval): + mirror_register (read master register) and mirror_final (his Final/Purana tap).
  const mb = Deno.env.get('MIRROR_BRIDGE_SECRET');
  const mirrorBridge = !!mb && mb.length >= 24 && req.headers.get('x-mirror-bridge-secret') === mb;
  if (!serverTest && !mirrorBridge && !signedIn(req.headers.get('Authorization'), url)) return json({ error: 'Unauthorized' }, 401);
  try {
    const arguments_ = await req.json().catch(() => ({}));
    const { action = 'search', query = '' } = arguments_ as { action?: string; query?: string };
    const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    if (action === 'mirror_update' || action === 'mirror_tool' || action === 'mirror_inbox' || action === 'mirror_register' || action === 'mirror_final') {
      if (!mirrorBridge) return json({ error: 'mirror bridge only' }, 403);
      const b = arguments_ as Record<string, unknown>;
      if (action === 'mirror_inbox') return json(await readInbox(db));
      if (action === 'mirror_register') return json(await readRegister(db, b.brand));
      if (action === 'mirror_final') {
        const f = checkFinal(b);
        if ('error' in f) return json(f, 400);
        const r = await writeFinal(db, f);
        return json(r, r.ok ? 200 : (r.error === 'not_found' ? 404 : 500));
      }
      if (action === 'mirror_update') {
        const u = checkUpdate(b);
        if ('error' in u) return json(u, 400);
        const r = await writeMirrorUpdate(db, u);
        return json(r, r.ok ? 200 : 500);
      }
      const t = checkTool(b);
      if ('error' in t) return json(t, 400);
      const r = await recordToolApproval(db, t);
      return json(r, r.ok ? 200 : 500);
    }
    if (mirrorBridge && action !== 'search' && action !== 'browse') return json({ error: 'mirror bridge only' }, 403);
    // 5 Nov 2026: Knowledge Vault "Add Document" writes into this one memory, so the brain can use it at once.
    // Signed-in users only (never the server-test secret, which is read-only).
    if (action === 'add') {
      if (serverTest) return json({ error: 'read-only' }, 403);
      const b = arguments_ as Record<string, unknown>;
      const bad = checkDocument(b.title, b.content);
      if (bad) return json({ error: bad }, 400);
      const title = String(b.title).trim(), content = String(b.content);
      const brand = typeof b.brand === 'string' && b.brand.trim() ? b.brand.trim().slice(0, 80) : null;
      const sha = await sha256Hex(content);
      const { data: dup } = await db.from('fkaios_knowledge_sources').select('id,title').eq('sha256', sha).maybeSingle();
      if (dup) return json({ ok: true, duplicate: true, source_id: dup.id, title: dup.title, pages: 0 });
      const pages = splitPages(content);
      const { data: src, error: e1 } = await db.from('fkaios_knowledge_sources').insert({
        title, source_kind: 'document', filename: typeof b.filename === 'string' ? b.filename.slice(0, 200) : `vault-upload/${title.slice(0, 80)}.txt`,
        provenance: `Uploaded in Knowledge Vault on ${new Date().toISOString().slice(0, 10)} by signed-in user ${userId(req.headers.get('Authorization')) ?? 'unknown'}`,
        sha256: sha, mime_type: 'text/plain', page_count: pages.length, page_label_basis: 'line_ranges', copyright_class: 'owned',
        brand, project_ref: null, ingestion_status: 'complete', ingestion_report: { ingested_by: 'knowledge-vault', rollback: 'delete source by sha256' },
      }).select('id').single();
      if (e1 || !src) return json({ error: 'Could not save the document: ' + (e1?.message ?? 'unknown') }, 500);
      const { error: e2 } = await db.from('fkaios_knowledge_pages').insert(pages.map((p) => ({
        source_id: src.id, pdf_page: p.page, printed_label: `lines ${p.line_start}-${p.line_end}`, label_basis: 'line_range',
        line_start: p.line_start, line_end: p.line_end, text: p.text, char_count: p.text.length, extraction: 'plain_text', completeness: 'complete',
      })));
      if (e2) { await db.from('fkaios_knowledge_sources').delete().eq('id', src.id); return json({ error: 'Could not save the pages: ' + e2.message }, 500); }
      return json({ ok: true, source_id: src.id, title, pages: pages.length });
    }
    if (action === 'stats') {
      const [{ count: sources }, { count: pages }, { data: byProject }] = await Promise.all([
        db.from('fkaios_knowledge_sources').select('id', { count: 'exact', head: true }),
        db.from('fkaios_knowledge_pages').select('id', { count: 'exact', head: true }),
        db.rpc('fkaios_memory_projects'),
      ]);
      return json({ sources, pages, byProject: byProject || [] });
    }
    // 29 Oct 2026: browse + read, so the founder can SEE what the brain knows (AI World section,
    // recently added, a project's chats) instead of only a count and a search box.
    const body = arguments_ as Record<string, unknown>;
    if (action === 'browse') {
      const cols = 'id,title,project_ref,brand,created_at,page_count';
      const project = typeof body.project === 'string' ? body.project.slice(0, 10) : '';
      const [aiWorld, recent, list] = await Promise.all([
        db.from('fkaios_knowledge_sources').select(cols).eq('project_ref', 'W01').order('created_at', { ascending: false }).limit(60),
        db.from('fkaios_knowledge_sources').select(cols).not('title', 'like', 'ChatGPT chats index%').order('created_at', { ascending: false }).limit(15),
        project ? db.from('fkaios_knowledge_sources').select(cols).eq('project_ref', project).order('title').limit(300) : Promise.resolve({ data: [] }),
      ]);
      return json({ aiWorld: aiWorld.data || [], recent: recent.data || [], project: list.data || [] });
    }
    if (action === 'read') {
      const id = typeof body.source_id === 'string' ? body.source_id : '';
      if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'source_id required' }, 400);
      const [{ data: src }, { data: pages }] = await Promise.all([
        db.from('fkaios_knowledge_sources').select('id,title,project_ref,brand,created_at,page_count,storage_path,ingestion_report').eq('id', id).maybeSingle(),
        db.from('fkaios_knowledge_pages').select('pdf_page,text').eq('source_id', id).order('pdf_page').limit(40),
      ]);
      if (!src) return json({ error: 'not found' }, 404);
      const { storage_path: _p, ingestion_report: _r, ...source } = src as Record<string, unknown>;
      return json({ source: { ...source, source_url: sourceLink(src as any) ?? null }, pages: pages || [] });
    }
    const q = String(query).slice(0, 300);
    if (!recallTerms(q).length) return json({ results: [] });
    const found = await recallWithStatus(q, 8);
    // A failed search is not an empty memory: say so (shown in Knowledge Vault instead of "Nothing found").
    if (found.error) return json({ results: [], error: 'Memory search is busy right now — please search again in a moment.', detail: found.error.slice(0, 200) });
    return json({ results: found.items });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
