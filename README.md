# skill-nudge

Prompt-time skill, command, plugin, and MCP matcher for **Claude Code** and **Google Antigravity (`agy`)**.

You install 80 skills, forget 75 of them, and your agent truncates the rest out of its context budget. `skill-nudge` sits in the prompt hook, indexes everything on disk, and asks if you want to use a matching tool before the agent starts from scratch.

<p align="center">
  <picture>
    <source srcset="assets/demo.webp" type="image/webp" />
    <img src="assets/demo.gif" alt="skill-nudge walkthrough demo" width="900" />
  </picture>
</p>

## Why this exists

- **Context truncation hides your own skills.** Once you have 50+ skills installed, both Claude Code and Antigravity drop descriptions to stay inside the prompt budget. The model literally cannot pick a skill whose description was evicted.
- **Slash commands, plugins, and MCP tools stay invisible.** Unless you remember the exact `/command`, you never run it.
- **Naive keyword hooks are noisy.** Most `UserPromptSubmit` scripts score `NOT FOR` exclusions as positive hits, misfire on `"yes"` or pasted stack traces, and never learn when you ignore them.

## Install

Requires Node 20+. Zero runtime dependencies.

```bash
git clone https://github.com/ProbotisOP/skill-nudge.git
cd skill-nudge
npm install
npm run build
npm link           # puts `nudge` on PATH
nudge install      # wires Antigravity plugin + Claude Code hooks
nudge doctor       # check hooks and indexed count
```

Open a new `agy` or Claude Code session. Existing hooks in `~/.claude/settings.json` are backed up and left untouched.

## What happens when you prompt

```text
> lets create a short film on flying cars

? Nudge found installed skill(s) for this task — use one?
  1. (Recommended) Use lemo-opuscar skill (short film, video, explainer)
  2. Use HyperFrames skill (short, film, video)
  3. Use StoryFilm skill (film, video, movie)
  4. Skip — handle normally without a skill
  5. Stop nudging completely (turn off Nudge)
```

Short replies (`hi`, `yes`, `looks good`), explicit `/commands`, and pasted logs stay silent.

Turn it off or back on from inside any chat:

```text
/nudge stop
/nudge start
```

## What it indexes

| Source | Paths scanned |
|---|---|
| Skills | `.agents/skills`, `.claude/skills`, `.codex/skills`, `.cursor/skills`, `.opencode/skills`, `~/.agents/skills`, `~/.claude/skills`, `~/.gemini/config/skills`, `~/.gemini/antigravity*/skills`, `~/.codex/skills` |
| Slash commands | `.claude/commands`, `.agents/commands`, `~/.claude/commands`, `~/.gemini/antigravity*/commands` |
| Plugins | Enabled plugins in `~/.gemini/config/plugins`, `.agents/plugins`, `~/.claude/plugins` (respects disabled flags) |
| MCP tools | Cached tool schemas (`~/.gemini/antigravity*/mcp/<server>/*.json`), `mcp_config.json`, `.mcp.json` |

System built-in skills (`builtin/skills/*`) are excluded by default so harness internals never pop up. App-scoped MCP tools (e.g., Roblox, Tableau, Power BI) only match when your prompt names that app.

## Two-stage matching

1. **Stage 1 (local, ~35–45 ms, offline):** Field-weighted BM25 + description bigrams + `USE WHEN` boost + `NOT FOR` penalty + corpus-size-invariant query coverage. Index is cached by directory mtime (~6 ms warm load).
2. **Stage 2 (optional semantic check):** Only runs when Stage 1 surfaces candidates. Verifies real intent so accidental word overlap (like `"works everywhere"` vs a social skill's `"post everywhere"`) gets dropped. Supports:
   - **Ollama** (free, local): micro-LLM judge (`qwen2.5:1.5b`) or local embeddings (`nomic-embed-text`)
   - **Gemini** (`gemini-2.5-flash-lite`), **Anthropic** (`claude-3-5-haiku-latest`), or any **OpenAI-compatible** endpoint (OpenAI, OpenRouter, Groq, LM Studio)

```bash
nudge setup                                                       # auto-detect Ollama or API keys
nudge engine ollama --model qwen2.5:1.5b                          # local LLM judge
nudge engine ollama --ollama-mode embed --model nomic-embed-text  # local embeddings
nudge engine gemini                                               # uses GEMINI_API_KEY
nudge engine lexical                                              # back to offline Stage 1 only
```

Every hook runs under a 2.5 s watchdog and fails open (`{}` + exit `0`). A broken or slow Stage-2 call falls back to Stage 1 and never blocks a prompt.

## Commands

```bash
nudge which "create a short film on flying cars"   # top-3 manual picker
nudge test "clean podcast breaths" --platform agy  # dry-run exact hook JSON + latency
nudge forgotten --days 30                          # installed tools you never use
nudge mode ask                                     # ask | balanced | auto | hint | off
nudge stop / nudge start                           # disable or re-enable globally
nudge mute skill:NoisySkill                        # silence a specific item
nudge trigger skill:Webdesign "framer motion"      # add custom trigger phrase
nudge list --kind skill                            # inspect indexed capabilities
nudge doctor                                       # hook status, Stage-2 status, timings
nudge uninstall                                    # removes only skill-nudge hooks
```

## Modes

- `ask` *(default)* — asks once before tools run, with `Skip` and `Stop nudging`.
- `balanced` — auto-nudges high-confidence matches, hints on medium, silent on low.
- `auto` — injects matching skill directive directly.
- `hint` — one-line hint only, never forces activation.
- `off` — completely disabled until `nudge start` or `/nudge start`.

## Platform notes

- **Antigravity (`agy`):** Installs as a native plugin in `~/.gemini/config/plugins/skill-nudge` (`PreInvocation` gated on `invocationNum === 0` so mid-turn tool loops stay silent, plus `PostToolUse` usage tracking) and registers `/nudge`.
- **Claude Code:** Merges `UserPromptSubmit` and `PostToolUse` into `~/.claude/settings.json` with backup and installs `/which` and `/nudge`.

## License

MIT
