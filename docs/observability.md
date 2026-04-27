# Chanakya Observability — Phoenix OTel Integration

Chanakya ships agent-run events to [Arize Phoenix](https://arize.com/phoenix) as OpenTelemetry traces. Phoenix renders each run as a hierarchical span tree with cost rollups for supported models.

## CLI commands

- **`chanakya tokens <run-id>`** — per-task token breakdown for one run. One row per `report_tokens` call.
- **`chanakya usage [--last N]`** — cost rollup across recent runs. Applies per-model pricing (see [Token cost tracking](#token-cost-tracking)).
- **`chanakya observe`** — ship events to Phoenix as OTel spans (full setup below).

Tokens are written to SQLite at `.chanakya/db/chanakya.db` (`token_usage` table). Sources:
- **Sub-agent self-report**: agents call `report_tokens` MCP tool from inside their session.
- **Harness parsing**: chanakya parses tokens from agent stdout/JSONL where the agent doesn't self-report (e.g. Claude CLI output format).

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

## Phoenix docs

- [Manual instrumentation](https://arize.com/docs/phoenix/tracing/how-to-tracing/instrument-prod/instrumentation-manual)
- [Cost tracking](https://arize.com/docs/phoenix/tracing/how-to-tracing/cost-tracking)
- [OpenInference spec](https://github.com/Arize-ai/openinference/blob/main/spec/semantic_conventions.md)
