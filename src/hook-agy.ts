import { loadConfig } from "./config.js";
import { formatAgyDirective, formatAgyUserMarkdown, formatModelDirective } from "./format.js";
import { evaluatePromptForHook, handlePostToolUseShared } from "./hook-engine.js";
import type { AgyPostToolUseInput, AgyPreInvocationInput } from "./types.js";

export interface AgyPreInvocationOutput {
  injectSteps?: Array<{
    systemMessage: {
      systemMessage: string;
      metadata?: {
        user_markdown?: string;
      };
    };
  }>;
}

export async function runAgyPreInvocation(
  input: AgyPreInvocationInput,
  options: { dryRun?: boolean } = {},
): Promise<AgyPreInvocationOutput> {
  // In Antigravity, invocationNum === 0 is the first model call after each user message;
  // invocationNum > 0 are mid-turn tool-loop follow-ups and must stay silent.
  if (typeof input.invocationNum === "number" && input.invocationNum > 0) {
    return {};
  }

  const prompt = input.lastUserInput ?? "";
  const cwd = input.cwd || input.workspacePaths?.[0] || process.cwd();
  const convId = input.conversationId || "agy-default";

  // Only fall back to prompt-hash deduplication when invocationNum is absent
  const evaluation = await evaluatePromptForHook(prompt, cwd, convId, {
    dedupePrompt: typeof input.invocationNum !== "number",
    dryRun: options.dryRun,
  });

  if (evaluation.action === "control") {
    if (!evaluation.controlMessage) return {};
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: evaluation.controlMessage,
          },
        },
      ],
    };
  }

  if (evaluation.action === "silent" || evaluation.matches.length === 0) {
    return {};
  }

  const top = evaluation.matches[0]!;
  const isAuto = evaluation.action === "auto";
  const cfg = loadConfig();

  if (cfg.agyUserMarkdown && evaluation.action !== "ask") {
    const userMarkdown = formatAgyUserMarkdown(evaluation.matches, isAuto);
    const modelText = isAuto ? formatModelDirective(top) : "";
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: modelText,
            metadata: {
              user_markdown: userMarkdown,
            },
          },
        },
      ],
    };
  }

  // Omit metadata map by default to avoid Antigravity CLI <=1.5.24 utils.scrubMessage panic on map<string, string>
  const message = formatAgyDirective(evaluation.matches, evaluation.action);
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: message,
        },
      },
    ],
  };
}

export function runAgyPostToolUse(input: AgyPostToolUseInput): Record<string, never> {
  const cwd = input.cwd || process.cwd();
  handlePostToolUseShared(input.toolCall?.name, input.toolCall?.args, cwd);
  return {};
}
