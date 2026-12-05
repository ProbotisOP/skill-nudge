import fs from "node:fs";
import path from "node:path";
import { getHomeDir } from "./storage.js";
import type { CapabilityScope, Platform } from "./types.js";

export interface DiscoveryRoot {
  path: string;
  kind: "skills" | "commands" | "plugins" | "mcp-cache" | "mcp-config" | "claude-json";
  scope: CapabilityScope;
  platform: Platform;
}

const MAX_ANCESTOR_DEPTH = 12;

export function findWorkspaceAncestors(cwd: string): { root: string; dirs: string[] } {
  const start = path.resolve(cwd);
  const dirs: string[] = [];
  let cur = start;
  let gitRoot = start;

  for (let i = 0; i < MAX_ANCESTOR_DEPTH; i++) {
    dirs.push(cur);
    if (fs.existsSync(path.join(cur, ".git"))) {
      gitRoot = cur;
      break;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  return { root: gitRoot, dirs };
}

export function getClaudeGlobalDir(): string {
  return process.env.SKILL_NUDGE_CLAUDE_DIR || path.join(getHomeDir(), ".claude");
}

export function getAgyConfigDir(): string {
  return process.env.SKILL_NUDGE_AGY_CONFIG_DIR || path.join(getHomeDir(), ".gemini", "config");
}

export function getAgyDataDirs(): string[] {
  if (process.env.SKILL_NUDGE_AGY_DATA_DIR) {
    return [process.env.SKILL_NUDGE_AGY_DATA_DIR];
  }
  const home = getHomeDir();
  const candidates = [
    path.join(home, ".gemini", "antigravity-cli"),
    path.join(home, ".gemini", "antigravity"),
    path.join(home, ".gemini", "antigravity-ide"),
  ];
  const envClaudeConfig = process.env.CLAUDE_CONFIG_DIR;
  if (envClaudeConfig && !candidates.includes(envClaudeConfig)) {
    candidates.unshift(envClaudeConfig);
  }
  return candidates;
}

export function getDiscoveryRoots(cwd: string): { workspaceRoot: string; roots: DiscoveryRoot[] } {
  const home = getHomeDir();
  const { root: workspaceRoot, dirs } = findWorkspaceAncestors(cwd);
  const roots: DiscoveryRoot[] = [];
  const seen = new Set<string>();

  const add = (r: DiscoveryRoot): void => {
    const key = `${r.kind}:${path.normalize(r.path).toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    roots.push(r);
  };

  // 1. Workspace hierarchical discovery (highest priority)
  for (const dir of dirs) {
    add({ path: path.join(dir, ".claude", "skills"), kind: "skills", scope: "workspace", platform: "claude" });
    add({ path: path.join(dir, ".claude", "commands"), kind: "commands", scope: "workspace", platform: "claude" });
    add({ path: path.join(dir, ".mcp.json"), kind: "mcp-config", scope: "workspace", platform: "claude" });

    for (const agentDir of [".agents", ".agent"]) {
      add({ path: path.join(dir, agentDir, "skills"), kind: "skills", scope: "workspace", platform: "agy" });
      add({ path: path.join(dir, agentDir, "commands"), kind: "commands", scope: "workspace", platform: "agy" });
      add({ path: path.join(dir, agentDir, "plugins"), kind: "plugins", scope: "workspace", platform: "agy" });
      add({ path: path.join(dir, agentDir, "mcp_config.json"), kind: "mcp-config", scope: "workspace", platform: "agy" });
    }

    // Additional cross-ecosystem workspace skill folders (Codex, Cursor, OpenCode)
    add({ path: path.join(dir, ".codex", "skills"), kind: "skills", scope: "workspace", platform: "codex" });
    add({ path: path.join(dir, ".cursor", "skills"), kind: "skills", scope: "workspace", platform: "cursor" });
    add({ path: path.join(dir, ".opencode", "skills"), kind: "skills", scope: "workspace", platform: "opencode" });
  }

  // 2. Global cross-agent standard discovery (~/.agents, ~/.agent, ~/.codex, ~/.cursor, ~/.config/opencode)
  for (const agentDir of [".agents", ".agent"]) {
    add({ path: path.join(home, agentDir, "skills"), kind: "skills", scope: "global", platform: "shared" });
    add({ path: path.join(home, agentDir, "commands"), kind: "commands", scope: "global", platform: "shared" });
    add({ path: path.join(home, agentDir, "plugins"), kind: "plugins", scope: "global", platform: "shared" });
  }
  add({ path: path.join(home, ".codex", "skills"), kind: "skills", scope: "global", platform: "codex" });
  add({ path: path.join(home, ".cursor", "skills"), kind: "skills", scope: "global", platform: "cursor" });
  add({ path: path.join(home, ".config", "opencode", "skills"), kind: "skills", scope: "global", platform: "opencode" });

  // 3. Global Claude Code discovery
  const claudeDir = getClaudeGlobalDir();
  add({ path: path.join(claudeDir, "skills"), kind: "skills", scope: "global", platform: "claude" });
  add({ path: path.join(claudeDir, "commands"), kind: "commands", scope: "global", platform: "claude" });
  add({ path: path.join(claudeDir, "plugins"), kind: "plugins", scope: "global", platform: "claude" });
  add({ path: path.join(home, ".claude.json"), kind: "claude-json", scope: "global", platform: "claude" });

  // 3. Global Antigravity config discovery
  const agyConfigDir = getAgyConfigDir();
  add({ path: path.join(agyConfigDir, "skills"), kind: "skills", scope: "global", platform: "agy" });
  add({ path: path.join(agyConfigDir, "commands"), kind: "commands", scope: "global", platform: "agy" });
  add({ path: path.join(agyConfigDir, "plugins"), kind: "plugins", scope: "global", platform: "agy" });
  add({ path: path.join(agyConfigDir, "mcp_config.json"), kind: "mcp-config", scope: "global", platform: "agy" });

  // 4. Global Antigravity app/cli/ide data dirs (skills, commands, cached MCP schemas, builtins)
  for (const dataDir of getAgyDataDirs()) {
    add({ path: path.join(dataDir, "skills"), kind: "skills", scope: "global", platform: "agy" });
    add({ path: path.join(dataDir, "commands"), kind: "commands", scope: "global", platform: "agy" });
    add({ path: path.join(dataDir, "mcp"), kind: "mcp-cache", scope: "global", platform: "agy" });
    add({ path: path.join(dataDir, "builtin", "skills"), kind: "skills", scope: "builtin", platform: "agy" });
  }

  return { workspaceRoot, roots };
}
