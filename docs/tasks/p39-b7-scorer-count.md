# Fix B.7 — Correct scorer count + drop "decision tree" wording in docs

## Problem

`README.md:99` and `docs/architecture.md:100` say "five composable scorers — effort, benchmarks, priority, quota, availability". The actual registry at `src/agents/scorers/registry.ts` registers seven scorers: `availability, quota, constraints, effort, bench, priority, cost`.

Memory `project_chanakya_selection_state_2026_04_30.md` also notes that the CLI `--effort` help text describes the selection as a "decision tree" when it is in fact a weighted ParamScorer ensemble.

## Fix

1. Update `README.md` (around line 99) to say:

   > Seven composable scorers — `availability`, `quota`, `constraints`, `effort`, `bench`, `priority`, `cost` — combined into a weighted ensemble. Each scorer plugs into `src/agents/scorers/registry.ts` and ships its own weight in the registry config.

   Use whatever wording matches the current README's voice.

2. Update `docs/architecture.md` (around line 100) similarly, and remove any mention of a "decision tree" — replace with "weighted ensemble" / "weighted ParamScorer composition".

3. Search the repo for "decision tree" wording related to selection (`grep -ri "decision tree" src/ docs/ README.md`) and update any other false references. The CLI `--effort` help text in `src/cli/index.ts` is a known offender.

4. If the help text in `src/cli/index.ts` claims "decision tree", update it to accurately describe the effort-band ranking (e.g. "low/medium/high/xhigh/max — biases the effort scorer toward cheaper or stronger models").

## Constraints

- Files in scope: `README.md`, `docs/architecture.md`, `src/cli/index.ts` (only the `--effort` help string).
- No source changes that alter selection behavior.
- Run `npm run build && npm test` (smoke; no logic changed).

## Git steps

1. `git checkout -b docs/p39-b7-scorer-count`
2. Edit
3. `git add` in-scope files
4. `git commit -m "docs(p39/b7): correct scorer count + drop misleading decision-tree wording"`
5. `git push -u origin docs/p39-b7-scorer-count`
6. `gh pr create --title "docs(p39/b7): scorer count + drop decision-tree wording" --body "<scope + memory ref>"`
7. `task_complete` with PR URL
