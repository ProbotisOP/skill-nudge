import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadState } from "../src/feedback.js";
import { runAgyPostToolUse, runAgyPreInvocation } from "../src/hook-agy.js";
import { runClaudeUserPromptSubmit } from "../src/hook-claude.js";
import { inspectInstallation, installHooks, uninstallHooks } from "../src/installer.js";

async function withSandbox(
  fn: (dirs: { root: string; workspace: string; claudeDir: string; agyCfgDir: string }) => Promise<void> | void,
): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nudge-hook-"));
  const home = path.join(root, "home");
  const nudgeHome = path.join(root, "nudge-home");
  const claudeDir = path.join(home, ".claude");
  const agyCfgDir = path.join(home, ".gemini", "config");
  const agyDataDir = path.join(home, ".gemini", "antigravity-cli");
  const workspace = path.join(root, "workspace");

  const prev: Record<string, string | undefined> = {
    SKILL_NUDGE_TEST_HOME: process.env.SKILL_NUDGE_TEST_HOME,
    SKILL_NUDGE_HOME: process.env.SKILL_NUDGE_HOME,
    SKILL_NUDGE_CLAUDE_DIR: process.env.SKILL_NUDGE_CLAUDE_DIR,
    SKILL_NUDGE_AGY_CONFIG_DIR: process.env.SKILL_NUDGE_AGY_CONFIG_DIR,
    SKILL_NUDGE_AGY_DATA_DIR: process.env.SKILL_NUDGE_AGY_DATA_DIR,
  };

  try {
    process.env.SKILL_NUDGE_TEST_HOME = home;
    process.env.SKILL_NUDGE_HOME = nudgeHome;
    process.env.SKILL_NUDGE_CLAUDE_DIR = claudeDir;
    process.env.SKILL_NUDGE_AGY_CONFIG_DIR = agyCfgDir;
    process.env.SKILL_NUDGE_AGY_DATA_DIR = agyDataDir;

    fs.mkdirSync(path.join(workspace, ".git"), { recursive: true });
    fs.mkdirSync(path.join(workspace, ".agents", "skills", "web-motion"), { recursive: true });
    fs.writeFileSync(
      path.join(workspace, ".agents", "skills", "web-motion", "SKILL.md"),
      `---
name: web-motion
description: >-
  Creates animated landing pages and smooth UI motion transitions with GSAP and Framer Motion.
  USE WHEN animated landing page, page animations, UI motion, interactive hero section.
  NOT FOR static icons or audio editing.
---
`,
    );

    await fn({ root, workspace, claudeDir, agyCfgDir });
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe("hooks", () => {
  it("Antigravity PreInvocation nudges once per turn, silences mid-turn calls, and fires again on next turn", async () => {
    await withSandbox(async ({ workspace }) => {
      const payload = {
        conversationId: "conv-1",
        cwd: workspace,
        lastUserInput: "help me build an animated landing page with interactive hero section",
        invocationNum: 0,
      };
      const first = await runAgyPreInvocation(payload);
      assert.ok(first.injectSteps && first.injectSteps.length === 1);
      const step = first.injectSteps[0]!.systemMessage;
      assert.ok(step.systemMessage.includes("web-motion"));
      assert.ok(step.systemMessage.includes("ask_question"));
      assert.ok(step.systemMessage.includes("Stop nudging completely"));
      assert.equal(step.metadata, undefined);

      // Mid-turn re-invocation (invocationNum > 0) stays silent
      const second = await runAgyPreInvocation({ ...payload, invocationNum: 1 });
      assert.deepEqual(second, {});

      // New turn in same conversation (invocationNum === 0) fires fresh
      const nextTurn = await runAgyPreInvocation({ ...payload, invocationNum: 0 });
      assert.ok(nextTurn.injectSteps && nextTurn.injectSteps.length === 1);

      // `/nudge stop` disables nudging completely; subsequent prompts stay silent until `/nudge start`
      const stopRes = await runAgyPreInvocation({
        ...payload,
        lastUserInput: "/nudge stop",
        invocationNum: 0,
      });
      assert.ok(stopRes.injectSteps?.[0]?.systemMessage.systemMessage.includes("completely OFF"));
      const afterStop = await runAgyPreInvocation({ ...payload, invocationNum: 0 });
      assert.deepEqual(afterStop, {});

      const startRes = await runAgyPreInvocation({
        ...payload,
        lastUserInput: "/nudge start",
        invocationNum: 0,
      });
      assert.ok(startRes.injectSteps?.[0]?.systemMessage.systemMessage.includes("now ON"));
      const afterStart = await runAgyPreInvocation({ ...payload, invocationNum: 0 });
      assert.ok(afterStart.injectSteps && afterStart.injectSteps.length === 1);

      // PostToolUse reading SKILL.md marks the skill as used and resets ignoredStreak
      runAgyPostToolUse({
        conversationId: "conv-1",
        cwd: workspace,
        toolCall: {
          name: "read_file",
          args: { Path: path.join(workspace, ".agents", "skills", "web-motion", "SKILL.md") },
        },
      });
      const st = loadState();
      assert.equal(st.usage["skill:web-motion"]?.usedCount, 1);
      assert.equal(st.usage["skill:web-motion"]?.ignoredStreak, 0);
    });
  });

  it("Claude Code UserPromptSubmit returns systemMessage + hookSpecificOutput.additionalContext", async () => {
    await withSandbox(async ({ workspace }) => {
      const out = await runClaudeUserPromptSubmit({
        session_id: "sess-1",
        cwd: workspace,
        prompt: "help me build an animated landing page with interactive hero section",
      });
      assert.ok(out.systemMessage?.includes("web-motion"));
      assert.equal(out.hookSpecificOutput?.hookEventName, "UserPromptSubmit");
      assert.ok(out.hookSpecificOutput?.additionalContext.includes("web-motion"));
    });
  });
});

describe("installer", () => {
  it("installs and uninstalls idempotently while preserving unrelated Claude hooks", async () => {
    await withSandbox(({ workspace, claudeDir, agyCfgDir }) => {
      fs.mkdirSync(claudeDir, { recursive: true });
      const settingsPath = path.join(claudeDir, "settings.json");
      fs.writeFileSync(
        settingsPath,
        JSON.stringify({
          hooks: {
            UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo keep-me" }] }],
          },
        }),
      );

      const cliMock = path.join(workspace, "dist", "cli.js");
      const first = installHooks("all", "global", workspace, cliMock);
      assert.equal(first.length, 2);

      // Re-installing updates without duplicating
      installHooks("all", "global", workspace, cliMock);
      const afterInstall = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
        hooks: { UserPromptSubmit: Array<{ hooks: Array<{ command: string }> }> };
      };
      assert.equal(afterInstall.hooks.UserPromptSubmit.length, 2);
      assert.ok(afterInstall.hooks.UserPromptSubmit.some((e) => e.hooks[0]?.command === "echo keep-me"));
      assert.ok(fs.existsSync(path.join(agyCfgDir, "plugins", "skill-nudge", "hooks.json")));

      const info = inspectInstallation(workspace);
      assert.equal(info.claudeGlobal, true);
      assert.equal(info.agyGlobal, true);

      // Uninstall removes only skill-nudge and preserves keep-me
      uninstallHooks("all", "global", workspace);
      const afterUninstall = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as {
        hooks: { UserPromptSubmit: Array<{ hooks: Array<{ command: string }> }> };
      };
      assert.equal(afterUninstall.hooks.UserPromptSubmit.length, 1);
      assert.equal(afterUninstall.hooks.UserPromptSubmit[0]?.hooks[0]?.command, "echo keep-me");
      assert.equal(fs.existsSync(path.join(agyCfgDir, "plugins", "skill-nudge")), false);
    });
  });
});
