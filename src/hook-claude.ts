import { formatClaudeAskContext, formatInlineHint, formatModelDirective } from "./format.js";
import { evaluatePromptForHook, handlePostToolUseShared } from "./hook-engine.js";
import type { ClaudePostToolUseInput, ClaudeUserPromptSubmitInput } from "./types.js";

export interface ClaudeUserPromptSubmitOutput {
  systemMessage?: string;
  hookSpecificOutput?: {
    hookEventName: "UserPromptSubmit";
    additionalContext: string;
  };
}

export async function runClaudeUserPromptSubmit(
  input: ClaudeUserPromptSubmitInput,
  options: { dryRun?: boolean } = {},
): Promise<ClaudeUserPromptSubmitOutput> {
  const prompt = input.prompt ?? "";
  const cwd = input.cwd || process.cwd();
  const sessionId = input.session_id || "claude-default";

  const evaluation = await evaluatePromptForHook(prompt, cwd, sessionId, {
    dedupePrompt: false,
    dryRun: options.dryRun,
  });

  if (evaluation.action === "control" && evaluation.controlMessage) {
    return {
      systemMessage: "↳ 💡 skill-nudge updated",
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: evaluation.controlMessage,
      },
    };
  }

  if (evaluation.action === "silent" || evaluation.matches.length === 0) {
    return {};
  }

  const top = evaluation.matches[0]!;
  if (evaluation.action === "ask") {
    const names = evaluation.matches.map((m) => m.capability.name).join(", ");
    return {
      systemMessage: `↳ 💡 Nudge found installed skill(s): ${names}`,
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: formatClaudeAskContext(evaluation.matches),
      },
    };
  }

  const isAuto = evaluation.action === "auto";
  const hintLine = formatInlineHint(evaluation.matches, isAuto);

  if (isAuto) {
    return {
      systemMessage: hintLine,
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: formatModelDirective(top),
      },
    };
  }

  return {
    systemMessage: hintLine,
  };
}

export function runClaudePostToolUse(input: ClaudePostToolUseInput): Record<string, never> {
  const cwd = input.cwd || process.cwd();
  handlePostToolUseShared(input.tool_name, input.tool_input, cwd);
  return {};
}
