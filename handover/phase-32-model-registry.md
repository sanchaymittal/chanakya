phase: 32
status: active
title: Model Registry + Smart Selection
updated: 2026-04-17

# Session Handover — Phase 32: Model Registry + Smart Selection

last_completed: spec + implementation plan written and committed
next_task: dispatch chanakya-harness subagent to execute the implementation plan (subagent-driven)
active_prs: none
active_runs: none

resume: |
  1. Invoke chanakya skill to set up harness discipline
  2. Dispatch Gemini subagent with the plan at docs/superpowers/plans/2026-04-17-model-registry.md
  3. Plan has 7 tasks — dispatch task-by-task (subagent-driven-development pattern)
  4. After PR created, invoke code-reviewer then merge

context: |
  Spec: docs/superpowers/specs/2026-04-17-model-registry-design.md (commit 561500a)
  Plan: docs/superpowers/plans/2026-04-17-model-registry.md (commit 60ac873)

  What this builds:
  - ~/.chanakya/models.json — user-editable agent+model registry (source of truth)
  - ~/.chanakya/quota-cache.json — TTL quota probe cache
  - src/agents/registry.ts — loadRegistry() with first-boot defaults from catalog.ts
  - src/agents/quota.ts — probeQuota, loadQuotaCache, saveQuotaCache, getCachedOrProbeQuota
  - src/agents/list.ts — listModels(intent?, effort?) with filter+sort+quota-aware ranking
  - src/cli/commands/list-models.ts — chanakya list --intent --effort --json
  - src/cli/commands/agent.ts — chanakya agent probe <name>
  - skills/spawn-agent.md — rewritten to use chanakya list dynamically

  Key types:
    type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    type Intent = 'coding' | 'reasoning' | 'reviewing' | 'text' | 'image'

  Effort tiers:
    low = flash-lite, haiku
    medium = gemini-flash, sonnet-4-6
    high = gemini-pro, opus-4-5
    xhigh = opus-4-6
    max = opus-4-7

  Supersedes Phase 22 spec (which was stalled). Phase 22 handover file can be marked complete.

  Branch convention: feat/p32-model-registry
