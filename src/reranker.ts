import crypto from "node:crypto";
import path from "node:path";
import { getNudgeDataDir, readJsonSafe, writeJsonAtomic } from "./storage.js";
import type { Capability, MatchResult, NudgeConfig, Stage2Engine } from "./types.js";

export interface Stage2Result {
  usedStage2: boolean;
  provider?: string;
  matches: MatchResult[];
}

interface RerankCacheEntry {
  ids: Array<{ id: string; reason: string }>;
  ts: number;
}

interface RerankCacheFile {
  entries: Record<string, RerankCacheEntry>;
}

interface EmbeddingCacheFile {
  model: string;
  vectors: Record<string, { hash: string; vec: number[] }>;
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

const DEFAULT_MODELS: Record<Exclude<Stage2Engine, "lexical" | "auto">, string> = {
  ollama: "qwen2.5:1.5b",
  gemini: "gemini-2.5-flash-lite",
  anthropic: "claude-3-5-haiku-latest",
  openai: "gpt-4o-mini",
};

const DEFAULT_OLLAMA_EMBED_MODEL = "nomic-embed-text";

function getRerankCachePath(): string {
  return path.join(getNudgeDataDir(), "cache", "rerank-cache.json");
}

function getEmbeddingCachePath(): string {
  return path.join(getNudgeDataDir(), "cache", "embeddings.json");
}

function hashKey(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex").slice(0, 20);
}

function resolveApiKey(engine: Exclude<Stage2Engine, "lexical" | "auto" | "ollama">, customEnv?: string): string | null {
  if (customEnv && process.env[customEnv]) return process.env[customEnv]!;
  switch (engine) {
    case "gemini":
      return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || null;
    case "anthropic":
      return process.env.ANTHROPIC_API_KEY || null;
    case "openai":
      return process.env.OPENAI_API_KEY || null;
  }
}

export async function probeOllama(baseUrl = "http://127.0.0.1:11434"): Promise<string[]> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/tags`, {
      signal: AbortSignal.timeout(350),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    return (data.models ?? []).map((m) => m.name ?? "").filter(Boolean);
  } catch {
    return [];
  }
}

export async function detectAvailableProviders(baseUrl?: string): Promise<{
  ollamaModels: string[];
  hasGemini: boolean;
  hasAnthropic: boolean;
  hasOpenAI: boolean;
}> {
  const ollamaModels = await probeOllama(baseUrl || "http://127.0.0.1:11434");
  return {
    ollamaModels,
    hasGemini: Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY),
    hasAnthropic: Boolean(process.env.ANTHROPIC_API_KEY),
    hasOpenAI: Boolean(process.env.OPENAI_API_KEY),
  };
}

function pickOllamaModel(models: string[], mode: "chat" | "embed"): string | null {
  if (models.length === 0) return null;
  if (mode === "embed") {
    return (
      models.find((m) => /embed|minilm|bge|mxbai|nomic/i.test(m)) ??
      null
    );
  }
  const chatModels = models.filter((m) => !/embed|minilm|bge|mxbai|nomic/i.test(m));
  return (
    chatModels.find((m) => /0\.5b|1b|1\.5b|2b|3b|mini|flash|nano|gemma3:1b|qwen2\.5|llama3\.2/i.test(m)) ??
    chatModels[0] ??
    null
  );
}

function buildJudgePrompt(userPrompt: string, candidates: MatchResult[]): string {
  const list = candidates
    .map((m, idx) => {
      const c = m.capability;
      const neg = c.negativeTriggers.length > 0 ? ` | NOT FOR: ${c.negativeTriggers.slice(0, 4).join(", ")}` : "";
      return `${idx + 1}. id="${c.id}" | kind=${c.kind} | name="${c.name}" | desc="${c.description.slice(0, 220)}"${neg}`;
    })
    .join("\n");

  return `You are a strict intent router for an AI coding assistant.
Decide which (if any) of the installed capabilities genuinely match the user's ACTUAL TASK INTENT.

Rules:
- Return EMPTY array [] if the user is just chatting, discussing meta-topics, reporting a bug in another tool, or if a candidate only shares an accidental keyword (e.g. "work everywhere" does NOT mean social cross-posting).
- Respect NOT FOR exclusions strictly.
- Return at most 3 best matches, ordered best-first.
- Respond ONLY with valid JSON: {"matches":[{"id":"<exact id from list>","reason":"<3-6 word reason>"}]}

User prompt:
${JSON.stringify(userPrompt.slice(0, 800))}

Candidates:
${list}`;
}

function parseJudgeJson(rawText: string, validIds: Set<string>): Array<{ id: string; reason: string }> | null {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;

  let parsed: { matches?: unknown };
  try {
    parsed = JSON.parse(cleaned.slice(start, end + 1)) as { matches?: unknown };
  } catch {
    return null;
  }

  if (!Array.isArray(parsed.matches)) return null;
  const out: Array<{ id: string; reason: string }> = [];
  const seen = new Set<string>();

  for (const item of parsed.matches) {
    if (!item || typeof item !== "object") continue;
    const id = String((item as Record<string, unknown>).id ?? "").trim();
    const reason = String((item as Record<string, unknown>).reason ?? "").trim().slice(0, 60);
    if (!id || !validIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, reason: reason || "semantic intent match" });
  }
  return out;
}

async function callOllamaChat(
  prompt: string,
  baseUrl: string,
  model: string,
  timeoutMs: number,
): Promise<string | null> {
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      format: "json",
      options: { temperature: 0, num_predict: 180 },
      messages: [{ role: "user", content: prompt }],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { message?: { content?: string } };
  return data.message?.content ?? null;
}

function cosineSim(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

async function fetchOllamaEmbeddings(
  inputs: string[],
  baseUrl: string,
  model: string,
  timeoutMs: number,
): Promise<number[][] | null> {
  const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/embed`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, input: inputs }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { embeddings?: number[][] };
  return Array.isArray(data.embeddings) ? data.embeddings : null;
}

async function rerankWithOllamaEmbed(
  userPrompt: string,
  candidates: MatchResult[],
  baseUrl: string,
  model: string,
  timeoutMs: number,
  maxHints: number,
): Promise<MatchResult[] | null> {
  const cachePath = getEmbeddingCachePath();
  let cache = readJsonSafe<EmbeddingCacheFile>(cachePath, { model, vectors: {} });
  if (cache.model !== model) {
    cache = { model, vectors: {} };
  }

  const missing: Capability[] = [];
  for (const m of candidates) {
    const cached = cache.vectors[m.capability.id];
    if (!cached || cached.hash !== m.capability.contentHash) {
      missing.push(m.capability);
    }
  }

  const textsToEmbed = [
    userPrompt.slice(0, 600),
    ...missing.map((c) => `${c.name}: ${c.description.slice(0, 320)} ${c.positiveTriggers.slice(0, 8).join(", ")}`),
  ];

  const vecs = await fetchOllamaEmbeddings(textsToEmbed, baseUrl, model, timeoutMs);
  if (!vecs || vecs.length !== textsToEmbed.length) return null;

  const queryVec = vecs[0]!;
  if (missing.length > 0) {
    for (let i = 0; i < missing.length; i++) {
      const cap = missing[i]!;
      cache.vectors[cap.id] = { hash: cap.contentHash, vec: vecs[i + 1]! };
    }
    try {
      writeJsonAtomic(cachePath, cache);
    } catch {
      // ignore cache errors
    }
  }

  const rescored: MatchResult[] = [];
  for (const m of candidates) {
    const capVec = cache.vectors[m.capability.id]?.vec;
    if (!capVec) continue;
    const sim = cosineSim(queryVec, capVec);
    // Cosine similarity >= 0.56 indicates genuine semantic alignment on standard embedding models
    if (sim < 0.56) continue;
    const blended = Number((sim * 0.72 + m.score * 0.28).toFixed(4));
    rescored.push({
      ...m,
      score: blended,
      confidence: blended >= 0.68 ? "auto" : "hint",
    });
  }

  rescored.sort((a, b) => b.score - a.score);
  return rescored.slice(0, maxHints);
}

async function callGemini(
  prompt: string,
  apiKey: string,
  model: string,
  baseUrl: string,
  timeoutMs: number,
): Promise<string | null> {
  const url = `${baseUrl.replace(/\/$/, "")}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: 200,
        responseMimeType: "application/json",
      },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  return data.candidates?.[0]?.content?.parts?.[0]?.text ?? null;
}

async function callAnthropic(
  prompt: string,
  apiKey: string,
  model: string,
  baseUrl: string,
  timeoutMs: number,
): Promise<string | null> {
  const url = `${baseUrl.replace(/\/$/, "")}/v1/messages`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: 200,
      temperature: 0,
      messages: [{ role: "user", content: prompt }],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { content?: Array<{ type?: string; text?: string }> };
  return data.content?.find((b) => b.type === "text")?.text ?? null;
}

async function callOpenAICompat(
  prompt: string,
  apiKey: string,
  model: string,
  baseUrl: string,
  timeoutMs: number,
): Promise<string | null> {
  const url = `${baseUrl.replace(/\/$/, "")}/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 200,
      response_format: { type: "json_object" },
      messages: [{ role: "user", content: prompt }],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return data.choices?.[0]?.message?.content ?? null;
}

async function resolveProvider(
  cfg: NudgeConfig,
): Promise<{
  provider: Exclude<Stage2Engine, "lexical" | "auto">;
  model: string;
  baseUrl: string;
  apiKey?: string;
  ollamaMode: "chat" | "embed";
} | null> {
  const s2 = cfg.stage2;
  if (s2.engine === "lexical") return null;

  if (s2.engine === "auto") {
    const baseOllama = s2.baseUrl || "http://127.0.0.1:11434";
    const ollamaModels = await probeOllama(baseOllama);
    const chosenOllama = pickOllamaModel(ollamaModels, s2.ollamaMode);
    if (chosenOllama) {
      return { provider: "ollama", model: chosenOllama, baseUrl: baseOllama, ollamaMode: s2.ollamaMode };
    }
    const gemKey = resolveApiKey("gemini", s2.apiKeyEnv);
    if (gemKey) {
      return {
        provider: "gemini",
        model: s2.model || DEFAULT_MODELS.gemini,
        baseUrl: s2.baseUrl || "https://generativelanguage.googleapis.com",
        apiKey: gemKey,
        ollamaMode: "chat",
      };
    }
    const antKey = resolveApiKey("anthropic", s2.apiKeyEnv);
    if (antKey) {
      return {
        provider: "anthropic",
        model: s2.model || DEFAULT_MODELS.anthropic,
        baseUrl: s2.baseUrl || "https://api.anthropic.com",
        apiKey: antKey,
        ollamaMode: "chat",
      };
    }
    const oaiKey = resolveApiKey("openai", s2.apiKeyEnv);
    if (oaiKey) {
      return {
        provider: "openai",
        model: s2.model || DEFAULT_MODELS.openai,
        baseUrl: s2.baseUrl || "https://api.openai.com/v1",
        apiKey: oaiKey,
        ollamaMode: "chat",
      };
    }
    return null;
  }

  if (s2.engine === "ollama") {
    const baseUrl = s2.baseUrl || "http://127.0.0.1:11434";
    const defaultModel = s2.ollamaMode === "embed" ? DEFAULT_OLLAMA_EMBED_MODEL : DEFAULT_MODELS.ollama;
    return {
      provider: "ollama",
      model: s2.model || defaultModel,
      baseUrl,
      ollamaMode: s2.ollamaMode,
    };
  }

  const apiKey = resolveApiKey(s2.engine, s2.apiKeyEnv);
  if (!apiKey) return null;

  const defaultBase: Record<"gemini" | "anthropic" | "openai", string> = {
    gemini: "https://generativelanguage.googleapis.com",
    anthropic: "https://api.anthropic.com",
    openai: "https://api.openai.com/v1",
  };

  return {
    provider: s2.engine,
    model: s2.model || DEFAULT_MODELS[s2.engine],
    baseUrl: s2.baseUrl || defaultBase[s2.engine],
    apiKey,
    ollamaMode: "chat",
  };
}

export async function rerankWithStage2(
  userPrompt: string,
  candidates: MatchResult[],
  stage1Fallback: MatchResult[],
  config: NudgeConfig,
): Promise<Stage2Result> {
  if (config.stage2.engine === "lexical" || candidates.length === 0) {
    return { usedStage2: false, matches: stage1Fallback };
  }

  const resolved = await resolveProvider(config);
  if (!resolved) {
    return { usedStage2: false, matches: stage1Fallback };
  }

  const timeoutMs = config.stage2.timeoutMs;
  const candidateMap = new Map(candidates.map((m) => [m.capability.id, m]));
  const validIds = new Set(candidateMap.keys());

  try {
    if (resolved.provider === "ollama" && resolved.ollamaMode === "embed") {
      const embMatches = await rerankWithOllamaEmbed(
        userPrompt,
        candidates,
        resolved.baseUrl,
        resolved.model,
        timeoutMs,
        config.maxHints,
      );
      if (embMatches) {
        return { usedStage2: true, provider: `ollama-embed:${resolved.model}`, matches: embMatches };
      }
      return { usedStage2: false, matches: stage1Fallback };
    }

    // Check 24h rerank cache for LLM judge calls
    const cacheKey = hashKey(
      `${resolved.provider}|${resolved.model}|${userPrompt.trim().toLowerCase()}|${Array.from(validIds).sort().join(",")}`,
    );
    const cachePath = getRerankCachePath();
    const cache = readJsonSafe<RerankCacheFile>(cachePath, { entries: {} });
    const cached = cache.entries[cacheKey];
    let verified: Array<{ id: string; reason: string }> | null = null;

    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      verified = cached.ids.filter((x) => validIds.has(x.id));
    } else {
      const judgePrompt = buildJudgePrompt(userPrompt, candidates);
      let rawText: string | null = null;
      if (resolved.provider === "ollama") {
        rawText = await callOllamaChat(judgePrompt, resolved.baseUrl, resolved.model, timeoutMs);
      } else if (resolved.provider === "gemini") {
        rawText = await callGemini(judgePrompt, resolved.apiKey!, resolved.model, resolved.baseUrl, timeoutMs);
      } else if (resolved.provider === "anthropic") {
        rawText = await callAnthropic(judgePrompt, resolved.apiKey!, resolved.model, resolved.baseUrl, timeoutMs);
      } else if (resolved.provider === "openai") {
        rawText = await callOpenAICompat(judgePrompt, resolved.apiKey!, resolved.model, resolved.baseUrl, timeoutMs);
      }

      if (!rawText) {
        return { usedStage2: false, matches: stage1Fallback };
      }

      verified = parseJudgeJson(rawText, validIds);
      if (verified === null) {
        return { usedStage2: false, matches: stage1Fallback };
      }

      // Persist to bounded cache
      cache.entries[cacheKey] = { ids: verified, ts: Date.now() };
      const keys = Object.keys(cache.entries);
      if (keys.length > MAX_CACHE_ENTRIES) {
        keys
          .sort((a, b) => (cache.entries[a]?.ts ?? 0) - (cache.entries[b]?.ts ?? 0))
          .slice(0, keys.length - MAX_CACHE_ENTRIES)
          .forEach((k) => delete cache.entries[k]);
      }
      try {
        writeJsonAtomic(cachePath, cache);
      } catch {
        // ignore cache write failure
      }
    }

    const out: MatchResult[] = [];
    for (let i = 0; i < verified.length && out.length < config.maxHints; i++) {
      const v = verified[i]!;
      const orig = candidateMap.get(v.id);
      if (!orig) continue;
      out.push({
        ...orig,
        score: Math.max(orig.score, i === 0 ? 0.85 : 0.72),
        confidence: i === 0 ? "auto" : "hint",
        reason: v.reason || orig.reason,
      });
    }

    return {
      usedStage2: true,
      provider: `${resolved.provider}:${resolved.model}`,
      matches: out,
    };
  } catch {
    // Always fail open to Stage 1
    return { usedStage2: false, matches: stage1Fallback };
  }
}
