import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getAgyConfigDir, getAgyDataDirs, getClaudeGlobalDir } from "./paths.js";
import { ensureDir, readJsonSafe, writeJsonAtomic } from "./storage.js";

export type InstallTarget = "all" | "claude" | "agy";
export type InstallScope = "global" | "project";

export interface InstallAction {
  platform: "claude" | "agy";
  status: "installed" | "updated" | "removed" | "not_found";
  detail: string;
}

const CLAUDE_HOOK_MARKER = "hook claude ";
const AGY_HOOK_KEY = "skill-nudge";

function getPackageRoot(): string {
  const thisFile = fileURLToPath(import.meta.url);
  // Works from both dist/installer.js and dist-test/src/installer.js
  const dir = path.dirname(thisFile);
  if (fs.existsSync(path.join(dir, "..", "package.json"))) {
    return path.resolve(dir, "..");
  }
  return path.resolve(dir, "..", "..");
}

export function getCliEntryPath(): string {
  const pkgRoot = getPackageRoot();
  const distCli = path.join(pkgRoot, "dist", "cli.js");
  return distCli;
}

function buildHookCommand(cliPath: string, platform: "claude" | "agy", event: string): string {
  const quoted = `"${cliPath.replace(/"/g, '\\"')}"`;
  return `node ${quoted} hook ${platform} ${event}`;
}

function backupFileIfExists(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const backupPath = `${filePath}.skill-nudge.bak`;
  if (!fs.existsSync(backupPath)) {
    fs.copyFileSync(filePath, backupPath);
  }
}

interface ClaudeHookEntry {
  matcher?: string;
  hooks?: Array<{ type?: string; command?: string; timeout?: number }>;
}

interface ClaudeSettings {
  hooks?: Record<string, ClaudeHookEntry[]>;
  [key: string]: unknown;
}

function isOurClaudeHook(entry: ClaudeHookEntry): boolean {
  if (!Array.isArray(entry.hooks)) return false;
  return entry.hooks.some((h) => typeof h.command === "string" && h.command.includes(CLAUDE_HOOK_MARKER));
}

function installClaude(scope: InstallScope, cwd: string, cliPath: string): InstallAction {
  const baseDir = scope === "project" ? path.join(cwd, ".claude") : getClaudeGlobalDir();
  const settingsPath = path.join(baseDir, "settings.json");
  ensureDir(baseDir);
  backupFileIfExists(settingsPath);

  const settings = readJsonSafe<ClaudeSettings>(settingsPath, {});
  if (!settings.hooks || typeof settings.hooks !== "object") {
    settings.hooks = {};
  }

  const upsertEvent = (eventName: string, entry: ClaudeHookEntry): boolean => {
    const list = Array.isArray(settings.hooks![eventName]) ? settings.hooks![eventName]! : [];
    const hadExisting = list.some(isOurClaudeHook);
    const filtered = list.filter((e) => !isOurClaudeHook(e));
    filtered.push(entry);
    settings.hooks![eventName] = filtered;
    return hadExisting;
  };

  const hadPrompt = upsertEvent("UserPromptSubmit", {
    hooks: [
      {
        type: "command",
        command: buildHookCommand(cliPath, "claude", "user-prompt-submit"),
        timeout: 5,
      },
    ],
  });

  const hadTool = upsertEvent("PostToolUse", {
    matcher: "*",
    hooks: [
      {
        type: "command",
        command: buildHookCommand(cliPath, "claude", "post-tool-use"),
        timeout: 5,
      },
    ],
  });

  writeJsonAtomic(settingsPath, settings);

  // Install /which and /nudge commands if absent
  const commandsDir = path.join(baseDir, "commands");
  for (const cmdFile of ["which.md", "nudge.md"]) {
    const dest = path.join(commandsDir, cmdFile);
    const src = path.join(getPackageRoot(), "commands", cmdFile);
    if (!fs.existsSync(dest) && fs.existsSync(src)) {
      ensureDir(commandsDir);
      fs.copyFileSync(src, dest);
    }
  }

  return {
    platform: "claude",
    status: hadPrompt || hadTool ? "updated" : "installed",
    detail: settingsPath,
  };
}

function uninstallClaude(scope: InstallScope, cwd: string): InstallAction {
  const baseDir = scope === "project" ? path.join(cwd, ".claude") : getClaudeGlobalDir();
  const settingsPath = path.join(baseDir, "settings.json");
  if (!fs.existsSync(settingsPath)) {
    return { platform: "claude", status: "not_found", detail: settingsPath };
  }

  const settings = readJsonSafe<ClaudeSettings>(settingsPath, {});
  if (!settings.hooks || typeof settings.hooks !== "object") {
    return { platform: "claude", status: "not_found", detail: settingsPath };
  }

  let removedAny = false;
  for (const eventName of ["UserPromptSubmit", "PostToolUse"]) {
    const list = settings.hooks[eventName];
    if (!Array.isArray(list)) continue;
    const filtered = list.filter((e) => !isOurClaudeHook(e));
    if (filtered.length !== list.length) {
      removedAny = true;
      if (filtered.length === 0) {
        delete settings.hooks[eventName];
      } else {
        settings.hooks[eventName] = filtered;
      }
    }
  }

  if (removedAny) {
    writeJsonAtomic(settingsPath, settings);
  }

  return {
    platform: "claude",
    status: removedAny ? "removed" : "not_found",
    detail: settingsPath,
  };
}

function buildAgyHooksEntry(cliPath: string): Record<string, unknown> {
  return {
    PreInvocation: [
      {
        type: "command",
        command: buildHookCommand(cliPath, "agy", "pre-invocation"),
        timeout: 5,
      },
    ],
    PostToolUse: [
      {
        matcher: "*",
        hooks: [
          {
            type: "command",
            command: buildHookCommand(cliPath, "agy", "post-tool-use"),
            timeout: 5,
          },
        ],
      },
    ],
  };
}

function installAgy(scope: InstallScope, cwd: string, cliPath: string): InstallAction {
  const pkgRoot = getPackageRoot();

  if (scope === "project") {
    const agentsDir = path.join(cwd, ".agents");
    const hooksPath = path.join(agentsDir, "hooks.json");
    ensureDir(agentsDir);
    backupFileIfExists(hooksPath);
    const existing = readJsonSafe<Record<string, unknown>>(hooksPath, {});
    const had = AGY_HOOK_KEY in existing;
    existing[AGY_HOOK_KEY] = buildAgyHooksEntry(cliPath);
    writeJsonAtomic(hooksPath, existing);

    const skillSrc = path.join(pkgRoot, "skills", "which", "SKILL.md");
    const skillDest = path.join(agentsDir, "skills", "which", "SKILL.md");
    if (!fs.existsSync(skillDest) && fs.existsSync(skillSrc)) {
      ensureDir(path.dirname(skillDest));
      fs.copyFileSync(skillSrc, skillDest);
    }

    return {
      platform: "agy",
      status: had ? "updated" : "installed",
      detail: hooksPath,
    };
  }

  // Global: install as a clean native Antigravity plugin under ~/.gemini/config/plugins/skill-nudge/
  const pluginDir = path.join(getAgyConfigDir(), "plugins", AGY_HOOK_KEY);
  const had = fs.existsSync(path.join(pluginDir, "hooks.json"));
  ensureDir(pluginDir);

  writeJsonAtomic(path.join(pluginDir, "plugin.json"), {
    name: "skill-nudge",
    version: "0.1.0",
    description: "Prompt-time skill, slash-command, plugin, and MCP matcher for Antigravity.",
  });

  writeJsonAtomic(path.join(pluginDir, "hooks.json"), {
    [AGY_HOOK_KEY]: buildAgyHooksEntry(cliPath),
  });

  const skillSrc = path.join(pkgRoot, "skills", "which", "SKILL.md");
  const skillDest = path.join(pluginDir, "skills", "which", "SKILL.md");
  if (fs.existsSync(skillSrc)) {
    ensureDir(path.dirname(skillDest));
    fs.copyFileSync(skillSrc, skillDest);
  }

  // Install global `/nudge` skill into ~/.gemini/config/skills/nudge/ so Antigravity `/` menu autocompletes `/nudge` directly
  const nudgeSkillSrc = path.join(pkgRoot, "skills", "nudge", "SKILL.md");
  const nudgeSkillDest = path.join(getAgyConfigDir(), "skills", "nudge", "SKILL.md");
  if (fs.existsSync(nudgeSkillSrc)) {
    ensureDir(path.dirname(nudgeSkillDest));
    fs.copyFileSync(nudgeSkillSrc, nudgeSkillDest);
  }

  // Also refresh /nudge command into existing Antigravity commands dirs
  const nudgeCmdSrc = path.join(pkgRoot, "commands", "nudge.md");
  if (fs.existsSync(nudgeCmdSrc)) {
    for (const dataDir of getAgyDataDirs()) {
      const cmdDir = path.join(dataDir, "commands");
      if (fs.existsSync(dataDir)) {
        const dest = path.join(cmdDir, "nudge.md");
        ensureDir(cmdDir);
        fs.copyFileSync(nudgeCmdSrc, dest);
      }
    }
  }

  return {
    platform: "agy",
    status: had ? "updated" : "installed",
    detail: pluginDir,
  };
}

function uninstallAgy(scope: InstallScope, cwd: string): InstallAction {
  if (scope === "project") {
    const hooksPath = path.join(cwd, ".agents", "hooks.json");
    if (!fs.existsSync(hooksPath)) {
      return { platform: "agy", status: "not_found", detail: hooksPath };
    }
    const existing = readJsonSafe<Record<string, unknown>>(hooksPath, {});
    if (!(AGY_HOOK_KEY in existing)) {
      return { platform: "agy", status: "not_found", detail: hooksPath };
    }
    delete existing[AGY_HOOK_KEY];
    writeJsonAtomic(hooksPath, existing);
    return { platform: "agy", status: "removed", detail: hooksPath };
  }

  const pluginDir = path.join(getAgyConfigDir(), "plugins", AGY_HOOK_KEY);
  const nudgeSkillDir = path.join(getAgyConfigDir(), "skills", "nudge");
  const hadPlugin = fs.existsSync(pluginDir);
  const hadSkill = fs.existsSync(nudgeSkillDir);
  if (!hadPlugin && !hadSkill) {
    return { platform: "agy", status: "not_found", detail: pluginDir };
  }
  if (hadPlugin) fs.rmSync(pluginDir, { recursive: true, force: true });
  if (hadSkill) fs.rmSync(nudgeSkillDir, { recursive: true, force: true });
  return { platform: "agy", status: "removed", detail: pluginDir };
}

export function installHooks(
  target: InstallTarget,
  scope: InstallScope,
  cwd = process.cwd(),
  cliPath = getCliEntryPath(),
): InstallAction[] {
  const actions: InstallAction[] = [];
  if (target === "all" || target === "claude") {
    actions.push(installClaude(scope, cwd, cliPath));
  }
  if (target === "all" || target === "agy") {
    actions.push(installAgy(scope, cwd, cliPath));
  }
  return actions;
}

export function uninstallHooks(
  target: InstallTarget,
  scope: InstallScope,
  cwd = process.cwd(),
): InstallAction[] {
  const actions: InstallAction[] = [];
  if (target === "all" || target === "claude") {
    actions.push(uninstallClaude(scope, cwd));
  }
  if (target === "all" || target === "agy") {
    actions.push(uninstallAgy(scope, cwd));
  }
  return actions;
}

export function inspectInstallation(cwd = process.cwd()): {
  claudeGlobal: boolean;
  claudeProject: boolean;
  agyGlobal: boolean;
  agyProject: boolean;
  cliPath: string;
  cliBuilt: boolean;
} {
  const checkClaude = (dir: string): boolean => {
    const p = path.join(dir, "settings.json");
    const s = readJsonSafe<ClaudeSettings>(p, {});
    return Boolean(s.hooks?.UserPromptSubmit?.some(isOurClaudeHook));
  };

  const agyGlobal = fs.existsSync(path.join(getAgyConfigDir(), "plugins", AGY_HOOK_KEY, "hooks.json"));
  const agyProjHooks = readJsonSafe<Record<string, unknown>>(path.join(cwd, ".agents", "hooks.json"), {});
  const agyProject = AGY_HOOK_KEY in agyProjHooks;
  const cliPath = getCliEntryPath();

  return {
    claudeGlobal: checkClaude(getClaudeGlobalDir()),
    claudeProject: checkClaude(path.join(cwd, ".claude")),
    agyGlobal,
    agyProject,
    cliPath,
    cliBuilt: fs.existsSync(cliPath),
  };
}
