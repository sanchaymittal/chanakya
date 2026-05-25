---
name: cnk-auto-research
description: Use when research, feedback, review, or planning would benefit from multiple coding-agent perspectives in this repo, especially when the user asks to delegate, use CNK, use Gemini or Antigravity, compare agents, collect feedback, or cycle on a plan.
---

# CNK Auto Research

## Overview

CNK is the default research delegation path in this repo. Use it to collect
bounded, reviewable feedback from ephemeral subagents, then reconcile the
results in the parent agent.

## When To Use

- Planning readiness, architecture, performance, review, or implementation work.
- User asks for delegation, feedback loops, Gemini, Antigravity, AG, or CNK.
- A decision would benefit from independent model/provider perspectives.

Do not use for tiny local edits, obvious command output, or work that needs
immediate shared context.

## Workflow

1. Frame one bounded research question per subagent.
2. Require `Do not edit files` unless implementation is explicitly requested.
3. Ask for structured output: findings, evidence, risks, task list, or verdict.
4. Run through CNK, not direct provider CLIs.
5. Reconcile outputs in the parent: agreement, disagreement, unsupported claims,
   blocked adapters, and concrete next tasks.
6. Cycle once more when findings conflict, evidence is thin, or the decision is
   high-impact.

## Command Shapes

Blocking research:

```bash
cnk run --agent gemini --model gemini-2.5-flash --format summary --timeout 240000 --cwd "$PWD" 'Read-only audit...'
cnk run --agent antigravity --effort medium --format summary --timeout 240000 --cwd "$PWD" 'Read-only review...'
```

Fan-out:

```bash
OUT="$(mktemp -t cnk-research.XXXXXX.jsonl)"
cnk dispatch --agent gemini --model gemini-2.5-flash --intent 'Read-only audit...' --notify-file "$OUT"
```

Prefer `--format summary` for parent context efficiency. Pin a known-good model
when effort routing is known to be unhealthy.

Current local routing notes from 2026-05-25: Gemini 2.5 Flash and 2.5 Pro are
working pins; `gemini --effort medium` previously hit a model-not-found error
before the catalog was corrected. Antigravity 2.0 works when the standalone app
sidecar is running; use `--effort medium` for Gemini 3.5 Flash Medium. If no
sidecar is running, record `Antigravity sidecar not discovered` as an
environment blocker and continue with Gemini/Codex.

## Output Contract

Final parent response or artifact should include:

- CNK commands attempted and adapter status.
- Synthesized findings with file/command evidence.
- Task list with owner area, acceptance criteria, verification, and risks.
- Explicit blockers such as missing AG sidecar or provider auth/model failures.

## Common Mistakes

- Using provider CLIs directly instead of CNK.
- Treating subagent claims as facts without parent verification.
- Hiding adapter failures instead of recording them as readiness data.
- Delegating broad vague prompts that cannot be checked.
- Polling `tail` for terminal detection instead of using `cnk run` or notify.

## Pressure Tests

- If Antigravity sidecar is missing, record the blocker and continue with other
  agents; do not pretend AG reviewed the work.
- If default model routing fails but a pinned model works, record a model-routing
  task and use the pinned model for the current research loop.
- If subagents disagree, run a second narrow prompt asking for evidence on the
  disputed point.
- If a subagent proposes edits, parent reviews scope and verification before any
  file changes are made.
