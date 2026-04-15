# Session Handover — Phase 21: antigravity-brain-cli
updated: 2026-04-15
phase: 21
status: active
last_completed: Code review of Phase 20 work (3 parallel reviewers) — findings require fixes before Phase 21 starts
next_task: Fix Phase 20 review findings, then implement brain CLI
active_prs: none
active_runs: none
resume: |
  ## Step 1: Fix Phase 20 code review findings (BEFORE starting Phase 21)

  See "Phase 20 Code Review" section below. 4 critical/important fixes required.

  ## Step 2: Implement brain CLI
  1. Create branch: feat/p21-antigravity-brain-cli
  2. Implement commands (see context below)
  3. Wire into chanakya run --agent antigravity flow

## Phase 20 Code Review (2026-04-15)

3 parallel `superpowers:code-reviewer` agents reviewed base=6634355 head=4181e4d.
**Verdict: Needs fixes before proceeding.**

### Fix immediately (before Phase 21)

1. **Remove `harness.ts:78-80`** — harness auto-capture double-writes token data.
   - Claude runs: double-counted (same tokens inserted twice in `token_usage`)
   - Gemini runs: zero-row inserted (Claude parser on Gemini output = always zero)
   - Conflicts with existing `report_tokens` MCP tool (correct mechanism)
   - Also remove/update `harness-token-capture.test.ts:113` (encodes broken zero-row behavior)

2. **Wire `selectAgent` to read `AGENT_CATALOG`** — current impl is hardcoded `if` branches; catalog types are dead data at runtime. Adding a catalog entry without a matching `if` = silently ignored.

3. **Remove or justify auto-fallback** — `selectAgent` with `type='auto'` silently falls through to claude-code. Spec explicitly bans silent fallback: "errors surface to user, user decides."

4. **Add `model?: string` to `spawn_agent` MCP tool schema** and thread through `_spawnAgent → _runOneTask` in `chanakaya-stdio-server.ts`. The model bug fix landed in internal plumbing but the MCP interface never exposes it (model always `undefined` from MCP path).

### Fix soon

5. Add `selectAgent` tests — async function with zero coverage (auto-path, unknown agent, model propagation)
6. Add model validation warn to agent constructors (`gemini-agent.ts:13`, `claude-agent.ts:14`)
7. Guard cross-agent model ID leak in auto-path (gemini model string → ClaudeAgent)

### Minor (defer)

8. Remove stale comment `// New method for spawn_improvement_run` at `chanakaya-stdio-server.ts:206`
9. Propagate model to child DAG tasks (`run-coordinator.ts:216`: `_spawnTask(t, 'auto')`)
10. Verify `gemini models list` CLI syntax in `skills/spawn-agent.md:27`

context: |
  ## Why new approach (Phase 21)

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

  ### Metadata schema
  {
    "artifactType": "ARTIFACT_TYPE_TASK",
    "summary": "<one-line description>",
    "updatedAt": "<ISO timestamp>",
    "requestFeedback": true    // optional
  }

  ## CLI design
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
  ~/.gemini/antigravity/brain/   (56 entries observed as of 2026-04-15)
