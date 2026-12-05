import type { Capability, MatchResult } from "./types.js";

function kindLabel(cap: Capability): string {
  switch (cap.kind) {
    case "skill":
      return `${cap.name} skill`;
    case "command":
      return cap.name.startsWith("/") ? cap.name : `/${cap.name}`;
    case "plugin":
      return `${cap.name} plugin`;
    case "mcp":
      return `${cap.name} MCP`;
  }
}

export function formatInlineHint(matches: MatchResult[], autoInjected: boolean): string {
  const top = matches[0];
  if (!top) return "";
  const label = kindLabel(top.capability);
  const suffix = autoInjected ? " — auto-nudged" : "";
  if (matches.length === 1) {
    return `↳ nudge: ${label} matches (${top.reason})${suffix}`;
  }
  const alts = matches
    .slice(1)
    .map((m) => kindLabel(m.capability))
    .join(", ");
  return `↳ nudge: ${label} matches (${top.reason})${suffix} · also: ${alts}`;
}

export function formatAgyUserMarkdown(matches: MatchResult[], autoInjected: boolean): string {
  const top = matches[0];
  if (!top) return "";
  const label = kindLabel(top.capability);
  const tag = autoInjected ? "using" : "hint";
  const extras =
    matches.length > 1
      ? ` · also: ${matches
          .slice(1)
          .map((m) => `\`${kindLabel(m.capability)}\``)
          .join(", ")}`
      : "";
  return `> 💡 **nudge (${tag}):** \`${label}\` matches _(${top.reason})_${extras}`;
}

export function formatModelDirective(match: MatchResult): string {
  const cap = match.capability;
  switch (cap.kind) {
    case "skill":
      return `[skill-nudge] Relevant installed skill matched (${Math.round(match.score * 100)}% confidence, matched: ${match.reason}): "${cap.name}" at ${cap.sourcePath}. Read its SKILL.md and follow it if it fits the user's request.`;
    case "command":
      return `[skill-nudge] Relevant installed slash command matched (${Math.round(match.score * 100)}% confidence, matched: ${match.reason}): ${cap.invokeHint} (${cap.sourcePath}). Follow its workflow if applicable.`;
    case "mcp":
      return `[skill-nudge] Relevant installed MCP capability matched (${Math.round(match.score * 100)}% confidence, matched: ${match.reason}): ${cap.invokeHint}. Prefer using this MCP tool if it fits the user's task.`;
    case "plugin":
      return `[skill-nudge] Relevant installed plugin matched (${Math.round(match.score * 100)}% confidence, matched: ${match.reason}): "${cap.name}" (${cap.sourcePath}).`;
  }
}

export function formatSoftHintDirective(matches: MatchResult[]): string {
  const top = matches[0];
  if (!top) return "";
  const cap = top.capability;
  return `[skill-nudge hint] Possibly relevant installed ${cap.kind}: "${cap.name}" (${cap.invokeHint}, ${cap.sourcePath}) matched (${top.reason}). Use it only if it genuinely fits the user's request; otherwise ignore this hint.`;
}

export function formatAgyDirective(matches: MatchResult[], action: "ask" | "auto" | "hint"): string {
  const top = matches[0];
  if (!top) return "";

  if (action === "ask") {
    const listLines = matches.map(
      (m, idx) =>
        `${idx + 1}. "${m.capability.name}" (${m.capability.kind}, ${Math.round(m.score * 100)}%, matched: ${m.reason}) — ${m.capability.sourcePath}`,
    );
    const optionLines = matches.map((m, idx) => {
      const prefix = idx === 0 ? "(Recommended) " : "";
      return `- "${prefix}Use ${kindLabel(m.capability)} (${m.reason})"`;
    });
    optionLines.push('- "Skip — handle normally without a skill"');
    optionLines.push('- "Stop nudging completely (turn off Nudge)"');

    return [
      "[skill-nudge] The user did not specify a skill, but has installed capability match(es) for this task:",
      ...listLines,
      "Action required BEFORE running other tools or starting the task: call ask_question once with a single short question:",
      '  question: "💡 Nudge found installed skill(s) for this task — use one?"',
      "  options:",
      ...optionLines,
      "Handling the answer:",
      "- If the user picks a skill/command, read its file and follow it.",
      "- If they pick Skip, proceed normally.",
      '- If they pick "Stop nudging completely", run `nudge stop` (or `node "' +
        process.argv[1] +
        '" stop` if `nudge` is not on PATH), confirm Nudge is off (re-enable anytime with `/nudge start`), and then continue their original task normally.',
    ].join("\n");
  }

  const label = kindLabel(top.capability);
  const alts =
    matches.length > 1
      ? ` · also: ${matches
          .slice(1)
          .map((m) => kindLabel(m.capability))
          .join(", ")}`
      : "";
  const tag = action === "auto" ? "Nudge" : "Nudge (hint)";
  const banner = `↳ 💡 ${tag} → ${label} (${top.reason})${alts}`;

  if (action === "auto") {
    return `${formatModelDirective(top)}\nVisible acknowledgment rule: Output this exact single line as your very first visible line to the user (even alongside your first tool call or before asking a question) so the user knows skill-nudge triggered: ${banner}`;
  }

  return `${formatSoftHintDirective(matches)}\nVisible acknowledgment rule: If this hint is relevant, include this exact single line at the top of your reply (or before tool calls): ${banner}`;
}

export function formatClaudeAskContext(matches: MatchResult[]): string {
  const listLines = matches.map(
    (m, idx) =>
      `${idx + 1}. "${m.capability.name}" (${m.capability.kind}, matched: ${m.reason}) — ${m.capability.sourcePath}`,
  );
  return [
    "[skill-nudge] The user has installed capability match(es) for this task but did not mention one:",
    ...listLines,
    'Before starting the task, briefly ask the user (using AskUserQuestion if available, or a short 1-line numbered choice) which installed skill to use, "Skip — handle normally", or "Stop nudging completely (turn off Nudge)".',
    'If they choose "Stop nudging completely", run `nudge stop` (or `node "' +
      process.argv[1] +
      '" stop`), confirm Nudge is off (re-enable anytime with `/nudge start`), and proceed normally.',
  ].join("\n");
}

export function formatWhichTable(query: string, matches: MatchResult[]): string {
  if (matches.length === 0) {
    return `No installed skill, command, plugin, or MCP matched "${query}".`;
  }
  const lines: string[] = [`Matches for "${query}":`];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]!;
    const pct = `${Math.round(m.score * 100)}%`.padStart(4);
    const band = m.confidence.toUpperCase().padEnd(6);
    const kind = m.capability.kind.padEnd(7);
    const scope = m.capability.scope === "workspace" ? " [project]" : "";
    lines.push(`  ${i + 1}. [${pct} ${band}] ${kind} ${m.capability.name}${scope}`);
    lines.push(`     why: ${m.reason}`);
    lines.push(`     use: ${m.capability.invokeHint}`);
  }
  return lines.join("\n");
}

export function formatForgottenReport(
  items: Array<{ capability: Capability; daysSinceUsed: number | null; shownCount: number }>,
  days: number,
): string {
  if (items.length === 0) {
    return `No forgotten capabilities found (threshold: ${days} days).`;
  }
  const lines: string[] = [
    `Forgotten capabilities (${items.length} installed, unused in ${days}+ days):`,
  ];
  for (const item of items) {
    const age = item.daysSinceUsed === null ? "never used" : `${item.daysSinceUsed}d ago`;
    const kind = item.capability.kind.padEnd(7);
    const desc = item.capability.description.slice(0, 64).replace(/\s+/g, " ");
    lines.push(`  • ${kind} ${item.capability.name.padEnd(24)} (${age}) — ${desc}`);
  }
  return lines.join("\n");
}
