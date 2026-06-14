---
name: cnk-subagents
description: Use when the user wants to delegate work to subagents/sub-agents, native Codex or Claude Code style child agents, experts/advisors/reviewers, second opinions, research or implementation workers, fan-out/parallel agents, cross-provider routing, post-run CNK feedback, or when another skill wants to spawn agents through CNK.
---

# cnk-subagents

`cnk` is this repository's subagent bridge. A parent coding agent shells out to the `cnk` CLI to delegate a bounded task to a subagent, often on a different model or provider. The parent keeps ownership, sends a bounded intent, receives a reviewable result, and decides what to trust or apply.

The value is in the dispatch: getting a second opinion, a cross-provider review, or a parallel implementation slice from a different model family.

## When To Use

- Use when the user asks for subagents, experts, advisors, review agents, research agents, implementation slices, testing help, or fan-out.
- Use when another skill wants to spawn an agent; translate that into a `cnk` CLI call.
- Use when a task benefits from the perspective of a different model, the cost of a different provider, or simple parallelism.
- Do not use for tiny local edits, irreversible actions, or tasks that need continuous shared chat state.

Intent can be anything, but keep each subagent's prompt bounded and its results checkable.

## Routing

- Honor explicit user pins for `agent`, `model`, `effort`, sandbox, or permissions.
- For high-reasoning expert, advisor, or review work, use effort-based routing to the strongest available model:

```bash
cnk run --agent codex --effort max --format summary '...'
```

- For other tasks, use `--effort medium` or `--effort high` and let `cnk` resolve the best model from its catalog (`packages/adapters/src/adapters/catalog.ts`).
- Operators can override per-adapter models and defaults at runtime via a JSON file at `$CNK_CATALOG` (default `~/.cnk/catalog.json`), which is deep-merged over the built-in catalog.
- `docs/model-catalog.md` is the generated human-readable table. Do not copy model maps into this skill.
- Record adapter auth, sidecar, or model failures as environment readiness facts, not proof that `cnk` is conceptually wrong.

## Command Shapes

Blocking subagent for a high-reasoning review:

```bash
cnk run --agent codex --effort max --format summary --cwd "$PWD" \
  'Review this diff for correctness regressions. Findings first.'
```

Async subagent for a parallel investigation:

```bash
OUT="$(mktemp -t cnk-subagent.XXXXXX.jsonl)"
cnk dispatch --agent antigravity --effort high \
  --intent 'Investigate X. Do not edit files. Return files, symbols, risks.' \
  --notify-file "$OUT"
```

Skill manifest handoff for a bounded implementation:

```bash
cnk run --agent claude-code --effort high --format summary --cwd "$PWD" \
  --skills-json '[{"name":"tdd","path":"/abs/path/to/tdd/SKILL.md","note":"use if implementation is requested"}]' \
  'Implement one bounded slice. Return changed files and tests run.'
```

## Prompt Patterns

- **Investigator**: find code, symbols, data flow, and risks. Do not edit.
- **Reviewer**: findings first with file/line evidence. Do not edit.
- **Builder**: edit only the named files or directory. Do not revert unrelated changes. Return changed paths and tests.
- **Tester**: add or run focused tests. Return exact failing or passing commands.
- **Researcher**: compare options with evidence, tradeoffs, and a recommendation.

## Parent Duties

- Review subagent output before applying edits or trusting claims.
- For fan-out, reconcile conflicts and run parent-side verification.
- Give disjoint write scopes to editing subagents.
- Prefer `--format summary` for orchestrator calls; use `transcript` when judging result quality or debugging adapter behavior.

## Feedback Reports

If a `cnk` run exposes adapter failures, routing friction, unclear docs, or poor errors, capture:

- `context`: parent harness, repo path, date, CLI/TUI route.
- `attempts`: command, adapter, model/effort, timeout, permissions, sandbox, terminal result.
- `friction`: stale model routing, auth/sidecar blockers, noisy transcript, notify confusion, skill passing, or weak errors.
- `improvements`: concrete P0/P1/P2 fixes with files or docs when known.
- `privacy`: confirm secrets, tokens, raw auth files, and private prompt contents were omitted.
