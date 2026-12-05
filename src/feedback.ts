import crypto from "node:crypto";
import path from "node:path";
import { getNudgeDataDir, readJsonSafe, writeJsonAtomic } from "./storage.js";
import { tokenize } from "./synonyms.js";
import type { Capability, CapabilityIndex, ConfidenceBand, NudgeState, UsageRecord } from "./types.js";

const STATE_VERSION = 1;
const MAX_CONVERSATIONS = 100;
const MAX_LEARNED_PAIRS = 250;
const LEARN_WINDOW_MS = 5 * 60 * 1000;

export function getStatePath(): string {
  return path.join(getNudgeDataDir(), "state.json");
}

function emptyState(): NudgeState {
  return {
    version: STATE_VERSION,
    usage: {},
    learnedPairs: [],
    conversations: {},
  };
}

export function loadState(): NudgeState {
  const raw = readJsonSafe<Partial<NudgeState>>(getStatePath(), {});
  return {
    version: STATE_VERSION,
    usage: raw.usage && typeof raw.usage === "object" ? raw.usage : {},
    learnedPairs: Array.isArray(raw.learnedPairs) ? raw.learnedPairs : [],
    conversations: raw.conversations && typeof raw.conversations === "object" ? raw.conversations : {},
  };
}

export function saveState(state: NudgeState): void {
  // Prune conversations to keep state small and fast
  const convEntries = Object.entries(state.conversations);
  if (convEntries.length > MAX_CONVERSATIONS) {
    convEntries.sort((a, b) => (b[1].lastPromptAt ?? 0) - (a[1].lastPromptAt ?? 0));
    state.conversations = Object.fromEntries(convEntries.slice(0, MAX_CONVERSATIONS));
  }
  if (state.learnedPairs.length > MAX_LEARNED_PAIRS) {
    state.learnedPairs.sort((a, b) => b.updatedAt - a.updatedAt);
    state.learnedPairs = state.learnedPairs.slice(0, MAX_LEARNED_PAIRS);
  }
  try {
    writeJsonAtomic(getStatePath(), state);
  } catch {
    // State write errors must never break the agent hook
  }
}

export function hashPrompt(prompt: string): string {
  return crypto.createHash("sha256").update(prompt.trim()).digest("hex").slice(0, 16);
}

function ensureUsage(state: NudgeState, capId: string, now: number): UsageRecord {
  let rec = state.usage[capId];
  if (!rec) {
    rec = {
      shownCount: 0,
      autoCount: 0,
      usedCount: 0,
      ignoredStreak: 0,
      firstSeenAt: now,
    };
    state.usage[capId] = rec;
  }
  return rec;
}

export function checkAndMarkPromptSeen(
  state: NudgeState,
  conversationId: string,
  prompt: string,
): { duplicate: boolean; turnCount: number; prevTokens: string[]; prevPromptAt: number } {
  const now = Date.now();
  const h = hashPrompt(prompt);
  const existing = state.conversations[conversationId];

  if (existing && existing.lastPromptHash === h) {
    return {
      duplicate: true,
      turnCount: existing.turnCount,
      prevTokens: existing.lastPromptTokens ?? [],
      prevPromptAt: existing.lastPromptAt ?? 0,
    };
  }

  const prevTokens = existing?.lastPromptTokens ?? [];
  const prevPromptAt = existing?.lastPromptAt ?? 0;
  const turnCount = (existing?.turnCount ?? 0) + 1;

  state.conversations[conversationId] = {
    lastPromptHash: h,
    lastPromptTokens: prompt.trim().startsWith("/") ? prevTokens : tokenize(prompt.slice(0, 1000)).slice(0, 24),
    lastPromptAt: now,
    lastNudgedId: existing?.lastNudgedId,
    lastNudgedTurn: existing?.lastNudgedTurn,
    turnCount,
  };

  return { duplicate: false, turnCount, prevTokens, prevPromptAt };
}

export function isOnCooldown(
  state: NudgeState,
  conversationId: string,
  capId: string,
  cooldownTurns: number,
): boolean {
  if (cooldownTurns <= 0) return false;
  const conv = state.conversations[conversationId];
  if (!conv || conv.lastNudgedId !== capId || conv.lastNudgedTurn === undefined) return false;
  return conv.turnCount - conv.lastNudgedTurn <= cooldownTurns;
}

export function recordNudgeShown(
  state: NudgeState,
  conversationId: string,
  capId: string,
  band: ConfidenceBand,
): void {
  const now = Date.now();
  const rec = ensureUsage(state, capId, now);
  rec.shownCount++;
  if (band === "auto") rec.autoCount++;
  rec.ignoredStreak++;
  rec.lastShownAt = now;

  const conv = state.conversations[conversationId];
  if (conv) {
    conv.lastNudgedId = capId;
    conv.lastNudgedTurn = conv.turnCount;
  }
}

export function recordCapabilityUsed(
  state: NudgeState,
  capId: string,
  learnFromTokens?: string[],
): void {
  const now = Date.now();
  const rec = ensureUsage(state, capId, now);
  rec.usedCount++;
  rec.ignoredStreak = 0;
  rec.lastUsedAt = now;

  if (learnFromTokens && learnFromTokens.length >= 2) {
    const cleanTokens = Array.from(new Set(learnFromTokens)).slice(0, 14).sort();
    const key = cleanTokens.join("|");
    const existing = state.learnedPairs.find(
      (p) => p.capabilityId === capId && p.tokens.slice().sort().join("|") === key,
    );
    if (existing) {
      existing.count++;
      existing.updatedAt = now;
    } else {
      state.learnedPairs.push({
        tokens: cleanTokens,
        capabilityId: capId,
        count: 1,
        updatedAt: now,
      });
    }
  }
}

export function recordExplicitSlashCommand(
  state: NudgeState,
  conversationId: string,
  prompt: string,
  capabilities: Capability[],
): boolean {
  const match = /^\/(?:skill-nudge:)?([A-Za-z0-9_:-]+)/.exec(prompt.trim());
  if (!match) return false;
  const cmd = match[1]!.toLowerCase();
  if (cmd === "nudge" || cmd === "which") return false;

  const target = capabilities.find(
    (c) => c.id === `command:${cmd}` || c.id === `skill:${cmd}` || c.name.toLowerCase() === `/${cmd}`,
  );
  if (!target) return false;

  const conv = state.conversations[conversationId];
  const canLearn =
    conv &&
    conv.lastPromptTokens &&
    conv.lastPromptTokens.length >= 2 &&
    conv.lastPromptAt &&
    Date.now() - conv.lastPromptAt <= LEARN_WINDOW_MS;

  recordCapabilityUsed(state, target.id, canLearn ? conv.lastPromptTokens : undefined);
  return true;
}

export function detectUsageFromToolCall(
  state: NudgeState,
  toolName: string,
  toolArgs: Record<string, unknown> | undefined,
  capabilities: Capability[],
): string | null {
  const lowerTool = toolName.toLowerCase();

  // 1. Claude Code Skill tool
  if (lowerTool === "skill" && toolArgs && typeof toolArgs.skill === "string") {
    const s = toolArgs.skill.toLowerCase();
    const cap = capabilities.find((c) => c.id === `skill:${s}` || c.name.toLowerCase() === s);
    if (cap) {
      recordCapabilityUsed(state, cap.id);
      return cap.id;
    }
  }

  // 2. Reading a SKILL.md file (Antigravity read_file / view_file or Claude Read)
  if (/(?:read_file|view_file|^read$)/i.test(lowerTool) && toolArgs) {
    const p = String(toolArgs.Path ?? toolArgs.path ?? toolArgs.file_path ?? toolArgs.AbsolutePath ?? "");
    if (p && /skill\.md$/i.test(p)) {
      const normP = path.normalize(p).toLowerCase();
      const cap = capabilities.find((c) => c.kind === "skill" && path.normalize(c.sourcePath).toLowerCase() === normP);
      if (cap) {
        recordCapabilityUsed(state, cap.id);
        return cap.id;
      }
    }
  }

  // 3. MCP tool execution (mcp__server__tool or mcp_server_tool)
  if (lowerTool.startsWith("mcp__") || lowerTool.startsWith("mcp_")) {
    const parts = lowerTool.replace(/^mcp_+/, "").split(/__|_/);
    const serverPart = parts[0] ?? "";
    const toolPart = parts.slice(1).join("_");
    const cap =
      capabilities.find((c) => c.id === `mcp:${serverPart}/${toolPart}`) ??
      capabilities.find((c) => c.kind === "mcp" && c.serverName?.toLowerCase() === serverPart);
    if (cap) {
      recordCapabilityUsed(state, cap.id);
      return cap.id;
    }
  }

  return null;
}

export function getForgottenCapabilities(
  index: CapabilityIndex,
  state: NudgeState,
  days = 30,
): Array<{ capability: Capability; daysSinceUsed: number | null; shownCount: number }> {
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const out: Array<{ capability: Capability; daysSinceUsed: number | null; shownCount: number }> = [];

  for (const cap of index.capabilities) {
    if (cap.scope === "builtin") continue;
    const u = state.usage[cap.id];
    if (!u || !u.lastUsedAt) {
      out.push({ capability: cap, daysSinceUsed: null, shownCount: u?.shownCount ?? 0 });
    } else if (u.lastUsedAt < cutoff) {
      const daysAgo = Math.floor((Date.now() - u.lastUsedAt) / (24 * 60 * 60 * 1000));
      out.push({ capability: cap, daysSinceUsed: daysAgo, shownCount: u.shownCount });
    }
  }

  return out;
}

export function resetLearning(state: NudgeState): NudgeState {
  const next = emptyState();
  saveState(next);
  return next;
}
