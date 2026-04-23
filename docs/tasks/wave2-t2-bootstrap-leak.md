# Wave 2 T2 — Close AGENT_BOOTSTRAP_RULES worker-leak

**Parent spec:** `docs/superpowers/specs/2026-04-23-chanakya-production-ready-design.md` (§P1a)
**Parent plan:** `docs/superpowers/plans/2026-04-23-chanakya-production-ready.md` (§Task 2)
**Pre-existing problem statement:** `docs/tasks/fix-worker-bootstrap-leak.md`
**Branch:** cut from `main` as `fix/p1a-bootstrap-worker-leak`

## Baseline before your change (do NOT fix these)

`npm test -- tests/unit/` on current main: **4 failed / 225 passed**. The 4 reds are:
- `tests/unit/claude-agent.test.ts > bootstrap() > writes CLAUDE.md to sandboxRoot` — **YOUR SCOPE**, rewrite it (see below)
- `tests/unit/gemini-adapter.test.ts` × 2 — T5 scope, leave alone
- `tests/unit/harness-token-capture.test.ts` × 1 — T5 scope, leave alone

Your delta must be: 4 → 3 red (you fix the claude-agent test and introduce no new reds).

## Problem

`src/agents/bootstrap-content.ts` exports `AGENT_BOOTSTRAP_RULES` containing `@./skills/spawn-agent.md` (which instructs the reader they can call `chanakya run` to dispatch sub-agents). This bootstrap content is written into every spawned sub-agent's `GEMINI.md` / `CLAUDE.md`, which means worker sub-agents receive orchestrator-only dispatch capability and can recursively call `chanakya run`, contradicting worker-role semantics.

`docs/tasks/fix-worker-bootstrap-leak.md` has the pre-existing diagnosis. Read it first.

## Goal

Split `AGENT_BOOTSTRAP_RULES` into two constants:
- `ORCHESTRATOR_BOOTSTRAP_RULES` — keeps dispatch skills (`@./skills/spawn-agent.md`, `@./skills/chanakya-harness/SKILL.md` if referenced).
- `WORKER_BOOTSTRAP_RULES` — excludes both. Contains only worker-appropriate refs (`@./skills/session-handover/SKILL.md`, etc.).

Adapters' `bootstrap()` methods use `WORKER_BOOTSTRAP_RULES` by default. The orchestrator-bootstrap path stays unwired for Phase 1 — that goes to Phase 2 (orchestrator-as-agent).

## Stale test to rewrite (mandatory)

`tests/unit/claude-agent.test.ts > bootstrap() > writes CLAUDE.md to sandboxRoot` currently asserts the bootstrap CONTAINS `@./skills/chanakya-harness/SKILL.md`. That assertion is stale and points OPPOSITE to this task's goal. Rewrite it to assert:
- `chanakya-harness` is ABSENT
- `spawn-agent.md` is ABSENT
- Expected worker-scoped entries (session-handover, etc.) are PRESENT

Do not try to make the existing assertion pass — the existing assertion is wrong.

## Steps

1. Read `docs/tasks/fix-worker-bootstrap-leak.md` and `src/agents/bootstrap-content.ts`.
2. Read every adapter's `bootstrap()` method to see how `AGENT_BOOTSTRAP_RULES` is consumed: `src/agents/gemini-agent.ts`, `src/agents/antigravity-cli-agent.ts`, `src/agents/opencode-agent.ts`, `src/agents/claude-agent.ts`.
3. Define both constants in `bootstrap-content.ts`. Keep the existing name `AGENT_BOOTSTRAP_RULES` as an alias for `WORKER_BOOTSTRAP_RULES` (backwards-compat for consumers not yet updated).
4. TDD: add `tests/unit/bootstrap-content.test.ts` asserting:
   - `WORKER_BOOTSTRAP_RULES` excludes `spawn-agent` and `chanakya-harness`.
   - `ORCHESTRATOR_BOOTSTRAP_RULES` includes them.
5. Rewrite the stale `claude-agent.test.ts > bootstrap` test per above.
6. Run `npm test -- tests/unit/` and confirm:
   - Total red count = 3 (down from 4: the claude-agent test you rewrote now passes).
   - No new reds introduced.
   - `bootstrap-content.test.ts` passes (your new test).
7. Delete `docs/tasks/fix-worker-bootstrap-leak.md` since this PR resolves it.
8. Commit. Push. Open PR.

## Commit message

```
fix(bootstrap): split worker vs orchestrator rules to close dispatch leak

AGENT_BOOTSTRAP_RULES previously injected @./skills/spawn-agent.md into
every spawned agent, including workers, giving workers the orchestrator's
dispatch capability. This could cause recursive chanakya run calls from
sub-agents, contradicting worker-role semantics.

Split into WORKER_BOOTSTRAP_RULES (default for adapters' bootstrap()) and
ORCHESTRATOR_BOOTSTRAP_RULES (reserved for Phase 2 orchestrator-as-agent
wiring; unused in Phase 1).

AGENT_BOOTSTRAP_RULES kept as a backwards-compatible alias of the worker
variant.

Also rewrites tests/unit/claude-agent.test.ts > bootstrap assertion that
was stale in the opposite direction — now asserts dispatch skills are
absent from the emitted CLAUDE.md.

Resolves docs/tasks/fix-worker-bootstrap-leak.md (file deleted).

Per 2026-04-23 production-ready plan (dc32c92 spec, d0f5c92 plan) §P1a.
```

## PR title

`fix(bootstrap): split worker vs orchestrator rules to close dispatch leak`

## Verification contract (mandatory — per advisor)

After pushing, verify your work landed via:

```
gh pr list --head fix/p1a-bootstrap-worker-leak
git log origin/fix/p1a-bootstrap-worker-leak --oneline -5
```

Both must show your commit + open PR. **Do not trust `chanakya run` status alone** — if it says "success" but `gh pr list` shows no PR, your work is orphaned and you must redispatch.

## Output

Report in ≤300 words:
- Git SHA of your commit
- PR URL
- Red test count: before (expected 4) / after (expected 3)
- Files touched (`git diff --name-only main HEAD`)
- Confirmation you deleted `docs/tasks/fix-worker-bootstrap-leak.md`
