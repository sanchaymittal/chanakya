# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.6.0] — 2026-04-24

Initial alpha release.

### Added

- `chanakya run <intent>` — single-agent run with a natural-language intent
- `chanakya run-parallel [intents...]` — concurrent multi-intent runs
- `chanakya status [runId]` — list runs or inspect one
- `chanakya tokens <runId>` — input/output/cached token breakdown per run
- `chanakya usage` — interactive TUI (codeburn-style) in TTY; `--last N` for quick text summary; `--json` for machine output; pipes/CI fall back to text automatically
- `chanakya replay <runId>` — raw event log stream
- `chanakya observe` — ship events to Arize Phoenix as OTel spans
- `chanakya serve --stdio` — run chanakya as an MCP server
- `chanakya list` — dynamic model catalog with availability + quota probe
- Supported coding agents: Gemini CLI, Antigravity (`ag`), OpenCode
- Git-worktree sandbox per run
- Event store in SQLite (`.chanakya/db/chanakya.db`), events JSONL at `.chanakya/events/<runId>.jsonl`
- 13-tool MCP server per run (file I/O, shell, git diff, task DAG, graphify query, token reporting)
- Phase 23 session-threads: sub-agent events fold back into parent thread on completion

### Known limitations

- `--agent claude-code` is unsupported: Claude CLI 2.1.x silently marks the MCP server as `failed` with no JSON-RPC traffic. Upstream-unfixable at the CLI layer. Use the Claude Agent SDK directly if you need Claude integration.
- Gemini CLI MCP agent mode does not emit token statistics; token counts are read from the chat log files and may lag real-time.
- Phase 24 (session recovery / resume), Phase 25 (Docker sandbox), Phase 26 (outcome tracking) are planned but not shipped. See `handover/phase-24-session-recovery.md`, `handover/phase-25-sandbox.md`, `handover/phase-26-outcomes.md` for scope.
