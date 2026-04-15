---
phase: 28
status: complete
title: Antigravity CLI Agent
---

# Phase 28: Antigravity CLI Agent

## Goal

Add `antigravity` as a supported agent type in chanakya, parallel to how `gemini` is implemented.

`ag` CLI interface:
```bash
ag chat "prompt"                          # one-shot, default model
ag chat -m antigravity-claude-sonnet-4-6 "prompt"   # with model
ag chat -s "system prompt" "prompt"      # with system prompt
```

Default model: `antigravity-claude-sonnet-4-6`

## Agent ID

`antigravity` — usable as `chanakya run --agent antigravity "..."`

## Implementation Reference

- Existing gemini agent: study `src/agents/` for `gemini` pattern
- Token parsing: grep for how gemini token counts are parsed from output
- Catalog entry: `src/catalog/` or wherever agents are registered
- Tests: mirror gemini agent test structure

## Tasks

### Task 1: Implement AntigravityAgent

- New file `src/agents/antigravity.ts` (mirror gemini agent structure)
- Invokes: `ag chat [-m model] [-s systemPrompt] "prompt"`
- Parse output text response
- Token counting: `ag chat` may not emit token counts — default to 0 or parse if available
- Register in agent catalog/registry

### Task 2: Tests

- Unit tests for AntigravityAgent (mock the `ag` subprocess)
- Integration: verify `chanakya run --agent antigravity "hello"` dispatches correctly

### Task 3: Catalog + CLI wiring

- Add `antigravity` to agent catalog entries
- Ensure `chanakya run --agent antigravity` routes to AntigravityAgent
- Default model: `antigravity-claude-sonnet-4-6`

## Implementation Summary

PR #54 merged: `feat/p28-antigravity-cli-agent`
- `src/agents/antigravity-cli-agent.ts` — AntigravityCliAgent with isOneShot()=true
- `src/agents/catalog.ts` — registered as 'antigravity', defaultModel antigravity-claude-sonnet-4-6
- `tests/unit/antigravity-cli-agent.test.ts` — unit tests (mock ag subprocess)

## Bug Found & Fixed (post-merge)

`available()` used `ag --version | includes('antigravity')` but `ag --version` outputs bare semver `0.1.0`.
Fix: use `ag chat --help` (feature detection) — the_silver_searcher has no `chat` subcommand.
Commit: `65ee322` pushed to main.

## Notes

- `ag` binary is at: `~/.nvm/.../bin/ag` (linked via antigravity-cli npm package)
- ConnectRPC to Antigravity sidecar — requires Antigravity.app running
- Token counts: 0 (unavailable from ag CLI stdout), handled gracefully
- One-shot agent: harness treats clean process exit as success (isOneShot()=true)
