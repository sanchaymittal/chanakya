# Redesign M.4 — chanakya usage as a multi-agent observability TUI (codeburn-inspired)

## Vision

`chanakya usage` should answer the user's actual question: **"I just spawned N sub-agents — how is each working, what did each cost, and where is my budget going?"**

Today: `chanakya usage --last N` prints `$0.00` for everything because Claude harness tokens aren't tracked, opencode tokens are zero (F-13 partial), antigravity is binary protobuf (unparseable). Useless.

Inspiration: [codeburn](https://github.com/getagentseal/codeburn) (MIT-licensed) — interactive TUI dashboard that reads session JSONLs directly from disk, prices via LiteLLM, breaks down by task type / model / tool / project / provider.

We adapt codeburn's per-provider session parser pattern + React Ink TUI, then layer chanakya's run / cascade / sub-agent semantics on top.

## Scope (single bundled brief; large)

### Phase 1 — Provider parsers (copy + adapt from codeburn)

Create `src/observability/usage/providers/` with one file per agent that chanakya can dispatch. Each implements the `Provider` interface from codeburn's `src/providers/types.ts`:

```ts
export type Provider = {
  name: string
  displayName: string
  modelDisplayName(model: string): string
  toolDisplayName(rawTool: string): string
  discoverSessions(): Promise<SessionSource[]>
  createSessionParser(source: SessionSource, seenKeys: Set<string>): SessionParser
}

export type ParsedProviderCall = {
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  cacheCreationInputTokens: number
  cacheReadInputTokens: number
  cachedInputTokens: number
  reasoningTokens: number
  costUSD: number
  tools: string[]
  bashCommands: string[]
  timestamp: string
  speed: 'standard' | 'fast'
  deduplicationKey: string
  sessionId: string
}
```

Providers to copy from codeburn (MIT — preserve LICENSE attribution in file headers):
- `claude.ts` (parses `~/.claude/projects/<project>/<sessionId>.jsonl`)
- `gemini.ts` (parses `~/.gemini/tmp/<runId>-*/chats/*.json`)
- `opencode.ts` (parses opencode session files)

Provider to write fresh (codeburn doesn't have it):
- `antigravity.ts` — antigravity sidecar emits structured events somewhere; investigate `~/Library/Application Support/Antigravity/` or wherever it logs. If genuinely binary (protobuf), defer with a stub that returns zero + warns once.

Plus copy:
- `src/data/litellm-snapshot.json` (pricing) → `src/observability/usage/pricing.json`
- `src/models.ts` (pricing lookup helper) → `src/observability/usage/models.ts`
- `src/format.ts` (formatCost / formatTokens) → adapt or copy verbatim

### Phase 2 — Chanakya-aware aggregation layer

Codeburn aggregates by tool / project / day. Chanakya needs an extra dimension: **chanakya runId** that owns each sub-agent session.

Add `src/observability/usage/run-aggregator.ts`:

```ts
type ChanakyaRunUsage = {
  runId: string
  intent: string
  startedAt: string
  endedAt: string | null
  state: 'executing' | 'completed' | 'failed'
  attempts: AgentAttempt[]   // cascade history
  totalCostUSD: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCachedTokens: number
}

type AgentAttempt = {
  agent: 'claude-code' | 'antigravity' | 'opencode' | 'gemini'
  model: string
  attemptNumber: number       // 1, 2 (cascade), 3 (cascade)
  startedAt: string
  endedAt: string
  outcome: 'task_complete' | 'task_failed' | 'idle_killed' | 'salvage_skipped'
  costUSD: number
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  toolCallCount: number
  durationMs: number
}
```

The aggregator joins:
1. chanakya `events` table (`agent_started`, `task_complete`, `task:failed`, `salvage:skipped`) for the chanakya-side timeline.
2. Provider parsers (Claude transcript / Gemini chat / opencode session) for the per-agent token costs.
3. The link: each `agent_started` event in events.jsonl carries an MCP URL OR session correlation id. The agent's session files live under predictable paths keyed by the run/task IDs in `process.env` (see `src/runtime/harness.ts` MCP env vars).

### Phase 3 — TUI dashboard (React Ink)

Adapt codeburn's `src/dashboard.tsx` for chanakya semantics:

Top-level views:
- **Runs** (default) — list recent chanakya runs with cascade-attempt count, total cost, duration, state.
- **Run detail** (drill in) — per-attempt breakdown: which agent, which model, in/out/cached tokens, cost, tool count, outcome.
- **Today** / **7 Days** / **30 Days** / **All Time** — period selector.
- **Live** (new) — tails active run's events.jsonl + provider session files; updates per second.

Periods + filtering UI lifted from codeburn directly. Keep keyboard nav (`tab`/`arrows`/`enter`/`q`).

### Phase 4 — CLI integration

Replace existing `src/cli/commands/usage.ts` with the new TUI. Keep `--json` flag for machine-readable output (for scripts / monitoring). Keep `--last N` for quick one-shot summary (no TUI).

Default `chanakya usage` → opens TUI.
`chanakya usage --json` → JSON dump of `ChanakyaRunUsage[]`.
`chanakya usage --last 5` → text summary of last 5 runs (no TUI).

### Phase 5 — Documentation

Update `docs/observability.md` with the new model. Update `README.md` if it mentions `chanakya usage`. Reference codeburn (MIT credit) in `docs/observability.md` and a header comment in each copied provider file.

## Constraints

- **Files in scope (allowlist)**:
  - NEW: `src/observability/usage/providers/{claude,gemini,opencode,antigravity}.ts`, `src/observability/usage/{models,format,run-aggregator,dashboard,types,index}.ts`, `src/observability/usage/pricing.json`
  - MODIFY: `src/cli/commands/usage.ts` (replace), `src/cli/index.ts` (only the `usage` command wiring), `package.json` (add `ink`, `react`, `chalk` if not present), `docs/observability.md`, `README.md` (only the usage section)
  - NEW: `tests/observability/usage/*.test.ts` (parser tests + aggregator tests)
- DO NOT touch: any `src/agents/`, `src/runtime/harness.ts`, `src/runtime/sandbox.ts`, `src/core/`, anything outside the usage subsystem. Keep the existing token-usage SQLite table — read from it as a fallback when provider parsers can't find a session.
- Preserve MIT attribution: each copied codeburn file keeps a header `// Adapted from https://github.com/getagentseal/codeburn (MIT) — see LICENSE-codeburn.md`. Add a `LICENSE-codeburn.md` at repo root with codeburn's MIT text.
- Build clean. New tests pass. Existing 691 tests still pass.

## Git steps

1. `git checkout -b feat/p39-m4-codeburn-usage-redesign`
2. Stage in 3 commits (clean history):
   a. `feat(p39-m4): copy codeburn providers + pricing data (MIT attribution)`
   b. `feat(p39-m4): chanakya run-aggregator joining events + provider sessions`
   c. `feat(p39-m4): TUI dashboard + CLI integration + docs`
3. `git push -u origin feat/p39-m4-codeburn-usage-redesign`
4. `gh pr create --title "feat(p39-m4): codeburn-inspired multi-agent usage TUI" --body "<task summary + screenshots / TUI sample / CodeBurn credit>"` — title MUST use dashes
5. Call `task_complete(<PR URL>)`

## Acceptance walkthroughs

After merge, `chanakya usage` opens a TUI showing:
- Most recent N chanakya runs, each as a row with: runId / intent (truncated) / cascade-attempts / total cost / state.
- `enter` on a row → drill into that run, showing per-agent attempts: `[ #1 claude-code ✓  $0.32  in:45.2K out:1.1K cached:266K  4m 12s ]`, `[ #2 antigravity ✗ idle  $0.00 ]`, `[ #3 opencode ✓  $0.18  in:8.4K out:2.1K  3m 03s ]`.
- Period switch shows aggregate cost-by-agent rollup for the period.

Sample acceptance assertion (test):
- Given a fixture run with 3 cascade attempts (claude → ag → opencode), aggregator returns 3 attempts in order, sums costs correctly, and labels the outcome of each per the events.jsonl trail.

## Why this matters

Per memory `feedback_3_parallel_chanakya_cascade_idle_kills.md` and `feedback_empty_agent_summary_is_failure_not_success.md` — chanakya's biggest operational pain right now is "I dispatched, something happened, I don't know what" with zero cost / status visibility. This redesign turns that black box into a glass box and reuses ~80% of codeburn's already-shipped solution rather than reinventing.
