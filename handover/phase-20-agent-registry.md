# Session Handover — Phase 20: agent-registry
updated: 2026-04-15
phase: 20
status: complete
last_completed: All 4 PRs merged — agent/model catalog, spawn-agent skill, _selectAgent deduplication in both coordinator + server
next_task: none — Phase 20 complete
active_prs: none
active_runs: none
resume: |
  Phase 20 is complete. No action needed.
context: |
  ## What was built

  Agent/model registry with two components:

  1. `src/agents/catalog.ts` — static TS catalog (single source of truth)
     - Types: AgentName, ModelEntry, AgentEntry
     - AGENT_CATALOG: gemini (2 models), claude-code (3 models)
     - Each entry has: cli, defaultModel, models[], checkAvailable, checkQuota (null for claude-code), listModels
     - Helpers: getAgent, getDefaultModel, listAgents, selectAgent
     - selectAgent() replaces duplicated _selectAgent() in 2 files

  2. `skills/spawn-agent.md` — LLM-readable skill for harness
     - Agent+model inventory table (5 rows)
     - Availability check commands (which, quota, list)
     - No fallback — error surfaces to user
     - Loaded via GEMINI.md: @./skills/spawn-agent.md

  ## PRs merged

  - #47 — feat(skills): add spawn-agent skill + GEMINI.md update
  - #48 — feat(agents): add typed agent/model catalog + tests (12 tests)
  - #49 — refactor(coordinator): deduplicate _selectAgent in run-coordinator.ts
  - #50 — refactor(server): deduplicate _selectAgent in chanakaya-stdio-server.ts + fix model not passed to agent constructors (bug fix)

  ## Deferred

  - Specialty/task-type assignment to models (e.g. "gemini-2.5-pro is good for reasoning")
  - Automatic fallback between agents
  - selectAgent unit tests (requires mocking available() — vi.spyOn fails on private methods in ESM vitest)

  ## Execution notes

  - Gemini quota exhausted during this session (chanakya run --agent gemini failed silently)
  - chanakya run --agent claude-code also failed (agent_started only, harness issue)
  - Used Claude sub-agents directly via Agent tool instead
