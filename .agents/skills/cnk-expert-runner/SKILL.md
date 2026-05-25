---
name: cnk-expert-runner
description: Use when a task should be completed through CNK with an explicit intent plus a compact skills manifest, especially when the user asks to feed skills, use an expert, use an advisor, or dispatch bounded implementation/review work through cnk.
---

# CNK Expert Runner

Use CNK as the execution bridge when the parent harness should hand a bounded
task to a specialist coding agent and provide only the skills that matter.

## Route Selection

Prefer routes verified on this repo before dispatching:

- Routine work: `gemini --model gemini-2.5-flash`.
- Heavier analysis: `gemini --model gemini-2.5-pro` or `codex --model gpt-5.5`.
- Free OpenCode fallback: `opencode --model opencode/nemotron-3-super-free`.
- Antigravity: when the 2.0 sidecar is running, use `--effort medium` for
  Gemini 3.5 Flash Medium; otherwise record the blocker.
- Claude Code: use only after local auth is healthy.

Prefer explicit `--model` pins for expert runs. Use `--effort` only after the
catalog route has been checked in `packages/adapters/src/adapters/catalog.ts`.

## Build The Payload

1. Write one bounded `intent` with expected output, write scope, and tests.
2. Pass skills as a compact manifest, not copied skill bodies:

```bash
cnk run --agent gemini --model gemini-2.5-flash --format summary \
  --cwd "$PWD" \
  --skills-json '[{"name":"tdd","path":"/abs/path/to/tdd/SKILL.md","note":"use for logic-bearing edits"}]' \
  'Implement the bounded task. Return changed files and tests run.'
```

3. For async fan-out, use `cnk dispatch --notify-file /abs/path/result.jsonl`
   and one disjoint write scope per subagent.
4. For review/advisor work, include `Do not edit files` and ask for findings,
   evidence, risks, and next tasks.

## Parent Responsibilities

- Do not paste full skill bodies into the prompt unless an adapter has no
  native or manifest-based skill path and the user accepts the token cost.
- Do not trust terminal summaries blindly. Review the diff, inspect changed
  paths, and run parent-side verification.
- Record adapter readiness separately from code correctness: auth failures,
  payment failures, and missing sidecars are environment blockers.
- If a run exposes CNK friction, activate `cnk-harness-feedback` and capture a
  structured feedback report.
