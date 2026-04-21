# Selecting a Coding Agent

Load this skill before spawning any agent.

To see the live agent/model catalog for your environment, run:
    chanakya list                 # all available models
    chanakya list --intent coding --effort medium    # filter

For autonomous selection (recommended):
    chanakya run --intent <intent> --effort <effort> '<task intent>'

## Available agents

- **gemini** — Gemini CLI; models `opencode/claude-sonnet-4-6` etc. via `chanakya list`
- **claude-code** — Claude Code CLI (`claude`); Haiku/Sonnet/Opus tiers
- **antigravity** — Antigravity CLI (`ag`); one-shot, no MCP support
- **opencode** — opencode CLI; provider/model format e.g. `opencode/claude-sonnet-4-6`.
  Connects to chanakya MCP via project-local `opencode.json` (remote type).
  Requires `opencode` on PATH. Check: `which opencode`.
