# Session Handover — Phase 27: Strategy & Vision
updated: 2026-04-15
phase: 27
status: active
last_completed: DeerFlow analysis, phases 22-26 planned, vision clarified
next_task: Choose first phase to implement from 22-26 — recommend Phase 22 (Agent Registry API) as foundation
active_prs: none
active_runs: none
resume: |
  1. Read this file for context
  2. Read memory/project_chanakya_vision.md for the strategic direction
  3. Read memory/project_deerflow_comparison.md for DeerFlow analysis
  4. Scan phases 22-26 (all planned) — pick one to start
  5. Phase 22 is the prerequisite for 23+ (agent registry needed before multi-agent)
  6. Check existing active phases 17, 19, 21 — may want to close or continue first
context: |
  ## Session summary (2026-04-15)

  Pure research/strategy session. No code changed.

  ### Vision locked in
  Chanakya = open-source, self-hosted Anthropic Managed Agents — but model/agent agnostic, zero-cost.

  User quote: "chanakya power lies in being zero cost as the tooling itself. And flexibility it provides
  as being a coding-agent, skills, models agnostic. Ultimately chanakya is to be created as agnostic
  managed agent. Which is created by anthropic recently. We want to create Managed Agents simply."

  ### Anthropic Managed Agents (launched ~April 2026)
  Hosted cloud service. Key primitives:
  - Agent = model + system prompt + tools + MCP + skills + callable_agents
  - Environment = cloud container
  - Session = running instance + durable event log
  - Events = SSE stream (user turns, tool results, status)
  - Multi-agent: coordinator declares callable_agents, spawns isolated threads
  - wake(sessionId) = resume crashed harness from event log
  Docs: https://platform.claude.com/docs/en/managed-agents/overview

  ### DeerFlow analysis
  DeerFlow = self-hosted general AI assistant (think Claude.ai with tools + memory + IM).
  NOT a coding agent. NOT competing with Chanakya on same axis.
  DeerFlow IS the LLM consumer. Chanakya COORDINATES existing agents.
  Full analysis: memory/project_deerflow_comparison.md
  Graphs at /tmp/deerflow/graphify-out/ (may be gone after reboot — re-run graphify if needed)

  ### Chanakya vs Anthropic MA mapping
  | Anthropic | Chanakya |
  |-----------|---------|
  | Brain (Claude harness) | Claude Code (this session) |
  | Hands (sandbox/tools) | Gemini CLI / Antigravity / any CLI |
  | Session event log | SQLite runs + JSONL events |
  | execute() | MCP spawn_agent tool |
  | SSE streaming | ObserverServer HTTP polling |
  | callable_agents | AgentDefinition.callableAgents (Phase 23) |
  | Environment | Sandbox (Phase 25) |
  | wake() | Session recovery (Phase 24) |

  ### New phases (all planned, committed to main)
  - Phase 22: Agent Registry API (dynamic agent registration — prerequisite for 23+)
  - Phase 23: Session Threads (multi-agent coordination, isolated context per agent)
  - Phase 24: Session Recovery (wake/resume from event log after crash)
  - Phase 25: Sandbox/Environment (Docker isolation, Clickclaw bundling)
  - Phase 26: Outcome Tracking (goal-level success criteria, not just task_complete)

  ### DeerFlow feature extraction
  docs/deerflow-features.md — Tier 1/2/3 features to potentially adopt.
  Key Tier 1: Docker sandbox (Phase 25), Guardrails (future), LLM retry/circuit breaker (quick win).

  ### Clickclaw note
  User mentioned "clickclaw" as a product that could bundle Chanakya with sandboxing.
  Sandbox (Phase 25) is the infrastructure layer for multi-tenant Clickclaw use.
  Not enough context on Clickclaw yet — ask user at next session start.

  ### Graphify state
  Full pipeline now running correctly on Chanakya:
  - graphifyy 0.4.14 installed
  - 414 nodes, 602 edges, 48 labeled communities
  - save_semantic_cache fixed (41 docs now cached)
  - graphify claude install refreshed (new CLAUDE.md + hook)
  - detect/.gitignore bug: delete graphify-out/ before re-running full pipeline

  ### Existing active phases (not touched this session)
  - Phase 17 (session-init): still active — unclear if needed given new direction
  - Phase 19 (usage-command): still active — token visibility still useful
  - Phase 21 (phase20-fixes): still active — 3 critical bugs in catalog.ts/harness.ts
