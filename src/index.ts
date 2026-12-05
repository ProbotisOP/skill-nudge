export { DEFAULT_CONFIG, getConfigPath, loadConfig, saveConfig, startNudge, stopNudge } from "./config.js";
export { computeRootsFingerprint, discoverCapabilities } from "./discovery.js";
export {
  checkAndMarkPromptSeen,
  detectUsageFromToolCall,
  getForgottenCapabilities,
  loadState,
  recordCapabilityUsed,
  recordExplicitSlashCommand,
  recordNudgeShown,
  resetLearning,
  saveState,
} from "./feedback.js";
export {
  formatAgyUserMarkdown,
  formatForgottenReport,
  formatInlineHint,
  formatModelDirective,
  formatWhichTable,
} from "./format.js";
export { runAgyPostToolUse, runAgyPreInvocation } from "./hook-agy.js";
export { runClaudePostToolUse, runClaudeUserPromptSubmit } from "./hook-claude.js";
export { evaluatePromptForHook } from "./hook-engine.js";
export { getOrBuildIndex } from "./index-store.js";
export { inspectInstallation, installHooks, uninstallHooks } from "./installer.js";
export { extractMarkdownSummary, extractTriggerClauses, parseFrontmatter, splitIdentifier } from "./parser.js";
export { detectAvailableProviders, probeOllama, rerankWithStage2 } from "./reranker.js";
export { isCapabilityAlreadyNamed, scoreCapabilities, shouldSkipPrompt } from "./scorer.js";
export { expandQuerySynonyms, stemToken, tokenize } from "./synonyms.js";
export type * from "./types.js";
