import {
  CONVERSATIONAL_SKIP_RE,
  CONVERSATIONAL_WORDS,
  STOPWORDS,
  expandQuerySynonyms,
  stemToken,
  tokenize,
  tokenizeRawWords,
} from "./synonyms.js";
import type {
  Capability,
  ConfidenceBand,
  LearnedPair,
  MatchResult,
  NudgeConfig,
  NudgeState,
} from "./types.js";

export interface ScoreOptions {
  limit?: number;
  ignoreMode?: boolean;
  includeSilent?: boolean;
}

interface DocFields {
  cap: Capability;
  nameTokens: Map<string, number>;
  singleTriggers: Set<string>;
  triggerTokenSets: string[][];
  triggerTokens: Map<string, number>;
  descTokens: Map<string, number>;
  negativeTokenSets: string[][];
  positivePhrases: string[];
  negativePhrases: string[];
  normalizedDesc: string;
  totalLen: number;
}

const BM25_K1 = 1.2;
const BM25_B = 0.3;
const MAX_PROMPT_CHARS = 2000;

// Generic utility / self-helper capabilities that create noise if auto-nudged
const INTERNAL_NOISE_IDS = new Set<string>([
  "plugin:skill-nudge",
  "skill:skill-nudge",
  "skill:nudge",
  "command:nudge",
  "skill:which",
  "command:which",
  "skill:websearch",
  "skill:web-search",
  "skill:search",
  "skill:search-web",
  "command:search",
]);

function countFreq(tokens: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of tokens) {
    map.set(t, (map.get(t) ?? 0) + 1);
  }
  return map;
}

function normalizePhrase(p: string): string {
  return p
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const PASTED_TRANSCRIPT_RE = /(?:○\s+Thought\s+for|●\s+(?:Ran|Read|Explored)|─{12,}|Traceback\s+\(most\s+recent|\n\s+at\s+\S+\s+\([^)]+:\d+:\d+\))/;
const TASK_VERB_RE =
  /\b(?:create|make|build|design|redesign|generate|draw|sketch|render|clean|polish|audit|deploy|ship|update|animate|edit|scrape|crawl|visualize|map|diagram|record|plan|refactor|simplify|benchmark|eval|evaluate|test|harden|critique|review|debate|brainstorm|summarize|extract|convert|install|setup|configure|order|find|recommend)\b/i;

export function shouldSkipPrompt(prompt: string): { skip: boolean; reason?: string } {
  const trimmed = prompt.trim();
  if (trimmed.length < 6) return { skip: true, reason: "too_short" };
  if (trimmed.startsWith("/")) return { skip: true, reason: "explicit_slash_command" };
  if (CONVERSATIONAL_SKIP_RE.test(trimmed)) return { skip: true, reason: "conversational" };
  if (trimmed.length > 450 && PASTED_TRANSCRIPT_RE.test(trimmed)) {
    return { skip: true, reason: "pasted_transcript" };
  }
  const rawWords = tokenizeRawWords(trimmed.slice(0, MAX_PROMPT_CHARS));
  if (rawWords.length <= 6 && rawWords.every((w) => CONVERSATIONAL_WORDS.has(w) || STOPWORDS.has(w))) {
    return { skip: true, reason: "conversational" };
  }
  const tokens = tokenize(trimmed.slice(0, MAX_PROMPT_CHARS));
  const nonConvTokens = tokens.filter((t) => !CONVERSATIONAL_WORDS.has(t));
  if (nonConvTokens.length === 0) return { skip: true, reason: "insufficient_signal" };
  // Allow concise 1-domain-token task prompts like "lets create UI" or "make a headshot"
  if (nonConvTokens.length === 1 && !TASK_VERB_RE.test(trimmed)) {
    return { skip: true, reason: "insufficient_signal" };
  }
  return { skip: false };
}

export function isCapabilityAlreadyNamed(prompt: string, cap: Capability): boolean {
  const lower = prompt.toLowerCase();
  const bareName = cap.name.replace(/^\//, "").toLowerCase();
  if (bareName.length < 3) return false;
  const escaped = bareName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i");
  return re.test(lower);
}

function prepareDocs(capabilities: Capability[], config: NudgeConfig): {
  docs: DocFields[];
  idf: Map<string, number>;
  maxIdf: number;
  avgLen: number;
} {
  const docs: DocFields[] = [];
  const df = new Map<string, number>();
  let totalLenSum = 0;

  for (const cap of capabilities) {
    const extraTriggers = config.customTriggers[cap.id] ?? config.customTriggers[cap.name] ?? [];
    const allPosTriggers = [...cap.positiveTriggers, ...extraTriggers];

    const nameTokens = countFreq(tokenize(`${cap.name} ${cap.keywords.join(" ")}`));
    const triggerTokenSets = allPosTriggers.map((t) => tokenize(t)).filter((arr) => arr.length > 0);
    const singleTriggers = new Set<string>(
      triggerTokenSets.filter((arr) => arr.length === 1).map((arr) => arr[0]!),
    );
    const triggerTokens = countFreq(triggerTokenSets.flat());
    const descTokens = countFreq(tokenize(cap.description));

    const negativeTokenSets = cap.negativeTriggers
      .map((nt) => tokenize(nt))
      .filter((arr) => arr.length > 0);

    const positivePhrases = allPosTriggers
      .map(normalizePhrase)
      .filter((p) => p.includes(" ") && p.length >= 5);

    const negativePhrases = cap.negativeTriggers
      .map(normalizePhrase)
      .filter((p) => p.includes(" ") && p.length >= 5);

    const docTermSet = new Set<string>([...nameTokens.keys(), ...triggerTokens.keys(), ...descTokens.keys()]);
    for (const term of docTermSet) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }

    const totalLen =
      Array.from(nameTokens.values()).reduce((a, b) => a + b, 0) +
      Array.from(triggerTokens.values()).reduce((a, b) => a + b, 0) +
      Array.from(descTokens.values()).reduce((a, b) => a + b, 0);

    totalLenSum += Math.max(totalLen, 1);
    docs.push({
      cap,
      nameTokens,
      singleTriggers,
      triggerTokenSets,
      triggerTokens,
      descTokens,
      negativeTokenSets,
      positivePhrases,
      negativePhrases,
      normalizedDesc: normalizePhrase(cap.description),
      totalLen: Math.max(totalLen, 1),
    });
  }

  const N = Math.max(docs.length, 1);
  const maxIdf = Math.log(1 + (N - 0.5) / 1.5);
  const idf = new Map<string, number>();
  for (const [term, count] of df.entries()) {
    idf.set(term, Math.log(1 + (N - count + 0.5) / (count + 0.5)));
  }

  return {
    docs,
    idf,
    maxIdf: Math.max(maxIdf, 0.5),
    avgLen: totalLenSum / N,
  };
}

function computeLearnedBoost(promptTokenSet: Set<string>, capId: string, pairs: LearnedPair[]): number {
  let best = 0;
  for (const p of pairs) {
    if (p.capabilityId !== capId || p.tokens.length === 0) continue;
    let overlap = 0;
    for (const t of p.tokens) {
      if (promptTokenSet.has(t)) overlap++;
    }
    const jaccard = overlap / (p.tokens.length + promptTokenSet.size - overlap);
    if (jaccard >= 0.35) {
      const strength = Math.min(0.45, jaccard * 0.4 + Math.min(p.count, 5) * 0.04);
      if (strength > best) best = strength;
    }
  }
  return best;
}

function buildReason(matchedTerms: string[], matchedPhrases: string[], learned: boolean, cap: Capability): string {
  const parts: string[] = [];
  if (matchedPhrases.length > 0) {
    parts.push(...matchedPhrases.slice(0, 2));
  }
  for (const t of matchedTerms) {
    if (parts.length >= 3) break;
    if (!parts.some((p) => p.includes(t))) parts.push(t);
  }
  if (learned && parts.length < 3) {
    parts.push("learned preference");
  }
  if (parts.length === 0) {
    return cap.description.slice(0, 60);
  }
  return parts.join(", ");
}

export function scoreCapabilities(
  prompt: string,
  capabilities: Capability[],
  config: NudgeConfig,
  state?: NudgeState,
  options: ScoreOptions = {},
): MatchResult[] {
  const snippet = prompt.trim().slice(0, MAX_PROMPT_CHARS);
  const promptTokens = tokenize(snippet);
  if (promptTokens.length === 0) return [];

  const promptTokenSet = new Set(promptTokens);
  const normalizedPrompt = normalizePhrase(snippet);
  const stemmedPrompt = promptTokens.join(" ");
  const promptBigrams: string[] = [];
  const rawNormWords = normalizedPrompt.split(" ").filter(Boolean);
  for (let i = 0; i < rawNormWords.length - 1; i++) {
    const a = rawNormWords[i]!;
    const b = rawNormWords[i + 1]!;
    if (a.length >= 3 && b.length >= 3 && !STOPWORDS.has(a) && !STOPWORDS.has(b)) {
      promptBigrams.push(`${a} ${b}`);
    }
  }
  const expandedWeights = expandQuerySynonyms(promptTokens);

  // Filter muted/excluded capabilities
  const mutedSet = new Set(config.mutedIds.map((x) => x.toLowerCase()));
  const mutedKinds = new Set(config.mutedKinds);
  const activeCaps = capabilities.filter((c) => {
    if (!options.ignoreMode && INTERNAL_NOISE_IDS.has(c.id.toLowerCase())) return false;
    if (!config.includeBuiltins && c.scope === "builtin") return false;
    if (!config.includeMcp && c.kind === "mcp") return false;
    if (mutedKinds.has(c.kind)) return false;
    if (mutedSet.has(c.id.toLowerCase()) || mutedSet.has(c.name.toLowerCase())) return false;
    return true;
  });

  if (activeCaps.length === 0) return [];

  const { docs, idf, maxIdf, avgLen } = prepareDocs(activeCaps, config);
  const learnedPairs = state?.learnedPairs ?? [];

  const scored: Array<{
    cap: Capability;
    rawScore: number;
    exactHits: number;
    strongNameOrTriggerHit: boolean;
    matchedTerms: string[];
    matchedPhrases: string[];
    negativeHits: string[];
    learnedBoost: number;
  }> = [];

  for (const doc of docs) {
    let raw = 0;
    let exactHits = 0;
    let strongNameOrTriggerHit = false;
    const exactTerms: string[] = [];
    const synTerms: string[] = [];
    const synBySource = new Map<string, number[]>();
    const matchedPhrases: string[] = [];
    const negativeHits: string[] = [];
    const lenNorm = 1 - BM25_B + BM25_B * (doc.totalLen / Math.max(avgLen, 1));

    for (const [term, info] of expandedWeights.entries()) {
      const termIdf = idf.get(term);
      if (termIdf === undefined) continue;

      const tfName = doc.nameTokens.get(term) ?? 0;
      const tfTrig = doc.triggerTokens.get(term) ?? 0;
      const tfDesc = doc.descTokens.get(term) ?? 0;
      const weightedTf = tfName * 2.2 + tfTrig * 2.4 + tfDesc * 1.0;
      if (weightedTf <= 0) continue;

      const bm25 = termIdf * ((weightedTf * (BM25_K1 + 1)) / (weightedTf + BM25_K1 * lenNorm));

      if (info.weight >= 1.0) {
        raw += bm25;
        exactHits++;
        exactTerms.push(term);
        // Corpus-size-invariant relative specificity (works identically with 3 skills or 500 skills)
        const relIdf = termIdf / maxIdf;
        if (
          ((tfName > 0 || doc.singleTriggers.has(term)) && relIdf >= 0.55) ||
          (promptTokenSet.size <= 4 && (tfName > 0 || tfTrig > 0) && relIdf >= 0.35)
        ) {
          strongNameOrTriggerHit = true;
        }
      } else {
        // Collect synonym scores per source token so one word expanding to 20 synonyms cannot flood the score
        const arr = synBySource.get(info.source) ?? [];
        arr.push(bm25 * info.weight);
        synBySource.set(info.source, arr);
        if (synTerms.length < 3) synTerms.push(term);
      }
    }

    // Cap synonym boost to top-2 synonym hits per query token
    for (const scores of synBySource.values()) {
      scores.sort((a, b) => b - a);
      raw += (scores[0] ?? 0) + (scores[1] ?? 0) * 0.5;
    }

    const matchedTerms = exactTerms.length > 0 ? [...exactTerms, ...synTerms.slice(0, 2)] : synTerms;

    // Exact phrase match bonus in positiveTriggers
    for (const phrase of doc.positivePhrases) {
      const stemmedPhrase = tokenize(phrase).join(" ");
      if (
        normalizedPrompt.includes(phrase) ||
        (stemmedPhrase.includes(" ") && stemmedPrompt.includes(stemmedPhrase))
      ) {
        raw += 3.2;
        exactHits += 2;
        matchedPhrases.push(phrase);
      }
    }

    // Exact meaningful 2-word bigram match inside clean description (e.g. "short film", "landing page")
    for (const bg of promptBigrams) {
      if (doc.normalizedDesc.includes(bg) && !matchedPhrases.includes(bg)) {
        raw += 2.6;
        exactHits += 2;
        matchedPhrases.push(bg);
      }
    }

    // Check NOT FOR negative exclusions
    for (const negPhrase of doc.negativePhrases) {
      const stemmedNeg = tokenize(negPhrase).join(" ");
      if (
        normalizedPrompt.includes(negPhrase) ||
        (stemmedNeg.includes(" ") && stemmedPrompt.includes(stemmedNeg))
      ) {
        negativeHits.push(negPhrase);
      }
    }
    if (negativeHits.length === 0) {
      for (const negTokens of doc.negativeTokenSets) {
        // If >= 60% of a negative clause's tokens appear in the prompt (or single strong token >= 4 chars)
        const hits = negTokens.filter((t) => promptTokenSet.has(t));
        if (
          (negTokens.length === 1 && hits.length === 1 && negTokens[0]!.length >= 4) ||
          (negTokens.length >= 2 && hits.length / negTokens.length >= 0.6)
        ) {
          negativeHits.push(hits.join(" "));
        }
      }
    }

    if (negativeHits.length > 0) {
      raw *= 0.22;
    }

    // Learned user preference boost
    const learnedBoost = computeLearnedBoost(promptTokenSet, doc.cap.id, learnedPairs);
    if (learnedBoost > 0) {
      raw += learnedBoost * 8.0;
    }

    // MCP tools are app-scoped: require the prompt to explicitly mention a token of the MCP server name/domain
    if (doc.cap.kind === "mcp") {
      const serverTokens = doc.cap.serverName
        ? tokenize(doc.cap.serverName).filter((t) => t !== "mcp" && t !== "server" && t !== "desktop" && t !== "studio")
        : [];
      const fallbackServerTokens = doc.cap.serverName ? tokenize(doc.cap.serverName) : [];
      const domainTokens = serverTokens.length > 0 ? serverTokens : fallbackServerTokens;
      const mentionsServer = domainTokens.some((t) => promptTokenSet.has(t));
      if (!mentionsServer) continue;
    }

    // Multi-word trigger phrase overlap check: require >=50% token overlap of a multi-word trigger to count as grounded
    let multiTriggerOverlap = false;
    for (const tSet of doc.triggerTokenSets) {
      if (tSet.length < 2) continue;
      let hits = 0;
      for (const t of tSet) {
        if (promptTokenSet.has(t)) hits++;
      }
      if (hits >= 2 && hits / tSet.length >= 0.5) {
        multiTriggerOverlap = true;
        break;
      }
    }

    // Require a meaningful fraction of prompt intent for single-word name/trigger hits
    const queryCoverage = exactHits / Math.max(promptTokenSet.size, 1);
    const qualifiedSingleHit = strongNameOrTriggerHit && queryCoverage >= 0.2;

    // Require at least 1 exact hit OR learned boost OR strong multi-synonym overlap
    if (exactHits === 0 && learnedBoost === 0 && raw < 2.6) continue;
    if (raw <= 0.4) continue;

    // Scope and kind calibration
    if (doc.cap.scope === "workspace") {
      raw *= 1.15;
    }
    if (doc.cap.id.startsWith("mcp-server:")) {
      raw *= 0.85;
    }

    // Bigram proximity bonus if 2+ exact prompt terms appear in name/triggers
    if (exactHits >= 2) {
      raw *= 1.12;
    }

    scored.push({
      cap: doc.cap,
      rawScore: raw,
      exactHits,
      strongNameOrTriggerHit: qualifiedSingleHit || multiTriggerOverlap,
      matchedTerms: Array.from(new Set(matchedTerms)),
      matchedPhrases: Array.from(new Set(matchedPhrases)),
      negativeHits: Array.from(new Set(negativeHits)),
      learnedBoost,
    });
  }

  scored.sort((a, b) => b.rawScore - a.rawScore);

  const results: MatchResult[] = [];
  const top2Raw = scored[1]?.rawScore ?? 0;

  const normScale = Math.max(2.2, maxIdf * 2.05);

  for (let i = 0; i < scored.length; i++) {
    const item = scored[i]!;
    // Adaptive suppression for repeatedly ignored hints (damps raw score directly so saturation doesn't mask it)
    const usage = state?.usage[item.cap.id];
    const ignoredExcess = usage && usage.ignoredStreak >= 3 ? Math.min(usage.ignoredStreak - 2, 5) : 0;
    const dampedRaw = ignoredExcess > 0 ? item.rawScore * Math.pow(0.72, ignoredExcess) : item.rawScore;
    // Corpus-size-invariant smooth saturation into [0, 1]
    const normScore = Number((1 - Math.exp(-dampedRaw / normScale)).toFixed(4));

    const ignoredPenalty = ignoredExcess > 0 ? Math.min(0.28, ignoredExcess * 0.07) : 0;

    const effAuto = Math.min(0.95, config.autoThreshold + ignoredPenalty);
    const effAsk = Math.min(0.92, config.askThreshold + ignoredPenalty);
    const effHint = Math.min(effAuto - 0.05, config.hintThreshold + ignoredPenalty);
    const hasGroundedSignal =
      (item.exactHits >= 2 && item.exactHits / Math.max(promptTokenSet.size, 1) >= 0.2) ||
      item.matchedPhrases.length > 0 ||
      item.learnedBoost > 0 ||
      item.strongNameOrTriggerHit;

    let confidence: ConfidenceBand = "silent";
    if (normScore >= effAuto && item.negativeHits.length === 0 && hasGroundedSignal) {
      // Margin check for top result prevents auto-injecting on ambiguous ties
      const hasClearMargin = i === 0 && (top2Raw <= 0 || item.rawScore / top2Raw >= config.minMarginRatio);
      confidence = hasClearMargin ? "auto" : "hint";
    } else if (normScore >= effHint && (hasGroundedSignal || normScore >= effAsk)) {
      confidence = "hint";
    }

    // Apply user mode unless caller explicitly requested raw bands (e.g. /which)
    if (!options.ignoreMode) {
      if (config.mode === "off") {
        confidence = "silent";
      } else if (config.mode === "ask") {
        // Primary match must clear askThreshold with grounded signal; runner-ups must be strong & close
        const isFirstKept = results.length === 0;
        const primaryScore = results[0]?.score ?? normScore;
        if (isFirstKept) {
          confidence =
            normScore >= effAsk && item.negativeHits.length === 0 && hasGroundedSignal
              ? normScore >= effAuto
                ? "auto"
                : "hint"
              : "silent";
        } else {
          const minRunnerUp = Math.max(0.44, primaryScore * 0.62);
          confidence =
            normScore >= minRunnerUp && item.negativeHits.length === 0 && item.exactHits >= 1
              ? "hint"
              : "silent";
        }
      } else if (config.mode === "hint" && confidence === "auto") {
        confidence = "hint";
      } else if (config.mode === "auto" && confidence === "hint" && normScore >= effHint + 0.08 && item.negativeHits.length === 0 && hasGroundedSignal) {
        confidence = "auto";
      }
    }

    if (!options.includeSilent && confidence === "silent") continue;

    results.push({
      capability: item.cap,
      score: normScore,
      rawScore: Number(item.rawScore.toFixed(3)),
      confidence,
      matchedTerms: item.matchedTerms.map(stemToken),
      negativeHits: item.negativeHits,
      reason: buildReason(item.matchedTerms, item.matchedPhrases, item.learnedBoost > 0, item.cap),
    });

    if (options.limit && results.length >= options.limit) break;
  }

  return results;
}
