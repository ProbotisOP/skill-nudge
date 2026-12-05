import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { extractMarkdownSummary, extractTriggerClauses, parseFrontmatter, splitIdentifier } from "./parser.js";
import { getAgyConfigDir, getDiscoveryRoots, type DiscoveryRoot } from "./paths.js";
import { readFileHeadSafe, readJsonSafe } from "./storage.js";
import type { Capability, CapabilityScope, Platform } from "./types.js";

const SCOPE_PRIORITY: Record<CapabilityScope, number> = {
  workspace: 3,
  global: 2,
  builtin: 1,
};

function sha256Short(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex").slice(0, 16);
}

function getAgyPluginStates(): Record<string, boolean> {
  const cfgPath = path.join(getAgyConfigDir(), "config.json");
  const cfg = readJsonSafe<{ plugins?: Record<string, { enabled?: boolean }> }>(cfgPath, {});
  const map: Record<string, boolean> = {};
  if (cfg.plugins && typeof cfg.plugins === "object") {
    for (const [k, v] of Object.entries(cfg.plugins)) {
      if (typeof v?.enabled === "boolean") {
        map[k] = v.enabled;
      }
    }
  }
  return map;
}

function safeRealpath(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

function parseSkillFile(
  filePath: string,
  dirName: string,
  scope: CapabilityScope,
  platform: Platform,
  pluginName?: string,
): Capability | null {
  const content = readFileHeadSafe(filePath, 32768);
  if (!content) return null;

  const { fields, body } = parseFrontmatter(content);
  const rawName = typeof fields.name === "string" && fields.name.trim() ? fields.name.trim() : dirName;
  const rawDesc = typeof fields.description === "string" ? fields.description.trim() : "";
  const { headings, firstParagraph } = extractMarkdownSummary(body);
  const fullDesc = rawDesc || firstParagraph || headings.join(" ");
  if (!fullDesc) return null;

  const clauses = extractTriggerClauses(fullDesc);
  const frontTags = Array.isArray(fields.tags) ? fields.tags : [];
  const argHint = typeof fields["argument-hint"] === "string" ? fields["argument-hint"] : "";
  // Also index key terms from the intro paragraph and argument-hint when frontmatter description is brief
  const introBonus = rawDesc && firstParagraph ? firstParagraph.slice(0, 180) : "";
  const descriptionWithIntro = introBonus
    ? `${clauses.cleanDescription} ${introBonus}`.trim()
    : clauses.cleanDescription;
  const keywords = Array.from(
    new Set([
      ...splitIdentifier(rawName),
      ...frontTags,
      ...headings.slice(0, 6),
      ...(argHint ? splitIdentifier(argHint) : []),
    ]),
  );

  const id = `skill:${rawName.toLowerCase()}`;
  const invokeHint = pluginName ? `${rawName} skill (plugin: ${pluginName})` : `${rawName} skill`;

  return {
    id,
    name: rawName,
    kind: "skill",
    scope,
    platform,
    description: descriptionWithIntro,
    positiveTriggers: clauses.positiveTriggers,
    negativeTriggers: clauses.negativeTriggers,
    keywords,
    sourcePath: filePath,
    invokeHint,
    pluginName,
    contentHash: sha256Short(content),
  };
}

function parseCommandFile(
  filePath: string,
  relName: string,
  scope: CapabilityScope,
  platform: Platform,
  pluginName?: string,
): Capability | null {
  const content = readFileHeadSafe(filePath, 16384);
  if (!content) return null;

  const { fields, body } = parseFrontmatter(content);
  const cmdName = relName.replace(/\.md$/i, "").replace(/\\/g, "/");
  const slashName = `/${cmdName}`;
  const rawDesc = typeof fields.description === "string" ? fields.description.trim() : "";
  const { headings, firstParagraph } = extractMarkdownSummary(body);
  const fullDesc = rawDesc || firstParagraph || headings.join(" ");
  if (!fullDesc) return null;

  const clauses = extractTriggerClauses(fullDesc);
  const argHint = typeof fields["argument-hint"] === "string" ? fields["argument-hint"] : "";
  const keywords = Array.from(
    new Set([...splitIdentifier(cmdName), ...headings.slice(0, 5), ...(argHint ? splitIdentifier(argHint) : [])]),
  );

  return {
    id: `command:${cmdName.toLowerCase()}`,
    name: slashName,
    kind: "command",
    scope,
    platform,
    description: clauses.cleanDescription,
    positiveTriggers: clauses.positiveTriggers,
    negativeTriggers: clauses.negativeTriggers,
    keywords,
    sourcePath: filePath,
    invokeHint: argHint ? `${slashName} ${argHint}` : slashName,
    pluginName,
    contentHash: sha256Short(content),
  };
}

function scanSkillsDir(
  dirPath: string,
  scope: CapabilityScope,
  platform: Platform,
  visited: Set<string>,
  out: Capability[],
  pluginName?: string,
): void {
  const real = safeRealpath(dirPath);
  if (!real || visited.has(`skills:${real}`)) return;
  visited.add(`skills:${real}`);

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const sub = path.join(dirPath, entry.name);
    if (entry.isDirectory() || entry.isSymbolicLink()) {
      const skillFile = path.join(sub, "SKILL.md");
      if (fs.existsSync(skillFile)) {
        const cap = parseSkillFile(skillFile, entry.name, scope, platform, pluginName);
        if (cap) out.push(cap);
      }
    }
  }
}

function scanCommandsDir(
  dirPath: string,
  scope: CapabilityScope,
  platform: Platform,
  visited: Set<string>,
  out: Capability[],
  prefix = "",
  depth = 0,
  pluginName?: string,
): void {
  if (depth > 3) return;
  const real = safeRealpath(dirPath);
  if (!real || visited.has(`commands:${real}`)) return;
  visited.add(`commands:${real}`);

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const nextPrefix = prefix ? `${prefix}:${entry.name}` : entry.name;
      scanCommandsDir(full, scope, platform, visited, out, nextPrefix, depth + 1, pluginName);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      const base = entry.name.slice(0, -3);
      const rel = prefix ? `${prefix}:${base}` : base;
      const cap = parseCommandFile(full, rel, scope, platform, pluginName);
      if (cap) out.push(cap);
    }
  }
}

function scanMcpConfigFile(
  filePath: string,
  scope: CapabilityScope,
  platform: Platform,
  out: Capability[],
  pluginName?: string,
): void {
  const data = readJsonSafe<{ mcpServers?: Record<string, { command?: string; url?: string; description?: string }> }>(
    filePath,
    {},
  );
  if (!data.mcpServers || typeof data.mcpServers !== "object") return;

  for (const [serverName, cfg] of Object.entries(data.mcpServers)) {
    // Only read non-secret fields (never env/headers/tokens)
    const cmdHint = typeof cfg?.command === "string" ? path.basename(cfg.command) : "";
    const desc =
      typeof cfg?.description === "string" && cfg.description.trim()
        ? cfg.description.trim()
        : `MCP server ${serverName}${cmdHint ? ` (${cmdHint})` : ""}`;
    const keywords = Array.from(new Set([...splitIdentifier(serverName), ...(cmdHint ? splitIdentifier(cmdHint) : [])]));
    out.push({
      id: `mcp-server:${serverName.toLowerCase()}`,
      name: serverName,
      kind: "mcp",
      scope,
      platform,
      description: desc,
      positiveTriggers: [],
      negativeTriggers: [],
      keywords,
      sourcePath: filePath,
      invokeHint: `${serverName} MCP server`,
      serverName,
      pluginName,
      contentHash: sha256Short(`${serverName}:${desc}`),
    });
  }
}

function scanMcpCacheDir(
  dirPath: string,
  scope: CapabilityScope,
  platform: Platform,
  visited: Set<string>,
  out: Capability[],
): void {
  const real = safeRealpath(dirPath);
  if (!real || visited.has(`mcp:${real}`)) return;
  visited.add(`mcp:${real}`);

  let servers: fs.Dirent[];
  try {
    servers = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const srv of servers) {
    if (!srv.isDirectory() || srv.name.startsWith(".")) continue;
    const srvDir = path.join(dirPath, srv.name);
    let files: fs.Dirent[];
    try {
      files = fs.readdirSync(srvDir, { withFileTypes: true });
    } catch {
      continue;
    }

    const toolNames: string[] = [];
    const toolDescs: string[] = [];
    for (const f of files) {
      if (!f.isFile() || !f.name.endsWith(".json")) continue;
      const toolPath = path.join(srvDir, f.name);
      const raw = readFileHeadSafe(toolPath, 16384);
      if (!raw) continue;
      let parsed: { name?: string; description?: string; parameters?: { properties?: Record<string, { description?: string }> } };
      try {
        parsed = JSON.parse(raw) as typeof parsed;
      } catch {
        continue;
      }
      const toolName = parsed.name || f.name.slice(0, -5);
      const firstLine = (parsed.description || "").split("\n")[0]?.trim() || "";
      const paramKeys = parsed.parameters?.properties ? Object.keys(parsed.parameters.properties) : [];
      toolNames.push(toolName);
      if (firstLine) toolDescs.push(firstLine);

      // Index individual MCP tool when it has a meaningful description
      if (firstLine.length >= 12) {
        const keywords = Array.from(
          new Set([
            ...splitIdentifier(srv.name),
            ...splitIdentifier(toolName),
            ...paramKeys.flatMap((k) => splitIdentifier(k)),
          ]),
        );
        out.push({
          id: `mcp:${srv.name.toLowerCase()}/${toolName.toLowerCase()}`,
          name: `${srv.name}:${toolName}`,
          kind: "mcp",
          scope,
          platform,
          description: (parsed.description || "").slice(0, 400).replace(/\s+/g, " ").trim(),
          positiveTriggers: [],
          negativeTriggers: [],
          keywords,
          sourcePath: toolPath,
          invokeHint: `MCP ${srv.name} (${toolName})`,
          serverName: srv.name,
          contentHash: sha256Short(raw),
        });
      }
    }

    // Also index server-level summary if instructions.md exists or multiple tools
    const instrPath = path.join(srvDir, "instructions.md");
    const instr = fs.existsSync(instrPath) ? readFileHeadSafe(instrPath, 4096) : null;
    if (toolNames.length > 0 || instr) {
      const summary = instr
        ? extractMarkdownSummary(instr).firstParagraph
        : toolDescs.slice(0, 4).join("; ");
      out.push({
        id: `mcp-server:${srv.name.toLowerCase()}`,
        name: srv.name,
        kind: "mcp",
        scope,
        platform,
        description: summary || `MCP server ${srv.name} with tools: ${toolNames.slice(0, 8).join(", ")}`,
        positiveTriggers: [],
        negativeTriggers: [],
        keywords: Array.from(
          new Set([...splitIdentifier(srv.name), ...toolNames.flatMap((t) => splitIdentifier(t)).slice(0, 24)]),
        ),
        sourcePath: instr ? instrPath : srvDir,
        invokeHint: `${srv.name} MCP server`,
        serverName: srv.name,
        contentHash: sha256Short(`${srv.name}:${toolNames.join(",")}:${summary}`),
      });
    }
  }
}

function scanPluginsDir(
  dirPath: string,
  scope: CapabilityScope,
  platform: Platform,
  pluginStates: Record<string, boolean>,
  visited: Set<string>,
  out: Capability[],
): void {
  const real = safeRealpath(dirPath);
  if (!real || visited.has(`plugins:${real}`)) return;
  visited.add(`plugins:${real}`);

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if ((!entry.isDirectory() && !entry.isSymbolicLink()) || entry.name.startsWith(".")) continue;
    // Skip Claude marketplace catalogs (not installed active plugins)
    if (entry.name === "marketplaces" || entry.name === "store") continue;

    const pluginDir = path.join(dirPath, entry.name);
    const manifestPath =
      [
        path.join(pluginDir, "plugin.json"),
        path.join(pluginDir, ".claude-plugin", "plugin.json"),
        path.join(pluginDir, ".antigravity-plugin", "plugin.json"),
      ].find((p) => fs.existsSync(p)) ?? null;

    if (!manifestPath) continue;

    const manifest = readJsonSafe<{ name?: string; description?: string; disabled?: boolean }>(manifestPath, {});
    const explicitEnabled = pluginStates[entry.name];
    const isEnabled = explicitEnabled !== undefined ? explicitEnabled : manifest.disabled !== true;
    if (!isEnabled) continue;

    const pluginName = manifest.name || entry.name;

    // Index plugin-bundled skills, commands, and MCP configs
    const bundledSkills = path.join(pluginDir, "skills");
    if (fs.existsSync(bundledSkills)) {
      scanSkillsDir(bundledSkills, scope, platform, visited, out, pluginName);
    }
    const bundledCommands = path.join(pluginDir, "commands");
    if (fs.existsSync(bundledCommands)) {
      scanCommandsDir(bundledCommands, scope, platform, visited, out, "", 0, pluginName);
    }
    const bundledMcp = path.join(pluginDir, "mcp_config.json");
    if (fs.existsSync(bundledMcp)) {
      scanMcpConfigFile(bundledMcp, scope, platform, out, pluginName);
    }

    // Also index plugin itself if it has a description
    if (manifest.description && manifest.description.trim().length >= 8) {
      const clauses = extractTriggerClauses(manifest.description.trim());
      out.push({
        id: `plugin:${pluginName.toLowerCase()}`,
        name: pluginName,
        kind: "plugin",
        scope,
        platform,
        description: clauses.cleanDescription,
        positiveTriggers: clauses.positiveTriggers,
        negativeTriggers: clauses.negativeTriggers,
        keywords: splitIdentifier(pluginName),
        sourcePath: manifestPath,
        invokeHint: `${pluginName} plugin`,
        pluginName,
        contentHash: sha256Short(JSON.stringify(manifest)),
      });
    }
  }
}

export function computeRootsFingerprint(roots: DiscoveryRoot[]): string {
  const parts: string[] = [];
  for (const r of roots) {
    try {
      const st = fs.statSync(r.path);
      parts.push(`${r.kind}:${r.path}:${Math.floor(st.mtimeMs)}`);
    } catch {
      // root does not exist
    }
  }
  const agyCfg = path.join(getAgyConfigDir(), "config.json");
  try {
    parts.push(`agycfg:${Math.floor(fs.statSync(agyCfg).mtimeMs)}`);
  } catch {
    // ignore
  }
  return sha256Short(parts.join("|"));
}

export function discoverCapabilities(cwd: string): {
  workspaceRoot: string;
  fingerprint: string;
  capabilities: Capability[];
} {
  const { workspaceRoot, roots } = getDiscoveryRoots(cwd);
  const fingerprint = computeRootsFingerprint(roots);
  const pluginStates = getAgyPluginStates();
  const visited = new Set<string>();
  const raw: Capability[] = [];

  for (const root of roots) {
    if (!fs.existsSync(root.path)) continue;
    switch (root.kind) {
      case "skills":
        scanSkillsDir(root.path, root.scope, root.platform, visited, raw);
        break;
      case "commands":
        scanCommandsDir(root.path, root.scope, root.platform, visited, raw);
        break;
      case "plugins":
        scanPluginsDir(root.path, root.scope, root.platform, pluginStates, visited, raw);
        break;
      case "mcp-cache":
        scanMcpCacheDir(root.path, root.scope, root.platform, visited, raw);
        break;
      case "mcp-config":
      case "claude-json":
        scanMcpConfigFile(root.path, root.scope, root.platform, raw);
        break;
    }
  }

  // Deduplicate by id, keeping highest scope priority (and richer description on ties)
  const dedup = new Map<string, Capability>();
  for (const cap of raw) {
    const existing = dedup.get(cap.id);
    if (!existing) {
      dedup.set(cap.id, cap);
      continue;
    }
    const pNew = SCOPE_PRIORITY[cap.scope];
    const pOld = SCOPE_PRIORITY[existing.scope];
    if (pNew > pOld || (pNew === pOld && cap.description.length > existing.description.length)) {
      dedup.set(cap.id, cap);
    }
  }

  return {
    workspaceRoot,
    fingerprint,
    capabilities: Array.from(dedup.values()).sort((a, b) => a.id.localeCompare(b.id)),
  };
}
