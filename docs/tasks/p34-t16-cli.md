# Task: Phase 34 — Task 16: CLI commands (bench/select/decisions)

Spec: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md` (rev 4).
Plan: `docs/superpowers/plans/2026-04-20-model-decision-tree.md` — section `## Task 16: CLI — chanakya bench, chanakya select, chanakya decisions`.

Read both first. Execute only Task 16.

## Scope

Create four files + modify one:
- `src/cli/commands/bench.ts` — `registerBench(program)` exporting subcommands: `fetch`, `show <model>`, `clear`, `categories`, `resolve [--auto]`.
- `src/cli/commands/select.ts` — `registerSelect(program)`: `chanakya select --intent <s> --effort <s> [--json] [--refresh] [--no-expert]`.
- `src/cli/commands/decisions.ts` — `registerDecisions(program)`: `list`, `clear` subcommands.
- `src/cli/index.ts` — call `registerBench`, `registerSelect`, `registerDecisions`.
- `tests/cli/bench.test.ts` — `--help` snapshot test asserting 5 subcommands listed.
- `tests/cli/select.test.ts` — `--help` snapshot test.
- `tests/cli/decisions.test.ts` — `--help` snapshot test.

All helpers (`loadConfig`, `ZeroevalProvider`, `selectModel`, `loadRegistry`, `loadBenchCache`, `saveBenchCache`, `loadDecisions`, `saveDecisions`, `getBenches`) are already on main.

Copy code verbatim from plan. Use `commander` (already a dep).

## Branch + PR — MUST complete 5 steps

1. `git checkout -b feat/p34-cli`
2. `git add src/cli/commands/bench.ts src/cli/commands/select.ts src/cli/commands/decisions.ts src/cli/index.ts tests/cli/bench.test.ts tests/cli/select.test.ts tests/cli/decisions.test.ts`
3. `git commit -m "feat(cli): chanakya bench|select|decisions commands"`
4. `git push -u origin feat/p34-cli`
5. `gh pr create --head feat/p34-cli --base main --title "feat(cli): chanakya bench|select|decisions commands" --body "Phase 34 Task 16. Three new CLI groups."`

Then `task_complete(PR URL)`.

## Verification

- `npm run build` succeeds
- `npx vitest run tests/cli/` — all three test files pass

## Constraints

- NO model/agent id literals in any new source file.
- Registration in `src/cli/index.ts` may need a small surgical edit — preserve existing exports and commands.
- Execute all 5 steps. Do NOT skip push or PR.
