# Fix M.5 — Live monitor + push on cascade event

## Problem

No live visibility into multi-agent cascade. Operator must poll events.jsonl manually. Per memory `feedback_chanakya_5min_timeout_fallback_destroys_work.md` and live observation 2026-05-01 (B.6 cascade), this leaves 5-15min wasted on dead workers.

## Fix

1. Extend `src/cli/commands/observe.ts` with a new flag `--notify` (or env `CHANAKYA_OBSERVE_NOTIFY=true`). When set, on every cascade transition (2nd+ `agent_started` event for a runId) print a one-line ANSI-formatted alert to stdout AND emit a desktop notification via `node-notifier` (existing optional dep) OR fall back to `printf '\\a'` (terminal bell) if the package isn't installed.
2. Always print to stdout (regardless of --notify): `[<ts>] <runId> CASCADE attempt#<n> agent=<agent> (after <duration>s on <prev-agent>)`.
3. Optionally emit `agent:elapsed` ticks every 30s while a run is alive — so operators see real-time elapsed-time per agent.

## Tests

In `tests/cli/observe.test.ts` (or a new test file), assert:
- A run with 2 `agent_started` events emits a CASCADE log line for the 2nd one.
- A run with only 1 `agent_started` does NOT log a CASCADE line.
- The `agent:elapsed` tick fires (mock `setInterval` and assert callback invocation).

## Constraints

- Files in scope: `src/cli/commands/observe.ts`, `tests/cli/observe.test.ts` (new or extend).
- Do NOT touch `src/observability/phoenix/tailer.ts` — Phoenix-side notification is a separate concern.
- Build clean. Existing tests pass.

## Git steps

1. `git checkout -b feat/p39-m5-cascade-notify`
2. Implement + tests
3. `git add` only in-scope files
4. `git commit -m "feat(p39-m5): observe --notify emits cascade transitions in real time"`
5. `git push -u origin feat/p39-m5-cascade-notify`
6. `gh pr create --title "feat(p39-m5): live cascade notify" --body "<short summary>"` (DASHES)
7. `task_complete(<PR URL>)`
