export type CapabilityKind = "skill" | "command" | "plugin" | "mcp";

export type CapabilityScope = "workspace" | "global" | "builtin";

export type Platform = "claude" | "agy" | "codex" | "cursor" | "opencode" | "shared";

export interface Capability {
  id: string;
  name: string;
  kind: CapabilityKind;
  scope: CapabilityScope;
  platform: Platform;
  description: string;
  positiveTriggers: string[];
  negativeTriggers: string[];
  keywords: string[];
  sourcePath: string;
  invokeHint: string;
  pluginName?: string;
  serverName?: string;
  contentHash: string;
}

export interface CapabilityIndex {
  version: number;
  builtAt: number;
  workspaceRoot: string;
  fingerprint: string;
  capabilities: Capability[];
}

export type ConfidenceBand = "auto" | "hint" | "silent";

export interface MatchResult {
  capability: Capability;
  score: number;
  rawScore: number;
  confidence: ConfidenceBand;
  matchedTerms: string[];
  negativeHits: string[];
  reason: string;
}

export type NudgeMode = "ask" | "balanced" | "hint" | "auto" | "off";

export type Stage2Engine = "lexical" | "auto" | "ollama" | "gemini" | "anthropic" | "openai";

export interface Stage2Config {
  engine: Stage2Engine;
  model?: string;
  baseUrl?: string;
  ollamaMode: "chat" | "embed";
  timeoutMs: number;
  apiKeyEnv?: string;
}

export interface NudgeConfig {
  mode: NudgeMode;
  lastActiveMode?: Exclude<NudgeMode, "off">;
  autoThreshold: number;
  hintThreshold: number;
  askThreshold: number;
  minMarginRatio: number;
  maxHints: number;
  includeBuiltins: boolean;
  includeMcp: boolean;
  mutedIds: string[];
  mutedKinds: CapabilityKind[];
  customTriggers: Record<string, string[]>;
  forgottenDays: number;
  cooldownTurns: number;
  agyUserMarkdown: boolean;
  stage2: Stage2Config;
}

export interface UsageRecord {
  shownCount: number;
  autoCount: number;
  usedCount: number;
  ignoredStreak: number;
  lastShownAt?: number;
  lastUsedAt?: number;
  firstSeenAt: number;
}

export interface LearnedPair {
  tokens: string[];
  capabilityId: string;
  count: number;
  updatedAt: number;
}

export interface ConversationState {
  lastPromptHash?: string;
  lastPromptTokens?: string[];
  lastPromptAt?: number;
  lastNudgedId?: string;
  lastNudgedTurn?: number;
  turnCount: number;
}

export interface NudgeState {
  version: number;
  usage: Record<string, UsageRecord>;
  learnedPairs: LearnedPair[];
  conversations: Record<string, ConversationState>;
}

export interface AgyPreInvocationInput {
  conversationId?: string;
  workspacePaths?: string[];
  transcriptPath?: string;
  artifactDirectoryPath?: string;
  modelName?: string;
  lastUserInput?: string;
  hookEventName?: string;
  cwd?: string;
  invocationNum?: number;
  initialNumSteps?: number;
}

export interface AgyPostToolUseInput {
  conversationId?: string;
  cwd?: string;
  toolCall?: {
    id?: string;
    name?: string;
    args?: Record<string, unknown>;
  };
  error?: string;
}

export interface ClaudeUserPromptSubmitInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  hook_event_name?: string;
  prompt?: string;
}

export interface ClaudePostToolUseInput {
  session_id?: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
}
