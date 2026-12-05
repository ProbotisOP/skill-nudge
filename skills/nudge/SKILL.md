---
name: nudge
description: Control skill-nudge — stop nudging (/nudge stop), resume (/nudge start), switch mode (/nudge ask|auto|hint), or check status.
---

# /nudge — Control skill-nudge

Handle the user's `/nudge` subcommand:
- `/nudge stop` → run `nudge stop` (disables skill-nudge completely until re-enabled).
- `/nudge start` → run `nudge start` (re-enables skill-nudge in the previous mode).
- `/nudge ask` / `/nudge auto` / `/nudge balanced` / `/nudge hint` → run `nudge mode <mode>`.
- `/nudge status` (or bare `/nudge`) → run `nudge status`.

Reply in one concise line confirming the updated state.
