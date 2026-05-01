# Chanakya Observability — Phoenix OTel Integration + Multi-Agent Usage TUI

Chanakya ships agent-run events to [Arize Phoenix](https://arize.com/phoenix) as OpenTelemetry traces. Phoenix renders each run as a hierarchical span tree with cost rollups for supported models.

## Multi-Agent Usage TUI (M.4)

`chanakya usage` now opens an interactive TUI that shows cost and token attribution per sub-agent cascade attempt. Design inspired by [codeburn](https://github.com/getagentseal/codeburn) (MIT).

```
chanakya usage                    # interactive TUI (default)
chanakya usage --last 5           # text summary, no TUI
chanakya usage --json             # JSON dump for scripts / CI
chanakya usage --period 30d       # TUI pre-scoped to 30 days
```

TUI keyboard shortcuts: `j/↓` down · `k/↑` up · `enter/l` drill into run · `p/[` prev period · `n/]` next period · `q` quit.

### What it shows

Each chanakya run is a row. Drilling in (`enter`) shows the cascade:

```
run a3b7c2d1  2026-05-01  [completed]  $0.51  12m 45s
  intent: implement a new REST endpoint with pagination
  #1 claude-code    [fail]    $0.32  in:45.2K out:1.1K cached:266K  4m 12s  tools:18
  #2 antigravity    [skip]    $0.00  in:—    out:—    cached:—      0s      tools:0
  #3 opencode       [ok  ]    $0.18  in:8.4K  out:2.1K cached:—     3m 03s  tools:11
  TOTAL $0.51  in:53.6K out:3.2K cached:266K
```

### Provider attribution

Token costs are attributed by parsing provider session files directly (codeburn pattern):

| Agent | Session files | Notes |
|-------|--------------|-------|
| `claude-code` | `~/.claude/projects/<hash>/<sessionId>.jsonl` | Full token + cost breakdown |
| `gemini` | `~/.gemini/tmp/<dir>/chats/*.json[l]` | input/output/cached/thoughts |
| `opencode` | `~/.local/share/opencode/opencode*.db` | via better-sqlite3 |
| `antigravity` | — | binary protobuf, not yet parseable (returns zero + warning) |

Fallback: if provider session files are not found, costs come from the SQLite `token_usage` table.

### Architecture

```
chanakya run → events table (agent_started, task_complete, task_failed, salvage:skipped)
                    │
                    ▼
         run-aggregator.ts
           ├── parseAttempts()   — extract cascade history from events
           └── collectProviderCalls() — time-window-match provider sessions
                    │
                    ├── providers/claude.ts  (JSONL parser)
                    ├── providers/gemini.ts  (JSON/JSONL parser)
                    ├── providers/opencode.ts (SQLite reader)
                    └── providers/antigravity.ts (stub)
                    │
                    ▼
           ChanakyaRunUsage[]
                    │
              ┌─────┴─────┐
              │           │
         dashboard.tsx  --json / --last
         (React Ink TUI) (text/JSON output)
```

Pricing data: `src/observability/usage/pricing.json` (verbatim from codeburn's `litellm-snapshot.json`, ~600 model entries). Attribution: [codeburn MIT](https://github.com/getagentseal/codeburn) — see `LICENSE-codeburn.md`.

## CLI commands

- **`chanakya tokens <run-id>`** — per-task token breakdown for one run. One row per `report_tokens` call.
- **`chanakya usage`** — interactive TUI. Per-run cascade breakdown with per-agent cost attribution (M.4).
- **`chanakya usage --last N`** — quick text summary of last N runs (no TUI).
- **`chanakya usage --json`** — JSON dump of `ChanakyaRunUsage[]` for scripts.
- **`chanakya quality <run-id>`** — print derived quality metrics for a run as JSON (read-only; see [Quality signals](#quality-signals)).
- **`chanakya analysis <run-id> [--judge]`** — same metrics as `quality`, but persisted to SQLite, with optional LLM-judge verdict (see [Analysis & LLM-judge feedback](#analysis--llm-judge-feedback)).
- **`chanakya analysis list [--last N]`** — list persisted analyses, newest first.
- **`chanakya observe`** — ship events to Phoenix as OTel spans (full setup below).

Tokens are written to SQLite at `.chanakya/db/chanakya.db` (`token_usage` table). Sources:
- **Sub-agent self-report**: agents call `report_tokens` MCP tool from inside their session.
- **Harness parsing**: chanakya parses tokens from agent stdout/JSONL where the agent doesn't self-report (e.g. Claude CLI output format).
- **Provider session parsers** (M.4): chanakya reads provider session files directly for richer per-model breakdowns.

## Quickstart

**1. Start Phoenix:**

```bash
cd ops/phoenix
docker compose up -d
```

Phoenix UI is available at http://localhost:6006.

**2. Run any chanakya agent:**

```bash
chanakya run "list 3 files in the current directory"
```

**3. Ship events to Phoenix:**

```bash
chanakya observe
```

Chanakya reads `.chanakya/events/*.jsonl`, converts them to OpenInference-compliant OTel spans, and sends them to Phoenix via OTLP HTTP.

## How it works

### Event → span mapping

Chanakya events (stored as JSONL in `.chanakya/events/<runId>.jsonl`) are mapped to the [OpenInference](https://github.com/Arize-ai/openinference/blob/main/spec/semantic_conventions.md) span hierarchy:

| OTel span kind | Source | Notes |
|---|---|---|
| `AGENT` (root) | One per `runId` | intent from `run:created`, result from `task_complete` |
| `CHAIN` (child) | One per `taskId` | bounded by `agent_started` → `task_complete`/`task_failed` |
| `TOOL` (grandchild) | One per `tool_call`/`tool_result` pair | input/output captured |

State transitions (`state:planning`, `state:executing`, etc.) are recorded as span events on the root AGENT span.

### Token cost tracking

Phoenix automatically calculates cost from:
- `llm.token_count.prompt` — input tokens
- `llm.token_count.completion` — output tokens
- `llm.model_name` — used to look up per-model pricing

Phoenix has built-in pricing for 63+ models. Claude models (`claude-3-5-sonnet-*`, `claude-3-opus-*`, etc.) are supported out of the box.

### Custom model pricing (Gemini 3.x)

Gemini 3.x models (`gemini-3.0-flash-preview`, etc.) may not appear in Phoenix's built-in catalog. To add custom pricing in Phoenix:

1. Open Phoenix UI → Settings → Model Pricing
2. Click **Add custom model**
3. Enter the model name exactly as chanakya uses it (e.g. `gemini-3.0-flash-preview`)
4. Set input/output prices per 1M tokens

Reference pricing (as of April 2026):
- `gemini-3.0-flash-preview`: $1.25/1M input, $10.00/1M output
- `gemini-3.0-pro-preview`: $7.00/1M input, $21.00/1M output

## CLI reference

```
chanakya observe [options]

Options:
  --endpoint <url>      OTLP HTTP endpoint (default: http://localhost:6006/v1/traces)
                        Also reads PHOENIX_OTLP_ENDPOINT env var
  --events-dir <path>   Directory containing *.jsonl files (default: .chanakya/events)
  --since <runId>       Skip runs older than this runId (by file mtime)
  --quiet               Suppress progress logging to stderr
```

`chanakya observe` runs continuously — it exports existing runs immediately, then watches for new events. Use Ctrl-C to stop; it flushes buffered spans before exiting.

## Troubleshooting

### OTLP endpoint misconfiguration

```
[phoenix] shipping events → http://localhost:6006/v1/traces
```

If traces don't appear in Phoenix UI, check:
1. Phoenix is running: `curl http://localhost:6006`
2. Endpoint matches: compare `chanakya observe` stderr output with Phoenix port
3. Check Phoenix logs: `docker compose -f ops/phoenix/docker-compose.yml logs`

### Missing token attributes

Token counts (`llm.token_count.*`) will be absent if:
- Gemini agents always produce zero tokens (Gemini CLI MCP mode doesn't emit token stats)
- Only Claude agent runs produce real token counts

This is a known limitation; only Claude agent runs surface real token counts in Phoenix. Other agents rely on harness-side parsing (see [`chanakya tokens`](#cli-commands) and SQLite `token_usage` table).

### Model name canonicalization

The model name shown in Phoenix is the `agent` field from the `agent_started` event payload (e.g. `gemini`, `claude-code`). For finer-grained model attribution, see `chanakya usage` which reads model names directly from the agent session files.

## Architecture

```
.chanakya/events/<runId>.jsonl
          │
          ▼
  eventToSpan.ts (pure function)
  builds SpanData tree:
    AGENT (root)
    └── CHAIN (task)
        └── TOOL (tool call)
          │
          ▼
  exporter.ts
  NodeTracerProvider + OTLPTraceExporter
          │
          ▼
  Arize Phoenix
  http://localhost:6006
```

## Quality signals

Beyond cost, chanakya derives a set of per-run quality metrics from the event log
and attaches them as `chanakya.*` attributes on the root AGENT span. They make
runs filterable / sortable in Phoenix without any extra instrumentation in
agents.

| Span attribute | Source | Notes |
|---|---|---|
| `chanakya.run.status` | `run_complete.payload.status` | `success` / `failure` / `quota_exhausted`. Empty when no `run_complete` was emitted. |
| `chanakya.run.exit_code` | `run_complete.payload.exit_code` | Subprocess exit code (number). |
| `chanakya.run.duration_ms` | last event ts − first event ts | Wall-clock duration. |
| `chanakya.task.outcome` | terminal task event | `complete` / `failed` / `no_terminal`. |
| `chanakya.tool.calls` | count of `tool_call` | |
| `chanakya.tool.errors` | count of `tool_result` with `payload.error` | |
| `chanakya.tool.error_rate` | errors / calls | 0 when calls = 0. |
| `chanakya.summary.length` | length of `task_complete.payload.summary` | A weak proxy for response substance. |

The same metrics are available on the CLI:

```bash
chanakya quality <runId>
```

Emits JSON suitable for piping into `jq`, dashboards, or log aggregation.

## Analysis & LLM-judge feedback

`chanakya quality` is read-only — it computes metrics on demand and prints them.
`chanakya analysis` is the persistent counterpart: it derives the same metrics
and writes them to a `run_reviews` row in `.chanakya/db/chanakya.db`, so you can
list and aggregate over many runs later. Pass `--judge` to additionally invoke
an LLM-as-judge step that grades the run's outcome against its intent.

```bash
# Deterministic only — fast, free, no network
chanakya analysis <runId>

# Plus LLM-as-judge (requires ANTHROPIC_API_KEY)
chanakya analysis <runId> --judge

# Browse persisted analyses
chanakya analysis list --last 20
```

### Schema (`run_reviews`)

| Column | Source | Notes |
|---|---|---|
| `run_id` | argument | UNIQUE — one row per run; `INSERT … ON CONFLICT DO UPDATE` refreshes metrics. |
| `metrics_json` | `computeQualityMetrics` | Always populated. |
| `judge_verdict` | LLM judge | `pass` / `fail` / `partial`. NULL until `--judge` is used. |
| `judge_score` | LLM judge | 0.0 – 1.0. |
| `judge_reasoning` | LLM judge | One short paragraph. |
| `judge_model` | LLM judge | Model used (default `claude-haiku-4-5`; override via `CHANAKYA_JUDGE_MODEL`). |
| `judged_at` / `created_at` / `updated_at` | timestamps | ISO 8601. |

Re-running `chanakya analysis <runId>` refreshes `metrics_json` but **preserves**
existing `judge_*` columns — you only pay for a new judge call when you pass
`--judge` again.

### Why opt-in?

Every `--judge` invocation makes one Anthropic API call (one cheap reasoning
model request, ~1k input + ~200 output tokens per run). Default is no-judge so
the persistence path is free. Turn judging on selectively for runs you actually
want to grade — or wire it into a downstream cron / CI step.

### Closed-loop scorer feedback (future)

Once enough `judge_*` rows accumulate, a follow-up phase can aggregate
per-(agent, intent-class) success rates and feed them back into
`src/agents/scorers/`, which today rely on static benchmark numbers. The
`run_reviews` table is the canonical store for that signal — see also the
broader use cases below.

### Use cases beyond cost

The signals above (plus the existing `input.value` / `output.value` already on
the AGENT span) unlock several uses we have not yet wired up — they are
candidates for future phases:

- **LLM-as-judge evals** — Phoenix's built-in evaluator can grade `output.value`
  against `input.value`. No code change in chanakya is required, just a Phoenix
  eval config.
- **Per-agent / per-model success-rate dashboards** — group by `user.id` (the
  agent name) and aggregate `chanakya.task.outcome`.
- **Tool reliability tracking** — group TOOL spans by `tool.name`, sort by
  error rate.
- **Latency analysis & timeout detection** — `chanakya.run.duration_ms`
  percentiles per intent / agent.
- **Closed-loop scorer feedback** — feed measured per-(agent, intent-class)
  success rates back into `src/agents/scorers/`, which today rely on static
  benchmark numbers.
- **Regression detection** — compare repeat runs of similar intents to flag
  drops in success rate or spikes in tool errors.
- **Replay & debug** — Phoenix span tree as a frozen reproduction of any run.

## Phoenix docs

- [Manual instrumentation](https://arize.com/docs/phoenix/tracing/how-to-tracing/instrument-prod/instrumentation-manual)
- [Cost tracking](https://arize.com/docs/phoenix/tracing/how-to-tracing/cost-tracking)
- [OpenInference spec](https://github.com/Arize-ai/openinference/blob/main/spec/semantic_conventions.md)
