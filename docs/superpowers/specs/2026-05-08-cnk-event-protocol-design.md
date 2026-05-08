# cnk Event Protocol — Design Spec v1

**Status:** Design draft, ready for plan-writing.
**Date:** 2026-05-08.
**Owner:** chanakya / cnk substrate workstream.
**Audience:** an implementer picking this up in a parallel session — assume zero context from prior conversations.
**Supersedes:** `docs/event-protocol-plan.md` (Phase 0 sketch). Delete on merge of v1 implementation.

---

## 0. Executive summary

cnk currently exposes a **polling-based** result API (`mcp__cnk__tail`). Empirically this costs 50–500× more tokens per result-fetch than push-based alternatives (race-22: a single mid-run tail returned 108KB of events, exceeding harness context limits). Polling also burns the Anthropic prompt-cache 5-minute TTL.

This spec defines an **event-driven push protocol** to replace polling, designed as a portable contract between any agent runtime (cnk first; Cursor / Codex / custom runtimes later) and any harness (Claude Code, Cursor extension, headless cron, dashboards). Reference impl lands inside cnk; protocol extracts to a sibling `agentic-event-protocol` repo on second-runtime adoption.

v1 ambition (decided 2026-05-08): **state-of-the-art from day 1** — CloudEvents 1.0 envelope, OpenTelemetry trace context, hybrid per-dispatch + persistent-subscription fan-out, tool-call-bounded progress events with heartbeat fallback, HMAC-signed payloads. Single-host fan-out scope; cross-host is a transport-binding extension, not a v2 protocol break.

Architecture: cnk MCP server (already long-lived under stdio transport) acts as the broker. Subscription registry lives in-memory + sqlite-mirrored. Adapter publishes events to internal pubsub; broker fans out to matching subscribers via pluggable transport drivers (`file` / `fifo` / `exec` / `http`). Producer never blocks on subscribers; durable JSONL is the state-of-record fallback.

---

## 1. Architecture overview

### 1.1 Component layout

```
┌─────────────────────────────────────────────────────────────────┐
│ cnk MCP server process (chanakya serve, long-lived stdio)       │
│                                                                  │
│  ┌──────────┐    ┌─────────────────┐    ┌──────────────────┐   │
│  │ dispatch │ ─→ │ Adapter         │ ─→ │ internal pubsub  │   │
│  │ tool     │    │ (claude/gemini  │    │ (in-proc queue   │   │
│  └──────────┘    │  /opencode/AG)  │    │  per subagent)   │   │
│                  └─────────────────┘    └────────┬─────────┘   │
│                                                  │              │
│  ┌────────────────────┐   ┌─────────────────┐   │              │
│  │ subscription       │ ←─│ event broker    │ ←─┘              │
│  │ registry           │   │ (filter+fanout) │                  │
│  │ (in-mem + sqlite)  │   └────────┬────────┘                  │
│  └────────────────────┘            │                            │
│                                    ▼                            │
│             ┌──────────────────────────────────────┐            │
│             │ transport drivers                     │            │
│             │ file │ fifo │ exec │ http             │            │
│             └─────────────────┬────────────────────┘            │
└───────────────────────────────┼─────────────────────────────────┘
                                │  CE 1.0 envelope, HMAC-signed
                                ▼
        ┌──────────────┐  ┌──────────────┐  ┌──────────────┐
        │ harness shim │  │ obs sink     │  │ dashboard    │
        │ (cc-notify)  │  │ (http POST)  │  │ (file watch) │
        └──────────────┘  └──────────────┘  └──────────────┘

durable state of record (always written, even if notify fails):
  sqlite: ~/.cnk/cnk.db          (subagent rows, subscription rows)
  JSONL:  ~/.cnk/subagents/<id>.jsonl  (raw event log per subagent)
```

### 1.2 Components

| # | Component | Role | State |
|---|-----------|------|-------|
| 1 | Adapter | emits events to pubsub at terminal + tool boundaries + heartbeat | knows nothing of subscribers |
| 2 | Internal pubsub | bounded in-proc queue per subagent | overflow → drop oldest + synthetic `subagent.dropped` event |
| 3 | Broker | filter eval + fan-out | stateless transformation |
| 4 | Subscription registry | per-sub filter rules, HMAC keys, last-seq map | in-mem + sqlite mirror |
| 5 | Transport drivers | per-`kind` driver; CE-binding + HMAC + push | stateless |
| 6 | Subscribers | out-of-process consumers | outside cnk blast radius |

Per-dispatch `notify: [...]` array entries = transient subscriptions. Same code path as persistent `subscribe()`. Auto-GCd on conditions defined in §7.5.

### 1.3 Data flow (single event)

1. Adapter completes a tool_use → emits `subagent.progress {phase:"tool.end"}` to pubsub.
2. Broker pops → **writes JSONL first (durable)** → writes sqlite update → consults registry for matching subs.
3. Registry returns N subs → broker dispatches N fan-out tasks via `Promise.allSettled`.
4. Each driver: format CE envelope → HMAC sign (if applicable) → push via transport → log result to JSONL.
5. Push failure → log warning, no retry, no producer block. Subscriber catches up via JSONL replay using `lastSeqSeen` per `subject`.

### 1.4 Failure isolation invariants

- **Slow / crashed subscriber CANNOT block producer.** Broker fans out async, fire-forget (per-driver 10s timeout cap).
- **Broker crash → cnk restart.** Subscription registry rehydrated from sqlite; in-flight pubsub events lost; durable in JSONL; subscribers replay via `subscribe({startFromSeq, includeReplay:true})`.
- **Backpressure.** Pubsub queue bounded. Overflow → drop oldest + emit synthetic `subagent.dropped` so subscriber knows to read JSONL.
- **Producer never aware of consumer.** Adapter just emits; no return path.

### 1.5 What this approach does NOT introduce

- No new daemon process (cnk MCP server is already long-lived).
- No external broker dependency (NATS/Kafka/Redis).
- No mandatory subscriber library (any process that can read CE JSON + verify HMAC works).

### 1.6 Alternatives considered + rejected

- **Sidecar broker daemon (`cnk-event-broker`).** Clean separation, but adds lifecycle + IPC overhead. Rejected as v1 over-engineering.
- **Library mode (JSONL fs-watch only).** Zero coupling, but loses HMAC, push semantics, structural correlation. Rejected as regression.

---

## 2. Envelope: CloudEvents 1.0 binding

### 2.1 Why CloudEvents 1.0

OASIS / CNCF standard since 2019. Stable for ~5 years. Free interop with Knative, AWS EventBridge, Azure Event Grid, OpenTelemetry CE bridge. Decade-stable envelope choice; bumping `specversion` would be a CNCF-wide event.

### 2.2 Mandatory CE attrs

| CE attr | Value rule | Example |
|---------|-----------|---------|
| `specversion` | literal `"1.0"` | `"1.0"` |
| `id` | unique per event; ULID (sortable, 26 chars) | `01HXY3K6T9V8R5MQDR9ZB6S7QF` |
| `source` | URI identifying producer | `cnk://localhost/runtime/cnk/subagent/<subagentId>` |
| `type` | reverse-DNS, dot-versioned | `dev.cnk.subagent.terminal.v1` |

### 2.3 Optional CE attrs in use

| CE attr | Use |
|---------|-----|
| `subject` | `<subagentId>` — primary filter axis; `sequence` is namespaced by subject |
| `time` | RFC3339 UTC emission timestamp |
| `datacontenttype` | `"application/json"` |
| `dataschema` | URL of JSON Schema for `data` (e.g. `https://schemas.cnk.dev/subagent.terminal.v1.json`) |

### 2.4 Custom extensions (CE-compliant: lowercase alphanumeric, ≤20 chars)

| Ext | Purpose | Source |
|-----|---------|--------|
| `protocolversion` | this spec's version (string-encoded integer) | this spec |
| `runtime` | producer runtime (`cnk`, future: `cursor-runtime`) | this spec |
| `agent` | inner agent (`claude-code`, `gemini`, `opencode`, `antigravity`) | this spec |
| `sequence` | monotonic per-subject counter (string-encoded integer per CE rules) | CE Discovery 1.0 well-known |
| `traceparent` | W3C Trace Context | W3C standard |
| `tracestate` | W3C Trace Context (optional) | W3C standard |

CE extension fields must be primitive types (string, integer, boolean). Object-shaped values like `parentContext` live inside `data`.

### 2.5 Type catalog v1

```
dev.cnk.subagent.terminal.v1
dev.cnk.subagent.progress.v1
dev.cnk.subagent.dropped.v1   (synthetic; signals pubsub overflow or broker restart)
```

### 2.6 Structured-mode envelope

Used for `kind=file`, `kind=fifo`, `kind=exec`, `kind=http` (default mode).

```json
{
  "specversion": "1.0",
  "id": "01HXY3K6T9V8R5MQDR9ZB6S7QF",
  "source": "cnk://localhost/runtime/cnk/subagent/cf8187cc-bc4f-4b71-90b0-2bd922959b88",
  "type": "dev.cnk.subagent.terminal.v1",
  "subject": "cf8187cc-bc4f-4b71-90b0-2bd922959b88",
  "time": "2026-05-08T14:22:11.504Z",
  "datacontenttype": "application/json",
  "dataschema": "https://schemas.cnk.dev/subagent.terminal.v1.json",
  "protocolversion": "1",
  "runtime": "cnk",
  "agent": "claude-code",
  "sequence": "47",
  "traceparent": "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
  "data": {
    "terminal": "done",
    "summary": "11 findings written to /tmp/race22-cnk.json",
    "tokenUsage": {
      "inputTokens": 6,
      "outputTokens": 28951,
      "cacheReadTokens": 51435,
      "cacheCreate5m": 88244,
      "cacheCreate1h": 0
    },
    "wallMs": 600000,
    "parentContext": {
      "harness": "claude-code",
      "sessionId": "55eb86d4-c830-4070-b153-045e51d04e79",
      "callId": "toolu_01ABC..."
    }
  }
}
```

### 2.7 Binary-mode HTTP envelope (opt-in via subscription `mode:"binary"`; not allowed when `signed:true`)

```http
POST /events HTTP/1.1
Host: localhost:9090
Content-Type: application/json
ce-specversion: 1.0
ce-id: 01HXY3K6T9V8R5MQDR9ZB6S7QF
ce-source: cnk://localhost/runtime/cnk/subagent/cf8187cc-bc4f-4b71-90b0-2bd922959b88
ce-type: dev.cnk.subagent.terminal.v1
ce-subject: cf8187cc-bc4f-4b71-90b0-2bd922959b88
ce-time: 2026-05-08T14:22:11.504Z
ce-dataschema: https://schemas.cnk.dev/subagent.terminal.v1.json
ce-protocolversion: 1
ce-runtime: cnk
ce-agent: claude-code
ce-sequence: 47
ce-traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
User-Agent: cnk/<version> (event-protocol/1)

{
  "terminal": "done",
  "summary": "...",
  "tokenUsage": {...},
  "wallMs": 600000,
  "parentContext": {...}
}
```

Per CE HTTP Protocol Binding 1.0 §3.2: binary mode uses `ce-*` HTTP headers; only `data` is in body.

**v1 restriction: subscriptions with `mode:"binary"` MUST NOT set `signed:true`.** HMAC over body-only would leave CE attrs (`ce-type`, `ce-source`, `ce-subject`, `ce-id`) unsigned and tamperable. Full-coverage signing of headers is a v2 feature; v1 ships structured-mode-only HMAC.

### 2.8 Open extension slots reserved (NOT in v1, named so they cannot collide later)

`partitionkey`, `recordedtime`, `dataref`, `severity`. Per CE Discovery + CE Subscriptions 1.0.

---

## 3. Domain events + JSON Schema

### 3.1 Lifecycle invariants

- `sequence` strictly monotonic per `subject` (subagent). Starts at 1.
- `subagent.terminal` event = always last sequence for that subject. No further events emitted after.
- After terminal, broker auto-GCs transient `notify[]` subs targeting that subject.
- `subagent.dropped` emits with `replayHint` pointing to JSONL range when overflow or broker-restart causes a gap.

### 3.2 `data` schema — `subagent.terminal.v1`

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://schemas.cnk.dev/subagent.terminal.v1.json",
  "title": "subagent.terminal v1",
  "type": "object",
  "required": ["terminal", "summary", "tokenUsage", "wallMs"],
  "additionalProperties": false,
  "properties": {
    "terminal":     { "enum": ["done", "error", "cancelled", "timeout"] },
    "summary":      { "type": "string", "maxLength": 2048 },
    "tokenUsage":   { "$ref": "#/$defs/tokenUsage" },
    "wallMs":       { "type": "integer", "minimum": 0 },
    "errorMessage": { "type": "string", "description": "present iff terminal=error" },
    "resultRef":    { "type": "string", "format": "uri", "description": "optional pointer to full transcript" },
    "parentContext":{ "$ref": "#/$defs/parentContext" }
  },
  "$defs": {
    "tokenUsage": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "inputTokens":     { "type": "integer", "minimum": 0 },
        "outputTokens":    { "type": "integer", "minimum": 0 },
        "cacheReadTokens": { "type": "integer", "minimum": 0 },
        "cacheCreate5m":   { "type": "integer", "minimum": 0 },
        "cacheCreate1h":   { "type": "integer", "minimum": 0 }
      }
    },
    "parentContext": {
      "type": "object",
      "description": "opaque to producer; echoed verbatim",
      "properties": {
        "harness":   { "type": "string", "maxLength": 64 },
        "sessionId": { "type": "string", "maxLength": 128 },
        "threadId":  { "type": "string", "maxLength": 128 },
        "callId":    { "type": "string", "maxLength": 128 }
      },
      "additionalProperties": true
    }
  }
}
```

### 3.3 `data` schema — `subagent.progress.v1`

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://schemas.cnk.dev/subagent.progress.v1.json",
  "title": "subagent.progress v1",
  "type": "object",
  "required": ["phase"],
  "additionalProperties": false,
  "properties": {
    "phase":       { "enum": ["init", "running", "tool.start", "tool.end", "heartbeat"] },
    "turnNumber":  { "type": "integer", "minimum": 0 },
    "tool":        { "type": "string", "description": "phase in {tool.start, tool.end}" },
    "input":       { "type": "object", "description": "tool input, truncated to 1KB; phase=tool.start" },
    "isError":     { "type": "boolean", "description": "phase=tool.end" },
    "durationMs":  { "type": "integer", "description": "phase=tool.end" },
    "idleMs":      { "type": "integer", "description": "phase=heartbeat" },
    "lastTool":    { "type": "string", "description": "phase=heartbeat" },
    "lastPhase":   { "type": "string", "description": "phase=heartbeat" },
    "firstToolMs": { "type": "integer", "description": "phase=running" },
    "tokenUsage":  { "$ref": "https://schemas.cnk.dev/subagent.terminal.v1.json#/$defs/tokenUsage" },
    "parentContext":{ "$ref": "https://schemas.cnk.dev/subagent.terminal.v1.json#/$defs/parentContext" }
  }
}
```

### 3.4 `data` schema — `subagent.dropped.v1`

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://schemas.cnk.dev/subagent.dropped.v1.json",
  "title": "subagent.dropped v1",
  "type": "object",
  "required": ["reason", "droppedCount", "replayHint"],
  "additionalProperties": false,
  "properties": {
    "reason": { "enum": ["queue_overflow", "subscriber_slow", "broker_restart", "jsonl_truncated"] },
    "droppedCount": { "type": "integer", "minimum": 1 },
    "missedSequences": {
      "type": "array",
      "items": { "type": "integer" },
      "description": "explicit seq list; omitted if range too large (use replayHint range)"
    },
    "replayHint": {
      "type": "object",
      "required": ["jsonlPath", "fromSeq", "toSeq"],
      "properties": {
        "jsonlPath": { "type": "string", "format": "uri" },
        "fromSeq":   { "type": "integer" },
        "toSeq":     { "type": "integer" }
      }
    },
    "parentContext": { "$ref": "https://schemas.cnk.dev/subagent.terminal.v1.json#/$defs/parentContext" }
  }
}
```

### 3.5 Heartbeat config

| Knob | Default | Override |
|------|---------|----------|
| `heartbeatMs` | 15000 | per-dispatch (`dispatch.options.heartbeatMs`) |
| `progressMode` | `"all"` | `"phase-change"` \| `"tool"` \| `"all"` \| `"off"` (per-dispatch) |

`progressMode` semantics:
- `"off"`: only `subagent.terminal`. No progress events.
- `"phase-change"`: `init`, `running`, `terminal-pending` only.
- `"tool"`: `tool.start` + `tool.end` boundaries (no heartbeat).
- `"all"`: tool boundaries + heartbeat (after `heartbeatMs` idle).

### 3.6 Transcript-detail-on-demand

Terminal `data.resultRef` (URI) points to full JSONL transcript. Subscriber needing tool inputs / raw outputs reads that file out-of-band. Push payload stays at 1–2KB.

---

## 4. Subscription API + filter model

### 4.1 MCP tool surface

```typescript
// 1. subscribe
mcp__cnk__subscribe({
  filter: string,                 // CESQL-subset expression (see §4.4)
  target: NotifyTarget,           // { kind: "file"|"fifo"|"exec"|"http", ... }
  mode?: "structured" | "binary", // http only; default "structured"; "binary" forbidden when signed:true
  signed?: boolean,               // default false; if true, HMAC required (see §6)
  oneShot?: boolean,              // default false; auto-unsubscribe after first match delivered
  expiresAt?: string,             // RFC3339; broker auto-GCs after
  startFromSeq?: number,          // for retroactive subs; reads JSONL replay
  includeReplay?: boolean,        // deliver JSONL[startFromSeq..now] before live events
  consumerLabel?: string          // human-readable, ops only
}) → {
  subId: "sub_01HXY3K6T9V8R5...",
  signingKey: "sk_<48-byte-base64>",  // returned ONCE; subscriber stores it
  createdAt: "2026-05-08T14:00:00Z"
}

// 2. unsubscribe
mcp__cnk__unsubscribe({ subId: string }) → { ok: boolean }

// 3. list_subscriptions (ops + dashboard)
mcp__cnk__list_subscriptions({
  filter?: string  // optional CESQL-subset on subscription metadata fields
}) → Subscription[]

// 4. health ping (refreshes lastSeenAt without delivering)
mcp__cnk__sub_ping({ subId }) → { ok: boolean, lastSeenAt: string }

// 5. rotate signing key (see §6.4)
mcp__cnk__rotate_signing_key({ subId }) → {
  newSigningKey: string,
  oldKeyValidUntil: string  // 5min grace
}
```

### 4.2 NotifyTarget shape per kind

```typescript
type NotifyTarget =
  | { kind: "file", path: string }
  | { kind: "fifo", path: string }
  | { kind: "exec", cmd: string, args?: string[], env?: Record<string,string> }
  | { kind: "http", url: string }
```

### 4.3 Per-dispatch `notify[]` desugars to transient subs

```typescript
mcp__cnk__dispatch({
  intent: "...",
  agent: "claude-code",
  notify: [
    { kind: "exec", cmd: "/usr/local/bin/cc-notify" },
    { kind: "http", url: "http://localhost:9090/events", events: ["terminal","progress"], progressMode: "tool" }
  ],
  parentContext: { harness, sessionId, callId }
})
```

Per-array-entry transient sub:
```sql
-- entry 1 (default events: terminal only, oneShot)
filter:  subject = '<subagentId>' AND type = 'dev.cnk.subagent.terminal.v1'
oneShot: true

-- entry 2 (events: terminal + progress.tool boundaries)
filter:  subject = '<subagentId>' AND
         (type = 'dev.cnk.subagent.terminal.v1' OR
          (type = 'dev.cnk.subagent.progress.v1' AND data.phase IN ('tool.start','tool.end')))
oneShot: false  -- progress sub auto-GC'd after terminal fires; see §7.5
```

Transient-sub auto-GC: see §7.5 (terminal-fire OR subagent-row-delete OR 24h-since-createdAt).

### 4.4 Filter language: CESQL-subset (v1)

CloudEvents Subscriptions API 0.1 defines CESQL but is at **draft status with no published JS/TS parser** (verified 2026-05-08: `npm view @cloudevents/sql / cloudevents-sql / cesql` all 404). v1 ships an **internal CESQL-subset parser** to avoid blocking on a draft spec. The subset is a strict syntactic subset of CESQL, so a future swap to a full impl is non-breaking.

**Supported operators (v1):** `=`, `<>`, `<`, `<=`, `>`, `>=`, `IN (...)`, `LIKE` (with `%` wildcard), `EXISTS`, `AND`, `OR`, `NOT`, parentheses.
**Reserved (v2):** functions (`LOWER`, `UPPER`, `LEN`, `CONCAT`, `CASE`), arithmetic, type casts.

**Filter scope:**
- Top-level CE attrs: `specversion`, `id`, `source`, `type`, `subject`, `time`, `runtime`, `agent`, `sequence`, `traceparent`, `protocolversion`.
- Dotted `data.*` paths: `data.terminal`, `data.phase`, `data.tool`, `data.parentContext.sessionId`, etc. Path resolution follows JSONPath-style dot navigation; missing path = NULL; comparisons against NULL = false.

**Example filters:**
```sql
-- harness wants own session terminal events
data.parentContext.sessionId = '55eb86d4-c830-4070-b153-045e51d04e79'
  AND type = 'dev.cnk.subagent.terminal.v1'

-- observability sink wants all events from cnk
runtime = 'cnk'

-- error-only alerter
type = 'dev.cnk.subagent.terminal.v1' AND data.terminal = 'error'

-- tool stream for opencode agent dashboard
agent = 'opencode'
  AND type = 'dev.cnk.subagent.progress.v1'
  AND data.phase IN ('tool.start', 'tool.end')

-- specific subagent (per-dispatch sugar form)
subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'
  AND type = 'dev.cnk.subagent.terminal.v1'

-- long-running runs only
type = 'dev.cnk.subagent.terminal.v1' AND data.wallMs > 60000
```

Filter is parsed once at `subscribe()` time, AST cached on Sub object. Eval at fan-out time = O(filter-depth).

### 4.5 Sub object (in-memory + sqlite-mirrored)

```typescript
interface Sub {
  subId:          string             // ULID-prefixed "sub_..."
  filter:         string             // raw CESQL-subset
  filterAST:      FilterAST          // pre-parsed
  target:         NotifyTarget
  mode:           "structured" | "binary"
  signed:         boolean
  oneShot:        boolean
  signingKey:     Buffer             // 48 random bytes; HMAC-SHA256 secret
  signingKeyPrev: Buffer | null      // populated during 5min rotation grace
  signingKeyPrevValidUntil: string | null
  expiresAt:      string | null
  lastSeenAt:     string             // updated on successful push
  lastSeqByObject:Map<string,number> // subject (subagentId) → last sequence delivered
  failureCount:   number             // consecutive failures; 0-reset on success
  status:         "active" | "quarantined"
  consumerLabel:  string | null
  createdAt:      string
}
```

**`lastSeqByObject` rationale:** sequences are monotonic per `subject` (per §3.1 + §7). A subscription matching multiple subagents (e.g. `runtime = 'cnk'`) must track per-subject last-seq for gap detection. A single scalar would conflate streams.

### 4.6 sqlite schema

```sql
CREATE TABLE subscriptions (
  sub_id              TEXT PRIMARY KEY,
  filter              TEXT NOT NULL,
  target_json         TEXT NOT NULL,
  mode                TEXT NOT NULL CHECK (mode IN ('structured','binary')),
  signed              INTEGER NOT NULL DEFAULT 0,
  one_shot            INTEGER NOT NULL DEFAULT 0,
  signing_key         BLOB NOT NULL,
  signing_key_prev    BLOB,
  signing_key_prev_valid_until TEXT,
  expires_at          TEXT,
  last_seen_at        TEXT,
  failure_count       INTEGER NOT NULL DEFAULT 0,
  status              TEXT NOT NULL DEFAULT 'active'
                            CHECK (status IN ('active','quarantined')),
  consumer_label      TEXT,
  created_at          TEXT NOT NULL,
  CHECK (NOT (mode = 'binary' AND signed = 1))   -- v1 restriction §2.7
);
CREATE INDEX subscriptions_status_idx     ON subscriptions(status);
CREATE INDEX subscriptions_expires_idx    ON subscriptions(expires_at);

CREATE TABLE subscription_seq (
  sub_id              TEXT NOT NULL,
  subject             TEXT NOT NULL,
  last_seq_delivered  INTEGER NOT NULL,
  PRIMARY KEY (sub_id, subject),
  FOREIGN KEY (sub_id) REFERENCES subscriptions(sub_id) ON DELETE CASCADE
);
```

**Persistence rule:** write-through on `subscribe` / `unsubscribe` / `quarantine` / `rotate_signing_key`. `last_seen_at` + `subscription_seq` write-behind (every 50 events or 5s, whichever first). Tradeoff: brief replay-overlap on broker crash; idempotency via CE `id` (§7.3) absorbs it.

### 4.7 Subscription lifecycle

```
   subscribe()                   ┌─ active ─┐
       │                         │          │
       ▼                         ▼          │
   ┌────────┐  push success   ┌──────┐  oneShot match ─→ ┌──────────┐
   │ active │ ───────────────→│active│ ─────────────────→│  GC'd    │
   └────┬───┘  (lastSeenAt)   └──────┘                   │ (deleted)│
        │                         │                      └──────────┘
        │ 3 consecutive            │ expiresAt < now
        │ failures                 │
        ▼                          ▼
   ┌─────────────┐           ┌──────────┐
   │ quarantined │ ─ 24h+ ─→ │  GC'd    │
   └─────────────┘  no ping  └──────────┘
```

Dead-sub GC tick runs every 60s. Auto-deletes:
- `expiresAt < now` (any status)
- `quarantined AND lastSeenAt + 24h < now`
- `oneShot AND last delivered subagent terminal-fired` (see §7.5)

### 4.8 Retroactive replay (`startFromSeq` + `includeReplay`)

Use case: dashboard reconnects after crash, doesn't want to miss events.

Broker on subscribe-with-replay:
1. Parse filter.
2. For each subagent JSONL with `lastSeq >= startFromSeq`, scan and re-emit events (filtered) via target driver.
3. Live events queue during replay; broker switches to live after replay drains.
4. Replay events tagged with CE `recordedtime` extension (ts of original emit) + `time` (ts of replay emit). Subscriber distinguishes.
5. Missing/truncated JSONL → emit one synthetic `subagent.dropped {reason:"jsonl_truncated"}` and skip.

### 4.9 Reserved knobs (out of v1)

`maxBatchSize` (multi-event batched delivery), `deliveryGuarantee:"at-least-once"|"at-most-once"` (v1 = at-most-once only), `transformExpression` (CESQL-driven payload reshape).

---

## 5. Transport bindings

### 5.1 Trust model split

| Transport | Auth model |
|-----------|------------|
| `file`, `fifo` | filesystem ACL trust; HMAC opt-in via `signed:true` |
| `exec` | process-fork trust (POSIX pipe in-kernel); HMAC opt-in via `signed:true` |
| `http` | network boundary; HMAC **required** for any cross-host case; recommended for localhost |

When `signed:true`, mode MUST be `"structured"` (v1 §2.7). HMAC scope = full envelope JSON canonical bytes.

### 5.2 `kind=file` — append-only NDJSON

```typescript
target: { kind: "file", path: "/var/log/cnk-events.ndjson" }
```

**Framing:** one CE envelope per line (NDJSON / JSONL). Append with `O_APPEND | O_WRONLY`. Single `write()` for line + `\n`. POSIX append atomicity holds for `write < page_size`; v1 events are ≤ 4KB.

**Rotation:** subscriber concern. Cnk does not manage. Logrotate `copytruncate` or rename-and-reopen + subscriber-side hangup is recommended.

**Failure:** target unreachable (path missing, permission denied, fs full) → log + `failureCount++`. After 3 consecutive → quarantine (§4.7).

**HMAC mode (`signed:true`):** wraps envelope in:
```json
{ "signature": "sha256=<hex>", "nonce": "01HXY...", "timestamp": "<rfc3339>", "event": { /* CE envelope */ } }
```
Signature computed over the canonical JSON form of `event`.

**Driver pseudocode:**
```typescript
async function fileDriver(target: FileTarget, env: CEEnvelope, sig?: SigBundle): Promise<void> {
  const line = sig ? JSON.stringify({ ...sig, event: env }) : JSON.stringify(env);
  const fd = await fs.open(target.path, "a");
  try {
    await fd.write(line + "\n");
  } finally {
    await fd.close();
  }
}
```

### 5.3 `kind=fifo` — POSIX named pipe

```typescript
target: { kind: "fifo", path: "/tmp/cnk-events.fifo" }
```

**Subscriber prep:** out-of-band `mkfifo` before subscribe. Subscriber holds reader.

**Cnk side:** `open(O_WRONLY | O_NONBLOCK)`. If no reader → `ENXIO`. Driver retries ONCE after 100ms then drops + logs.

**Framing:** one JSON line + `\n`. Must fit `PIPE_BUF` (4096 bytes Linux, 512 POSIX min). v1 enforces **envelope ≤ 4096 bytes**. Oversized → truncate `data.summary` first; substitute `data.resultRef`. If still over → reject + emit `subagent.dropped` for that sub.

**Failure:** writer-side `EPIPE` (reader gone) → log + `failureCount++` + close.

**HMAC mode:** same wrapper as file mode.

### 5.4 `kind=exec` — fork-with-stdin

```typescript
target: {
  kind: "exec",
  cmd: "/usr/local/bin/cc-notify",
  args: ["--harness=claude-code"],
  env: { CC_INBOX: "~/.claude/inbox" }
}
```

**Process spawn:** **no shell.** Direct `execve` via Node `spawn(cmd, args, {env, stdio: ['pipe','pipe','pipe']})`. Eliminates shell-injection on `cmd` / `args` strings.

**Path validation at subscribe time:** `cmd` must be either an absolute path or a name resolvable via `$PATH`. Relative paths starting with `./` or containing `..` are rejected.

**Env merge order (later wins):**
1. cnk parent process env
2. subscription `env`
3. cnk-injected: `CNK_PROTOCOL_VERSION=1`, `CNK_SUBAGENT_ID=<id>`, `CNK_EVENT_TYPE=<type>`, `CNK_SEQUENCE=<n>`
4. Signed-mode-only: `CNK_SIGNATURE=sha256=<hex>`, `CNK_NONCE=<ulid>`, `CNK_TIMESTAMP=<rfc3339>`

**Stdin contract:** CE envelope JSON written to child stdin; cnk closes stdin; child reads to EOF, processes.

**Lifecycle:** cnk awaits child exit ≤ 5s. Exit 0 = success. Non-zero = capture stderr → log + `failureCount++`. Timeout → `SIGTERM`, then `SIGKILL` after 1s grace.

**stdout / stderr:** stderr captured to JSONL on failure. Stdout discarded (cnk doesn't interpret child output v1).

**Driver pseudocode:**
```typescript
async function execDriver(target: ExecTarget, env: CEEnvelope, sig?: SigBundle): Promise<void> {
  const childEnv = {
    ...process.env,
    ...target.env,
    CNK_PROTOCOL_VERSION: "1",
    CNK_SUBAGENT_ID: env.subject,
    CNK_EVENT_TYPE: env.type,
    CNK_SEQUENCE: String((env as any).sequence),
    ...(sig ? {
      CNK_SIGNATURE: sig.signature,
      CNK_NONCE: sig.nonce,
      CNK_TIMESTAMP: sig.timestamp
    } : {})
  };

  const child = spawn(target.cmd, target.args ?? [], {
    env: childEnv,
    stdio: ["pipe","pipe","pipe"],
    timeout: 5000
  });

  child.stdin.write(JSON.stringify(env));
  child.stdin.end();

  const stderr = await collect(child.stderr);
  const exitCode = await once(child, "exit");

  if (exitCode !== 0) throw new ExecError(exitCode, stderr);
}
```

### 5.5 `kind=http` — POST + HMAC strongly recommended

```typescript
target: { kind: "http", url: "http://localhost:9090/events" }
```

**Method:** `POST`. URL must be `http(s)://` scheme.

**Headers (always present):**
```
Content-Type:    application/cloudevents+json    (structured)
                 application/json                 (binary, with ce-* attrs)
User-Agent:      cnk/<version> (event-protocol/1)
```

**Headers (signed:true only):**
```
X-Cnk-Signature: sha256=<hex>
X-Cnk-Nonce:     <ulid>
X-Cnk-Timestamp: <rfc3339>
```

**HMAC scope (v1):** signature over full body bytes. Structured-mode-only when `signed:true` (§2.7).

**Timeouts:**
- connect: 2s
- read (response): 5s
- total cap per event: 10s

**Response handling:**

| Response | Cnk action |
|----------|------------|
| 2xx | success; `failureCount = 0`; update `lastSeenAt` |
| 301 / 302 / 307 / 308 (same-host) | follow once (1 hop max); same headers + body |
| 4xx | log + `failureCount++`; subscriber rejected, no retry |
| 5xx | log + `failureCount++`; transient, no retry (replay via JSONL) |
| connect refused / timeout | log + `failureCount++` |

**No retries in v1.** Subscriber recovers via `subscribe({startFromSeq, includeReplay:true})`.

### 5.6 Driver fan-out concurrency

```typescript
async function fanOut(env: CEEnvelope, matchedSubs: Sub[]): Promise<void> {
  const results = await Promise.allSettled(
    matchedSubs.map(sub => withTimeout(10_000, deliver(sub, env)))
  );

  for (let i = 0; i < results.length; i++) {
    const r = results[i], sub = matchedSubs[i];
    if (r.status === "fulfilled") {
      sub.failureCount = 0;
      sub.lastSeenAt = new Date().toISOString();
      sub.lastSeqByObject.set(env.subject, Number((env as any).sequence));  // wire form is string per §2.4
    } else {
      sub.failureCount++;
      logFailure(sub, env, r.reason);
      if (sub.failureCount >= 3) sub.status = "quarantined";
    }
    persistSub(sub);  // write-behind
  }
}
```

Slow subscriber CAN'T stall fast subscribers. Slow subscriber CAN'T stall producer.

### 5.7 Per-transport size envelope

| Transport | Max payload | Oversized handling |
|-----------|-------------|--------------------|
| `file` | none | warn at debug if > 16KB |
| `fifo` | 4096 bytes (`PIPE_BUF` Linux) | truncate `summary`; substitute `resultRef`; reject if still over |
| `exec` | OS-specific stdin pipe limit (typically 64KB) | truncate as fifo; reject if > 64KB |
| `http` | none | warn at debug if > 1MB |

### 5.8 Reserved (out of v1)

`kind=ws` (WebSocket bidi), `kind=grpc`, `kind=nats`, `kind=kafka`. Spec slot reserved; binding doc separate when first consumer asks.

---

## 6. HMAC auth

### 6.1 Threat model

**In-scope threats:**
- Network MITM tampering with HTTP payload bodies (cross-host or untrusted localhost).
- Replay of valid past payloads to trigger unintended re-processing.
- Forgery of payloads claiming to be from cnk.

**Out-of-scope (v1 trust assumptions):**
- Local filesystem ACL bypass. Signing keys at rest in `~/.cnk/cnk.db` are protected by FS permissions (mode `0600`); v1 does NOT encrypt keys at rest. A user with read access to `~/.cnk/cnk.db` is treated as inside the trust boundary.
- Process-fork tampering. Children launched via `kind=exec` inherit cnk's parent process trust.
- TLS server-cert validation for `https://` targets. Standard Node `https` validation applies; pinning is out of scope.
- Confidentiality of event payloads (HMAC signs, does not encrypt). Subscribers needing confidentiality should terminate at TLS.

### 6.2 When HMAC applies

| `signed` | Allowed transports | Mode constraint |
|----------|---------------------|-----------------|
| `false` (default) | all | structured or binary |
| `true` | all | structured-mode only (v1) |

`signed:true` with `mode:"binary"` → `subscribe` rejected with validation error.

### 6.3 Signing protocol

**Key generation:** at `subscribe`, cnk generates 48 random bytes via `crypto.randomBytes(48)`. Returned ONCE in subscribe response as base64. Subscriber persists.

**Signature scope:** `timestamp \n nonce \n body`, where `body` is canonical JSON of CE envelope (structured mode).

**Canonical JSON:** keys sorted lexicographically at every nesting level. Whitespace normalized (no padding between `,` / `:`). Ensures producer + subscriber compute identical bytes.

**Algorithm:** HMAC-SHA-256.

**Reference:**
```typescript
import { createHmac } from "node:crypto";
import { ulid } from "ulid";

interface SigBundle {
  signature: string;  // "sha256=<hex>"
  nonce:     string;  // ULID
  timestamp: string;  // RFC3339 UTC
}

function canonicalize(obj: unknown): string {
  if (obj === null || typeof obj !== "object") return JSON.stringify(obj);
  if (Array.isArray(obj)) return "[" + obj.map(canonicalize).join(",") + "]";
  const keys = Object.keys(obj as object).sort();
  return "{" + keys.map(k => JSON.stringify(k) + ":" + canonicalize((obj as any)[k])).join(",") + "}";
}

function sign(signingKey: Buffer, envelope: object): SigBundle {
  const nonce = ulid();
  const timestamp = new Date().toISOString();
  const body = canonicalize(envelope);
  const mac = createHmac("sha256", signingKey);
  mac.update(timestamp);
  mac.update("\n");
  mac.update(nonce);
  mac.update("\n");
  mac.update(body);
  return {
    signature: `sha256=${mac.digest("hex")}`,
    nonce,
    timestamp
  };
}
```

### 6.4 Key rotation

Subscribers MAY rotate signing keys without reconnecting:

```typescript
mcp__cnk__rotate_signing_key({ subId }) → {
  newSigningKey: string,         // base64; subscriber stores it
  oldKeyValidUntil: string       // RFC3339; cnk accepts old key for ~5 min after rotate
}
```

Cnk persists `signing_key_prev` + `signing_key_prev_valid_until` in sqlite. Verification (subscriber side) accepts EITHER key during grace. After grace, only the new key is valid. Cnk side: from rotate-time onward, new events are signed with new key only.

Rationale: subscriber may need to update its stored key non-atomically (config push, file write). Grace window absorbs the racing window.

### 6.5 Subscriber-side verification reference

```typescript
import { createHmac, timingSafeEqual } from "node:crypto";

const NONCE_CACHE = new Map<string, number>();   // nonce → expiry epoch ms
const NONCE_TTL_MS = 5 * 60_000;
const TIMESTAMP_SKEW_MS = 5 * 60_000;

function canonicalize(obj: unknown): string { /* same as §6.3 */ }

function gcNonces(): void {
  const now = Date.now();
  for (const [n, exp] of NONCE_CACHE) if (exp < now) NONCE_CACHE.delete(n);
}

function verify(
  signingKeys: Buffer[],   // [current, prev?] during rotation grace
  signatureHeader: string, // "sha256=<hex>"
  nonce: string,
  timestamp: string,
  body: string             // raw body bytes as string
): { ok: true } | { ok: false, reason: string } {
  gcNonces();

  // 1. Timestamp window
  const tsMs = Date.parse(timestamp);
  if (!Number.isFinite(tsMs)) return { ok: false, reason: "bad_timestamp_format" };
  const now = Date.now();
  if (Math.abs(now - tsMs) > TIMESTAMP_SKEW_MS) return { ok: false, reason: "timestamp_outside_window" };

  // 2. Nonce dedup (replay defense)
  if (NONCE_CACHE.has(nonce)) return { ok: false, reason: "nonce_replay" };

  // 3. Signature compare against any provided key
  const expectedHex = signatureHeader.startsWith("sha256=") ? signatureHeader.slice(7) : "";
  if (!expectedHex) return { ok: false, reason: "bad_signature_format" };
  const expectedBuf = Buffer.from(expectedHex, "hex");

  let matched = false;
  for (const key of signingKeys) {
    const mac = createHmac("sha256", key);
    mac.update(timestamp);
    mac.update("\n");
    mac.update(nonce);
    mac.update("\n");
    mac.update(body);
    const computed = mac.digest();
    if (computed.length === expectedBuf.length && timingSafeEqual(computed, expectedBuf)) {
      matched = true;
      break;
    }
  }
  if (!matched) return { ok: false, reason: "bad_signature" };

  NONCE_CACHE.set(nonce, now + NONCE_TTL_MS);
  return { ok: true };
}
```

**Subscriber MUST:**
- Use timing-safe comparison (`timingSafeEqual`) for the signature match.
- Cache nonces for at least 5 min (matches replay window).
- Reject timestamps outside ±5 min from local clock.
- Pass canonicalized body as the input to verification (or use raw bytes if cnk sent canonical JSON; recommended: send canonical from cnk side, subscriber feeds raw bytes).

### 6.6 Key zeroing

On `unsubscribe` and on dead-sub GC (§4.7), cnk overwrites `signing_key` and `signing_key_prev` columns with zeros before deleting the row.

### 6.7 Reserved (out of v1)

mTLS targets, asymmetric (Ed25519) signatures, key derivation per-runtime.

---

## 7. Delivery + sequencing + replay

### 7.1 Delivery guarantee: at-most-once push, at-least-once durable

**Push delivery:** at-most-once. Cnk emits each event once per matched subscription, no retries. If push fails, the event is NOT redelivered via push.

**Durable archive:** at-least-once. Every event is written to `~/.cnk/subagents/<subagentId>.jsonl` BEFORE fan-out begins. Subscribers can replay via `subscribe({startFromSeq, includeReplay:true})` (§4.8) at any time.

Combined effective semantic: **subscribers see each event at-most-once via push, but can fully reconstruct any missed window from JSONL on demand.**

### 7.2 Sequencing

- `sequence` is a strictly monotonic integer per `subject` (per subagent), starting at 1.
- The terminal event always has the highest sequence for that subject.
- Cnk holds in-memory counter per subject; persists `last_seq` to sqlite per subject write-behind.
- On broker restart, last-seq is rehydrated from sqlite. Next event = `lastSeq + 1`.

**Subscribers track per-subject last-seq:** because a subscription may match events from many subagents (e.g. `runtime = 'cnk'`), gap detection requires `Map<subject, number>` not a scalar. Sub object stores this in `lastSeqByObject` (§4.5).

**Gap detection (subscriber side):**
```typescript
function detectGap(seenLastSeq: number | undefined, incomingSeq: number): "ok" | "gap" | "duplicate" | "out-of-order" {
  if (seenLastSeq === undefined)        return "ok";
  if (incomingSeq === seenLastSeq + 1)  return "ok";
  if (incomingSeq <= seenLastSeq)       return "duplicate";
  return "gap";
}
```

On gap → trigger replay (`subscribe({startFromSeq: seenLastSeq + 1, includeReplay: true})`).

### 7.3 Idempotency: dedup by CE `id`

Subscribers MUST cache seen CE `id` values for at least 5 minutes (matches HMAC replay window). On duplicate `id` → discard silently.

CE `id` is a ULID; entropy is 80 bits per ULID (collision-resistant). Dedup cache is small (1KB / 30 events at 26 chars + bookkeeping).

### 7.4 JSONL writer ordering

**Invariant: JSONL write completes BEFORE fan-out starts.**

```typescript
async function emit(env: CEEnvelope): Promise<void> {
  await jsonlAppend(`~/.cnk/subagents/${env.subject}.jsonl`, env);  // durable
  await sqliteUpdate(env);                                          // last_seq, terminal flag
  const matched = registry.match(env);                              // CESQL eval
  fanOut(env, matched);                                             // fire-and-forget
}
```

If JSONL append fails (disk full, permission), emit fails; the event is dropped from broker stream (sequence is NOT incremented; counter rewinds). Adapter will retry by re-emitting on its next event boundary.

### 7.5 Transient sub auto-GC (per-dispatch `notify[]`)

A transient subscription (created via `dispatch.notify[]`) is auto-deleted when ANY of:

1. `subagent.terminal.v1` event for the bound subject has been delivered (or push-attempted) to that sub.
2. The bound subagent's sqlite row is deleted (e.g. by retention policy).
3. 24 hours have elapsed since `createdAt`.

Condition (3) prevents leaks if the subagent process crashes before reaching terminal AND the dispatch row is not cleaned up.

The 24h timeout is documented but configurable via env var `CNK_TRANSIENT_SUB_TTL_MS` (default 86400000).

### 7.6 Replay semantics

`subscribe({startFromSeq: N, includeReplay: true})`:

```
broker:
  for each subagent_id where last_seq >= N:
    open ~/.cnk/subagents/<subagent_id>.jsonl
    for each line:
      env = parse(line)
      if Number(env.sequence) < N: continue   // wire form is string per §2.4
      if !filter.match(env): continue
      env.recordedtime = env.time           // preserve original
      env.time = now                        // replay emission time
      driver.push(env, sigBundleIfSigned)
  switch broker mode → live
```

**Failure modes during replay:**
- JSONL missing → emit `subagent.dropped {reason:"jsonl_truncated", replayHint:{...}}` and skip.
- Parse error on a line → log warning + skip line; do NOT abort full replay.
- Driver push failure during replay → same as live (log + `failureCount++`).

**Replay events are tagged:** CE `recordedtime` extension carries original emit `time`; outer `time` carries replay-emit time. Subscribers can distinguish via presence of `recordedtime`.

### 7.7 Backpressure: pubsub overflow

Internal pubsub queue is bounded (default 1000 events per subagent; configurable via `CNK_PUBSUB_MAX_DEPTH`). If full when adapter pushes:

1. Drop oldest event in queue.
2. Track dropped sequences in a per-subject `droppedSeqs` set.
3. On next successful pubsub flush, emit one `subagent.dropped {reason:"queue_overflow", droppedCount, missedSequences, replayHint}`.

`subagent.dropped` is itself sequenced normally (consumes a sequence number).

---

## 8. Watcher SDK + conformance suite

### 8.1 Watcher SDK languages — v1 = TS-first

**Ship in v1:** TypeScript SDK as `@chanakya/event-watcher` (npm). Provides:
- HTTP server scaffolding for `kind=http` subscribers.
- File-watch helper for `kind=file` subscribers (chokidar-backed).
- HMAC verification (reference impl from §6.5).
- CE envelope parser + JSON Schema validator.
- CESQL-subset filter eval (mirrors cnk-side parser; subscribers can dry-run).

**Reserved (post-v1):** Python (`cnk-event-watcher` PyPI), Go (`github.com/chanakya/event-watcher-go`). Ship when first consumer asks. Don't ship code for hypothetical users.

### 8.2 Conformance suite

Ship as `@chanakya/event-protocol-tests` — a runnable test harness consuming the spec's machine-readable artifacts (JSON Schemas + sample envelopes).

**Test categories (each with fixture + expected outcome):**

1. **Envelope conformance.** Producer emits envelopes that validate against published JSON Schemas. Tests: terminal, progress (each phase), dropped.
2. **HMAC verification.** Reference subscriber verifies signed payloads. Tests: valid, expired-timestamp, replayed-nonce, tampered-body, wrong-key, key-rotation-grace-window.
3. **CESQL-subset semantics.** Filter parser and eval produce expected match results. Tests: simple `=`, `IN`, `LIKE`, `AND`/`OR`/`NOT`, `EXISTS`, dotted path resolution, missing-path-is-NULL.
4. **Transport bindings.** Each `kind` produces expected output for a canonical input event. Tests: file (NDJSON line), fifo (PIPE_BUF compliance), exec (env vars + stdin), http (headers + body).
5. **Sequencing + replay.** Producer emits monotonic sequences per subject; replay returns expected event range; gap detection works on subscriber side.
6. **At-most-once semantics.** Push fires exactly once per (event, sub). On failure, no retry; replay is the recovery path.

**How it runs:** `npx @chanakya/event-protocol-tests --against=<runtime-bin>`. Spawns the runtime, drives test fixtures, asserts outputs.

Conformance suite ships as separable artifact in v1 spec doc; bundled implementation may stage to phase (h) (§10).

---

## 9. Versioning + extension model

### 9.1 Two version axes

| Axis | Field | Bump rule |
|------|-------|-----------|
| CloudEvents | `specversion` | will not bump in v1 lifetime; CNCF-stable |
| This protocol | `protocolversion` | additive = no bump; rename / remove / typed-change = major bump |

`protocolversion` is integer-string (`"1"`, `"2"`). Always present in CE envelope.

### 9.2 Additive vs breaking — concrete matrix

| Change kind | Bump? |
|-------------|-------|
| Add new optional `data.*` field | no |
| Add new optional CE custom extension | no |
| Add new event type (e.g. `dev.cnk.subagent.cancelled.v1`) | no |
| Add new transport `kind` | no |
| Add new filter operator | no |
| Rename `data.*` field | yes (major) |
| Change required field's type | yes (major) |
| Remove a CE custom extension | yes (major) |
| Change `sequence` semantic | yes (major) |
| Change HMAC algorithm or scope | yes (major) |

### 9.3 Negotiation

Subscribers MUST inspect `protocolversion` on every envelope. If unsupported major → reject + log + fall back to JSONL polling. Subscribers MAY include their supported max-version in a future `subscribe()` `acceptVersion` field (reserved for v2).

### 9.4 Transport binding versions

Transport bindings (§5) inherit the spec major. No independent transport semver. New transport kinds = additive (§9.2).

### 9.5 Schema URL stability

`https://schemas.cnk.dev/<type>.<v>.json` URLs are immutable once published. New schema fields under existing version = published as `.v1.1.json` if published; `.v1.json` URL never silently changes.

### 9.6 Reserved (out of v1)

`acceptVersion` in subscribe request, server-side version negotiation, multi-major coexistence per subscription.

---

## 10. Phase plan

Per saved feedback, no time estimates. Order is a sequenced PR plan; each phase is separable and shippable. **MVP = (a) + (b) + (c) + terminal-only events.** Spec doc is fully v1 from day 1; implementation stages to plan.

### 10.1 Phases

(a) **Sqlite schema + sub registry skeleton.**
   - Add `subscriptions` + `subscription_seq` tables.
   - In-memory `Sub` object + sqlite mirror.
   - `mcp__cnk__subscribe` / `unsubscribe` / `list_subscriptions` MCP tool surface (no transport drivers wired yet).
   - CESQL-subset internal parser + eval.
   - Tests: parse + eval table.

(b) **`kind=file` driver + structured CE envelope + terminal events.**
   - Emit `subagent.terminal.v1` from claude / gemini / opencode / antigravity adapters.
   - CE envelope serialization (§2.6).
   - File driver (§5.2).
   - Per-dispatch `notify[]` array → transient subs (§4.3).
   - JSONL durability invariant (§7.4).
   - Tests: end-to-end terminal-event delivery.

(c) **`kind=exec` driver + HMAC opt-in (`signed:true`).**
   - Exec driver (§5.4).
   - HMAC sign + key gen (§6.3).
   - `cc-notify` reference shim binary (separable repo or `tools/` subdir).
   - Tests: HMAC vector compliance, exec env propagation, signal handling.

(d) **`kind=http` driver + HMAC mandatory.**
   - HTTP driver (§5.5).
   - Structured-mode-only HMAC enforcement (§2.7).
   - Subscriber-side verification reference + nonce cache (§6.5).
   - Tests: HMAC, replay defense, redirect handling, status-code map.

(e) **`subagent.progress.v1` events + heartbeat + `progressMode`.**
   - Adapter-side tool-boundary instrumentation (§3).
   - Heartbeat scheduler.
   - `progressMode` per-dispatch knob.
   - Tests: per-mode emission, heartbeat under idle.

(f) **`kind=fifo` driver.**
   - FIFO driver (§5.3) + PIPE_BUF compliance + EPIPE handling.

(g) **Replay + `subagent.dropped.v1` synthetic events.**
   - `startFromSeq` + `includeReplay` in subscribe (§4.8).
   - Pubsub overflow synthetic emission (§7.7).
   - JSONL truncation handling (§7.6).

(h) **Conformance suite + watcher SDK (`@chanakya/event-watcher` TS).**
   - JSON Schemas published.
   - Conformance test runner (§8.2).
   - Watcher SDK package (§8.1).

(i) **Drop legacy polling stopgap (`mcp__cnk__tail` deprecation flag).**
   - Mark `tail` deprecated in MCP tool description.
   - Document migration to subscribe.
   - Final removal in v2 cycle.

### 10.2 MVP carve-out (separate from full v1)

**MVP gate (subset of full v1, sufficient to validate the protocol works end-to-end):**
- Phase (a) + (b) + (c).
- Only `subagent.terminal.v1` event type.
- Only `progressMode:"off"`.
- Reference `cc-notify` shim.
- Single integration test: dispatch → `notify[]` with 2 entries → both fire → JSONL has terminal event.

After MVP gate: validate token-cost-vs-tail reduction empirically (target: 50–500× fewer result-fetch tokens vs current polling).

### 10.3 Cleanup of superseded draft

`docs/event-protocol-plan.md` (Phase 0 sketch) is superseded by this spec. Delete `docs/event-protocol-plan.md` as part of phase (a) PR.

---

## 11. Open questions

- **Subscriber-supplied `acceptVersion` in subscribe request.** Reserved field; activate when v2 ships.
- **Encrypted signing-key-at-rest.** v1 trusts FS ACL on `~/.cnk/cnk.db`. Threat model upgrade if cnk runs in shared-tenant environments.
- **Conformance suite vs runtime-specific suite.** v1 suite asserts protocol-level invariants. Runtime-specific (e.g. cnk-claude-adapter)-level tests stay in cnk repo.
- **`subagent.cancelled.v1` and `subagent.input.v1` (bidirectional).** Reserved type slots; design when a consumer asks.
- **Watcher SDK in Python / Go.** Activated by external adoption signal.

---

## 12. Anti-goals

- **Not building a scheduler.** Resource quotas, fair-share, priority queues — Inngest / Temporal own that space.
- **Not building cross-host orchestration.** Localhost-first. Cross-host = `kind=http` or `kind=nats` (post-v1) opt-in transport.
- **Not rebranding chanakya yet.** "Agentic process substrate" framing only after external adoption signal (one third-party harness or runtime).
- **Not creating a daemon-of-daemons.** Each side (cnk + harness) runs its own watcher / shim. No central broker.
- **Not retrying push failures.** Subscribers own replay via JSONL. Cnk does not maintain durable outbox.
- **Not encrypting payloads at rest.** HMAC signs, does not encrypt. Confidentiality terminates at TLS for HTTP transport.

---

## 13. Reference: prior art

- **CloudEvents 1.0** — envelope shape + extension rules + HTTP binding. Adopted whole.
- **CloudEvents Subscriptions API 0.1 + CESQL** — filter language inspiration. v1 ships subset to avoid blocking on draft spec.
- **W3C Trace Context** — `traceparent` / `tracestate` attribute names + semantics.
- **Anthropic Task tool** — push-with-tool-use-id correlation pattern (the UX target for cnk's per-dispatch `notify[]`).
- **OpenTelemetry GenAI semantic conventions** — tool-call-bounded progress event shape.
- **Inngest / Temporal events** — durable event-bus precedent. We deliberately do less (no durability beyond JSONL, no retries, no cross-host fan-out).
- **AWS EventBridge / Knative Eventing** — CE-binary HTTP mode precedent. Influences `mode:"binary"` design.

---

## 14. Decision log

- **2026-05-08 — protocol is event-driven, transport-pluggable.** Rejected MCP-only spec extension: current MCP clients don't auto-inject server notifications into context. File + exec + http covers 95% case without protocol-level coupling.
- **2026-05-08 — exec is the default per-dispatch transport.** Cnk has zero harness-vendor deps; vendors ship a one-binary shim. Symmetric responsibility.
- **2026-05-08 — `parentContext` is opaque to cnk.** Cnk persists + echoes; harness interprets. Keeps cnk semantically dumb.
- **2026-05-08 — payload is summary-shaped, not events-shaped.** 50–500× token savings vs `tail` polling. Full events stay in JSONL for on-demand replay.
- **2026-05-08 — spec lives inside cnk for Phase 0; extracts to standalone repo at second-runtime adoption.** Avoids premature standardization.
- **2026-05-08 — v1 is SOTA-from-day-1, single-host scope.** CE 1.0 envelope + OTel traceparent + hybrid array+subscribe fan-out + tool-bounded progress + heartbeat + HMAC. Scope = single-host fan-out; cross-host is a future transport-binding extension.
- **2026-05-08 — MCP-server-as-broker.** Existing `chanakya serve` process holds subscription registry. Rejected sidecar daemon (over-engineering) + library mode (regression on auth + push).
- **2026-05-08 — sequence is per-subject (per subagent).** Subs match across many subagents; per-subject `lastSeqByObject` is the only correct gap-detection structure.
- **2026-05-08 — HMAC structured-mode-only in v1.** Binary mode + signing leaves CE attrs unsigned (tamperable). Full-coverage signing of headers is a v2 feature.
- **2026-05-08 — CESQL-subset internal parser, not full CESQL.** Verified npm: no `@cloudevents/sql` / `cesql` packages exist (2026-05-08). Subset is forward-compatible with future full CESQL impl.
- **2026-05-08 — at-most-once push + at-least-once durable JSONL.** No producer-side retries. Subscriber owns replay via `subscribe({startFromSeq, includeReplay})`.
- **2026-05-08 — TS-first watcher SDK; Python/Go reserved.** Don't ship libraries for hypothetical users.

---

**Next step (per brainstorming skill):** spec self-review, then user reviews this file, then invoke `superpowers:writing-plans` to produce the implementation plan staged across phases (a)–(i).
