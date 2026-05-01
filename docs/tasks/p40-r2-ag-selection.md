# p40-r2: AG max-tier promotion + agent ls/show CLI

Two small changes to chanakya in one PR. Branch off CURRENT main (origin/main has PR #301 merged).

## Change 1 — Promote AG opus model to max effort tier

**File:** `src/agents/registry.ts`

Find this line in `effortMap`:

```ts
'antigravity-claude-opus-4-6-thinking': 'xhigh',
```

Change to:

```ts
'antigravity-claude-opus-4-6-thinking': 'max',
```

This makes AG eligible at `--effort max`. Tied with `claude-opus-4-7` and `opencode/claude-opus-4-7`; AG wins by catalog iteration order when ties (gemini > claude > AG > opencode, and gemini/claude have no max model).

## Change 2 — Add `agent ls` and `agent show <name>` CLI subcommands

**File:** `src/cli/commands/agent.ts` (currently has only `probe` + `refresh`)

Add two new subcommands matching the existing structure:

### `agent ls`

Lists every agent from `loadRegistry()` in a table. Columns:
- `name`
- `defaultModel`
- `availability` (read from cached `loadQuotaCache` or just probe the catalog `checkAvailable` cmd via `execSync('which <cli>')` with try/catch — green ✓ if available, red ✗ if not)
- `quota` (from quota cache: `available` / `exhausted` / `n/a` if `checkQuota` is null)

### `agent show <name>`

Prints one agent's full config:
- name
- cli
- defaultModel
- models list (from catalog `models` field if static, else say `<dynamic — refresh to populate>`)
- checkAvailable command
- checkQuota command (or `n/a`)
- listModels command

If `<name>` not in registry, print red error + exit 1 (mirror existing `probe` error pattern at `agent.ts:18`).

## Tests

Add `tests/unit/agent-ls-show.test.ts` (new file). Mock `loadRegistry()` to return a fixed catalog. Verify:

1. `agent ls` output contains all four agent names from a stub registry
2. `agent show gemini` output contains `defaultModel:` and the gemini default
3. `agent show unknown-x` exits with code 1 + error to stderr
4. `agent show <name>` for an agent with `checkQuota: null` prints `n/a` for quota field
5. (registry change) effort-map test: `effortMap['antigravity-claude-opus-4-6-thinking']` returns `'max'`

Do NOT add integration tests routing through RunCoordinator/Sandbox — per `feedback_test_real_pr_creation_vector` they open real PRs.

## Git steps

1. `git checkout main && git pull origin main` (start from latest main)
2. `git checkout -b feat/p40-r2-ag-selection`
3. Edit `src/agents/registry.ts` (Change 1)
4. Edit `src/cli/commands/agent.ts` (Change 2)
5. Add `tests/unit/agent-ls-show.test.ts`
6. `npm run build` — must pass
7. `npm test -- agent` — new tests pass; registry/catalog tests still pass
8. `npm test` — full suite must not regress (one pre-existing skip is OK)
9. `git add src/agents/registry.ts src/cli/commands/agent.ts tests/unit/agent-ls-show.test.ts`
10. `git commit -m "feat(p40): promote AG opus to max + add agent ls/show CLI"`
11. `git push -u origin feat/p40-r2-ag-selection`
12. `gh pr create --title "feat(p40): AG max-tier + agent ls/show CLI" --body "$(cat <<'EOF'`

   ```
   ## Problem
   - AG never wins auto-selection at any effort tier — partly because no AG model maps to `max` effort.
   - `chanakya agent ls` and `agent show` are advertised in docs/cli.md but the CLI only has `probe` + `refresh`.

   ## Fix
   - Promote `antigravity-claude-opus-4-6-thinking` from `xhigh` → `max` in registry effort map.
   - Add `agent ls` (catalog table with availability/quota) and `agent show <name>` (full config dump) subcommands.

   ## Test plan
   - 5 new unit tests in `tests/unit/agent-ls-show.test.ts` (catalog rendering + error path + effort-map promotion).
   - Existing registry/catalog/agent tests still green.

   ## Out of scope
   - Bench data refresh (separate stub-CLI gap).
   - Priority scorer rules to bias AG.
   EOF
   )"`
13. Call `task_complete` with the PR URL.

## Constraints

- PR title MUST be under 70 chars and start with `feat(p40):` (single conventional-commit type, no slashes).
- Branch name MUST be `feat/p40-r2-ag-selection`.
- Do NOT touch harness.ts, dispatch-one-task.ts, mcp-server.ts, or other adapters.
- Do NOT add `agent rm`/`agent add`/`agent edit` — out of scope.

If push fails, retry once. If still fails, call `task_complete` with `PUSH_FAILED: <error>`. If tests fail, fix or call `task_failed` with details — do NOT push broken tests.
