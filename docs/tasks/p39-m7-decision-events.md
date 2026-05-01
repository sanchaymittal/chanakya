# Fix M.7 — emit `task:decision` events explaining selector choice

## Problem

`agent_started` fires per cascade attempt but there's NO event explaining WHICH scorers picked WHICH agent and why. Postmortems are blind. Per memory `project_chanakya_selection_state_2026_04_30.md` selection is a weighted ParamScorer ensemble; the per-scorer scores are computed in `src/agents/select.ts` but discarded after the pick.

## Fix

1. In `src/agents/select.ts` `selectModel()`, before returning the chosen agent/model, emit a `task:decision` event with payload:

   ```ts
   {
     runId, taskId, threadId,
     picked: { agent, model },
     source: 'deterministic-fallback' | 'cache-hit',
     candidates: Array<{ agent, model, totalScore, scores: { availability, quota, constraints, effort, bench, priority, cost } }>,
     weights: Record<string, number>,
   }
   ```

2. Use the existing event-bus path (`src/runtime/run-bus.ts`) to publish. Add `'task:decision'` to the bus event type union if not present.

3. Persist via the existing `appendEvent(runId, 'task:decision', payload, threadId)` helper so the event lands in both events.jsonl AND the SQLite events table.

4. Update any subscribers (Phoenix tailer, observe command) to recognize the new event type — a no-op if they pass-through unknown types, but verify.

## Tests

In `tests/agents/select.test.ts` (extend existing), assert:
- `selectModel()` calls `appendEvent` with type `'task:decision'` exactly once per call.
- The payload includes `picked`, `source`, `candidates` (≥1 entry), `weights`.
- When `source: 'cache-hit'` (decision-cache hit), the `candidates` field can be omitted or `[]`.

## Constraints

- Files in scope: `src/agents/select.ts`, `src/runtime/run-bus.ts` (only the type union if needed), `tests/agents/select.test.ts`.
- Do NOT change selector behavior — only add observability emission.
- Backward-compat: subscribers ignoring unknown types should not break.

## Git steps

1. `git checkout -b feat/p39-m7-decision-events`
2. Implement + tests
3. `git add` only in-scope files
4. `git commit -m "feat(p39-m7): emit task:decision events for scorer postmortems"`
5. `git push -u origin feat/p39-m7-decision-events`
6. `gh pr create --title "feat(p39-m7): task:decision observability events" --body "<short>"` (DASHES)
7. `task_complete(<PR URL>)`
