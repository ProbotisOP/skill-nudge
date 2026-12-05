import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { DEFAULT_CONFIG } from "../src/config.js";
import { discoverCapabilities } from "../src/discovery.js";
import { extractTriggerClauses, parseFrontmatter } from "../src/parser.js";
import { isCapabilityAlreadyNamed, scoreCapabilities, shouldSkipPrompt } from "../src/scorer.js";
import type { Capability, NudgeState } from "../src/types.js";

function makeCap(overrides: Partial<Capability>): Capability {
  return {
    id: overrides.id ?? "skill:demo",
    name: overrides.name ?? "demo",
    kind: overrides.kind ?? "skill",
    scope: overrides.scope ?? "global",
    platform: overrides.platform ?? "shared",
    description: overrides.description ?? "",
    positiveTriggers: overrides.positiveTriggers ?? [],
    negativeTriggers: overrides.negativeTriggers ?? [],
    keywords: overrides.keywords ?? [],
    sourcePath: overrides.sourcePath ?? "/tmp/demo/SKILL.md",
    invokeHint: overrides.invokeHint ?? "demo skill",
    contentHash: overrides.contentHash ?? "abc123",
    ...overrides,
  };
}

describe("parser", () => {
  it("parses folded YAML frontmatter and extracts USE WHEN vs NOT FOR clauses", () => {
    const md = `---
name: Art
description: >-
  Static visual content in 20 formats.
  USE WHEN illustration, diagram, infographic, wallpaper.
  NOT FOR video or animation (HyperFrames), web UI design (Webdesign).
---

# Art Skill

Generates diagrams and images.
`;
    const { fields } = parseFrontmatter(md);
    assert.equal(fields.name, "Art");
    const clauses = extractTriggerClauses(String(fields.description));
    assert.ok(clauses.positiveTriggers.includes("illustration"));
    assert.ok(clauses.positiveTriggers.includes("infographic"));
    assert.ok(clauses.negativeTriggers.some((n) => n.includes("video or animation")));
    assert.ok(clauses.negativeTriggers.some((n) => n.includes("web UI design")));
    assert.ok(!clauses.cleanDescription.includes("NOT FOR"));
  });
});

describe("scorer", () => {
  const sampleCaps: Capability[] = [
    makeCap({
      id: "skill:webdesign",
      name: "Webdesign",
      description: "Designs and integrates web interfaces, landing pages, UI animations, and prototypes.",
      positiveTriggers: ["web design", "UI design", "landing page", "frontend design", "create prototype", "polish UI"],
      negativeTriggers: ["illustrations", "logos", "video"],
      keywords: ["web", "design", "ui", "frontend"],
    }),
    makeCap({
      id: "skill:art",
      name: "Art",
      description: "Static visual content: diagrams, infographics, comics, icons, wallpaper.",
      positiveTriggers: ["illustration", "diagram", "infographic", "wallpaper", "icon"],
      negativeTriggers: ["video or animation", "web UI design", "landing page"],
      keywords: ["art", "illustration", "diagram"],
    }),
    makeCap({
      id: "skill:audioeditor",
      name: "AudioEditor",
      description: "Cleans spoken audio via Whisper transcription and ffmpeg cuts, removing filler words and dead air.",
      positiveTriggers: ["clean audio", "remove filler words", "clean podcast", "cut dead air", "tame the breaths"],
      negativeTriggers: ["video composition"],
      keywords: ["audio", "editor", "podcast"],
    }),
  ];

  it("matches UI/Webdesign and suppresses Art via NOT FOR on an animated landing page prompt", () => {
    const matches = scoreCapabilities(
      "i want to create a good animated landing page with smooth UI design",
      sampleCaps,
      DEFAULT_CONFIG,
      undefined,
      { limit: 3, includeSilent: true },
    );
    assert.ok(matches.length >= 1);
    assert.equal(matches[0]!.capability.id, "skill:webdesign");
    assert.ok(matches[0]!.confidence === "auto" || matches[0]!.confidence === "hint");
    const artMatch = matches.find((m) => m.capability.id === "skill:art");
    assert.ok(!artMatch || artMatch.score < matches[0]!.score * 0.5);
  });

  it("matches UI/Webdesign on concise UI/UX prompts even with typos", () => {
    const matches = scoreCapabilities(
      "lets update the UI and UX of this .. i dont like it riht now",
      sampleCaps,
      DEFAULT_CONFIG,
      undefined,
      { limit: 3 },
    );
    assert.ok(matches.length >= 1);
    assert.equal(matches[0]!.capability.id, "skill:webdesign");
  });

  it("skips conversational, short, and explicit slash-command prompts", () => {
    assert.equal(shouldSkipPrompt("yes").skip, true);
    assert.equal(shouldSkipPrompt("looks good!").skip, true);
    assert.equal(shouldSkipPrompt("yes looks good").skip, true);
    assert.equal(shouldSkipPrompt("ok thanks continue").skip, true);
    assert.equal(shouldSkipPrompt("/which ui").skip, true);
    assert.equal(shouldSkipPrompt("lets create UI").skip, false);
    assert.equal(shouldSkipPrompt("make a headshot").skip, false);
    assert.equal(shouldSkipPrompt("clean my podcast audio and remove filler words").skip, false);
  });

  it("detects when the user already explicitly named the skill", () => {
    assert.equal(isCapabilityAlreadyNamed("Use Webdesign to build a hero section", sampleCaps[0]!), true);
    assert.equal(isCapabilityAlreadyNamed("Build an animated hero section", sampleCaps[0]!), false);
  });

  it("ignores builtin system skills and unrelated MCP tools by default", () => {
    const caps: Capability[] = [
      makeCap({
        id: "skill:automation",
        name: "automation",
        scope: "builtin",
        description: "Automate user tasks and prompts.",
        positiveTriggers: ["automate task"],
      }),
      makeCap({
        id: "mcp:roblox_studio/generate_animation",
        name: "Roblox_Studio:generate_animation",
        kind: "mcp",
        serverName: "Roblox_Studio",
        description: "Generate Roblox character animations.",
        keywords: ["roblox", "generate", "animation"],
      }),
    ];
    const matches = scoreCapabilities(
      "lets update motion graphics for this site",
      caps,
      DEFAULT_CONFIG,
      undefined,
      { limit: 3 },
    );
    assert.equal(matches.length, 0);
  });

  it("quietens repeatedly ignored skills via adaptive suppression", () => {
    const state: NudgeState = {
      version: 1,
      usage: {
        "skill:audioeditor": {
          shownCount: 6,
          autoCount: 2,
          usedCount: 0,
          ignoredStreak: 6,
          firstSeenAt: Date.now() - 10000,
        },
      },
      learnedPairs: [],
      conversations: {},
    };
    const withoutPenalty = scoreCapabilities("clean podcast audio", sampleCaps, DEFAULT_CONFIG, undefined, {
      limit: 1,
      includeSilent: true,
    });
    const withPenalty = scoreCapabilities("clean podcast audio", sampleCaps, DEFAULT_CONFIG, state, {
      limit: 1,
      includeSilent: true,
    });
    assert.equal(withoutPenalty[0]!.capability.id, "skill:audioeditor");
    assert.notEqual(withPenalty[0]!.confidence, "auto");
  });
});

describe("discovery", () => {
  it("discovers workspace skills, commands, enabled plugins, and cached MCP tools while skipping disabled plugins", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nudge-disc-"));
    const prevEnv = {
      SKILL_NUDGE_TEST_HOME: process.env.SKILL_NUDGE_TEST_HOME,
      SKILL_NUDGE_CLAUDE_DIR: process.env.SKILL_NUDGE_CLAUDE_DIR,
      SKILL_NUDGE_AGY_CONFIG_DIR: process.env.SKILL_NUDGE_AGY_CONFIG_DIR,
      SKILL_NUDGE_AGY_DATA_DIR: process.env.SKILL_NUDGE_AGY_DATA_DIR,
    };

    try {
      const fakeHome = path.join(tmp, "home");
      const fakeClaude = path.join(fakeHome, ".claude");
      const fakeAgyCfg = path.join(fakeHome, ".gemini", "config");
      const fakeAgyData = path.join(fakeHome, ".gemini", "antigravity-cli");
      const workspace = path.join(tmp, "repo");

      process.env.SKILL_NUDGE_TEST_HOME = fakeHome;
      process.env.SKILL_NUDGE_CLAUDE_DIR = fakeClaude;
      process.env.SKILL_NUDGE_AGY_CONFIG_DIR = fakeAgyCfg;
      process.env.SKILL_NUDGE_AGY_DATA_DIR = fakeAgyData;

      fs.mkdirSync(path.join(workspace, ".git"), { recursive: true });
      fs.mkdirSync(path.join(fakeHome, ".agents", "skills", "global-film"), { recursive: true });
      fs.writeFileSync(
        path.join(fakeHome, ".agents", "skills", "global-film", "SKILL.md"),
        "---\nname: global-film\ndescription: Produce short films in code.\n---\n",
      );
      fs.mkdirSync(path.join(workspace, ".agents", "skills", "anim-studio"), { recursive: true });
      fs.writeFileSync(
        path.join(workspace, ".agents", "skills", "anim-studio", "SKILL.md"),
        "---\nname: anim-studio\ndescription: Motion and animation studio for React pages.\n---\n",
      );

      fs.mkdirSync(path.join(fakeClaude, "commands"), { recursive: true });
      fs.writeFileSync(
        path.join(fakeClaude, "commands", "ship.md"),
        "---\ndescription: Deploy the production build to Cloudflare Pages.\n---\n",
      );

      // Enabled vs disabled plugins
      fs.mkdirSync(path.join(fakeAgyCfg, "plugins", "disabled-plug", "skills", "hidden"), { recursive: true });
      fs.writeFileSync(path.join(fakeAgyCfg, "plugins", "disabled-plug", "plugin.json"), JSON.stringify({ name: "disabled-plug", disabled: true }));
      fs.writeFileSync(
        path.join(fakeAgyCfg, "plugins", "disabled-plug", "skills", "hidden", "SKILL.md"),
        "---\nname: hidden\ndescription: Should not be indexed.\n---\n",
      );

      // Cached MCP tool JSON
      fs.mkdirSync(path.join(fakeAgyData, "mcp", "browsermcp"), { recursive: true });
      fs.writeFileSync(
        path.join(fakeAgyData, "mcp", "browsermcp", "browser.json"),
        JSON.stringify({ name: "browser", description: "Controls Chrome browser tabs, clicks, and screenshots." }),
      );

      const { capabilities } = discoverCapabilities(workspace);
      const ids = new Set(capabilities.map((c) => c.id));

      assert.ok(ids.has("skill:anim-studio"));
      assert.ok(ids.has("skill:global-film"), "global ~/.agents/skills must be discovered from inside any git repo");
      assert.ok(ids.has("command:ship"));
      assert.ok(ids.has("mcp:browsermcp/browser"));
      assert.ok(!ids.has("skill:hidden"), "disabled plugin skill must not be indexed");
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
