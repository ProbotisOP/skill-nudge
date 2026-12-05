---
name: nudge
description: Control skill-nudge (stop, start, mode, status) — e.g. /nudge stop or /nudge start
argument-hint: "<stop|start|ask|auto|balanced|hint|status>"
---

Run `nudge $ARGUMENTS` (falling back to `npx skill-nudge $ARGUMENTS` if not on PATH) and report the result in one short line.
- `/nudge stop` disables skill-nudge completely (`mode: off`) until re-enabled.
- `/nudge start` re-enables skill-nudge in your previous mode.
- `/nudge status` shows current mode, hooks, and indexed capability count.
