import { loadConfig, startNudge, stopNudge } from "./config.js";
import {
  checkAndMarkPromptSeen,
  detectUsageFromToolCall,
  isOnCooldown,
  loadState,
  recordExplicitSlashCommand,
  recordNudgeShown,
  saveState,
} from "./feedback.js";
import { getOrBuildIndex } from "./index-store.js";
import { rerankWithStage2 } from "./reranker.js";
import { isCapabilityAlreadyNamed, scoreCapabilities, shouldSkipPrompt } from "./scorer.js";
import type { MatchResult } from "./types.js";

export interface PromptEvaluation {
  action: "ask" | "auto" | "hint" | "control" | "silent";
  matches: MatchResult[];
  controlMessage?: string;
  usedStage2?: boolean;
  stage2Provider?: string;
  skippedReason?: string;
}

function handleInlineControlCommand(trimmed: string, dryRun?: boolean): PromptEvaluation | null {
  const m = /^\/(?:skill-nudge:)?nudge(?:\s+([a-z-]+))?\s*$/i.exec(trimmed);
  if (!m) return null;
  const sub = (m[1] ?? "status").toLowerCase();

  if (sub === "stop" || sub === "off" || sub === "disable") {
    if (!dryRun) stopNudge();
    return {
      action: "control",
      matches: [],
      controlMessage:
        "[skill-nudge] Executed `/nudge stop`: skill-nudge is now completely OFF (`mode: off`) and will not nudge again until re-enabled. Confirm this to the user in one short line and mention `/nudge start` to re-enable anytime.",
    };
  }

  if (sub === "start" || sub === "on" || sub === "enable" || sub === "resume") {
    const cfg = dryRun ? loadConfig() : startNudge();
    const activeMode = cfg.mode === "off" ? (cfg.lastActiveMode ?? "ask") : cfg.mode;
    return {
      action: "control",
      matches: [],
      controlMessage: `[skill-nudge] Executed \`/nudge start\`: skill-nudge is now ON (\`mode: ${activeMode}\`). Confirm this to the user in one short line.`,
    };
  }

  if (sub === "ask" || sub === "auto" || sub === "balanced" || sub === "hint") {
    if (!dryRun) startNudge(sub);
    return {
      action: "control",
      matches: [],
      controlMessage: `[skill-nudge] Executed \`/nudge ${sub}\`: skill-nudge mode is now \`${sub}\`. Confirm this to the user in one short line.`,
    };
  }

  if (sub === "status") {
    const cfg = loadConfig();
    return {
      action: "control",
      matches: [],
      controlMessage: `[skill-nudge] Current status: mode=\`${cfg.mode}\`, stage2=\`${cfg.stage2.engine}\`, builtins=\`${cfg.includeBuiltins ? "on" : "off"}\`. Report this to the user in one short line.`,
    };
  }

  return null;
}

export async function evaluatePromptForHook(
  prompt: string,
  cwd: string,
  conversationId: string,
  options: { dedupePrompt?: boolean; dryRun?: boolean } = {},
): Promise<PromptEvaluation> {
  const trimmed = prompt.trim();
  if (!trimmed) {
    return { action: "silent", matches: [], skippedReason: "empty" };
  }

  // Always intercept `/nudge stop|start|...` even when mode === "off" so `/nudge start` can wake it up
  const control = handleInlineControlCommand(trimmed, options.dryRun);
  if (control) return control;

  const config = loadConfig();
  if (config.mode === "off") {
    return { action: "silent", matches: [], skippedReason: "mode_off" };
  }

  const state = loadState();
  const seen = checkAndMarkPromptSeen(state, conversationId, trimmed);

  if (options.dedupePrompt && seen.duplicate) {
    return { action: "silent", matches: [], skippedReason: "duplicate_turn_invocation" };
  }

  // If user typed an explicit /command, learn from prior turn and stay silent
  if (trimmed.startsWith("/")) {
    const index = getOrBuildIndex(cwd);
    const learned = recordExplicitSlashCommand(state, conversationId, trimmed, index.capabilities);
    if (!options.dryRun && (learned || !seen.duplicate)) {
      saveState(state);
    }
    return { action: "silent", matches: [], skippedReason: "explicit_slash_command" };
  }

  const skipCheck = shouldSkipPrompt(trimmed);
  if (skipCheck.skip) {
    if (!options.dryRun) saveState(state);
    return { action: "silent", matches: [], skippedReason: skipCheck.reason };
  }

  const index = getOrBuildIndex(cwd);
  const stage1Matches = scoreCapabilities(trimmed, index.capabilities, config, state, {
    limit: config.maxHints,
  });

  let finalMatches = stage1Matches;
  let usedStage2 = false;
  let stage2Provider: string | undefined;

  // Stage 2: universal semantic verification over Top-5 Stage-1 candidates when configured
  if (config.stage2.engine !== "lexical") {
    const stage1Pool = scoreCapabilities(trimmed, index.capabilities, config, state, {
      limit: 5,
      ignoreMode: true,
      includeSilent: true,
    }).filter((m) => m.score >= 0.34 && m.negativeHits.length === 0);

    if (stage1Pool.length > 0) {
      const s2 = await rerankWithStage2(trimmed, stage1Pool, stage1Matches, config);
      usedStage2 = s2.usedStage2;
      stage2Provider = s2.provider;
      finalMatches = s2.matches;
    }
  }

  if (finalMatches.length === 0) {
    if (!options.dryRun) saveState(state);
    return {
      action: "silent",
      matches: [],
      usedStage2,
      stage2Provider,
      skippedReason: usedStage2 ? "rejected_by_stage2" : "below_threshold",
    };
  }

  const top = finalMatches[0]!;

  // Don't nudge if user already explicitly named the skill/command
  if (isCapabilityAlreadyNamed(trimmed, top.capability)) {
    if (!options.dryRun) saveState(state);
    return { action: "silent", matches: [], usedStage2, stage2Provider, skippedReason: "already_named" };
  }

  // Respect cooldown so we don't spam the exact same capability turn after turn
  if (isOnCooldown(state, conversationId, top.capability.id, config.cooldownTurns)) {
    if (!options.dryRun) saveState(state);
    return { action: "silent", matches: [], usedStage2, stage2Provider, skippedReason: "cooldown" };
  }

  const action: PromptEvaluation["action"] =
    config.mode === "ask" ? "ask" : top.confidence === "auto" ? "auto" : "hint";
  if (!options.dryRun) {
    recordNudgeShown(state, conversationId, top.capability.id, top.confidence);
    saveState(state);
  }

  return { action, matches: finalMatches, usedStage2, stage2Provider };
}

export function handlePostToolUseShared(
  toolName: string | undefined,
  toolArgs: Record<string, unknown> | undefined,
  cwd: string,
): string | null {
  if (!toolName) return null;
  const index = getOrBuildIndex(cwd);
  const state = loadState();
  const detected = detectUsageFromToolCall(state, toolName, toolArgs, index.capabilities);
  if (detected) {
    saveState(state);
  }
  return detected;
}
