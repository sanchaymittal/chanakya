# Session Handover — Phase 21: antigravity-brain-cli
updated: 2026-04-15
phase: 21
status: active
last_completed: AntigravityAgent scaffolded (MCP approach) — uncommitted on feat/p20-agent-catalog; superseded by brain CLI approach
next_task: Design + implement brain CLI tooling for antigravity integration
active_prs: none
active_runs: none
resume: |
  1. Stash or discard the MCP-based AntigravityAgent work on feat/p20-agent-catalog
     (files: src/agents/antigravity-agent.ts, catalog.ts, harness.ts, cli/index.ts,
      orchestrator.ts, run-coordinator.ts, run.ts, tests/integration/spawn-antigravity.test.ts)
  2. Create new branch: feat/p21-antigravity-brain-cli
  3. Implement the brain CLI (see context below)
  4. Wire it into chanakya run --agent antigravity flow
context: |
  ## Why new approach

  MCP approach failed: antigravity GUI agent never connected to chanakya MCP server.
  Both test runs timed out at 5 min with zero MCP tool calls (only agent_started event logged).
  Root cause: GUI agents (Cursor-like) don't reliably load workspace MCP configs when
  launched headlessly, and even if they do, they use own file tools not external MCP.

  ## The better approach: brain/ directory CLI

  Antigravity stores its task system in ~/.gemini/antigravity/brain/.
  Each task = UUID directory with structured artifact files.

  ### Directory structure (discovered)
  ~/.gemini/antigravity/brain/<uuid>/
    task.md                           — checkbox task list ([ ] / [x] / [/])
    task.md.metadata.json             — { artifactType, summary, updatedAt }
    task.md.resolved                  — latest resolved snapshot
    task.md.resolved.N                — versioned history (0, 1, 2, ...)
    implementation_plan.md            — impl plan artifact
    implementation_plan.md.metadata.json
    implementation_plan.md.resolved
    implementation_plan.md.resolved.N
    walkthrough.md                    — walkthrough artifact (not always present)
    walkthrough.md.metadata.json
    ...

  ### Artifact types observed
  - ARTIFACT_TYPE_TASK
  - ARTIFACT_TYPE_IMPLEMENTATION_PLAN
  - (likely) ARTIFACT_TYPE_WALKTHROUGH

  ### Metadata schema
  {
    "artifactType": "ARTIFACT_TYPE_TASK",
    "summary": "<one-line description>",
    "updatedAt": "<ISO timestamp>",
    "requestFeedback": true    // optional
  }

  ## CLI design (user's description)
  "This CLI enables interaction with Antigravity's task system by reading and writing
  to the ~/.gemini/antigravity/brain/ directory. It provides a structured interface
  for viewing tasks, artifact versions, metadata, and status."

  Suggested commands:
  - `chanakya brain list`            — list all brain entries with summary + status
  - `chanakya brain show <id>`       — show all artifacts for a brain entry
  - `chanakya brain status <id>`     — show task.md with checkbox status
  - `chanakya brain create <intent>` — write a new task entry for antigravity to pick up
  - `chanakya brain watch <id>`      — poll task.md until all checkboxes done

  ## Integration with AntigravityAgent

  New flow:
  1. chanakya brain create "write hello.txt" → writes UUID dir to brain/
  2. Launch antigravity chat (GUI picks up the task from brain/)
  3. chanakya brain watch <uuid> → polls task.md for completion
  4. When all [ ] → [x], signal session.complete()

  ## Brain dir path
  ~/.gemini/antigravity/brain/   (56 entries observed)
  56 entries as of 2026-04-15.

  ## MCP approach state (can be reused or discarded)
  The MCP-approach files are uncommitted on feat/p20-agent-catalog.
  AntigravityAgent class, catalog entry, tests all written — just not wired correctly.
  If kept, the `start()` method needs to write brain entry + poll instead of sleep+MCP.
