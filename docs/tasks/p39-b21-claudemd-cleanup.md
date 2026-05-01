# Fix B.2.1 — drop stale `model-router` row from CLAUDE.md Skills Index

## Problem

PR #267 (B.2 expert cleanup) deleted `skills/model-router.md` but `CLAUDE.md:44` still lists it in the Skills Index table, creating a broken cross-reference for future agents.

## Fix

Remove the `model-router` row from the Skills Index table in `CLAUDE.md`. Currently:

```
| `chanakya` | `skills/chanakya/SKILL.md` | Lean harness discipline ... |
| `spawn-agent` | `skills/spawn-agent.md` | Model catalog + how to dispatch a sub-agent run |
| `chanakya-usage` | `skills/chanakya-usage/SKILL.md` | Token burn / run cost queries |
| `model-router` | `skills/model-router.md` | Model routing rules and decision tree |   <-- DELETE THIS ROW
```

After:

```
| `chanakya` | `skills/chanakya/SKILL.md` | Lean harness discipline ... |
| `spawn-agent` | `skills/spawn-agent.md` | Model catalog + how to dispatch a sub-agent run |
| `chanakya-usage` | `skills/chanakya-usage/SKILL.md` | Token burn / run cost queries |
```

## Constraints

- Only edit `CLAUDE.md` line 44 (the model-router row). Do not touch any other line, file, or directory.
- Verify post-edit: `grep -n "model-router" CLAUDE.md` returns nothing.

## Git steps

1. `git checkout -b chore/p39-b21-claudemd-cleanup`
2. Edit `CLAUDE.md` to drop line 44
3. `git add CLAUDE.md`
4. `git commit -m "chore(p39-b21): drop stale model-router row from CLAUDE.md skills index"`
5. `git push -u origin chore/p39-b21-claudemd-cleanup`
6. `gh pr create --title "chore(p39-b21): drop stale model-router row" --body "B.2 follow-up — removes broken Skills Index cross-reference left after PR #267 deleted skills/model-router.md."` (DASHES in scope)
7. Call `task_complete(<PR URL>)`
