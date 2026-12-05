---
name: which
description: >-
  Find which installed skill, slash command, plugin, or MCP tool matches a task.
  USE WHEN which skill, what skill should I use, find a skill for, do I have a skill for,
  which command, which tool, skill picker, forgotten skills.
  NOT FOR creating new skills or editing skill files.
---

# /which — Installed Toolbox Picker

Run the local `nudge which` matcher against the user's task description and present the top matching skills, slash commands, plugins, and MCP tools concisely with their match reasons.

## Steps

1. Run `nudge which "<user task>" --json` (or `npx skill-nudge which "<user task>" --json` if not globally linked).
2. Show the top 3 matches (type, name, how to invoke, and why it matched).
3. Ask if the user wants to run the top match now, or proceed immediately if they asked you to execute it.
