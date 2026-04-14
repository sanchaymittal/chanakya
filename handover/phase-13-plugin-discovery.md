# Session Handover — Phase 13: plugin-discovery
updated: 2026-04-15
phase: 13
status: superseded
last_completed: superseded by phase-18 (PR #44 merged 2026-04-15)
next_task: brainstorm → spec → plan → dispatch
active_prs: none
active_runs: none
resume: |
  Phase 13: make chanakya skills/hooks/plugins discoverable by all major AI agents.
  Move skills to top-level skills/ dir. Add per-agent install files (.claude-plugin/,
  .codex/INSTALL.md, GEMINI.md update, hooks discovery). Mirror obra/superpowers pattern.
  Steps: brainstorm → write spec → write impl plan → dispatch via chanakya-harness.

context: |
  Goal: chanakya skills and hooks should be discoverable by any AI agent — not just
  Claude Code. Currently skills live only in .claude/skills/ (Claude-specific path).

  Deliverables:
  1. skills/ (top-level) — canonical location for all skills, mirroring superpowers
     - Move .claude/skills/chanakya-harness/ → skills/chanakya-harness/
     - Move .claude/skills/session-handover/ → skills/session-handover/
     - Update .claude/skills/ references accordingly (symlink or copy)

  2. .claude-plugin/ — Claude Code plugin discovery
     - plugin.json (name, description, version, author, homepage, repository, license, keywords)
     - marketplace.json (plugin registry entry)
     Reference: https://github.com/obra/superpowers/tree/main/.claude-plugin

  3. .codex/INSTALL.md — Codex installation instructions
     Reference: https://github.com/obra/superpowers/blob/main/.codex/INSTALL.md
     Pattern: clone repo, symlink skills dir to ~/.agents/skills/chanakya

  4. GEMINI.md — update to reference skills via @./skills/ syntax
     Reference: superpowers GEMINI.md uses @./skills/using-superpowers/SKILL.md
     Currently GEMINI.md has only graphify content — add skill discovery section

  5. hooks/ — hook discovery files for each agent
     Reference: obra/superpowers has hooks/hooks.json, hooks/hooks-cursor.json,
     hooks/session-start/, hooks/run-hook.cmd
     Chanakya currently has hooks only in .claude/settings.json — needs portable format

  6. Optionally: .opencode/INSTALL.md if opencode support desired
     Reference: https://github.com/obra/superpowers/blob/main/.opencode/INSTALL.md

  Current state:
  - .claude/skills/chanakya-harness/SKILL.md — lean harness discipline skill
  - .claude/skills/session-handover/SKILL.md — handover + fresh session skill
  - CLAUDE.md, AGENTS.md, GEMINI.md all exist
  - No .claude-plugin/, .codex/, top-level skills/ yet
  - .github/ exists (from phase 11)

  Reference repo: https://github.com/obra/superpowers
  Architecture principle: MCP tools = dumb primitives. Domain logic in harness prompt.
  Main branch is clean. Phase 12 (agents-md) complete.
