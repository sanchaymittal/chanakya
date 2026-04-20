# Phase: Phoenix OTel Observability Adapter

Ship a working OpenTelemetry adapter that ships chanakya agent-run events to Arize Phoenix for tracing, eval, and cost analysis. Phoenix (Elastic 2.0, self-host) already has built-in token cost tracking for 63+ model configs — no custom cost logic needed on our side for supported models.

## Goals

1. `chanakya observe` CLI command that tails `.chanakya/runs/*/events.jsonl` and exports as OTel spans to a Phoenix collector endpoint.
2. Use OpenInference semantic conventions (Phoenix's native span format) so Phoenix UI renders chanakya runs as proper LLM agent traces with cost rollups.
3. Local Phoenix stack bootstrappable via `docker-compose up` in `ops/phoenix/`.
4. Unit tests for event → span mapping.
5. Docs: `docs/observability.md` explaining setup + usage.

## Non-goals

- No cost-calc logic in chanakya; Phoenix owns that. If Gemini 3.x models are missing from Phoenix defaults, document the manual pricing override as a docs-only item.
- No UI work. We ship to Phoenix's existing UI.
- No Langfuse / OpenObserve / Laminar support in this phase. Phoenix only.

## Investigation steps (do these first, don't skip)

1. Read `src/` to locate the events writer and event schema. Likely under `src/runtime/` or `src/observer/`. Find the JSONL producer and document every event type (`agent_started`, `task_complete`, `usage`, etc.) with their payload fields.
2. Read `.chanakya/runs/` for a recent completed run. Inspect real `events.jsonl` to confirm shape.
3. Read how Phase 19 usage extraction works (see memory `project_chanakya_phase19_usage.md` context — look for `src/usage/` or `ToolAdapter`). Token counts per run are already extracted; reuse.
4. Read OpenInference spec: https://github.com/Arize-ai/openinference/blob/main/spec/semantic_conventions.md — focus on `llm.*`, `openinference.span.kind`, `input.value`, `output.value`, token count attributes.
5. Read Phoenix docs: https://arize.com/docs/phoenix/tracing/how-to-tracing/instrument-prod/instrumentation-manual and https://arize.com/docs/phoenix/tracing/how-to-tracing/cost-tracking for custom-model pricing override schema.

## Implementation

### 1. Dependencies

Add to `package.json`:
- `@opentelemetry/api`
- `@opentelemetry/sdk-node`
- `@opentelemetry/exporter-trace-otlp-http`
- `@opentelemetry/resources`
- `@opentelemetry/semantic-conventions`
- `@arizeai/openinference-semantic-conventions` (if published; fall back to raw attribute strings per OpenInference spec if not)

### 2. Adapter module

Create `src/observability/phoenix/`:
- `eventToSpan.ts` — pure function: `(event, context) => OTelSpanData`. One span per agent run; child spans per task / tool call when those events exist. Attach attributes:
  - `openinference.span.kind = "AGENT"` on run span, `"LLM"` on model-call spans, `"TOOL"` on tool calls
  - `llm.model_name` — from event metadata
  - `llm.token_count.prompt`, `llm.token_count.completion`, `llm.token_count.total` — from usage events
  - `input.value` / `output.value` — task prompt and result
  - `session.id` = runId, `user.id` = agent name
- `exporter.ts` — wraps OTLP HTTP exporter, target `http://localhost:6006/v1/traces` (Phoenix default) unless `PHOENIX_OTLP_ENDPOINT` env override.
- `tailer.ts` — tails events.jsonl files (fs.watch or chokidar), converts, batches, ships.
- `index.ts` — exports.

### 3. CLI command

`src/cli/commands/observe.ts`:
```
chanakya observe [--endpoint <url>] [--runs-dir <path>] [--since <runId>]
```
- Defaults to scanning all `.chanakya/runs/*/events.jsonl`
- `--since` resumes from a specific run (use file mtime or runId)
- Exits cleanly on SIGINT, flushes buffered spans
- Logs to stderr: `[phoenix] shipped N spans from run X` per batch

Wire command into `src/cli/index.ts`.

### 4. Phoenix local stack

`ops/phoenix/docker-compose.yml`:
```yaml
services:
  phoenix:
    image: arizephoenix/phoenix:latest
    ports:
      - "6006:6006"   # UI + OTLP HTTP
      - "4317:4317"   # OTLP gRPC
    environment:
      - PHOENIX_WORKING_DIR=/phoenix-data
    volumes:
      - phoenix-data:/phoenix-data
volumes:
  phoenix-data:
```

`ops/phoenix/README.md`: one-liner to spin it up + open `http://localhost:6006`.

### 5. Tests

`tests/observability/phoenix/eventToSpan.test.ts`:
- Fixture events (agent_started, task_complete, usage) → assert span attributes
- Parent/child span relationships preserved
- Missing optional fields (no usage event) produce valid span without token attrs

Use vitest. Follow existing project test conventions. Do not mock Node built-ins (feedback memory: vi.spyOn fails on Node built-ins in ESM — use factory mocks).

### 6. Docs

`docs/observability.md`:
- Quickstart: `cd ops/phoenix && docker-compose up -d && chanakya observe`
- How cost tracking works (Phoenix auto-calcs from llm.token_count.* + model name; 63 defaults)
- Manual pricing override for models Phoenix doesn't know (Gemini 3.x likely) — link to Phoenix custom-model docs
- Troubleshooting (OTLP endpoint misconfig, missing token attrs, model name canonicalization)

Link from `README.md` under an Observability section.

## Acceptance

1. `npm run build` clean
2. `npm test` all tests pass
3. Running Phoenix + `chanakya observe` + triggering any existing chanakya run shows the run as a trace in Phoenix UI at localhost:6006
4. Trace spans have token counts and compute a cost row for supported models (verify with a Claude run which Phoenix knows)
5. Docs readable end-to-end

## Git workflow

Branch: `feat/p34-phoenix-observability`

Commit messages: conventional commits. Examples:
- `feat(observability): add phoenix otel exporter`
- `feat(cli): add observe command`
- `test(observability): cover event-to-span mapping`
- `docs(observability): phoenix setup + cost tracking`

PR title: `feat(observability): phoenix otel adapter with cost tracking`

PR body:
```
## Task
Phase 34 — Phoenix OTel observability adapter

## Changes
- `chanakya observe` CLI ships events.jsonl → OTel → Phoenix
- OpenInference semantic conventions so Phoenix understands agent/LLM/tool spans
- Docker-compose stack for local Phoenix
- Tests for event→span mapping
- Docs covering setup, cost tracking, and manual pricing override

## Plan reference
docs/tasks/phoenix-observability.md
```

## When to escalate to human (blockers only)

- Phoenix span schema ambiguous for our event types AND OpenInference spec doesn't cover it → surface the specific mapping question
- Existing events.jsonl is missing a field the plan assumes (e.g. no model name anywhere) → surface which file owns that event type
- Test harness has a fundamental issue (e.g. cannot import OTel SDK in vitest config) → surface the exact error

Everything else: decide, implement, commit, proceed.
