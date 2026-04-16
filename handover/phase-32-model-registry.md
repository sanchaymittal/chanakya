phase: 32
status: complete
title: Model Registry + Smart Selection
updated: 2026-04-17

# Session Handover — Phase 32: Model Registry + Smart Selection

last_completed: all 7 tasks merged to main
next_task: phase 23 (Session Threads)
active_prs: none
active_runs: none

## What was built

- `src/agents/registry.ts` — types (Effort, Intent, RegistryModelEntry, AgentConfig, Registry) + loadRegistry() with first-boot defaults from catalog.ts
- `src/agents/quota.ts` — loadQuotaCache, saveQuotaCache, probeQuota, getCachedOrProbeQuota with TTL
- `src/agents/list.ts` — listModels(intent?, effort?) with filter+sort+quota-aware ranking; exposes effortDistance
- `src/cli/commands/list-models.ts` — chanakya list --intent --effort --json
- `src/cli/commands/agent.ts` — chanakya agent probe <name>
- `skills/spawn-agent.md` — rewritten to use chanakya list dynamically (no more hardcoded table)

## PRs merged

- #68 Task 1: registry.ts types + loadRegistry
- #69 Task 2: quota.ts (needed fixer round for missing tests)
- #70 Task 3: list.ts (needed fixer: effortDistance in return type, exec mock fix)
- #71 Task 4: chanakya list CLI
- #72 Task 5: chanakya agent probe CLI (needed registration fix)
- #73 Task 6: spawn-agent.md dynamic rewrite

## Verification (Task 7)

- 183/186 tests pass (3 pre-existing failures unrelated)
- npm run build clean
- chanakya list --help and chanakya agent --help both registered and working

## Key learnings

- .chanakya/ is gitignored — task files unreachable from worktrees; use docs/tasks/ or inline prompts
- Claude sub-agents (Agent tool, Sonnet=impl/Haiku=review) more reliable than Gemini when quota exhausted
- Parallel Tasks 4+5 caused index.ts conflict — Task 5 intentionally skipped registration, needed follow-up fix

## Storage

- ~/.chanakya/models.json — user-editable source of truth
- ~/.chanakya/quota-cache.json — TTL quota probe results
