# Session Handover — Phase 18: skills-installable
updated: 2026-04-15
phase: 18
status: active
last_completed: phase file created
next_task: write spec → write impl plan → dispatch implementer
active_prs: none
active_runs: none
resume: |
  Phase 18: make chanakya skills/hooks/plugins installable by all major AI agents.
  Top-level skills/ dir. Per-agent INSTALL.md files (.claude/, .codex/, GEMINI.md, etc.).
  Same pattern for plugins and hooks. Mirror obra/superpowers layout.
  Reference: https://github.com/obra/superpowers/blob/main/.codex/INSTALL.md
             https://github.com/obra/superpowers/tree/main/.claude-plugin
  Steps: write spec → write impl plan → dispatch via chanakya-harness.

context: |
  Goal: chanakya skills, hooks, and plugins should be discoverable and installable
  by any AI agent — Claude Code, Gemini CLI, Codex, OpenCode, Cursor, etc.
  Currently skills live only in .claude/skills/ (Claude-specific path). No install
  instructions exist for other agents.

  Prior art: Phase 13 (status: planned, never executed) designed this fully.
  Phase 18 executes the Phase 13 design.

  ## Deliverables

  ### 1. skills/ (top-level canonical dir)
  Move .claude/skills/ content here, mirroring superpowers pattern:
  - skills/chanakya-harness/SKILL.md  (move from .claude/skills/chanakya-harness/)
  - skills/session-handover/SKILL.md  (move from .claude/skills/session-handover/)
  Update .claude/settings.json skill paths if needed.
  Keep .claude/skills/ as symlinks or update references.

  ### 2. .claude/INSTALL.md — Claude Code install instructions
  How to register chanakya skills with Claude Code.
  Pattern: similar to .codex/INSTALL.md but for Claude Code.

  ### 3. .codex/INSTALL.md — Codex install instructions
  Reference: https://github.com/obra/superpowers/blob/main/.codex/INSTALL.md
  Pattern: clone repo, symlink skills/ to ~/.agents/skills/chanakya or similar.

  ### 4. .claude-plugin/ — Claude Code plugin discovery
  - plugin.json (name, description, version, author, homepage, repository, license, keywords)
  - INSTALL.md (install instructions for plugin)
  Reference: https://github.com/obra/superpowers/tree/main/.claude-plugin

  ### 5. GEMINI.md — update to include skill discovery
  Add @./skills/ references so Gemini CLI auto-loads chanakya skills.
  Pattern: superpowers GEMINI.md uses @./skills/using-superpowers/SKILL.md syntax.
  Currently GEMINI.md has only graphify content — add chanakya skills section.

  ### 6. hooks/ — portable hook discovery (optional, assess first)
  obra/superpowers has hooks/hooks.json, hooks/hooks-cursor.json, hooks/session-start/
  Chanakya hooks live in .claude/settings.json — may need portable format.
  Assess scope; if large, defer to phase 19.

  ### 7. .opencode/INSTALL.md (optional)
  Reference: https://github.com/obra/superpowers/blob/main/.opencode/INSTALL.md
  Low priority — defer if hooks scope is large.

  ## Current state
  - .claude/skills/chanakya-harness/SKILL.md — lean harness discipline
  - .claude/skills/session-handover/SKILL.md — session handover skill
  - CLAUDE.md, AGENTS.md, GEMINI.md all exist
  - .gemini/settings.json exists
  - No top-level skills/, no .claude-plugin/, no .codex/, no install files
  - .github/ exists (from phase 11)

  ## Reference
  - https://github.com/obra/superpowers/blob/main/.codex/INSTALL.md
  - https://github.com/obra/superpowers/tree/main/.claude-plugin
  - https://github.com/obra/superpowers (full repo for patterns)

  ## Branch pattern
  chore/p18-skills-installable

  ## Notes
  - Phase 13 was planned but never dispatched — all its design applies here
  - Harness stays on main; Gemini does all file moves and creates in worktree
  - After merge, update phase-13 status to "superseded by phase-18"
