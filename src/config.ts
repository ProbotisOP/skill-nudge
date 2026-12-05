import path from "node:path";
import { getNudgeDataDir, readJsonSafe, writeJsonAtomic } from "./storage.js";
import type { CapabilityKind, NudgeConfig, NudgeMode, Stage2Config, Stage2Engine } from "./types.js";

export const DEFAULT_STAGE2: Stage2Config = {
  engine: "lexical",
  ollamaMode: "chat",
  timeoutMs: 1600,
};

export const DEFAULT_CONFIG: NudgeConfig = {
  mode: "ask",
  autoThreshold: 0.62,
  hintThreshold: 0.36,
  askThreshold: 0.56,
  minMarginRatio: 1.18,
  maxHints: 3,
  includeBuiltins: false,
  includeMcp: true,
  mutedIds: [],
  mutedKinds: [],
  customTriggers: {},
  forgottenDays: 30,
  cooldownTurns: 0,
  // Disabled by default: Antigravity CLI <=1.5.24 panics in utils.scrubMessage on non-empty metadata maps
  agyUserMarkdown: false,
  stage2: { ...DEFAULT_STAGE2 },
};

const VALID_ACTIVE_MODES = new Set<Exclude<NudgeMode, "off">>(["ask", "balanced", "hint", "auto"]);
const VALID_MODES = new Set<NudgeMode>(["ask", "balanced", "hint", "auto", "off"]);
const VALID_KINDS = new Set<CapabilityKind>(["skill", "command", "plugin", "mcp"]);
const VALID_ENGINES = new Set<Stage2Engine>(["lexical", "auto", "ollama", "gemini", "anthropic", "openai"]);

export function getConfigPath(): string {
  return path.join(getNudgeDataDir(), "config.json");
}

export function loadConfig(): NudgeConfig {
  const raw = readJsonSafe<Partial<NudgeConfig>>(getConfigPath(), {});
  const mode: NudgeMode = raw.mode && VALID_MODES.has(raw.mode) ? raw.mode : DEFAULT_CONFIG.mode;
  const lastActiveMode =
    raw.lastActiveMode && VALID_ACTIVE_MODES.has(raw.lastActiveMode) ? raw.lastActiveMode : undefined;
  const autoThreshold =
    typeof raw.autoThreshold === "number" && raw.autoThreshold > 0 && raw.autoThreshold <= 1
      ? raw.autoThreshold
      : DEFAULT_CONFIG.autoThreshold;
  const hintThreshold =
    typeof raw.hintThreshold === "number" && raw.hintThreshold > 0 && raw.hintThreshold <= autoThreshold
      ? raw.hintThreshold
      : Math.min(DEFAULT_CONFIG.hintThreshold, autoThreshold);
  const askThreshold =
    typeof raw.askThreshold === "number" && raw.askThreshold > 0 && raw.askThreshold <= 1
      ? raw.askThreshold
      : DEFAULT_CONFIG.askThreshold;
  const minMarginRatio =
    typeof raw.minMarginRatio === "number" && raw.minMarginRatio >= 1 && raw.minMarginRatio <= 5
      ? raw.minMarginRatio
      : DEFAULT_CONFIG.minMarginRatio;
  const maxHints =
    typeof raw.maxHints === "number" && Number.isInteger(raw.maxHints) && raw.maxHints >= 1 && raw.maxHints <= 5
      ? raw.maxHints
      : DEFAULT_CONFIG.maxHints;
  const mutedIds = Array.isArray(raw.mutedIds)
    ? raw.mutedIds.filter((x): x is string => typeof x === "string")
    : [];
  const mutedKinds = Array.isArray(raw.mutedKinds)
    ? raw.mutedKinds.filter((x): x is CapabilityKind => typeof x === "string" && VALID_KINDS.has(x as CapabilityKind))
    : [];
  const customTriggers: Record<string, string[]> = {};
  if (raw.customTriggers && typeof raw.customTriggers === "object") {
    for (const [k, v] of Object.entries(raw.customTriggers)) {
      if (Array.isArray(v)) {
        customTriggers[k] = v.filter((s): s is string => typeof s === "string" && s.trim().length > 0);
      }
    }
  }
  const forgottenDays =
    typeof raw.forgottenDays === "number" && raw.forgottenDays >= 1 && raw.forgottenDays <= 365
      ? raw.forgottenDays
      : DEFAULT_CONFIG.forgottenDays;
  const cooldownTurns =
    typeof raw.cooldownTurns === "number" && raw.cooldownTurns >= 0 && raw.cooldownTurns <= 20
      ? raw.cooldownTurns
      : DEFAULT_CONFIG.cooldownTurns;

  const rawS2: Partial<Stage2Config> = raw.stage2 && typeof raw.stage2 === "object" ? raw.stage2 : {};
  const stage2: Stage2Config = {
    engine: rawS2.engine && VALID_ENGINES.has(rawS2.engine) ? rawS2.engine : DEFAULT_STAGE2.engine,
    model: typeof rawS2.model === "string" && rawS2.model.trim() ? rawS2.model.trim() : undefined,
    baseUrl: typeof rawS2.baseUrl === "string" && rawS2.baseUrl.trim() ? rawS2.baseUrl.trim() : undefined,
    ollamaMode: rawS2.ollamaMode === "embed" ? "embed" : "chat",
    timeoutMs:
      typeof rawS2.timeoutMs === "number" && rawS2.timeoutMs >= 300 && rawS2.timeoutMs <= 4500
        ? rawS2.timeoutMs
        : DEFAULT_STAGE2.timeoutMs,
    apiKeyEnv: typeof rawS2.apiKeyEnv === "string" && rawS2.apiKeyEnv.trim() ? rawS2.apiKeyEnv.trim() : undefined,
  };

  return {
    mode,
    lastActiveMode,
    autoThreshold,
    hintThreshold,
    askThreshold,
    minMarginRatio,
    maxHints,
    includeBuiltins: typeof raw.includeBuiltins === "boolean" ? raw.includeBuiltins : DEFAULT_CONFIG.includeBuiltins,
    includeMcp: typeof raw.includeMcp === "boolean" ? raw.includeMcp : DEFAULT_CONFIG.includeMcp,
    mutedIds,
    mutedKinds,
    customTriggers,
    forgottenDays,
    cooldownTurns,
    agyUserMarkdown:
      typeof raw.agyUserMarkdown === "boolean" ? raw.agyUserMarkdown : DEFAULT_CONFIG.agyUserMarkdown,
    stage2,
  };
}

export function saveConfig(cfg: NudgeConfig): void {
  writeJsonAtomic(getConfigPath(), cfg);
}

export function stopNudge(): NudgeConfig {
  const cfg = loadConfig();
  if (cfg.mode !== "off") {
    cfg.lastActiveMode = cfg.mode;
  }
  cfg.mode = "off";
  saveConfig(cfg);
  return cfg;
}

export function startNudge(preferredMode?: Exclude<NudgeMode, "off">): NudgeConfig {
  const cfg = loadConfig();
  const next = preferredMode ?? cfg.lastActiveMode ?? "ask";
  cfg.mode = next;
  cfg.lastActiveMode = next;
  saveConfig(cfg);
  return cfg;
}
