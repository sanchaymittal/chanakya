# Session Handover — Phase 10: token-tracking
updated: 2026-04-15
phase: 10
status: active
last_completed: phase file created
next_task: brainstorm → spec → plan → dispatch
active_prs: none
active_runs: none
resume: |
  Phase 10: track input/output/misc tokens per harness+subagent run.
  Previously paused (after multi-harness). Now starting.
  Steps: brainstorm design → write spec → write impl plan → dispatch via chanakya-harness.

context: |
  Goal: token observability — know exactly how many tokens each harness run + subagent burns.
  Motivation: chanakya must be lean (expensive model at orchestrator); token visibility = cost control.
  Architecture principle: MCP tools = dumb primitives only. Domain logic in harness prompt.
  Prior note (memory): "Token observability feature: track input/output/misc tokens per
  harness+subagent; PAUSED, after multi-harness"
  Main branch is clean. Phase 9 shipped phase-based session isolation (PR #35).
