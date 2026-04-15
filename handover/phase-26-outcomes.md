phase: 26
status: planned
title: Outcome Tracking
updated: 2026-04-15

## Goal

Did the session actually achieve its goal? Today success = "task_complete was called." That's harness-level completion, not goal-level success. Maps to Anthropic MA "Outcomes" (research preview).

## Anthropic MA mapping

| Anthropic | Chanakya |
|-----------|---------|
| Outcome definition | Goal criteria attached to run |
| Outcome evaluation | Post-run check: did PR pass CI? tests green? |
| Outcome status | `success / partial / failed` on run record |

## Design

```ts
interface Outcome {
  runId: string
  criteria: OutcomeCriterion[]
  status: 'pending' | 'success' | 'partial' | 'failed'
  evaluatedAt?: Date
}

interface OutcomeCriterion {
  type: 'pr_merged' | 'tests_pass' | 'no_lint_errors' | 'custom'
  command?: string   // for custom: shell command, exit 0 = pass
  result?: boolean
}
```

## CLI

```
chanakya run "implement X" --outcome "pr_merged,tests_pass"
chanakya run outcomes <runId>    # show outcome status
chanakya run list --outcome failed  # find runs that didn't achieve goal
```

## Built-in criteria

- `pr_merged` — check if PR was merged via GitHub API
- `tests_pass` — run `npm test` / `pytest` in worktree, check exit code
- `no_lint_errors` — run linter, check exit code
- `custom:<cmd>` — arbitrary shell command

## MCP tool

`report_outcome(criteria_results)` — agent calls this to self-report outcome.

## Tasks

1. `outcomes` table in SQLite
2. `--outcome` flag on `chanakya run`
3. Built-in criteria evaluators (pr_merged, tests_pass, lint)
4. `chanakya run outcomes <runId>` CLI
5. `report_outcome` MCP tool
6. Post-run evaluation hook (auto-evaluate after task_complete)
