#!/usr/bin/env node
import fs from "node:fs";
import { getConfigPath, loadConfig, saveConfig, startNudge, stopNudge } from "./config.js";
import { getForgottenCapabilities, loadState, resetLearning } from "./feedback.js";
import { formatForgottenReport, formatWhichTable } from "./format.js";
import { runAgyPostToolUse, runAgyPreInvocation } from "./hook-agy.js";
import { runClaudePostToolUse, runClaudeUserPromptSubmit } from "./hook-claude.js";
import { getOrBuildIndex } from "./index-store.js";
import {
  inspectInstallation,
  installHooks,
  uninstallHooks,
  type InstallScope,
  type InstallTarget,
} from "./installer.js";
import { detectAvailableProviders } from "./reranker.js";
import { scoreCapabilities } from "./scorer.js";
import type {
  AgyPostToolUseInput,
  AgyPreInvocationInput,
  CapabilityKind,
  ClaudePostToolUseInput,
  ClaudeUserPromptSubmitInput,
  NudgeMode,
  Stage2Engine,
} from "./types.js";

const HOOK_WATCHDOG_MS = 2500;
const MAX_STDIN_BYTES = 512 * 1024;

function readStdinSyncBounded(): string {
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(16384);
    while (total < MAX_STDIN_BYTES) {
      let n = 0;
      try {
        n = fs.readSync(0, buf, 0, Math.min(buf.length, MAX_STDIN_BYTES - total), null);
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "EAGAIN") continue;
        break;
      }
      if (n <= 0) break;
      chunks.push(Buffer.from(buf.subarray(0, n)));
      total += n;
    }
    return Buffer.concat(chunks).toString("utf8");
  } catch {
    return "";
  }
}

async function runHookMode(platform: string, event: string): Promise<void> {
  // Hard fail-open watchdog so the agent loop is never blocked
  const timer = setTimeout(() => {
    try {
      process.stdout.write("{}\n");
    } catch {
      // ignore
    }
    process.exit(0);
  }, HOOK_WATCHDOG_MS);
  timer.unref();

  try {
    const raw = readStdinSyncBounded().trim();
    const payload = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    let out: unknown = {};

    if (platform === "agy" && event === "pre-invocation") {
      out = await runAgyPreInvocation(payload as AgyPreInvocationInput);
    } else if (platform === "agy" && event === "post-tool-use") {
      out = runAgyPostToolUse(payload as AgyPostToolUseInput);
    } else if (platform === "claude" && event === "user-prompt-submit") {
      out = await runClaudeUserPromptSubmit(payload as ClaudeUserPromptSubmitInput);
    } else if (platform === "claude" && event === "post-tool-use") {
      out = runClaudePostToolUse(payload as ClaudePostToolUseInput);
    }

    process.stdout.write(`${JSON.stringify(out)}\n`);
  } catch {
    // Always fail open with empty JSON and exit 0
    process.stdout.write("{}\n");
  } finally {
    clearTimeout(timer);
  }
  process.exit(0);
}

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function positionalArgs(args: string[], valuedFlags: string[]): string[] {
  const out: string[] = [];
  const valued = new Set(valuedFlags);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (valued.has(a)) {
      i++;
      continue;
    }
    if (a.startsWith("--")) continue;
    out.push(a);
  }
  return out;
}

function printHelp(): void {
  console.log(`skill-nudge (nudge) — Universal prompt-time skill, command, plugin & MCP matcher

Usage:
  nudge install [--target all|agy|claude] [--scope global|project]
  nudge uninstall [--target all|agy|claude] [--scope global|project]
  nudge setup                                          Detect local Ollama / API keys & configure Stage-2
  nudge engine <lexical|auto|ollama|gemini|anthropic|openai>
               [--model M] [--base-url URL] [--ollama-mode chat|embed] [--api-key-env ENV] [--timeout MS]
  nudge which <task...> [--limit N] [--json]
  nudge test <prompt...> [--platform agy|claude] [--json]
  nudge forgotten [--days N] [--kind skill|command|plugin|mcp] [--json]
  nudge list [--kind skill|command|plugin|mcp] [--scope workspace|global|builtin] [--json]
  nudge index [--force]
  nudge mode <ask|balanced|hint|auto|off>
  nudge stop | start                                   Turn Nudge completely off or back on
  nudge mute <id-or-name>
  nudge unmute <id-or-name>
  nudge trigger <id-or-name> <phrase...>
  nudge status | doctor
  nudge reset-learning
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    printHelp();
    return;
  }

  // Hot path for lifecycle hooks
  if (cmd === "hook") {
    await runHookMode(args[1] ?? "", args[2] ?? "");
    return;
  }

  const rest = args.slice(1);
  const cwd = process.cwd();

  switch (cmd) {
    case "install": {
      const target = (getFlag(rest, "--target") ?? "all") as InstallTarget;
      const scope = (getFlag(rest, "--scope") ?? "global") as InstallScope;
      const actions = installHooks(target, scope, cwd);
      const index = getOrBuildIndex(cwd, true);
      for (const a of actions) {
        console.log(`[${a.platform}] ${a.status}: ${a.detail}`);
      }
      console.log(`Indexed ${index.capabilities.length} installed capabilities.`);
      return;
    }

    case "uninstall": {
      const target = (getFlag(rest, "--target") ?? "all") as InstallTarget;
      const scope = (getFlag(rest, "--scope") ?? "global") as InstallScope;
      const actions = uninstallHooks(target, scope, cwd);
      for (const a of actions) {
        console.log(`[${a.platform}] ${a.status}: ${a.detail}`);
      }
      return;
    }

    case "setup": {
      const cfg = loadConfig();
      const detected = await detectAvailableProviders(cfg.stage2.baseUrl);
      console.log("skill-nudge Stage-2 Semantic Engine Detection:");
      console.log(
        `  Ollama (local, free): ${
          detected.ollamaModels.length > 0
            ? `running (${detected.ollamaModels.slice(0, 5).join(", ")})`
            : "not running on localhost:11434"
        }`,
      );
      console.log(`  GEMINI_API_KEY:       ${detected.hasGemini ? "detected" : "not set"}`);
      console.log(`  ANTHROPIC_API_KEY:    ${detected.hasAnthropic ? "detected" : "not set"}`);
      console.log(`  OPENAI_API_KEY:       ${detected.hasOpenAI ? "detected" : "not set"}`);

      const hasAny =
        detected.ollamaModels.length > 0 || detected.hasGemini || detected.hasAnthropic || detected.hasOpenAI;
      if (hasAny) {
        cfg.stage2.engine = "auto";
        saveConfig(cfg);
        console.log("\nEnabled Stage-2 engine: auto (uses best detected local/API verifier, fails open to Stage 1).");
      } else {
        console.log(
          "\nNo local Ollama or API key detected. Staying on zero-dependency Stage-1 lexical mode.\n" +
            "To enable Stage-2 semantic verification anytime:\n" +
            "  • Free & offline: install Ollama + run `ollama pull qwen2.5:1.5b` (or `nomic-embed-text`), then `nudge engine auto`\n" +
            "  • Cloud fast:     set GEMINI_API_KEY / ANTHROPIC_API_KEY / OPENAI_API_KEY, then `nudge engine auto`",
        );
      }
      return;
    }

    case "engine": {
      const cfg = loadConfig();
      const engineArg = rest[0] as Stage2Engine | undefined;
      if (!engineArg) {
        console.log(
          `Stage-2 engine: ${cfg.stage2.engine} (model=${cfg.stage2.model ?? "default"}, ollamaMode=${cfg.stage2.ollamaMode}, timeoutMs=${cfg.stage2.timeoutMs})`,
        );
        return;
      }
      if (!["lexical", "auto", "ollama", "gemini", "anthropic", "openai"].includes(engineArg)) {
        console.error("Invalid engine. Choose: lexical | auto | ollama | gemini | anthropic | openai");
        process.exit(1);
      }
      cfg.stage2.engine = engineArg;
      const model = getFlag(rest, "--model");
      const baseUrl = getFlag(rest, "--base-url");
      const ollamaMode = getFlag(rest, "--ollama-mode");
      const apiKeyEnv = getFlag(rest, "--api-key-env");
      const timeoutStr = getFlag(rest, "--timeout");
      if (model) cfg.stage2.model = model;
      if (baseUrl) cfg.stage2.baseUrl = baseUrl;
      if (ollamaMode === "chat" || ollamaMode === "embed") cfg.stage2.ollamaMode = ollamaMode;
      if (apiKeyEnv) cfg.stage2.apiKeyEnv = apiKeyEnv;
      if (timeoutStr && Number.isFinite(Number(timeoutStr))) {
        cfg.stage2.timeoutMs = Math.max(300, Math.min(4500, Number(timeoutStr)));
      }
      saveConfig(cfg);
      console.log(
        `Updated Stage-2 engine: ${cfg.stage2.engine} (model=${cfg.stage2.model ?? "default"}, ollamaMode=${cfg.stage2.ollamaMode}, timeoutMs=${cfg.stage2.timeoutMs})`,
      );
      return;
    }

    case "index": {
      const t0 = performance.now();
      const index = getOrBuildIndex(cwd, hasFlag(rest, "--force"));
      const ms = (performance.now() - t0).toFixed(1);
      const counts = { skill: 0, command: 0, plugin: 0, mcp: 0 };
      for (const c of index.capabilities) counts[c.kind]++;
      console.log(
        `Indexed ${index.capabilities.length} capabilities in ${ms}ms ` +
          `(skills: ${counts.skill}, commands: ${counts.command}, plugins: ${counts.plugin}, mcp: ${counts.mcp})`,
      );
      return;
    }

    case "which": {
      const limit = Number(getFlag(rest, "--limit") ?? "3");
      const query = positionalArgs(rest, ["--limit"]).join(" ").trim();
      if (!query) {
        console.error("Usage: nudge which <task description>");
        process.exit(1);
      }
      const index = getOrBuildIndex(cwd);
      const config = loadConfig();
      const state = loadState();
      const matches = scoreCapabilities(query, index.capabilities, config, state, {
        limit: Number.isFinite(limit) && limit > 0 ? limit : 3,
        ignoreMode: true,
        includeSilent: true,
      });
      if (hasFlag(rest, "--json")) {
        console.log(JSON.stringify(matches, null, 2));
      } else {
        console.log(formatWhichTable(query, matches));
      }
      return;
    }

    case "test": {
      const platform = getFlag(rest, "--platform") ?? "agy";
      const prompt = positionalArgs(rest, ["--platform"]).join(" ").trim();
      if (!prompt) {
        console.error("Usage: nudge test <prompt> [--platform agy|claude]");
        process.exit(1);
      }
      const t0 = performance.now();
      const out =
        platform === "claude"
          ? await runClaudeUserPromptSubmit({ prompt, cwd, session_id: "cli-test" }, { dryRun: true })
          : await runAgyPreInvocation(
              { lastUserInput: prompt, cwd, conversationId: "cli-test", invocationNum: 0 },
              { dryRun: true },
            );
      const ms = (performance.now() - t0).toFixed(1);
      if (hasFlag(rest, "--json")) {
        console.log(JSON.stringify({ platform, elapsedMs: Number(ms), output: out }, null, 2));
      } else {
        console.log(`[${platform}] ${ms}ms -> ${JSON.stringify(out, null, 2)}`);
      }
      return;
    }

    case "forgotten": {
      const config = loadConfig();
      const days = Number(getFlag(rest, "--days") ?? String(config.forgottenDays));
      const kindFilter = getFlag(rest, "--kind") as CapabilityKind | undefined;
      const index = getOrBuildIndex(cwd);
      const state = loadState();
      let items = getForgottenCapabilities(index, state, Number.isFinite(days) ? days : config.forgottenDays);
      if (kindFilter) {
        items = items.filter((i) => i.capability.kind === kindFilter);
      }
      if (hasFlag(rest, "--json")) {
        console.log(JSON.stringify(items, null, 2));
      } else {
        console.log(formatForgottenReport(items, days));
      }
      return;
    }

    case "list": {
      const kindFilter = getFlag(rest, "--kind");
      const scopeFilter = getFlag(rest, "--scope");
      const index = getOrBuildIndex(cwd);
      let caps = index.capabilities;
      if (kindFilter) caps = caps.filter((c) => c.kind === kindFilter);
      if (scopeFilter) caps = caps.filter((c) => c.scope === scopeFilter);
      if (hasFlag(rest, "--json")) {
        console.log(JSON.stringify(caps, null, 2));
      } else {
        for (const c of caps) {
          console.log(`${c.kind.padEnd(7)} ${c.scope.padEnd(9)} ${c.name.padEnd(28)} ${c.description.slice(0, 68)}`);
        }
        console.log(`\nTotal: ${caps.length}`);
      }
      return;
    }

    case "stop": {
      stopNudge();
      console.log("skill-nudge stopped (mode: off). Run `nudge start` or `/nudge start` anytime to re-enable.");
      return;
    }

    case "start": {
      const cfg = startNudge();
      console.log(`skill-nudge started (mode: ${cfg.mode}).`);
      return;
    }

    case "mode": {
      const next = rest[0] as NudgeMode | undefined;
      const cfg = loadConfig();
      if (!next) {
        console.log(`Current mode: ${cfg.mode}`);
        return;
      }
      if (!["ask", "balanced", "hint", "auto", "off"].includes(next)) {
        console.error("Invalid mode. Choose one of: ask, balanced, hint, auto, off");
        process.exit(1);
      }
      if (next === "off") {
        stopNudge();
      } else {
        startNudge(next);
      }
      console.log(`Mode updated to: ${next}`);
      return;
    }

    case "mute":
    case "unmute": {
      const target = rest[0]?.trim();
      if (!target) {
        console.error(`Usage: nudge ${cmd} <capability-id-or-name>`);
        process.exit(1);
      }
      const cfg = loadConfig();
      const lower = target.toLowerCase();
      if (cmd === "mute") {
        if (!cfg.mutedIds.some((x) => x.toLowerCase() === lower)) {
          cfg.mutedIds.push(target);
          saveConfig(cfg);
        }
        console.log(`Muted: ${target}`);
      } else {
        cfg.mutedIds = cfg.mutedIds.filter((x) => x.toLowerCase() !== lower);
        saveConfig(cfg);
        console.log(`Unmuted: ${target}`);
      }
      return;
    }

    case "trigger": {
      const id = rest[0]?.trim();
      const phrase = rest.slice(1).join(" ").trim();
      if (!id || !phrase) {
        console.error("Usage: nudge trigger <capability-id-or-name> <trigger phrase>");
        process.exit(1);
      }
      const cfg = loadConfig();
      const list = cfg.customTriggers[id] ?? [];
      if (!list.includes(phrase)) {
        list.push(phrase);
        cfg.customTriggers[id] = list;
        saveConfig(cfg);
      }
      console.log(`Added custom trigger "${phrase}" -> ${id}`);
      return;
    }

    case "reset-learning": {
      resetLearning(loadState());
      console.log("Cleared learned prompt pairs and usage history.");
      return;
    }

    case "status":
    case "doctor": {
      const t0 = performance.now();
      const index = getOrBuildIndex(cwd);
      const indexMs = (performance.now() - t0).toFixed(1);
      const cfg = loadConfig();
      const state = loadState();
      const inst = inspectInstallation(cwd);
      const detected = await detectAvailableProviders(cfg.stage2.baseUrl);
      const counts = { skill: 0, command: 0, plugin: 0, mcp: 0 };
      for (const c of index.capabilities) counts[c.kind]++;
      const usedCount = Object.values(state.usage).filter((u) => u.usedCount > 0).length;

      console.log(`skill-nudge status`);
      console.log(`  mode:          ${cfg.mode} (ask>=${cfg.askThreshold}, auto>=${cfg.autoThreshold}, builtins=${cfg.includeBuiltins ? "on" : "off"})`);
      console.log(
        `  stage-2:       ${cfg.stage2.engine} (model=${cfg.stage2.model ?? "default"}, ollama=${detected.ollamaModels.length > 0 ? "ready" : "off"}, gemini=${detected.hasGemini ? "key" : "no"}, anthropic=${detected.hasAnthropic ? "key" : "no"}, openai=${detected.hasOpenAI ? "key" : "no"})`,
      );
      console.log(`  config:        ${getConfigPath()}`);
      console.log(`  cli bundle:    ${inst.cliBuilt ? "OK" : "MISSING"} (${inst.cliPath})`);
      console.log(`  claude hooks:  global=${inst.claudeGlobal ? "installed" : "not installed"}, project=${inst.claudeProject ? "installed" : "not installed"}`);
      console.log(`  agy hooks:     global=${inst.agyGlobal ? "installed" : "not installed"}, project=${inst.agyProject ? "installed" : "not installed"}`);
      console.log(
        `  indexed:       ${index.capabilities.length} total (${counts.skill} skills, ${counts.command} commands, ${counts.plugin} plugins, ${counts.mcp} mcp) in ${indexMs}ms`,
      );
      console.log(`  learning:      ${usedCount} used capabilities, ${state.learnedPairs.length} learned prompt pairs`);
      console.log(`  muted:         ${cfg.mutedIds.length > 0 ? cfg.mutedIds.join(", ") : "none"}`);
      return;
    }

    default:
      console.error(`Unknown command: ${cmd}`);
      printHelp();
      process.exit(1);
  }
}

void main();
