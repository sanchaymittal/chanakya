---
name: cnk-subagents
description: Use CNK/Chanakya as a provider-agnostic coding-agent adapter aggregator for ephemeral subagents, with model selection inside each provider adapter. Trigger when a task should be delegated to another coding agent, when the user wants cross-provider subagents, parallel fan-out, specialist agents such as reviewers or investigators, subscription/model routing, or when avoiding direct Claude/Codex/Gemini subprocess calls. Use cnk run/dispatch instead of ad-hoc provider-specific commands.
---

# cnk-subagents

Use `cnk` when the current coding agent should hand bounded work to another
coding agent or model. CNK is the adapter layer: one parent/harness can call
Claude Code, Codex, Gemini, OpenCode, Antigravity, or future adapters through
the same CLI/MCP surface.

## Product Frame

- CNK turns coding agents into **ephemeral subagents**: start with a task,
  use that provider's native auth and memory, emit structured events, then
  terminate. Do not assume a long-lived chat session.
- CNK is **host-agnostic**: the parent may be Codex, Claude Code, Gemini CLI,
  OpenCode, CI, or a shell. The subagent can be any registered adapter.
- CNK helps route around model/provider constraints: if the current harness is
  using one subscription or model family, delegate suitable work to another
  subscription/model instead of burning the parent context and credits.
- CNK is not a replacement for local reasoning. Use it when a bounded,
  independently-checkable task benefits from isolation, parallelism, or a
  different model's strengths.

## When To Use CNK

- Use for independent implementation slices, investigations, code review,
  test generation, refactor planning, documentation passes, and comparison
  between model families.
- Use for parallel fan-out when multiple subtasks do not need shared state.
- Use when the user asks for subagents, cross-provider delegation, or wants to
  use subscriptions/models outside the current harness.
- Do not use for tiny local edits, tasks requiring immediate shared context, or
  irreversible operations unless the parent reviews and applies the result.

## Adapter Selection

- If the caller pins `agent` or `model`, honor that pin.
- Prefer `gemini` first for routine coding, implementation, and lightweight
  review when the task is worth Gemini CLI startup/context overhead. Pin
  `gemini-2.5-flash` for routine work and `gemini-2.5-pro` for heavier review.
- Prefer `codex` with `gpt-5.5` for heavier reasoning when Antigravity is not
  available.
- Prefer `antigravity` for broader synthesis only after the local sidecar is
  discovered.
- Do not default to `claude-code` unless the user explicitly asks for Claude or pins a Claude model.
- When unsure, start with `gemini` `medium`.

## Effort Map

Use these defaults when `model` is omitted and the caller only specifies effort:

| Adapter | `low` | `medium` | `high` | `xhigh` / `max` |
|---|---|---|---|---|
| `gemini` | `gemini-2.5-flash` | `gemini-2.5-flash` | `gemini-2.5-pro` | `gemini-2.5-pro` |
| `codex` | `gpt-4o` | `gpt-4.1` | `gpt-5` | `gpt-5.5` |
| `opencode` | `opencode/nemotron-3-super-free` | `opencode/nemotron-3-super-free` | `opencode/nemotron-3-super-free` | `opencode/nemotron-3-super-free` |
| `antigravity` | `antigravity-gemini-3.5-flash-low` | `antigravity-gemini-3.5-flash-medium` | `antigravity-gemini-3.5-flash-high` | `antigravity-gemini-3.5-flash-high` |

The canonical model source is `packages/adapters/src/adapters/catalog.ts`.
Prefer `--effort` over hard-coded `--model` so CNK picks the current catalog
entry. Gemini currently uses the public `gemini` CLI and can incur large
provider-side prompt/autoload overhead; avoid it for tiny subtasks where the
startup cost outweighs the delegation value.

Local readiness snapshot from 2026-05-25: mock OK; Gemini 2.5 Flash and 2.5
Pro OK; Codex `gpt-5.5` OK; OpenCode `opencode/nemotron-3-super-free` OK;
Antigravity 2.0 sidecar detected with Gemini 3.5 Flash Low/Medium/High enum
routes; Claude Code failed auth; paid OpenCode models require billing.

## Command Shapes

For one blocking subagent:

```bash
cnk run --agent gemini --effort medium 'Implement X. Return summary and changed files.' --format summary
```

For async or fan-out work:

```bash
cnk dispatch --agent antigravity --effort xhigh --intent '...' --notify-file /abs/path/out.json
```

Prefer `--format summary` for orchestrator calls so the parent receives a
short result instead of the full CloudEvents envelope.

## Skill Access

CNK must not prefeed skill bodies or manifest text into the child prompt as a
generic workaround. If skills are needed, pass a compact `skills` /
`--skills-json` manifest so the adapter can expose provider-native access when
that backend supports it. Treat current adapter support as capability-specific:
review the target adapter before assuming a child can activate a skill.

## Specialist Patterns

Make subagent prompts narrow, typed, and reviewable. Good specialist prompts:

- **Investigator**: "Find where feature X is implemented. Do not edit. Return files, symbols, and risks."
- **Builder**: "Edit only files under A/B. Implement Y. Do not revert unrelated changes. Return changed paths and tests run."
- **Reviewer**: "Review this diff for correctness regressions. Findings first, with file/line refs. Do not make edits."
- **Tester**: "Add or run tests for behavior Z. Return failing output or exact pass command."
- **Researcher**: "Compare adapter options for goal G. Return recommendation, tradeoffs, and evidence."

## Parent Responsibilities

- Keep ownership in the parent agent. Review subagent output before applying
  changes or trusting claims.
- Do not duplicate work locally while the subagent is handling it.
- For code-edit subagents, give a disjoint write scope and tell them other
  agents may be editing the repo.
- For fan-out, collect summaries, reconcile conflicts, then run parent-side
  verification.
