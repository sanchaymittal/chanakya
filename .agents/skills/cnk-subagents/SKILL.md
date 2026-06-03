---
name: cnk-subagents
description: Use when the user wants to delegate work to subagents/sub-agents, native Codex or Claude Code style child agents, experts/advisors/reviewers, second opinions, research or implementation workers, fan-out/parallel agents, cross-provider routing, post-run CNK feedback, or when another skill wants to spawn agents through CNK.
---

# cnk-subagents

CNK is this repo's subagent bridge. Treat it like native Codex or Claude Code
subagents: the parent keeps ownership, sends a bounded intent, receives a
reviewable result, and decides what to trust or apply. The difference is that
CNK can route the child through any registered coding-agent adapter using the
same CLI/MCP daemon surface.

## When To Use

- Use when the user asks for subagents, experts, advisors, review agents,
  research agents, implementation slices, testing help, or fan-out.
- Use when another skill wants to spawn an agent; translate that into CNK.
- Use when a task benefits from isolation, parallelism, another provider's
  subscription, or another model family.
- Do not use for tiny local edits, irreversible actions, or tasks that need
  continuous shared chat state.

Intent can be anything, but keep each child prompt bounded and checkable.

## Routing

- Honor explicit user pins for `agent`, `model`, `effort`, sandbox, or
  permissions.
- For high-reasoning expert/advisor/review work, default to:

```bash
cnk run --agent codex --model gpt-5.5 --format summary '...'
```

- For catalog-based routing, use `--effort` and let CNK resolve the model from
  `packages/adapters/src/adapters/catalog.ts`.
- `docs/model-catalog.md` is the generated human table. Do not copy model maps
  into this skill.
- Record adapter auth, sidecar, or model failures as environment readiness
  facts, not proof that CNK is conceptually wrong.

## Command Shapes

Blocking subagent:

```bash
cnk run --agent codex --model gpt-5.5 --format summary --cwd "$PWD" \
  'Use high reasoning. Review this diff for correctness regressions. Findings first.'
```

Async/fan-out subagent:

```bash
OUT="$(mktemp -t cnk-subagent.XXXXXX.jsonl)"
cnk dispatch --agent codex --model gpt-5.5 \
  --intent 'Investigate X. Do not edit files. Return files, symbols, risks.' \
  --notify-file "$OUT"
```

Skill manifest handoff:

```bash
cnk run --agent codex --model gpt-5.5 --format summary --cwd "$PWD" \
  --skills-json '[{"name":"tdd","path":"/abs/path/to/tdd/SKILL.md","note":"use if implementation is requested"}]' \
  'Implement one bounded slice. Return changed files and tests run.'
```

## Prompt Patterns

- Investigator: find code, symbols, data flow, and risks. Do not edit.
- Reviewer: findings first with file/line evidence. Do not edit.
- Builder: edit only the named files or directory. Do not revert unrelated
  changes. Return changed paths and tests.
- Tester: add or run focused tests. Return exact failing or passing commands.
- Researcher: compare options with evidence, tradeoffs, and recommendation.

## Parent Duties

- Review subagent output before applying edits or trusting claims.
- For fan-out, reconcile conflicts and run parent-side verification.
- Give disjoint write scopes to editing subagents.
- Prefer `--format summary` for orchestrator calls; use `transcript` when
  judging result quality or debugging adapter behavior.

## Feedback Reports

If a CNK run exposes adapter failures, routing friction, unclear docs, or poor
errors, capture:

- `context`: parent harness, repo path, date, CLI/MCP/TUI/plugin route.
- `attempts`: command or MCP call, adapter, model/effort, timeout, permissions,
  sandbox, terminal result.
- `friction`: stale model routing, auth/sidecar blockers, noisy transcript,
  notify confusion, skill passing, or weak errors.
- `improvements`: concrete P0/P1/P2 fixes with files or docs when known.
- `privacy`: confirm secrets, tokens, raw auth files, and private prompt
  contents were omitted.
