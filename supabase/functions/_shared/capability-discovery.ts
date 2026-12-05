// CONTINUOUS AI-WORLD DISCOVERY — reads the providers' own model catalogs
// (not news or marketing) and turns them into structured candidates:
//   Gemini    GET /v1beta/models            (key: GEMINI_API_KEY)
//   Anthropic GET /v1/models                (key: ANTHROPIC_API_KEY)
//   OpenAI    GET /v1/models                (key: OPENAI_API_KEY)
//   OpenRouter GET /api/v1/models           (public; pricing, context, free tier)
// Discovery never changes routing. New models enter model_registry as
// 'discovered' and capability_discovery_candidates; configured ones are queued
// for controlled evaluation. Only evaluation + governed adoption can move a
// model into production routing. A registered model the provider stops listing
// for two consecutive runs is retired (never routed to again).

import { modelRef } from "./resource-identity.ts";

// deno-lint-ignore no-explicit-any
type Db = any;

export interface DiscoveredModel {
  provider: string;
  model: string;
  displayName?: string;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  costInPerMtok?: number | null;
  costOutPerMtok?: number | null;
  freeTier?: boolean | null;
  source: string;
}

const NON_TEXT = /(embed|embedding|aqa|imagen|veo|tts|image|audio|live|vision-only|robotics|computer-use|learnlm|whisper|dall-e|moderation|transcribe|realtime|search|davinci|babbage|codex-mini|lyria|gemma-3n)/i;

export function parseGeminiModels(body: unknown): DiscoveredModel[] {
  const models = (body as { models?: unknown[] })?.models ?? [];
  const out: DiscoveredModel[] = [];
  for (const m of models as Array<Record<string, unknown>>) {
    const name = String(m.name ?? "").replace(/^models\//, "");
    const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods.map(String) : [];
    if (!name || !methods.includes("generateContent") || NON_TEXT.test(name)) continue;
    out.push({ provider: "gemini", model: name, displayName: String(m.displayName ?? name), contextWindow: Number(m.inputTokenLimit) || null, maxOutputTokens: Number(m.outputTokenLimit) || null, source: "provider_api:gemini" });
  }
  return out;
}

/**
 * Speech resources a provider lists. They are not text models, so they never
 * enter the text evaluation path; they are registered per capability in
 * fkaios_resource_capabilities instead (discovery is not trust: lifecycle
 * starts at 'discovered').
 */
export interface DiscoveredSpeechResource { capability: "speech_to_text" | "text_to_speech"; provider: string; model: string; displayName: string }

export function parseGeminiSpeechModels(body: unknown): DiscoveredSpeechResource[] {
  const models = (body as { models?: unknown[] })?.models ?? [];
  const out: DiscoveredSpeechResource[] = [];
  for (const m of models as Array<Record<string, unknown>>) {
    const name = String(m.name ?? "").replace(/^models\//, "");
    const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods.map(String) : [];
    if (!name || !methods.includes("generateContent")) continue;
    if (/tts/i.test(name)) out.push({ capability: "text_to_speech", provider: "gemini", model: name, displayName: String(m.displayName ?? name) });
    // Gemini Flash text models accept audio input: each is a speech_to_text
    // candidate (tested before use like any other discovered resource).
    else if (/^gemini-.*flash/i.test(name) && !NON_TEXT.test(name)) out.push({ capability: "speech_to_text", provider: "gemini", model: name, displayName: `${String(m.displayName ?? name)} (audio input)` });
  }
  return out;
}

export function parseAnthropicModels(body: unknown): DiscoveredModel[] {
  const data = (body as { data?: unknown[] })?.data ?? [];
  return (data as Array<Record<string, unknown>>)
    .filter((m) => typeof m.id === "string")
    .map((m) => ({ provider: "anthropic", model: String(m.id), displayName: String(m.display_name ?? m.id), source: "provider_api:anthropic" }));
}

export function parseOpenAIModels(body: unknown): DiscoveredModel[] {
  const data = (body as { data?: unknown[] })?.data ?? [];
  return (data as Array<Record<string, unknown>>)
    .map((m) => String(m.id ?? ""))
    .filter((id) => /^(gpt-|o\d)/.test(id) && !NON_TEXT.test(id) && !/-\d{4}-\d{2}-\d{2}$/.test(id))
    .map((id) => ({ provider: "openai", model: id, source: "provider_api:openai" }));
}

/** A local OpenAI-compatible server (Ollama, llama.cpp, vLLM): every listed model is free of API cost. */
export function parseSelfHostedModels(body: unknown): DiscoveredModel[] {
  const data = (body as { data?: unknown[] })?.data ?? [];
  return (data as Array<Record<string, unknown>>)
    .map((m) => String(m.id ?? ""))
    .filter((id) => id && !/(embed|embedding|rerank|whisper|tts)/i.test(id))
    .map((id) => ({ provider: "self_hosted", model: id, source: "provider_api:self_hosted", freeTier: true, costInPerMtok: 0, costOutPerMtok: 0 }));
}

/**
 * Groq (OpenAI-compatible model list). Groq's free tier limits requests and tokens PER MODEL, so every
 * text model listed is extra free capacity with the same key: when one model hits its limit the router
 * moves to the next instead of stopping the work (28 Oct 2026).
 */
export function parseGroqModels(body: unknown): DiscoveredModel[] {
  const data = (body as { data?: unknown[] })?.data ?? [];
  return (data as Array<Record<string, unknown>>)
    .filter((m) => typeof m.id === "string" && m.active !== false)
    .map((m) => ({ id: String(m.id), ctx: Number(m.context_window) || null, maxOut: Number(m.max_completion_tokens) || null }))
    .filter((m) => !NON_TEXT.test(m.id) && !/(whisper|tts|guard|safeguard|playai|orpheus|distil|embed|compound)/i.test(m.id))
    .map((m) => ({ provider: "groq", model: m.id, contextWindow: m.ctx, maxOutputTokens: m.maxOut, costInPerMtok: 0, costOutPerMtok: 0, freeTier: true, source: "provider_api:groq" }));
}

/** OpenRouter prices are USD per token as strings; we store USD per 1M tokens. */
export function parseOpenRouterModels(body: unknown, limit = 40): DiscoveredModel[] {
  const data = (body as { data?: unknown[] })?.data ?? [];
  const out: DiscoveredModel[] = [];
  for (const m of data as Array<Record<string, unknown>>) {
    const id = String(m.id ?? "");
    const pricing = (m.pricing ?? {}) as Record<string, unknown>;
    const pin = Number(pricing.prompt), pout = Number(pricing.completion);
    const free = pin === 0 && pout === 0;
    // Only free models are tracked from this catalog: they are the capacity
    // FKAIOS could add at zero cost (an OpenRouter key is all that is missing).
    if (!id || !free || NON_TEXT.test(id)) continue;
    const top = (m.top_provider ?? {}) as Record<string, unknown>;
    out.push({ provider: "openrouter", model: id, displayName: String(m.name ?? id), contextWindow: Number(m.context_length) || null, maxOutputTokens: Number(top.max_completion_tokens) || null, costInPerMtok: 0, costOutPerMtok: 0, freeTier: true, source: "provider_api:openrouter" });
    if (out.length >= limit) break;
  }
  return out;
}

/** Evaluation priority: stable before preview/experimental, newer families first, flash/lite (cheap, high quota) before pro. */
export function evaluationPriority(model: string): number {
  let p = 50;
  if (/preview|exp|experimental/i.test(model)) p -= 15;
  const v = /(\d+(?:\.\d+)?)/.exec(model);
  if (v) p += Math.min(20, Math.round(Number(v[1]) * 4));
  if (/flash-lite|lite|mini|haiku/i.test(model)) p += 8;
  else if (/flash/i.test(model)) p += 6;
  if (/pro|opus/i.test(model)) p -= 3;
  return Math.max(1, Math.min(99, p));
}

interface ProviderListing { provider: string; ok: boolean; models: DiscoveredModel[]; speech?: DiscoveredSpeechResource[]; error?: string }

async function fetchJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return await res.json();
}

async function listProviders(env: (k: string) => string | undefined): Promise<ProviderListing[]> {
  const jobs: Array<Promise<ProviderListing>> = [];
  const gem = env("GEMINI_API_KEY");
  if (gem) jobs.push((async () => {
    const all: DiscoveredModel[] = [];
    const speech: DiscoveredSpeechResource[] = [];
    let token = "";
    for (let page = 0; page < 5; page++) {
      const body = await fetchJson(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`, { "x-goog-api-key": gem }) as { nextPageToken?: string };
      all.push(...parseGeminiModels(body));
      speech.push(...parseGeminiSpeechModels(body));
      token = body.nextPageToken ?? "";
      if (!token) break;
    }
    return { provider: "gemini", ok: true, models: all, speech };
  })().catch((e) => ({ provider: "gemini", ok: false, models: [], error: String(e) })));
  const ant = env("ANTHROPIC_API_KEY");
  if (ant) jobs.push(fetchJson("https://api.anthropic.com/v1/models?limit=100", { "x-api-key": ant, "anthropic-version": "2023-06-01" })
    .then((b) => ({ provider: "anthropic", ok: true, models: parseAnthropicModels(b) }))
    .catch((e) => ({ provider: "anthropic", ok: false, models: [], error: String(e) })));
  const oai = env("OPENAI_API_KEY");
  if (oai) jobs.push(fetchJson("https://api.openai.com/v1/models", { Authorization: `Bearer ${oai}` })
    .then((b) => ({ provider: "openai", ok: true, models: parseOpenAIModels(b) }))
    .catch((e) => ({ provider: "openai", ok: false, models: [], error: String(e) })));
  const local = (env("SELF_HOSTED_LLM_BASE_URL") ?? "").replace(/\/+$/, "");
  if (local) {
    const key = env("SELF_HOSTED_LLM_API_KEY");
    jobs.push(fetchJson(`${local}/models`, key ? { Authorization: `Bearer ${key}` } : {})
      .then((b) => ({ provider: "self_hosted", ok: true, models: parseSelfHostedModels(b) }))
      .catch((e) => ({ provider: "self_hosted", ok: false, models: [], error: String(e) })));
  }
  const groq = env("GROQ_API_KEY");
  if (groq) jobs.push(fetchJson("https://api.groq.com/openai/v1/models", { Authorization: `Bearer ${groq}` })
    .then((b) => ({ provider: "groq", ok: true, models: parseGroqModels(b) }))
    .catch((e) => ({ provider: "groq", ok: false, models: [], error: String(e) })));
  jobs.push(fetchJson("https://openrouter.ai/api/v1/models", {})
    .then((b) => ({ provider: "openrouter", ok: true, models: parseOpenRouterModels(b) }))
    .catch((e) => ({ provider: "openrouter", ok: false, models: [], error: String(e) })));
  return await Promise.all(jobs);
}

/** Access state from the runtime: key present, and whether the provider is known to be out of credit. */
async function accessStates(db: Db, env: (k: string) => string | undefined): Promise<Record<string, string>> {
  const { data } = await db.from("provider_health_state").select("provider,failure_category,status");
  const noCredit = new Set(((data ?? []) as Array<{ provider: string; failure_category: string | null; status: string }>)
    .filter((h) => h.failure_category === "credit_exhaustion" && h.status !== "available").map((h) => h.provider));
  const key: Record<string, string> = { gemini: "GEMINI_API_KEY", anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY", openrouter: "OPENROUTER_API_KEY", groq: "GROQ_API_KEY", self_hosted: "SELF_HOSTED_LLM_BASE_URL" };
  const out: Record<string, string> = {};
  for (const [p, k] of Object.entries(key)) out[p] = !env(k) ? "no_credential" : noCredit.has(p) ? "no_credit" : "configured";
  return out;
}

export interface DiscoveryReport {
  providers: Array<{ provider: string; ok: boolean; listed: number; error?: string }>;
  newModels: string[];
  retired: string[];
  queued: string[];
}

export const MAX_ACTIVE_TESTS = 3;

/** Pure: does this registry row need a (re-)evaluation on the current golden-suite version? */
export function needsEvaluation(lifecycle: string, metadata: unknown, suiteVersion: number): boolean {
  if (lifecycle === "discovered" || lifecycle === "available") return true;
  if (lifecycle !== "verified") return false;
  const last = String(((metadata ?? {}) as { last_eval?: { suite?: string } }).last_eval?.suite ?? "");
  const v = Number(last.split("@")[1] ?? NaN);
  return !Number.isFinite(v) || v < suiteVersion;
}

/** Pure: does an earlier queue row stop a new test? Only an open test, or a finished one on this suite version. */
export function blocksRequeue(status: string, evidence: unknown, suiteVersion: number): boolean {
  if (status === "queued" || status === "running") return true;
  const v = Number(((evidence ?? {}) as { progress?: { suite_version?: number } }).progress?.suite_version ?? 1);
  return v >= suiteVersion;
}
export const QUOTA_RETRY_HOURS = 6;

/**
 * Cool-down after "candidate quota/capacity exhausted" cancellations grows with
 * each one in the last 14 days (6h, 12h, 24h ... capped at 7 days). Two preview
 * models with no free quota were re-queued every day from 19 Nov to 5 Dec and
 * held the only free test slot, so no other model was ever tested.
 */
export function quotaCooldownHours(recentQuotaCancels: number): number {
  if (recentQuotaCancels <= 0) return 0;
  return Math.min(QUOTA_RETRY_HOURS * 2 ** (recentQuotaCancels - 1), 7 * 24);
}

/**
 * A test left 'running' with an expired lease after its last allowed attempt is
 * never claimed again (the claim RPC needs attempt < max_attempts), yet it still
 * counts as active and blocks a slot. Two such tests (leases expired 19 and 22
 * Nov) held 2 of the 3 slots. These are closed as failed, with the reason.
 */
export function isOrphanedTest(t: { status: string; lease_expires_at: string | null; attempt: number; max_attempts: number }, now: Date): boolean {
  return t.status === "running" && !!t.lease_expires_at && Date.parse(t.lease_expires_at) < now.getTime() && t.attempt >= t.max_attempts;
}

export async function runCapabilityDiscovery(db: Db, env: (k: string) => string | undefined = (k) => Deno.env.get(k), now = new Date()): Promise<DiscoveryReport> {
  const listings = await listProviders(env);
  const access = await accessStates(db, env);
  const report: DiscoveryReport = { providers: [], newModels: [], retired: [], queued: [] };
  const { data: existingRows } = await db.from("model_registry").select("model,provider,resource_ref,lifecycle_state,metadata,source");
  const existing = new Map(((existingRows ?? []) as Array<Record<string, unknown>>).map((r) => [String(r.resource_ref), r]));

  for (const listing of listings) {
    report.providers.push({ provider: listing.provider, ok: listing.ok, listed: listing.models.length, error: listing.error });
    if (!listing.ok) continue;
    for (const sp of listing.speech ?? []) {
      const ref = modelRef(sp.provider, sp.model);
      const { data: known } = await db.from("fkaios_resource_capabilities").select("id,metadata").eq("capability", sp.capability).eq("resource_ref", ref).maybeSingle();
      if (!known) {
        const { error } = await db.from("fkaios_resource_capabilities").insert({
          capability: sp.capability, resource_ref: ref, provider: sp.provider, display_name: sp.displayName,
          tier: "free_external", credential_ref: "GEMINI_API_KEY", privacy_class: "external",
          cost_model: { api_usd: 0, note: "free tier where the provider offers one; quota-limited" },
          operations: sp.capability === "text_to_speech" ? ["synthesize", "voice_selection"] : ["transcribe"],
          lifecycle_state: "discovered", source: `provider_api:${sp.provider}`, metadata: { first_seen_at: now.toISOString(), last_seen_at: now.toISOString() },
        });
        if (!error) report.newModels.push(`${ref} (${sp.capability})`);
      } else {
        await db.from("fkaios_resource_capabilities").update({ metadata: { ...((known.metadata as Record<string, unknown>) ?? {}), last_seen_at: now.toISOString() }, updated_at: now.toISOString() }).eq("id", known.id);
      }
    }
    const seen = new Set<string>();
    for (const m of listing.models) {
      const ref = modelRef(m.provider, m.model);
      seen.add(ref);
      const row = existing.get(ref);
      const common = {
        context_window: m.contextWindow ?? null, max_output_tokens: m.maxOutputTokens ?? null,
        access_state: access[m.provider] ?? "unknown", last_seen_at: now.toISOString(), updated_at: now.toISOString(),
        ...(m.costInPerMtok != null ? { cost_in_per_mtok: m.costInPerMtok, cost_out_per_mtok: m.costOutPerMtok } : {}),
        ...(m.freeTier != null ? { free_tier: m.freeTier } : {}),
      };
      if (!row) {
        const { error } = await db.from("model_registry").insert({
          model: m.model, provider: m.provider, available: access[m.provider] === "configured", lifecycle_state: "discovered",
          source: m.source, notes: `Discovered from ${m.source} on ${now.toISOString().slice(0, 10)}. Not routed until evaluated and adopted.`,
          metadata: { display_name: m.displayName ?? m.model, missing_count: 0 }, ...common,
        });
        if (!error) report.newModels.push(ref);
      } else {
        const meta: Record<string, unknown> = { ...((row.metadata as Record<string, unknown>) ?? {}), missing_count: 0, display_name: m.displayName ?? m.model };
        if (row.lifecycle_state === "retired") meta.reappeared_at = now.toISOString();
        await db.from("model_registry").update({ ...common, metadata: meta }).eq("resource_ref", ref);
      }
      const candidateMeta = { context_window: m.contextWindow ?? null, max_output_tokens: m.maxOutputTokens ?? null, free_tier: m.freeTier ?? null, access_state: access[m.provider] ?? "unknown" };
      const accessStatus = access[m.provider] === "configured" ? "eligible" : "blocked";
      const { data: cand } = await db.from("capability_discovery_candidates").select("id,status").eq("resource_key", ref).maybeSingle();
      if (!cand) {
        await db.from("capability_discovery_candidates").insert({ resource_key: ref, candidate_type: "model", provider: m.provider, model: m.model, source: m.source, status: accessStatus, metadata: candidateMeta });
      } else {
        // Evaluation outcomes (testing/verified/rejected) are never overwritten by a re-listing.
        const status = ["discovered", "eligible", "blocked"].includes(String(cand.status)) ? accessStatus : cand.status;
        await db.from("capability_discovery_candidates").update({ status, last_seen_at: now.toISOString(), metadata: candidateMeta }).eq("id", cand.id);
      }
    }
    // Retirement: registered models of this provider that the provider's own
    // catalog no longer lists, two runs in a row.
    for (const [ref, row] of existing) {
      if (row.provider !== listing.provider || seen.has(ref) || row.lifecycle_state === "retired" || row.lifecycle_state === "degraded") continue;
      const meta = { ...((row.metadata as Record<string, unknown>) ?? {}) };
      const missing = Number(meta.missing_count ?? 0) + 1;
      meta.missing_count = missing;
      if (missing >= 2 && ["adopted", "monitored"].includes(String(row.lifecycle_state))) {
        // Production routing depends on it: never silently retire. Degrade it
        // (still routable by its policy, health decides per call) and let the
        // adoption/rollback process replace it with evidence.
        if (row.lifecycle_state !== "degraded") {
          await db.from("model_registry").update({ lifecycle_state: "degraded", metadata: meta,
            blocked_reason: `In production routing but no longer listed by the ${listing.provider} model API (checked ${missing} times, last ${now.toISOString()}). Replacement needed.`, updated_at: now.toISOString() }).eq("resource_ref", ref);
          report.retired.push(`${ref} (degraded: in production routing)`);
        }
      } else if (missing >= 2) {
        await db.from("model_registry").update({ lifecycle_state: "retired", retired_at: now.toISOString(), available: false, metadata: meta,
          blocked_reason: `No longer listed by the ${listing.provider} model API (checked ${missing} times, last ${now.toISOString()}).`, updated_at: now.toISOString() }).eq("resource_ref", ref);
        report.retired.push(ref);
      } else {
        await db.from("model_registry").update({ metadata: meta, updated_at: now.toISOString() }).eq("resource_ref", ref);
      }
    }
  }

  // Close orphaned tests first so they stop holding slots (see isOrphanedTest).
  const { data: runningTests } = await db.from("capability_test_queue").select("id,status,lease_expires_at,attempt,max_attempts").eq("status", "running");
  for (const t of ((runningTests ?? []) as Array<{ id: string; status: string; lease_expires_at: string | null; attempt: number; max_attempts: number }>).filter((x) => isOrphanedTest(x, now))) {
    await db.from("capability_test_queue").update({ status: "failed", last_error: "lease expired after the last allowed attempt; closed by discovery", completed_at: now.toISOString(), lease_owner: null, lease_expires_at: null }).eq("id", t.id).eq("status", "running");
  }

  // Controlled evaluation: queue configured, not-yet-evaluated models, a few at a time.
  const { count: active } = await db.from("capability_test_queue").select("id", { count: "exact", head: true }).in("status", ["queued", "running"]);
  let slots = Math.max(0, MAX_ACTIVE_TESTS - (active ?? 0));
  if (slots > 0) {
    const { data: candidates } = await db.from("capability_discovery_candidates").select("id,resource_key,model,status")
      .eq("status", "eligible").eq("candidate_type", "model");
    // A model counts as untested when it was never evaluated, or when it was
    // verified on an older version of the golden suite (fkaios_core v1 had one
    // case for several classes; its verdicts are not evidence on v2).
    const { data: suiteRow } = await db.from("fkaios_eval_cases").select("suite_version").eq("suite", "fkaios_core").eq("active", true)
      .order("suite_version", { ascending: false }).limit(1).maybeSingle();
    const suiteVersion = Number(suiteRow?.suite_version ?? 1);
    const { data: registry } = await db.from("model_registry").select("resource_ref,lifecycle_state,metadata").in("lifecycle_state", ["discovered", "available", "verified"]);
    const untested = new Set(((registry ?? []) as Array<{ resource_ref: string; lifecycle_state: string; metadata: unknown }>)
      .filter((r) => needsEvaluation(r.lifecycle_state, r.metadata, suiteVersion)).map((r) => r.resource_ref));
    const ranked = ((candidates ?? []) as Array<{ id: string; resource_key: string; model: string }>)
      .filter((c) => untested.has(c.resource_key))
      .sort((a, b) => evaluationPriority(b.model) - evaluationPriority(a.model));
    for (const c of ranked) {
      if (slots <= 0) break;
      const { data: prior } = await db.from("capability_test_queue").select("id,status,evidence").eq("candidate_id", c.id).eq("benchmark_suite", "fkaios_core").in("status", ["queued", "running", "passed", "failed"]);
      if (((prior ?? []) as Array<{ status: string; evidence: unknown }>).some((t) => blocksRequeue(t.status, t.evidence, suiteVersion))) continue; // evaluated on this suite version already
      // A test cancelled because the candidate's own quota/capacity was exhausted
      // is retried after a cool-down, not every hour (it would hold the executor
      // for 5 ticks each time and delay every other candidate).
      const { data: quotaCancels } = await db.from("capability_test_queue").select("completed_at").eq("candidate_id", c.id).eq("status", "cancelled")
        .like("last_error", "candidate quota/capacity exhausted%").gte("completed_at", new Date(now.getTime() - 14 * 86400_000).toISOString()).order("completed_at", { ascending: false });
      const qc = (quotaCancels ?? []) as Array<{ completed_at: string }>;
      if (qc.length && Date.parse(qc[0].completed_at) > now.getTime() - quotaCooldownHours(qc.length) * 3600_000) continue;
      const { error } = await db.from("capability_test_queue").insert({ candidate_id: c.id, benchmark_suite: "fkaios_core", priority: evaluationPriority(c.model), status: "queued" });
      if (!error) {
        slots--;
        report.queued.push(c.resource_key);
        await db.from("model_registry").update({ lifecycle_state: "testing", updated_at: now.toISOString() }).eq("resource_ref", c.resource_key).in("lifecycle_state", ["discovered", "available"]);
        await db.from("capability_discovery_candidates").update({ status: "testing", last_test_enqueued_at: now.toISOString() }).eq("id", c.id);
      }
    }
  }
  return report;
}

export const DISCOVERY_INTERVAL_MIN = 60;

/** Runs discovery at most once per interval; the run itself is recorded as a discovery evidence step. */
export async function runDiscoveryIfDue(db: Db, now = new Date()): Promise<DiscoveryReport | { skipped: string }> {
  const { data: last } = await db.from("fkaios_execution_steps").select("created_at").eq("step_kind", "discovery")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (last?.created_at && now.getTime() - new Date(last.created_at).getTime() < DISCOVERY_INTERVAL_MIN * 60_000) {
    return { skipped: `last discovery at ${last.created_at}` };
  }
  const started = Date.now();
  // Claim the interval first so overlapping ticks do not both run discovery.
  const { data: step } = await db.from("fkaios_execution_steps").insert({
    step_kind: "discovery", resource_ref: "tool:fkaios:capability-discovery", tool_ref: "tool:fkaios:capability-discovery",
    started_at: new Date(started).toISOString(), outcome: "attempted",
  }).select("id").single();
  try {
    const report = await runCapabilityDiscovery(db, (k) => Deno.env.get(k), now);
    await db.from("fkaios_execution_steps").update({
      outcome: "completed", finished_at: new Date().toISOString(), duration_ms: Date.now() - started,
      selection: { providers: report.providers, new_models: report.newModels, retired: report.retired, queued: report.queued },
    }).eq("id", step?.id);
    return report;
  } catch (err) {
    await db.from("fkaios_execution_steps").update({ outcome: "failed", finished_at: new Date().toISOString(), duration_ms: Date.now() - started, error: err instanceof Error ? err.message : String(err) }).eq("id", step?.id);
    throw err;
  }
}
