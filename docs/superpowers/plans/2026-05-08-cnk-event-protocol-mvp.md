# cnk Event Protocol MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace `mcp__cnk__tail` polling with push-based event protocol delivering `subagent.terminal.v1` CloudEvents to file/exec subscribers, ending the 50–500× token-burn-per-result-fetch problem documented in the spec.

**Architecture:** Add a subscription registry (in-memory + sqlite-mirrored) and an event broker inside the existing `chanakya serve` MCP process. Adapters emit terminal events to an in-proc pubsub; the broker fans out to matching subscribers via pluggable transport drivers (`file`, `exec` for MVP). Durable JSONL of CE envelopes is the state-of-record. Per-dispatch `notify[]` desugars to transient subscriptions GCd on terminal-fire.

**Tech Stack:** TypeScript (existing cnk codebase, ES2022, strict mode), `@modelcontextprotocol/sdk` for MCP tools, `better-sqlite3` (new dep) for subscription persistence, `node:crypto` for HMAC + key gen, `ulid` (new dep) for CE id + nonce, `vitest` for tests.

**Scope:** Phases (a) + (b) + (c) of spec §10.1. `subagent.terminal.v1` event type only; `progressMode:"off"` only; `kind=file` and `kind=exec` transports; HMAC opt-in via `signed:true`; reference `cc-notify` shim. Phases (d)–(i) — http/fifo transports, progress + heartbeat, replay, conformance suite, watcher SDK, tail deprecation — are separate plans, written when this MVP merges.

**Spec reference:** `docs/superpowers/specs/2026-05-08-cnk-event-protocol-design.md`. When this plan says "spec §X.Y", read that section for context.

---

## File Structure

**New directories:**
- `cnk/src/event-protocol/` — protocol implementation (envelope, registry, broker, drivers, hmac, cesql)
- `cnk/src/event-protocol/cesql/` — CESQL-subset parser + eval
- `cnk/src/event-protocol/drivers/` — transport drivers (file, exec)
- `cnk/src/mcp-tools/` — new MCP tool handlers (subscribe etc.); existing tools live at `cnk/src/tools/`
- `cnk/schemas/` — published JSON Schemas
- `cnk/tests/unit/event-protocol/` — unit tests
- `tools/cc-notify/` — reference shim binary (separate package, not part of `@cnk/relay`)

**New files in `cnk/src/event-protocol/`:**
- `types.ts` — `Sub`, `FilterAST`, `CEEnvelope`, `NotifyTarget`, `SigBundle` interfaces
- `sqlite.ts` — `better-sqlite3` connection + schema migration
- `sub-store.ts` — `Sub` persistence (insert/update/delete/load-all/quarantine)
- `registry.ts` — in-memory `Map<subId, Sub>`; `hydrate()`, `match(envelope)`, `add()`, `remove()`
- `envelope.ts` — `buildTerminalEnvelope(subagentId, agent, terminalEvent, parentContext, sequence)` returns CE 1.0 envelope
- `sequencer.ts` — per-subject monotonic counter; sqlite-mirrored
- `jsonl-events.ts` — append CE envelope to `~/.cnk/events/<subagentId>.jsonl` (separate from the legacy `subagents/<id>.jsonl`)
- `pubsub.ts` — bounded `Map<subagentId, CEEnvelope[]>` queue with overflow tracking
- `broker.ts` — `emit(envelope)` → JSONL → sqlite seq → registry.match → fan-out via `Promise.allSettled`
- `hmac.ts` — `canonicalize()`, `sign(key, env)`, `genSigningKey()`, `zeroBuf()`
- `gc.ts` — dead-sub + transient-sub GC tick (60s setInterval)
- `cesql/lexer.ts` — token stream
- `cesql/parser.ts` — recursive-descent parser → AST
- `cesql/eval.ts` — `evalAST(ast, envelope)` returns boolean
- `drivers/file.ts` — `kind=file` driver: append NDJSON line
- `drivers/exec.ts` — `kind=exec` driver: spawn child + write stdin + capture exit/stderr

**New files in `cnk/src/mcp-tools/`:**
- `subscribe.ts` — `mcp__cnk__subscribe` handler
- `unsubscribe.ts` — `mcp__cnk__unsubscribe` handler
- `list-subscriptions.ts` — `mcp__cnk__list_subscriptions` handler
- `sub-ping.ts` — `mcp__cnk__sub_ping` handler
- `rotate-signing-key.ts` — `mcp__cnk__rotate_signing_key` handler

**Files modified:**
- `cnk/package.json` — add `better-sqlite3`, `ulid`, `@types/better-sqlite3`
- `cnk/src/stdio-server.ts` — register new tools, instantiate broker on startup, start GC tick
- `cnk/src/tools/dispatch.ts` — accept `notify[]` + `parentContext`; desugar to transient subs; wire terminal-event emission to broker
- `cnk/src/adapters/claude.ts`, `gemini.ts`, `opencode.ts`, `antigravity.ts` — call `broker.emitTerminal(...)` after final adapter event (added at the dispatch layer, not inside adapters; see Task B7)

**Schemas:**
- `cnk/schemas/subagent.terminal.v1.json` — published JSON Schema (spec §3.2)

**Reference shim package:**
- `tools/cc-notify/package.json`
- `tools/cc-notify/tsconfig.json`
- `tools/cc-notify/src/main.ts`

**Test files (one per source file plus integration):**
- `cnk/tests/unit/event-protocol/cesql-lexer.test.ts`
- `cnk/tests/unit/event-protocol/cesql-parser.test.ts`
- `cnk/tests/unit/event-protocol/cesql-eval.test.ts`
- `cnk/tests/unit/event-protocol/sub-store.test.ts`
- `cnk/tests/unit/event-protocol/registry.test.ts`
- `cnk/tests/unit/event-protocol/envelope.test.ts`
- `cnk/tests/unit/event-protocol/sequencer.test.ts`
- `cnk/tests/unit/event-protocol/jsonl-events.test.ts`
- `cnk/tests/unit/event-protocol/pubsub.test.ts`
- `cnk/tests/unit/event-protocol/broker.test.ts`
- `cnk/tests/unit/event-protocol/hmac.test.ts`
- `cnk/tests/unit/event-protocol/file-driver.test.ts`
- `cnk/tests/unit/event-protocol/exec-driver.test.ts`
- `cnk/tests/unit/event-protocol/subscribe-tool.test.ts`
- `cnk/tests/unit/event-protocol/dispatch-notify.test.ts`
- `cnk/tests/integration/event-protocol-mvp.test.ts` — MVP gate test (spec §10.2)

---

## Phase A — Sub registry skeleton + CESQL parser + MCP tool surface

(Spec phase (a). Adds subscriptions, but no event emission yet — that comes in Phase B.)

### Task A1: Add dependencies

**Files:**
- Modify: `cnk/package.json`

- [ ] **Step 1: Add deps**

```bash
cd cnk && npm install better-sqlite3@^11.5.0 ulid@^2.3.0 && npm install --save-dev @types/better-sqlite3@^7.6.11
```

- [ ] **Step 2: Verify install**

Run: `cd cnk && node -e "require('better-sqlite3'); require('ulid'); console.log('ok')"`
Expected: `ok`

- [ ] **Step 3: Commit**

```bash
git add cnk/package.json cnk/package-lock.json
git commit -m "deps(cnk): add better-sqlite3 + ulid for event protocol"
```

---

### Task A2: Define core types

**Files:**
- Create: `cnk/src/event-protocol/types.ts`
- Test: `cnk/tests/unit/event-protocol/types.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/types.test.ts
import { describe, it, expect } from 'vitest'
import type { Sub, CEEnvelope, NotifyTarget, FilterAST, SigBundle } from '../../../src/event-protocol/types.js'

describe('event-protocol types', () => {
  it('Sub has required fields', () => {
    const sub: Sub = {
      subId: 'sub_01HXY3K6T9V8R5MQDR9ZB6S7QF',
      filter: "subject = 'x'",
      filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'x' } } as FilterAST,
      target: { kind: 'file', path: '/tmp/out.ndjson' },
      mode: 'structured',
      signed: false,
      oneShot: false,
      signingKey: Buffer.alloc(48),
      signingKeyPrev: null,
      signingKeyPrevValidUntil: null,
      expiresAt: null,
      lastSeenAt: '2026-05-08T00:00:00.000Z',
      lastSeqByObject: new Map(),
      failureCount: 0,
      status: 'active',
      consumerLabel: null,
      createdAt: '2026-05-08T00:00:00.000Z',
    }
    expect(sub.subId).toBe('sub_01HXY3K6T9V8R5MQDR9ZB6S7QF')
  })

  it('NotifyTarget kinds are exhaustive (file, fifo, exec, http)', () => {
    const t1: NotifyTarget = { kind: 'file', path: '/tmp/x' }
    const t2: NotifyTarget = { kind: 'exec', cmd: '/bin/true' }
    const t3: NotifyTarget = { kind: 'fifo', path: '/tmp/x.fifo' }
    const t4: NotifyTarget = { kind: 'http', url: 'http://localhost:9090/e' }
    expect([t1.kind, t2.kind, t3.kind, t4.kind]).toEqual(['file', 'exec', 'fifo', 'http'])
  })

  it('CEEnvelope has CloudEvents 1.0 mandatory attrs', () => {
    const env: CEEnvelope = {
      specversion: '1.0',
      id: '01HXY3K6T9V8R5MQDR9ZB6S7QF',
      source: 'cnk://localhost/runtime/cnk/subagent/abc',
      type: 'dev.cnk.subagent.terminal.v1',
      subject: 'abc',
      time: '2026-05-08T00:00:00.000Z',
      datacontenttype: 'application/json',
      dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
      protocolversion: '1',
      runtime: 'cnk',
      agent: 'claude-code',
      sequence: '1',
      data: {},
    }
    expect(env.specversion).toBe('1.0')
  })

  it('SigBundle shape', () => {
    const sig: SigBundle = { signature: 'sha256=deadbeef', nonce: '01HXY...', timestamp: '2026-05-08T00:00:00Z' }
    expect(sig.signature.startsWith('sha256=')).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/types.test.ts`
Expected: FAIL — "Cannot find module '../../../src/event-protocol/types.js'"

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/types.ts

/** CloudEvents 1.0 envelope with cnk-specific extensions (spec §2.2–§2.4). */
export interface CEEnvelope {
  specversion: '1.0'
  id: string
  source: string
  type: 'dev.cnk.subagent.terminal.v1' | 'dev.cnk.subagent.progress.v1' | 'dev.cnk.subagent.dropped.v1'
  subject: string
  time: string
  datacontenttype: 'application/json'
  dataschema: string
  protocolversion: string
  runtime: string
  agent: string
  sequence: string
  traceparent?: string
  tracestate?: string
  recordedtime?: string
  data: Record<string, unknown>
}

export type NotifyTarget =
  | { kind: 'file'; path: string }
  | { kind: 'fifo'; path: string }
  | { kind: 'exec'; cmd: string; args?: string[]; env?: Record<string, string> }
  | { kind: 'http'; url: string }

/** AST node shape for the CESQL-subset filter (spec §4.4). */
export type FilterAST =
  | { kind: 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge'; left: FilterAST; right: FilterAST }
  | { kind: 'in'; left: FilterAST; right: FilterAST[] }
  | { kind: 'like'; left: FilterAST; pattern: string }
  | { kind: 'exists'; left: FilterAST }
  | { kind: 'and' | 'or'; left: FilterAST; right: FilterAST }
  | { kind: 'not'; expr: FilterAST }
  | { kind: 'attr'; path: string[] }
  | { kind: 'lit'; value: string | number | boolean | null }

export interface Sub {
  subId: string
  filter: string
  filterAST: FilterAST
  target: NotifyTarget
  mode: 'structured' | 'binary'
  signed: boolean
  oneShot: boolean
  signingKey: Buffer
  signingKeyPrev: Buffer | null
  signingKeyPrevValidUntil: string | null
  expiresAt: string | null
  lastSeenAt: string
  lastSeqByObject: Map<string, number>
  failureCount: number
  status: 'active' | 'quarantined'
  consumerLabel: string | null
  createdAt: string
}

export interface SigBundle {
  signature: string
  nonce: string
  timestamp: string
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/types.test.ts`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/types.ts cnk/tests/unit/event-protocol/types.test.ts
git commit -m "feat(cnk): event-protocol types (Sub, CEEnvelope, NotifyTarget, FilterAST)"
```

---

### Task A3: Sqlite connection + schema migration

**Files:**
- Create: `cnk/src/event-protocol/sqlite.ts`
- Test: `cnk/tests/unit/event-protocol/sqlite.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/sqlite.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, closeDb } from '../../../src/event-protocol/sqlite.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-sqlite-'))
  process.env.CNK_HOME = cnkHome
})

afterEach(() => {
  closeDb()
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('sqlite', () => {
  it('opens db and creates subscriptions + subscription_seq tables', () => {
    const db = openDb()
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[]
    const names = tables.map(t => t.name)
    expect(names).toContain('subscriptions')
    expect(names).toContain('subscription_seq')
  })

  it('has the v1 restriction CHECK on subscriptions (binary + signed forbidden)', () => {
    const db = openDb()
    const cols = db.prepare("PRAGMA table_info(subscriptions)").all() as { name: string }[]
    const colNames = cols.map(c => c.name)
    expect(colNames).toContain('signed')
    expect(colNames).toContain('mode')
    expect(() =>
      db.prepare(
        "INSERT INTO subscriptions(sub_id, filter, target_json, mode, signed, one_shot, signing_key, created_at) VALUES (?,?,?,?,?,?,?,?)"
      ).run('sub_x', 'x = 1', '{}', 'binary', 1, 0, Buffer.alloc(48), '2026-05-08T00:00:00Z')
    ).toThrow()
  })

  it('is idempotent — calling openDb twice returns same connection', () => {
    const db1 = openDb()
    const db2 = openDb()
    expect(db1).toBe(db2)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/sqlite.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/sqlite.ts
import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

let _db: Database.Database | null = null

function home(): string {
  return process.env.CNK_HOME ?? join(homedir(), '.cnk')
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS subscriptions (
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
  CHECK (NOT (mode = 'binary' AND signed = 1))
);
CREATE INDEX IF NOT EXISTS subscriptions_status_idx     ON subscriptions(status);
CREATE INDEX IF NOT EXISTS subscriptions_expires_idx    ON subscriptions(expires_at);

CREATE TABLE IF NOT EXISTS subscription_seq (
  sub_id              TEXT NOT NULL,
  subject             TEXT NOT NULL,
  last_seq_delivered  INTEGER NOT NULL,
  PRIMARY KEY (sub_id, subject),
  FOREIGN KEY (sub_id) REFERENCES subscriptions(sub_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS subagent_seq (
  subject             TEXT PRIMARY KEY,
  last_seq            INTEGER NOT NULL
);
`

export function openDb(): Database.Database {
  if (_db !== null) return _db
  const dir = home()
  mkdirSync(dir, { recursive: true })
  const db = new Database(join(dir, 'cnk.db'))
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('synchronous = NORMAL')
  db.exec(SCHEMA_SQL)
  // 0600 mode so signing keys at rest are FS-ACL trusted (spec §6.1).
  // Best-effort: better-sqlite3 doesn't expose chmod; rely on umask + post-open chmod.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { chmodSync } = require('node:fs') as typeof import('node:fs')
  chmodSync(join(dir, 'cnk.db'), 0o600)
  _db = db
  return _db
}

export function closeDb(): void {
  if (_db !== null) {
    _db.close()
    _db = null
  }
}

/** Test-only helper. */
export function _resetDbForTests(): void {
  closeDb()
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/sqlite.test.ts`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/sqlite.ts cnk/tests/unit/event-protocol/sqlite.test.ts
git commit -m "feat(cnk): sqlite connection + subscription schema (spec §4.6)"
```

---

### Task A4: CESQL lexer

**Files:**
- Create: `cnk/src/event-protocol/cesql/lexer.ts`
- Test: `cnk/tests/unit/event-protocol/cesql-lexer.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/cesql-lexer.test.ts
import { describe, it, expect } from 'vitest'
import { lex } from '../../../src/event-protocol/cesql/lexer.js'

describe('cesql lexer', () => {
  it('lexes identifiers, strings, numbers, operators', () => {
    const toks = lex("data.terminal = 'done' AND data.wallMs > 60000")
    expect(toks.map(t => t.kind)).toEqual([
      'ident', 'eq', 'string', 'and', 'ident', 'gt', 'number', 'eof'
    ])
  })

  it('lexes IN list', () => {
    const toks = lex("data.phase IN ('tool.start','tool.end')")
    expect(toks.map(t => t.kind)).toEqual([
      'ident', 'in', 'lparen', 'string', 'comma', 'string', 'rparen', 'eof'
    ])
  })

  it('lexes parens, NOT, OR, LIKE, EXISTS, <>, <=, >=', () => {
    const toks = lex("(NOT a = 1) OR b LIKE 'x%' OR EXISTS c.d OR e <> 1 AND f <= 2 AND g >= 3")
    const kinds = toks.map(t => t.kind)
    expect(kinds).toContain('lparen')
    expect(kinds).toContain('not')
    expect(kinds).toContain('or')
    expect(kinds).toContain('like')
    expect(kinds).toContain('exists')
    expect(kinds).toContain('ne')
    expect(kinds).toContain('le')
    expect(kinds).toContain('ge')
  })

  it('keywords are case-insensitive (AND, and, And)', () => {
    const a = lex('a And b')
    const b = lex('a AND b')
    expect(a[1]!.kind).toBe('and')
    expect(b[1]!.kind).toBe('and')
  })

  it('strings support single-quote escape via doubled quote', () => {
    const toks = lex("'it''s ok'")
    expect(toks[0]!.kind).toBe('string')
    expect(toks[0]!.value).toBe("it's ok")
  })

  it('throws on unterminated string', () => {
    expect(() => lex("'oops")).toThrow(/unterminated/i)
  })

  it('throws on unknown character', () => {
    expect(() => lex('a $ b')).toThrow(/unexpected/i)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/cesql-lexer.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/cesql/lexer.ts

export type TokenKind =
  | 'ident' | 'string' | 'number'
  | 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge'
  | 'and' | 'or' | 'not' | 'in' | 'like' | 'exists'
  | 'lparen' | 'rparen' | 'comma' | 'eof'

export interface Token {
  kind: TokenKind
  value?: string | number
  pos: number
}

const KEYWORDS: Record<string, TokenKind> = {
  AND: 'and', OR: 'or', NOT: 'not', IN: 'in', LIKE: 'like', EXISTS: 'exists',
}

export function lex(src: string): Token[] {
  const out: Token[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]!
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue }
    const start = i
    if (c === '(') { out.push({ kind: 'lparen', pos: start }); i++; continue }
    if (c === ')') { out.push({ kind: 'rparen', pos: start }); i++; continue }
    if (c === ',') { out.push({ kind: 'comma', pos: start }); i++; continue }
    if (c === '=') { out.push({ kind: 'eq', pos: start }); i++; continue }
    if (c === '<') {
      i++
      if (src[i] === '=') { out.push({ kind: 'le', pos: start }); i++; continue }
      if (src[i] === '>') { out.push({ kind: 'ne', pos: start }); i++; continue }
      out.push({ kind: 'lt', pos: start }); continue
    }
    if (c === '>') {
      i++
      if (src[i] === '=') { out.push({ kind: 'ge', pos: start }); i++; continue }
      out.push({ kind: 'gt', pos: start }); continue
    }
    if (c === "'") {
      i++
      let v = ''
      let closed = false
      while (i < src.length) {
        if (src[i] === "'" && src[i + 1] === "'") { v += "'"; i += 2; continue }
        if (src[i] === "'") { closed = true; i++; break }
        v += src[i]
        i++
      }
      if (!closed) throw new Error(`unterminated string at pos ${start}`)
      out.push({ kind: 'string', value: v, pos: start }); continue
    }
    if (c >= '0' && c <= '9') {
      let v = ''
      while (i < src.length && src[i]! >= '0' && src[i]! <= '9') { v += src[i]; i++ }
      out.push({ kind: 'number', value: Number(v), pos: start }); continue
    }
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_') {
      let v = ''
      while (
        i < src.length &&
        (
          (src[i]! >= 'a' && src[i]! <= 'z') ||
          (src[i]! >= 'A' && src[i]! <= 'Z') ||
          (src[i]! >= '0' && src[i]! <= '9') ||
          src[i] === '_' || src[i] === '.'
        )
      ) { v += src[i]; i++ }
      const upper = v.toUpperCase()
      const kw = KEYWORDS[upper]
      if (kw !== undefined) { out.push({ kind: kw, pos: start }); continue }
      out.push({ kind: 'ident', value: v, pos: start }); continue
    }
    throw new Error(`unexpected character '${c}' at pos ${start}`)
  }
  out.push({ kind: 'eof', pos: i })
  return out
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/cesql-lexer.test.ts`
Expected: PASS (7 tests)

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/cesql/lexer.ts cnk/tests/unit/event-protocol/cesql-lexer.test.ts
git commit -m "feat(cnk): CESQL-subset lexer (spec §4.4)"
```

---

### Task A5: CESQL parser

**Files:**
- Create: `cnk/src/event-protocol/cesql/parser.ts`
- Test: `cnk/tests/unit/event-protocol/cesql-parser.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/cesql-parser.test.ts
import { describe, it, expect } from 'vitest'
import { parse } from '../../../src/event-protocol/cesql/parser.js'

describe('cesql parser', () => {
  it('parses simple equality', () => {
    const ast = parse("subject = 'abc'")
    expect(ast.kind).toBe('eq')
  })

  it('parses AND/OR with correct precedence (AND binds tighter)', () => {
    const ast = parse("a = 1 OR b = 2 AND c = 3")
    expect(ast.kind).toBe('or')
    if (ast.kind !== 'or') throw new Error('shape')
    expect(ast.right.kind).toBe('and')
  })

  it('NOT binds tighter than AND/OR but looser than comparisons', () => {
    const ast = parse("NOT a = 1 AND b = 2")
    expect(ast.kind).toBe('and')
    if (ast.kind !== 'and') throw new Error('shape')
    expect(ast.left.kind).toBe('not')
  })

  it('parses IN with list of strings', () => {
    const ast = parse("data.phase IN ('tool.start','tool.end')")
    expect(ast.kind).toBe('in')
  })

  it('parses LIKE', () => {
    const ast = parse("source LIKE 'cnk://%'")
    expect(ast.kind).toBe('like')
  })

  it('parses EXISTS on dotted path', () => {
    const ast = parse("EXISTS data.parentContext.sessionId")
    expect(ast.kind).toBe('exists')
    if (ast.kind !== 'exists') throw new Error('shape')
    expect(ast.left.kind).toBe('attr')
    if (ast.left.kind !== 'attr') throw new Error('shape')
    expect(ast.left.path).toEqual(['data', 'parentContext', 'sessionId'])
  })

  it('parens override precedence', () => {
    const ast = parse("(a = 1 OR b = 2) AND c = 3")
    expect(ast.kind).toBe('and')
    if (ast.kind !== 'and') throw new Error('shape')
    expect(ast.left.kind).toBe('or')
  })

  it('throws on trailing garbage', () => {
    expect(() => parse("a = 1 garbage")).toThrow()
  })

  it('throws on unbalanced paren', () => {
    expect(() => parse("(a = 1")).toThrow()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/cesql-parser.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/cesql/parser.ts
import { lex, type Token } from './lexer.js'
import type { FilterAST } from '../types.js'

class Parser {
  constructor(private toks: Token[], private i = 0) {}
  peek(): Token { return this.toks[this.i]! }
  eat(): Token { return this.toks[this.i++]! }
  expect(kind: Token['kind']): Token {
    const t = this.eat()
    if (t.kind !== kind) throw new Error(`expected ${kind} at pos ${t.pos}, got ${t.kind}`)
    return t
  }

  parseExpr(): FilterAST { return this.parseOr() }

  parseOr(): FilterAST {
    let left = this.parseAnd()
    while (this.peek().kind === 'or') {
      this.eat()
      const right = this.parseAnd()
      left = { kind: 'or', left, right }
    }
    return left
  }

  parseAnd(): FilterAST {
    let left = this.parseNot()
    while (this.peek().kind === 'and') {
      this.eat()
      const right = this.parseNot()
      left = { kind: 'and', left, right }
    }
    return left
  }

  parseNot(): FilterAST {
    if (this.peek().kind === 'not') {
      this.eat()
      return { kind: 'not', expr: this.parseNot() }
    }
    return this.parseCompare()
  }

  parseCompare(): FilterAST {
    if (this.peek().kind === 'exists') {
      this.eat()
      const operand = this.parsePrimary()
      return { kind: 'exists', left: operand }
    }
    const left = this.parsePrimary()
    const t = this.peek()
    if (t.kind === 'eq' || t.kind === 'ne' || t.kind === 'lt' || t.kind === 'le' || t.kind === 'gt' || t.kind === 'ge') {
      this.eat()
      const right = this.parsePrimary()
      return { kind: t.kind, left, right }
    }
    if (t.kind === 'in') {
      this.eat()
      this.expect('lparen')
      const items: FilterAST[] = []
      items.push(this.parsePrimary())
      while (this.peek().kind === 'comma') {
        this.eat()
        items.push(this.parsePrimary())
      }
      this.expect('rparen')
      return { kind: 'in', left, right: items }
    }
    if (t.kind === 'like') {
      this.eat()
      const pat = this.expect('string')
      return { kind: 'like', left, pattern: String(pat.value) }
    }
    return left
  }

  parsePrimary(): FilterAST {
    const t = this.peek()
    if (t.kind === 'lparen') {
      this.eat()
      const inner = this.parseOr()
      this.expect('rparen')
      return inner
    }
    if (t.kind === 'string') { this.eat(); return { kind: 'lit', value: String(t.value) } }
    if (t.kind === 'number') { this.eat(); return { kind: 'lit', value: Number(t.value) } }
    if (t.kind === 'ident') {
      this.eat()
      const path = String(t.value).split('.')
      return { kind: 'attr', path }
    }
    throw new Error(`unexpected token ${t.kind} at pos ${t.pos}`)
  }
}

export function parse(src: string): FilterAST {
  const toks = lex(src)
  const p = new Parser(toks)
  const ast = p.parseExpr()
  if (p.peek().kind !== 'eof') {
    throw new Error(`trailing tokens at pos ${p.peek().pos}`)
  }
  return ast
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/cesql-parser.test.ts`
Expected: PASS (9 tests)

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/cesql/parser.ts cnk/tests/unit/event-protocol/cesql-parser.test.ts
git commit -m "feat(cnk): CESQL-subset parser (spec §4.4)"
```

---

### Task A6: CESQL eval

**Files:**
- Create: `cnk/src/event-protocol/cesql/eval.ts`
- Test: `cnk/tests/unit/event-protocol/cesql-eval.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/cesql-eval.test.ts
import { describe, it, expect } from 'vitest'
import { parse } from '../../../src/event-protocol/cesql/parser.js'
import { evalAST } from '../../../src/event-protocol/cesql/eval.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

const baseEnv: CEEnvelope = {
  specversion: '1.0',
  id: 'id1',
  source: 'cnk://localhost/runtime/cnk/subagent/abc',
  type: 'dev.cnk.subagent.terminal.v1',
  subject: 'abc',
  time: '2026-05-08T00:00:00Z',
  datacontenttype: 'application/json',
  dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
  protocolversion: '1',
  runtime: 'cnk',
  agent: 'claude-code',
  sequence: '47',
  data: {
    terminal: 'done',
    wallMs: 60000,
    parentContext: { sessionId: '55eb86d4', harness: 'claude-code' },
  },
}

describe('cesql eval', () => {
  it('= matches', () => {
    expect(evalAST(parse("subject = 'abc'"), baseEnv)).toBe(true)
    expect(evalAST(parse("subject = 'xyz'"), baseEnv)).toBe(false)
  })

  it('<> matches negation', () => {
    expect(evalAST(parse("subject <> 'xyz'"), baseEnv)).toBe(true)
  })

  it('numeric comparisons', () => {
    expect(evalAST(parse("data.wallMs > 1000"), baseEnv)).toBe(true)
    expect(evalAST(parse("data.wallMs < 1000"), baseEnv)).toBe(false)
    expect(evalAST(parse("data.wallMs >= 60000"), baseEnv)).toBe(true)
    expect(evalAST(parse("data.wallMs <= 60000"), baseEnv)).toBe(true)
  })

  it('IN matches', () => {
    expect(evalAST(parse("data.terminal IN ('done','error')"), baseEnv)).toBe(true)
    expect(evalAST(parse("data.terminal IN ('cancelled','timeout')"), baseEnv)).toBe(false)
  })

  it('LIKE with % wildcard', () => {
    expect(evalAST(parse("source LIKE 'cnk://%'"), baseEnv)).toBe(true)
    expect(evalAST(parse("source LIKE '%abc'"), baseEnv)).toBe(true)
    expect(evalAST(parse("source LIKE '%xyz%'"), baseEnv)).toBe(false)
  })

  it('EXISTS on present path', () => {
    expect(evalAST(parse("EXISTS data.parentContext.sessionId"), baseEnv)).toBe(true)
    expect(evalAST(parse("EXISTS data.parentContext.callId"), baseEnv)).toBe(false)
  })

  it('AND / OR / NOT', () => {
    expect(evalAST(parse("subject = 'abc' AND data.terminal = 'done'"), baseEnv)).toBe(true)
    expect(evalAST(parse("subject = 'xyz' OR data.terminal = 'done'"), baseEnv)).toBe(true)
    expect(evalAST(parse("NOT subject = 'xyz'"), baseEnv)).toBe(true)
  })

  it('missing path = NULL = comparisons return false', () => {
    expect(evalAST(parse("data.foo.bar = 'x'"), baseEnv)).toBe(false)
    expect(evalAST(parse("data.foo.bar <> 'x'"), baseEnv)).toBe(false)
  })

  it('dotted path resolution into nested data', () => {
    expect(evalAST(parse("data.parentContext.sessionId = '55eb86d4'"), baseEnv)).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/cesql-eval.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/cesql/eval.ts
import type { FilterAST, CEEnvelope } from '../types.js'

function resolve(env: CEEnvelope, path: string[]): unknown {
  let cur: unknown = env
  for (const seg of path) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur
}

function valueOf(node: FilterAST, env: CEEnvelope): unknown {
  if (node.kind === 'attr') return resolve(env, node.path)
  if (node.kind === 'lit') return node.value
  return undefined
}

function likeToRegex(pattern: string): RegExp {
  // Escape regex metacharacters except '%' which we translate to '.*'.
  let out = ''
  for (const ch of pattern) {
    if (ch === '%') out += '.*'
    else if ('\\.^$|?*+()[]{}'.indexOf(ch) >= 0) out += '\\' + ch
    else out += ch
  }
  return new RegExp('^' + out + '$', 's')
}

function cmp(a: unknown, b: unknown): number | null {
  if (a === undefined || b === undefined || a === null || b === null) return null
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'string' && typeof b === 'string') {
    if (a < b) return -1
    if (a > b) return 1
    return 0
  }
  return null
}

export function evalAST(ast: FilterAST, env: CEEnvelope): boolean {
  switch (ast.kind) {
    case 'and': return evalAST(ast.left, env) && evalAST(ast.right, env)
    case 'or':  return evalAST(ast.left, env) || evalAST(ast.right, env)
    case 'not': return !evalAST(ast.expr, env)
    case 'exists': {
      if (ast.left.kind !== 'attr') return false
      return resolve(env, ast.left.path) !== undefined
    }
    case 'eq': case 'ne': case 'lt': case 'le': case 'gt': case 'ge': {
      const l = valueOf(ast.left, env)
      const r = valueOf(ast.right, env)
      if (ast.kind === 'eq') return l !== undefined && r !== undefined && l === r
      if (ast.kind === 'ne') return l !== undefined && r !== undefined && l !== r
      const c = cmp(l, r)
      if (c === null) return false
      switch (ast.kind) {
        case 'lt': return c < 0
        case 'le': return c <= 0
        case 'gt': return c > 0
        case 'ge': return c >= 0
      }
      return false
    }
    case 'in': {
      const l = valueOf(ast.left, env)
      if (l === undefined) return false
      for (const item of ast.right) {
        const v = valueOf(item, env)
        if (v !== undefined && v === l) return true
      }
      return false
    }
    case 'like': {
      const l = valueOf(ast.left, env)
      if (typeof l !== 'string') return false
      return likeToRegex(ast.pattern).test(l)
    }
    case 'attr': case 'lit':
      return false  // not boolean by themselves
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/cesql-eval.test.ts`
Expected: PASS (9 tests)

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/cesql/eval.ts cnk/tests/unit/event-protocol/cesql-eval.test.ts
git commit -m "feat(cnk): CESQL-subset eval (spec §4.4)"
```

---

### Task A7: Sub store — insert + load + delete

**Files:**
- Create: `cnk/src/event-protocol/sub-store.ts`
- Test: `cnk/tests/unit/event-protocol/sub-store.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/sub-store.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { insertSub, loadAll, deleteSub, updateLastSeen, quarantine } from '../../../src/event-protocol/sub-store.js'
import type { Sub } from '../../../src/event-protocol/types.js'

let cnkHome: string

function makeSub(overrides: Partial<Sub> = {}): Sub {
  return {
    subId: 'sub_test1',
    filter: "subject = 'x'",
    filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'x' } },
    target: { kind: 'file', path: '/tmp/x.ndjson' },
    mode: 'structured',
    signed: false,
    oneShot: false,
    signingKey: Buffer.from('a'.repeat(48)),
    signingKeyPrev: null,
    signingKeyPrevValidUntil: null,
    expiresAt: null,
    lastSeenAt: '2026-05-08T00:00:00.000Z',
    lastSeqByObject: new Map(),
    failureCount: 0,
    status: 'active',
    consumerLabel: null,
    createdAt: '2026-05-08T00:00:00.000Z',
    ...overrides,
  }
}

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-substore-'))
  process.env.CNK_HOME = cnkHome
})

afterEach(() => {
  closeDb()
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('sub-store', () => {
  it('insertSub + loadAll round-trips a sub', () => {
    insertSub(makeSub({ subId: 'sub_a' }))
    const loaded = loadAll()
    expect(loaded.length).toBe(1)
    expect(loaded[0]!.subId).toBe('sub_a')
    expect(loaded[0]!.filter).toBe("subject = 'x'")
    expect(loaded[0]!.target).toEqual({ kind: 'file', path: '/tmp/x.ndjson' })
    expect(loaded[0]!.signingKey.length).toBe(48)
  })

  it('rejects binary mode + signed:true', () => {
    expect(() => insertSub(makeSub({ subId: 'sub_b', mode: 'binary', signed: true }))).toThrow()
  })

  it('deleteSub removes the row and zeroes the signing key', () => {
    insertSub(makeSub({ subId: 'sub_c' }))
    deleteSub('sub_c')
    expect(loadAll().length).toBe(0)
  })

  it('updateLastSeen updates lastSeenAt + failureCount', () => {
    insertSub(makeSub({ subId: 'sub_d' }))
    updateLastSeen('sub_d', '2026-05-09T00:00:00.000Z', 0)
    const loaded = loadAll()
    expect(loaded[0]!.lastSeenAt).toBe('2026-05-09T00:00:00.000Z')
    expect(loaded[0]!.failureCount).toBe(0)
  })

  it('quarantine flips status', () => {
    insertSub(makeSub({ subId: 'sub_e' }))
    quarantine('sub_e')
    const loaded = loadAll()
    expect(loaded[0]!.status).toBe('quarantined')
  })

  it('loadAll re-parses filter into AST', () => {
    insertSub(makeSub({ subId: 'sub_f', filter: "subject = 'rehydrated'" }))
    closeDb()
    const loaded = loadAll()
    expect(loaded[0]!.filterAST.kind).toBe('eq')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/sub-store.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/sub-store.ts
import { openDb } from './sqlite.js'
import { parse } from './cesql/parser.js'
import type { Sub, NotifyTarget } from './types.js'

export function insertSub(sub: Sub): void {
  const db = openDb()
  db.prepare(`
    INSERT INTO subscriptions
      (sub_id, filter, target_json, mode, signed, one_shot, signing_key, signing_key_prev, signing_key_prev_valid_until, expires_at, last_seen_at, failure_count, status, consumer_label, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    sub.subId,
    sub.filter,
    JSON.stringify(sub.target),
    sub.mode,
    sub.signed ? 1 : 0,
    sub.oneShot ? 1 : 0,
    sub.signingKey,
    sub.signingKeyPrev,
    sub.signingKeyPrevValidUntil,
    sub.expiresAt,
    sub.lastSeenAt,
    sub.failureCount,
    sub.status,
    sub.consumerLabel,
    sub.createdAt,
  )
}

export function deleteSub(subId: string): void {
  const db = openDb()
  // Zero the key column before deleting (spec §6.6).
  db.prepare(`UPDATE subscriptions SET signing_key = ?, signing_key_prev = ? WHERE sub_id = ?`)
    .run(Buffer.alloc(48), null, subId)
  db.prepare(`DELETE FROM subscriptions WHERE sub_id = ?`).run(subId)
}

export function updateLastSeen(subId: string, lastSeenAt: string, failureCount: number): void {
  const db = openDb()
  db.prepare(`UPDATE subscriptions SET last_seen_at = ?, failure_count = ? WHERE sub_id = ?`)
    .run(lastSeenAt, failureCount, subId)
}

export function quarantine(subId: string): void {
  const db = openDb()
  db.prepare(`UPDATE subscriptions SET status = 'quarantined' WHERE sub_id = ?`).run(subId)
}

interface Row {
  sub_id: string
  filter: string
  target_json: string
  mode: 'structured' | 'binary'
  signed: number
  one_shot: number
  signing_key: Buffer
  signing_key_prev: Buffer | null
  signing_key_prev_valid_until: string | null
  expires_at: string | null
  last_seen_at: string
  failure_count: number
  status: 'active' | 'quarantined'
  consumer_label: string | null
  created_at: string
}

interface SeqRow { sub_id: string; subject: string; last_seq_delivered: number }

export function loadAll(): Sub[] {
  const db = openDb()
  const rows = db.prepare(`SELECT * FROM subscriptions`).all() as Row[]
  const seqRows = db.prepare(`SELECT * FROM subscription_seq`).all() as SeqRow[]
  const seqByOwner = new Map<string, Map<string, number>>()
  for (const sr of seqRows) {
    let m = seqByOwner.get(sr.sub_id)
    if (!m) { m = new Map(); seqByOwner.set(sr.sub_id, m) }
    m.set(sr.subject, sr.last_seq_delivered)
  }
  return rows.map((r): Sub => ({
    subId: r.sub_id,
    filter: r.filter,
    filterAST: parse(r.filter),
    target: JSON.parse(r.target_json) as NotifyTarget,
    mode: r.mode,
    signed: r.signed === 1,
    oneShot: r.one_shot === 1,
    signingKey: r.signing_key,
    signingKeyPrev: r.signing_key_prev,
    signingKeyPrevValidUntil: r.signing_key_prev_valid_until,
    expiresAt: r.expires_at,
    lastSeenAt: r.last_seen_at,
    lastSeqByObject: seqByOwner.get(r.sub_id) ?? new Map(),
    failureCount: r.failure_count,
    status: r.status,
    consumerLabel: r.consumer_label,
    createdAt: r.created_at,
  }))
}

export function upsertSeq(subId: string, subject: string, lastSeq: number): void {
  const db = openDb()
  db.prepare(`
    INSERT INTO subscription_seq(sub_id, subject, last_seq_delivered) VALUES (?,?,?)
    ON CONFLICT(sub_id, subject) DO UPDATE SET last_seq_delivered = excluded.last_seq_delivered
  `).run(subId, subject, lastSeq)
}

export function rotateKey(subId: string, newKey: Buffer, oldKey: Buffer, oldKeyValidUntil: string): void {
  const db = openDb()
  db.prepare(`
    UPDATE subscriptions
       SET signing_key = ?, signing_key_prev = ?, signing_key_prev_valid_until = ?
     WHERE sub_id = ?
  `).run(newKey, oldKey, oldKeyValidUntil, subId)
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/sub-store.test.ts`
Expected: PASS (6 tests)

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/sub-store.ts cnk/tests/unit/event-protocol/sub-store.test.ts
git commit -m "feat(cnk): sub-store CRUD + key rotation + seq upsert (spec §4.6)"
```

---

### Task A8: In-memory registry with hydrate + match

**Files:**
- Create: `cnk/src/event-protocol/registry.ts`
- Test: `cnk/tests/unit/event-protocol/registry.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/registry.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { insertSub } from '../../../src/event-protocol/sub-store.js'
import { Registry } from '../../../src/event-protocol/registry.js'
import type { CEEnvelope, Sub } from '../../../src/event-protocol/types.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-registry-'))
  process.env.CNK_HOME = cnkHome
})

afterEach(() => {
  closeDb()
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

function envFor(subject: string, type = 'dev.cnk.subagent.terminal.v1' as const): CEEnvelope {
  return {
    specversion: '1.0', id: 'id1',
    source: `cnk://localhost/runtime/cnk/subagent/${subject}`,
    type, subject, time: '2026-05-08T00:00:00Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1', runtime: 'cnk', agent: 'claude-code', sequence: '1',
    data: { terminal: 'done' },
  }
}

function subFor(subId: string, filter: string): Sub {
  // Defer parsing until the sub is added to the registry; tests use insertSub
  // which loads via parser.
  return {
    subId, filter, filterAST: undefined as unknown as Sub['filterAST'],
    target: { kind: 'file', path: '/tmp/x.ndjson' },
    mode: 'structured', signed: false, oneShot: false,
    signingKey: Buffer.alloc(48), signingKeyPrev: null, signingKeyPrevValidUntil: null,
    expiresAt: null, lastSeenAt: '2026-05-08T00:00:00.000Z',
    lastSeqByObject: new Map(), failureCount: 0, status: 'active',
    consumerLabel: null, createdAt: '2026-05-08T00:00:00.000Z',
  }
}

describe('Registry', () => {
  it('hydrate loads active subs from sqlite', () => {
    const s = subFor('sub_h', "subject = 'abc'")
    // insertSub doesn't read filterAST so populate via parser indirectly via re-load
    insertSub({ ...s, filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'abc' } } })
    const reg = new Registry()
    reg.hydrate()
    expect(reg.size()).toBe(1)
  })

  it('match returns subs whose filter matches the envelope', () => {
    const reg = new Registry()
    reg.hydrate()
    insertSub({ ...subFor('sub_m1', "subject = 'abc'"), filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'abc' } } })
    insertSub({ ...subFor('sub_m2', "subject = 'xyz'"), filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'xyz' } } })
    reg.hydrate()
    const matched = reg.match(envFor('abc'))
    expect(matched.map(s => s.subId)).toEqual(['sub_m1'])
  })

  it('match skips quarantined subs', () => {
    const reg = new Registry()
    insertSub({ ...subFor('sub_q', "subject = 'abc'"), filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'abc' } }, status: 'quarantined' })
    reg.hydrate()
    expect(reg.match(envFor('abc'))).toEqual([])
  })

  it('add inserts a new sub into the in-mem map', () => {
    const reg = new Registry()
    reg.hydrate()
    const s: Sub = { ...subFor('sub_x', "subject = 'abc'"), filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'abc' } } }
    reg.add(s)
    expect(reg.size()).toBe(1)
    expect(reg.match(envFor('abc')).length).toBe(1)
  })

  it('remove deletes from in-mem map', () => {
    const reg = new Registry()
    reg.hydrate()
    const s: Sub = { ...subFor('sub_r', "subject = 'abc'"), filterAST: { kind: 'eq', left: { kind: 'attr', path: ['subject'] }, right: { kind: 'lit', value: 'abc' } } }
    reg.add(s)
    reg.remove('sub_r')
    expect(reg.size()).toBe(0)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/registry.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/registry.ts
import { loadAll } from './sub-store.js'
import { evalAST } from './cesql/eval.js'
import type { Sub, CEEnvelope } from './types.js'

export class Registry {
  private subs = new Map<string, Sub>()

  hydrate(): void {
    this.subs.clear()
    for (const s of loadAll()) {
      this.subs.set(s.subId, s)
    }
  }

  add(sub: Sub): void {
    this.subs.set(sub.subId, sub)
  }

  remove(subId: string): void {
    this.subs.delete(subId)
  }

  size(): number {
    return this.subs.size
  }

  get(subId: string): Sub | undefined {
    return this.subs.get(subId)
  }

  /** All subs whose filter matches and that are active (not quarantined / expired). */
  match(env: CEEnvelope): Sub[] {
    const out: Sub[] = []
    const now = Date.now()
    for (const s of this.subs.values()) {
      if (s.status !== 'active') continue
      if (s.expiresAt !== null && Date.parse(s.expiresAt) < now) continue
      if (evalAST(s.filterAST, env)) out.push(s)
    }
    return out
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/registry.test.ts`
Expected: PASS (5 tests)

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/registry.ts cnk/tests/unit/event-protocol/registry.test.ts
git commit -m "feat(cnk): in-memory subscription registry + match (spec §4.5)"
```

---

### Task A9: Singleton registry accessor

**Files:**
- Modify: `cnk/src/event-protocol/registry.ts` (add `getRegistry()` export)
- Test: `cnk/tests/unit/event-protocol/registry.test.ts` (add singleton test)

- [ ] **Step 1: Append failing test**

Append to `cnk/tests/unit/event-protocol/registry.test.ts`:

```typescript
import { getRegistry, _resetRegistryForTests } from '../../../src/event-protocol/registry.js'

describe('Registry singleton', () => {
  it('getRegistry returns same instance until reset', () => {
    const r1 = getRegistry()
    const r2 = getRegistry()
    expect(r1).toBe(r2)
    _resetRegistryForTests()
    const r3 = getRegistry()
    expect(r3).not.toBe(r1)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/registry.test.ts -t "Registry singleton"`
Expected: FAIL — `getRegistry` not exported.

- [ ] **Step 3: Append singleton accessor to registry.ts**

Append to `cnk/src/event-protocol/registry.ts`:

```typescript
let _singleton: Registry | null = null

export function getRegistry(): Registry {
  if (_singleton === null) {
    _singleton = new Registry()
    _singleton.hydrate()
  }
  return _singleton
}

export function _resetRegistryForTests(): void {
  _singleton = null
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/registry.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/registry.ts cnk/tests/unit/event-protocol/registry.test.ts
git commit -m "feat(cnk): registry singleton with hydrated startup"
```

---

### Task A10: HMAC key generation helper

**Files:**
- Create: `cnk/src/event-protocol/hmac.ts` (gen + canonicalize stub; sign comes in Task C2)
- Test: `cnk/tests/unit/event-protocol/hmac.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/hmac.test.ts
import { describe, it, expect } from 'vitest'
import { genSigningKey, canonicalize, zeroBuf } from '../../../src/event-protocol/hmac.js'

describe('hmac primitives', () => {
  it('genSigningKey returns 48 random bytes', () => {
    const k1 = genSigningKey()
    const k2 = genSigningKey()
    expect(k1.length).toBe(48)
    expect(k2.length).toBe(48)
    expect(k1.equals(k2)).toBe(false)
  })

  it('canonicalize sorts keys lexicographically at every level', () => {
    const a = canonicalize({ b: 1, a: { d: 2, c: 3 } })
    const b = canonicalize({ a: { c: 3, d: 2 }, b: 1 })
    expect(a).toBe(b)
    expect(a).toBe('{"a":{"c":3,"d":2},"b":1}')
  })

  it('canonicalize handles arrays in order', () => {
    expect(canonicalize([3, 1, 2])).toBe('[3,1,2]')
  })

  it('canonicalize handles null + primitives', () => {
    expect(canonicalize(null)).toBe('null')
    expect(canonicalize('x')).toBe('"x"')
    expect(canonicalize(42)).toBe('42')
    expect(canonicalize(true)).toBe('true')
  })

  it('zeroBuf overwrites in place', () => {
    const b = Buffer.from([1, 2, 3, 4])
    zeroBuf(b)
    expect(b.equals(Buffer.alloc(4))).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/hmac.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/hmac.ts
import { randomBytes } from 'node:crypto'

export function genSigningKey(): Buffer {
  return randomBytes(48)
}

export function canonicalize(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj)
  if (Array.isArray(obj)) return '[' + obj.map(canonicalize).join(',') + ']'
  const o = obj as Record<string, unknown>
  const keys = Object.keys(o).sort()
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalize(o[k])).join(',') + '}'
}

export function zeroBuf(buf: Buffer): void {
  buf.fill(0)
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/hmac.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/hmac.ts cnk/tests/unit/event-protocol/hmac.test.ts
git commit -m "feat(cnk): hmac key gen + canonical JSON (spec §6.3)"
```

---

### Task A11: `mcp__cnk__subscribe` tool handler

**Files:**
- Create: `cnk/src/mcp-tools/subscribe.ts`
- Test: `cnk/tests/unit/event-protocol/subscribe-tool.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/subscribe-tool.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { _resetRegistryForTests, getRegistry } from '../../../src/event-protocol/registry.js'
import { subscribe } from '../../../src/mcp-tools/subscribe.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-sub-tool-'))
  process.env.CNK_HOME = cnkHome
  _resetRegistryForTests()
})

afterEach(() => {
  closeDb()
  _resetRegistryForTests()
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('mcp__cnk__subscribe', () => {
  it('returns subId, signingKey, createdAt; persists sub; returns key only once', () => {
    const out = subscribe({
      filter: "subject = 'abc' AND type = 'dev.cnk.subagent.terminal.v1'",
      target: { kind: 'file', path: '/tmp/x.ndjson' },
    })
    expect(out.subId).toMatch(/^sub_/)
    expect(out.signingKey).toMatch(/^[A-Za-z0-9+/=]+$/)
    expect(out.signingKey.length).toBeGreaterThan(40)
    expect(out.createdAt).toMatch(/^2\d{3}-/)
    expect(getRegistry().size()).toBe(1)
  })

  it('rejects mode:binary + signed:true', () => {
    expect(() => subscribe({
      filter: "subject = 'abc'",
      target: { kind: 'http', url: 'http://localhost:9090/e' },
      mode: 'binary',
      signed: true,
    })).toThrow(/binary.*signed/i)
  })

  it('rejects malformed filter', () => {
    expect(() => subscribe({
      filter: 'a = ',
      target: { kind: 'file', path: '/tmp/y.ndjson' },
    })).toThrow()
  })

  it('rejects unknown target kind', () => {
    expect(() => subscribe({
      filter: "subject = 'a'",
      target: { kind: 'nope' as unknown as 'file', path: '/tmp/x' } as unknown as { kind: 'file'; path: string },
    })).toThrow(/target/i)
  })

  it('rejects exec target with relative cmd containing ..', () => {
    expect(() => subscribe({
      filter: "subject = 'a'",
      target: { kind: 'exec', cmd: '../etc/foo' },
    })).toThrow(/exec/i)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/subscribe-tool.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/mcp-tools/subscribe.ts
import { ulid } from 'ulid'
import { isAbsolute } from 'node:path'
import { parse } from '../event-protocol/cesql/parser.js'
import { insertSub } from '../event-protocol/sub-store.js'
import { getRegistry } from '../event-protocol/registry.js'
import { genSigningKey } from '../event-protocol/hmac.js'
import type { NotifyTarget, Sub } from '../event-protocol/types.js'

export interface SubscribeInput {
  filter: string
  target: NotifyTarget
  mode?: 'structured' | 'binary'
  signed?: boolean
  oneShot?: boolean
  expiresAt?: string
  consumerLabel?: string
}

export interface SubscribeOutput {
  subId: string
  signingKey: string
  createdAt: string
}

const VALID_KINDS: ReadonlySet<string> = new Set(['file', 'fifo', 'exec', 'http'])

function validateTarget(t: unknown): NotifyTarget {
  if (t === null || typeof t !== 'object') throw new Error('target must be an object')
  const obj = t as { kind?: unknown }
  if (typeof obj.kind !== 'string' || !VALID_KINDS.has(obj.kind)) {
    throw new Error(`invalid target.kind; expected one of file|fifo|exec|http`)
  }
  if (obj.kind === 'file' || obj.kind === 'fifo') {
    const tp = t as { kind: string; path?: unknown }
    if (typeof tp.path !== 'string') throw new Error('target.path must be a string')
  } else if (obj.kind === 'http') {
    const th = t as { kind: string; url?: unknown }
    if (typeof th.url !== 'string' || !/^https?:\/\//.test(th.url)) {
      throw new Error('target.url must be http(s) URL')
    }
  } else if (obj.kind === 'exec') {
    const te = t as { kind: string; cmd?: unknown }
    if (typeof te.cmd !== 'string' || te.cmd.length === 0) throw new Error('target.cmd required')
    if (te.cmd.startsWith('./') || te.cmd.includes('..') || (te.cmd.includes('/') && !isAbsolute(te.cmd))) {
      throw new Error('exec cmd must be absolute path or PATH-resolvable name')
    }
  }
  return t as NotifyTarget
}

export function subscribe(input: SubscribeInput): SubscribeOutput {
  const target = validateTarget(input.target)
  const mode = input.mode ?? 'structured'
  const signed = input.signed ?? false
  if (mode === 'binary' && signed) {
    throw new Error('mode=binary with signed=true is forbidden in v1 (spec §2.7)')
  }
  const filterAST = parse(input.filter)  // throws on parse error
  const subId = `sub_${ulid()}`
  const signingKey = genSigningKey()
  const createdAt = new Date().toISOString()
  const sub: Sub = {
    subId,
    filter: input.filter,
    filterAST,
    target,
    mode,
    signed,
    oneShot: input.oneShot ?? false,
    signingKey,
    signingKeyPrev: null,
    signingKeyPrevValidUntil: null,
    expiresAt: input.expiresAt ?? null,
    lastSeenAt: createdAt,
    lastSeqByObject: new Map(),
    failureCount: 0,
    status: 'active',
    consumerLabel: input.consumerLabel ?? null,
    createdAt,
  }
  insertSub(sub)
  getRegistry().add(sub)
  return {
    subId,
    signingKey: signingKey.toString('base64'),
    createdAt,
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/subscribe-tool.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add cnk/src/mcp-tools/subscribe.ts cnk/tests/unit/event-protocol/subscribe-tool.test.ts
git commit -m "feat(cnk): mcp__cnk__subscribe tool handler (spec §4.1)"
```

---

### Task A12: `mcp__cnk__unsubscribe` tool handler

**Files:**
- Create: `cnk/src/mcp-tools/unsubscribe.ts`
- Test: `cnk/tests/unit/event-protocol/subscribe-tool.test.ts` (append)

- [ ] **Step 1: Append failing test**

Append to `cnk/tests/unit/event-protocol/subscribe-tool.test.ts`:

```typescript
import { unsubscribe } from '../../../src/mcp-tools/unsubscribe.js'

describe('mcp__cnk__unsubscribe', () => {
  it('removes sub from registry + sqlite', () => {
    const out = subscribe({
      filter: "subject = 'abc'",
      target: { kind: 'file', path: '/tmp/u.ndjson' },
    })
    const r = unsubscribe({ subId: out.subId })
    expect(r).toEqual({ ok: true })
    expect(getRegistry().size()).toBe(0)
  })

  it('returns ok:false on unknown subId', () => {
    const r = unsubscribe({ subId: 'sub_does_not_exist' })
    expect(r).toEqual({ ok: false })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/subscribe-tool.test.ts`
Expected: FAIL — `unsubscribe` not exported.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/mcp-tools/unsubscribe.ts
import { deleteSub } from '../event-protocol/sub-store.js'
import { getRegistry } from '../event-protocol/registry.js'

export interface UnsubscribeInput { subId: string }
export interface UnsubscribeOutput { ok: boolean }

export function unsubscribe(input: UnsubscribeInput): UnsubscribeOutput {
  const reg = getRegistry()
  const existed = reg.get(input.subId) !== undefined
  if (!existed) return { ok: false }
  reg.remove(input.subId)
  deleteSub(input.subId)
  return { ok: true }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/subscribe-tool.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add cnk/src/mcp-tools/unsubscribe.ts cnk/tests/unit/event-protocol/subscribe-tool.test.ts
git commit -m "feat(cnk): mcp__cnk__unsubscribe tool handler"
```

---

### Task A13: `mcp__cnk__list_subscriptions` tool handler

**Files:**
- Create: `cnk/src/mcp-tools/list-subscriptions.ts`
- Test: `cnk/tests/unit/event-protocol/subscribe-tool.test.ts` (append)

- [ ] **Step 1: Append failing test**

Append to `cnk/tests/unit/event-protocol/subscribe-tool.test.ts`:

```typescript
import { listSubscriptions } from '../../../src/mcp-tools/list-subscriptions.js'

describe('mcp__cnk__list_subscriptions', () => {
  it('returns metadata for all active subs', () => {
    subscribe({
      filter: "subject = 'a'",
      target: { kind: 'file', path: '/tmp/a.ndjson' },
      consumerLabel: 'alpha',
    })
    subscribe({
      filter: "subject = 'b'",
      target: { kind: 'file', path: '/tmp/b.ndjson' },
      consumerLabel: 'beta',
    })
    const r = listSubscriptions({})
    expect(r.length).toBe(2)
    expect(r[0]!.signingKey).toBeUndefined()  // never returned in list
    expect(r.map(s => s.consumerLabel).sort()).toEqual(['alpha', 'beta'])
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/subscribe-tool.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/mcp-tools/list-subscriptions.ts
import { getRegistry } from '../event-protocol/registry.js'
import type { NotifyTarget } from '../event-protocol/types.js'

export interface ListSubscriptionsInput {
  // future: filter on metadata; v1 ignores any input
}

export interface ListedSub {
  subId: string
  filter: string
  target: NotifyTarget
  mode: 'structured' | 'binary'
  signed: boolean
  oneShot: boolean
  expiresAt: string | null
  lastSeenAt: string
  failureCount: number
  status: 'active' | 'quarantined'
  consumerLabel: string | null
  createdAt: string
}

export function listSubscriptions(_input: ListSubscriptionsInput): ListedSub[] {
  const reg = getRegistry()
  const out: ListedSub[] = []
  // Cast the iterator; Registry exposes only get/match/size/add/remove.
  // For listing, expose internal map via a temporary helper.
  for (const s of (reg as unknown as { subs: Map<string, import('../event-protocol/types.js').Sub> }).subs.values()) {
    out.push({
      subId: s.subId,
      filter: s.filter,
      target: s.target,
      mode: s.mode,
      signed: s.signed,
      oneShot: s.oneShot,
      expiresAt: s.expiresAt,
      lastSeenAt: s.lastSeenAt,
      failureCount: s.failureCount,
      status: s.status,
      consumerLabel: s.consumerLabel,
      createdAt: s.createdAt,
    })
  }
  return out
}
```

- [ ] **Step 4: Add iterator on Registry for clean access**

Replace the cast hack: edit `cnk/src/event-protocol/registry.ts`, append to the `Registry` class:

```typescript
  all(): Iterable<Sub> {
    return this.subs.values()
  }
```

Then change `list-subscriptions.ts` to:
```typescript
  for (const s of reg.all()) {
```
and remove the cast.

- [ ] **Step 5: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/subscribe-tool.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 6: Commit**

```bash
git add cnk/src/event-protocol/registry.ts cnk/src/mcp-tools/list-subscriptions.ts cnk/tests/unit/event-protocol/subscribe-tool.test.ts
git commit -m "feat(cnk): mcp__cnk__list_subscriptions + Registry.all() iterator"
```

---

### Task A14: `mcp__cnk__sub_ping` + `mcp__cnk__rotate_signing_key` handlers

**Files:**
- Create: `cnk/src/mcp-tools/sub-ping.ts`
- Create: `cnk/src/mcp-tools/rotate-signing-key.ts`
- Test: `cnk/tests/unit/event-protocol/subscribe-tool.test.ts` (append)

- [ ] **Step 1: Append failing tests**

Append to `cnk/tests/unit/event-protocol/subscribe-tool.test.ts`:

```typescript
import { subPing } from '../../../src/mcp-tools/sub-ping.js'
import { rotateSigningKey } from '../../../src/mcp-tools/rotate-signing-key.js'

describe('mcp__cnk__sub_ping', () => {
  it('refreshes lastSeenAt without delivering', () => {
    const out = subscribe({ filter: "subject = 'p'", target: { kind: 'file', path: '/tmp/p.ndjson' } })
    const before = getRegistry().get(out.subId)!.lastSeenAt
    // Force a measurable timestamp delta.
    const r = subPing({ subId: out.subId })
    expect(r.ok).toBe(true)
    expect(r.lastSeenAt >= before).toBe(true)
  })

  it('returns ok:false on unknown subId', () => {
    expect(subPing({ subId: 'sub_no' }).ok).toBe(false)
  })
})

describe('mcp__cnk__rotate_signing_key', () => {
  it('returns new key + grace window; old key stored in prev field', () => {
    const out = subscribe({ filter: "subject = 'k'", target: { kind: 'file', path: '/tmp/k.ndjson' } })
    const r = rotateSigningKey({ subId: out.subId })
    expect(r.newSigningKey).not.toBe(out.signingKey)
    expect(Date.parse(r.oldKeyValidUntil)).toBeGreaterThan(Date.now())
    const sub = getRegistry().get(out.subId)!
    expect(sub.signingKeyPrev).not.toBeNull()
  })

  it('throws on unknown subId', () => {
    expect(() => rotateSigningKey({ subId: 'sub_no' })).toThrow()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/subscribe-tool.test.ts`
Expected: FAIL — modules not found.

- [ ] **Step 3: Write `sub-ping.ts`**

```typescript
// cnk/src/mcp-tools/sub-ping.ts
import { getRegistry } from '../event-protocol/registry.js'
import { updateLastSeen } from '../event-protocol/sub-store.js'

export interface SubPingInput { subId: string }
export interface SubPingOutput { ok: boolean; lastSeenAt: string }

export function subPing(input: SubPingInput): SubPingOutput {
  const sub = getRegistry().get(input.subId)
  if (sub === undefined) return { ok: false, lastSeenAt: '' }
  const now = new Date().toISOString()
  sub.lastSeenAt = now
  updateLastSeen(input.subId, now, sub.failureCount)
  return { ok: true, lastSeenAt: now }
}
```

- [ ] **Step 4: Write `rotate-signing-key.ts`**

```typescript
// cnk/src/mcp-tools/rotate-signing-key.ts
import { getRegistry } from '../event-protocol/registry.js'
import { rotateKey } from '../event-protocol/sub-store.js'
import { genSigningKey } from '../event-protocol/hmac.js'

const GRACE_MS = 5 * 60_000

export interface RotateSigningKeyInput { subId: string }
export interface RotateSigningKeyOutput { newSigningKey: string; oldKeyValidUntil: string }

export function rotateSigningKey(input: RotateSigningKeyInput): RotateSigningKeyOutput {
  const sub = getRegistry().get(input.subId)
  if (sub === undefined) throw new Error(`unknown subId: ${input.subId}`)
  const oldKey = sub.signingKey
  const newKey = genSigningKey()
  const validUntil = new Date(Date.now() + GRACE_MS).toISOString()
  sub.signingKey = newKey
  sub.signingKeyPrev = oldKey
  sub.signingKeyPrevValidUntil = validUntil
  rotateKey(input.subId, newKey, oldKey, validUntil)
  return {
    newSigningKey: newKey.toString('base64'),
    oldKeyValidUntil: validUntil,
  }
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/subscribe-tool.test.ts`
Expected: PASS (12 tests).

- [ ] **Step 6: Commit**

```bash
git add cnk/src/mcp-tools/sub-ping.ts cnk/src/mcp-tools/rotate-signing-key.ts cnk/tests/unit/event-protocol/subscribe-tool.test.ts
git commit -m "feat(cnk): mcp__cnk__sub_ping + rotate_signing_key handlers (spec §6.4)"
```

---

### Task A15: GC tick — expired + quarantined-stale subs

**Files:**
- Create: `cnk/src/event-protocol/gc.ts`
- Test: `cnk/tests/unit/event-protocol/gc.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/gc.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { _resetRegistryForTests, getRegistry } from '../../../src/event-protocol/registry.js'
import { subscribe } from '../../../src/mcp-tools/subscribe.js'
import { gcTick, _setNowForTests } from '../../../src/event-protocol/gc.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-gc-'))
  process.env.CNK_HOME = cnkHome
  _resetRegistryForTests()
})

afterEach(() => {
  closeDb()
  _resetRegistryForTests()
  _setNowForTests(null)
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('gcTick', () => {
  it('deletes subs whose expiresAt < now', () => {
    subscribe({
      filter: "subject = 'a'",
      target: { kind: 'file', path: '/tmp/a.ndjson' },
      expiresAt: '2000-01-01T00:00:00Z',
    })
    expect(getRegistry().size()).toBe(1)
    gcTick()
    expect(getRegistry().size()).toBe(0)
  })

  it('deletes quarantined subs whose lastSeenAt is > 24h ago', () => {
    const out = subscribe({
      filter: "subject = 'q'",
      target: { kind: 'file', path: '/tmp/q.ndjson' },
    })
    const sub = getRegistry().get(out.subId)!
    sub.status = 'quarantined'
    sub.lastSeenAt = '2000-01-01T00:00:00Z'
    _setNowForTests(Date.now())
    gcTick()
    expect(getRegistry().size()).toBe(0)
  })

  it('keeps active subs with no expiresAt', () => {
    subscribe({ filter: "subject = 'a'", target: { kind: 'file', path: '/tmp/a.ndjson' } })
    gcTick()
    expect(getRegistry().size()).toBe(1)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/gc.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/gc.ts
import { getRegistry } from './registry.js'
import { deleteSub } from './sub-store.js'

const QUARANTINE_TTL_MS = 24 * 60 * 60_000

let _nowOverride: number | null = null

export function _setNowForTests(n: number | null): void { _nowOverride = n }

function now(): number { return _nowOverride ?? Date.now() }

export function gcTick(): void {
  const reg = getRegistry()
  const t = now()
  const toDelete: string[] = []
  for (const s of reg.all()) {
    if (s.expiresAt !== null && Date.parse(s.expiresAt) < t) {
      toDelete.push(s.subId); continue
    }
    if (s.status === 'quarantined' && (t - Date.parse(s.lastSeenAt)) > QUARANTINE_TTL_MS) {
      toDelete.push(s.subId); continue
    }
  }
  for (const id of toDelete) {
    reg.remove(id)
    deleteSub(id)
  }
}

let _gcTimer: NodeJS.Timeout | null = null

export function startGcTick(intervalMs = 60_000): void {
  if (_gcTimer !== null) return
  _gcTimer = setInterval(gcTick, intervalMs).unref()
}

export function stopGcTick(): void {
  if (_gcTimer !== null) {
    clearInterval(_gcTimer)
    _gcTimer = null
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/gc.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/gc.ts cnk/tests/unit/event-protocol/gc.test.ts
git commit -m "feat(cnk): dead-sub GC tick (60s, expired + quarantined-stale) (spec §4.7)"
```

---

### Task A16: Wire new MCP tools into `stdio-server.ts`

**Files:**
- Modify: `cnk/src/stdio-server.ts`
- Test: `cnk/tests/unit/event-protocol/stdio-tools.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/stdio-tools.test.ts
import { describe, it, expect } from 'vitest'

describe('stdio-server tool registration', () => {
  it('exports TOOL_DEFS that include the new event-protocol tools', async () => {
    const mod = await import('../../../src/stdio-server.js') as { TOOL_DEFS: { name: string }[] }
    const names = mod.TOOL_DEFS.map(t => t.name).sort()
    expect(names).toContain('subscribe')
    expect(names).toContain('unsubscribe')
    expect(names).toContain('list_subscriptions')
    expect(names).toContain('sub_ping')
    expect(names).toContain('rotate_signing_key')
    // legacy preserved
    expect(names).toContain('dispatch')
    expect(names).toContain('tail')
    expect(names).toContain('cancel')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/stdio-tools.test.ts`
Expected: FAIL — `TOOL_DEFS` not exported (or names missing).

- [ ] **Step 3: Modify `cnk/src/stdio-server.ts`**

Edit `cnk/src/stdio-server.ts`:

Replace `const TOOL_DEFS = [` with `export const TOOL_DEFS = [`.

Append five new tool defs after the `cancel` def, inside the array:

```typescript
  {
    name: 'subscribe',
    description:
      'Register a persistent subscription for cnk events. Returns subId + signingKey (returned ONCE; persist on caller side). filter is a CESQL-subset string (spec §4.4).',
    inputSchema: {
      type: 'object' as const,
      properties: {
        filter: { type: 'string' },
        target: { type: 'object' },
        mode: { type: 'string', enum: ['structured', 'binary'] },
        signed: { type: 'boolean' },
        oneShot: { type: 'boolean' },
        expiresAt: { type: 'string' },
        consumerLabel: { type: 'string' },
      },
      required: ['filter', 'target'],
    },
  },
  {
    name: 'unsubscribe',
    description: 'Remove a subscription. Returns ok:false on unknown subId.',
    inputSchema: {
      type: 'object' as const,
      properties: { subId: { type: 'string' } },
      required: ['subId'],
    },
  },
  {
    name: 'list_subscriptions',
    description: 'List all active + quarantined subscriptions; signingKey is never returned.',
    inputSchema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'sub_ping',
    description: 'Refresh lastSeenAt for a sub without delivering events. Used by long-lived subscribers to signal liveness.',
    inputSchema: {
      type: 'object' as const,
      properties: { subId: { type: 'string' } },
      required: ['subId'],
    },
  },
  {
    name: 'rotate_signing_key',
    description: 'Issue a new HMAC signing key for a sub; old key remains valid for ~5 minutes (spec §6.4).',
    inputSchema: {
      type: 'object' as const,
      properties: { subId: { type: 'string' } },
      required: ['subId'],
    },
  },
```

Add imports at top of `cnk/src/stdio-server.ts`:

```typescript
import { subscribe, type SubscribeInput } from './mcp-tools/subscribe.js'
import { unsubscribe, type UnsubscribeInput } from './mcp-tools/unsubscribe.js'
import { listSubscriptions, type ListSubscriptionsInput } from './mcp-tools/list-subscriptions.js'
import { subPing, type SubPingInput } from './mcp-tools/sub-ping.js'
import { rotateSigningKey, type RotateSigningKeyInput } from './mcp-tools/rotate-signing-key.js'
import { startGcTick } from './event-protocol/gc.js'
import { getRegistry } from './event-protocol/registry.js'
```

Add five `case` arms to the switch in `setRequestHandler(CallToolRequestSchema, ...)`:

```typescript
        case 'subscribe':
          result = subscribe(input as unknown as SubscribeInput)
          break
        case 'unsubscribe':
          result = unsubscribe(input as unknown as UnsubscribeInput)
          break
        case 'list_subscriptions':
          result = listSubscriptions(input as unknown as ListSubscriptionsInput)
          break
        case 'sub_ping':
          result = subPing(input as unknown as SubPingInput)
          break
        case 'rotate_signing_key':
          result = rotateSigningKey(input as unknown as RotateSigningKeyInput)
          break
```

In `startServer`, after `const server = new Server(...)`, before `server.setRequestHandler(...)`:

```typescript
  // Hydrate registry + start GC tick on server startup.
  getRegistry()  // triggers hydrate via singleton
  startGcTick()
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npm run build && npx vitest run tests/unit/event-protocol/stdio-tools.test.ts`
Expected: PASS (1 test).

- [ ] **Step 5: Run the full suite to confirm no regressions**

Run: `cd cnk && npx vitest run`
Expected: PASS (all existing tests still green; new event-protocol tests count up).

- [ ] **Step 6: Commit**

```bash
git add cnk/src/stdio-server.ts cnk/tests/unit/event-protocol/stdio-tools.test.ts
git commit -m "feat(cnk): wire subscribe/unsubscribe/list/ping/rotate into stdio-server"
```

---

## Phase B — `kind=file` driver + structured CE envelope + terminal events

(Spec phase (b). Adds end-to-end terminal-event delivery via file transport. Phase A's subscribe machinery now actually fires.)

### Task B1: Sequencer — per-subject monotonic counter

**Files:**
- Create: `cnk/src/event-protocol/sequencer.ts`
- Test: `cnk/tests/unit/event-protocol/sequencer.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/sequencer.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { nextSeq, _resetSequencerForTests } from '../../../src/event-protocol/sequencer.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-seq-'))
  process.env.CNK_HOME = cnkHome
  _resetSequencerForTests()
})

afterEach(() => {
  closeDb()
  _resetSequencerForTests()
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('sequencer', () => {
  it('starts at 1 for a new subject', () => {
    expect(nextSeq('abc')).toBe(1)
  })

  it('strictly monotonic per-subject', () => {
    expect(nextSeq('abc')).toBe(1)
    expect(nextSeq('abc')).toBe(2)
    expect(nextSeq('abc')).toBe(3)
  })

  it('per-subject independent', () => {
    expect(nextSeq('abc')).toBe(1)
    expect(nextSeq('xyz')).toBe(1)
    expect(nextSeq('abc')).toBe(2)
  })

  it('rehydrates from sqlite after process restart', () => {
    expect(nextSeq('abc')).toBe(1)
    expect(nextSeq('abc')).toBe(2)
    closeDb()
    _resetSequencerForTests()
    expect(nextSeq('abc')).toBe(3)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/sequencer.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/sequencer.ts
import { openDb } from './sqlite.js'

const _mem = new Map<string, number>()

export function nextSeq(subject: string): number {
  let cur = _mem.get(subject)
  if (cur === undefined) {
    const db = openDb()
    const row = db.prepare(`SELECT last_seq FROM subagent_seq WHERE subject = ?`).get(subject) as { last_seq: number } | undefined
    cur = row?.last_seq ?? 0
  }
  const next = cur + 1
  _mem.set(subject, next)
  const db = openDb()
  db.prepare(`
    INSERT INTO subagent_seq(subject, last_seq) VALUES (?, ?)
    ON CONFLICT(subject) DO UPDATE SET last_seq = excluded.last_seq
  `).run(subject, next)
  return next
}

export function _resetSequencerForTests(): void {
  _mem.clear()
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/sequencer.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/sequencer.ts cnk/tests/unit/event-protocol/sequencer.test.ts
git commit -m "feat(cnk): per-subject monotonic sequencer (spec §7.2)"
```

---

### Task B2: CE 1.0 envelope builder for terminal events

**Files:**
- Create: `cnk/src/event-protocol/envelope.ts`
- Test: `cnk/tests/unit/event-protocol/envelope.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/envelope.test.ts
import { describe, it, expect } from 'vitest'
import { buildTerminalEnvelope } from '../../../src/event-protocol/envelope.js'
import type { AgentEvent } from '../../../src/adapter.js'

describe('buildTerminalEnvelope', () => {
  it('builds CE 1.0 envelope for `done` event', () => {
    const term: AgentEvent = { type: 'done', summary: '11 findings written' }
    const env = buildTerminalEnvelope({
      subagentId: 'cf8187cc-bc4f-4b71-90b0-2bd922959b88',
      agent: 'claude-code',
      terminalEvent: term,
      tokenUsage: { inputTokens: 6, outputTokens: 28951, cacheReadTokens: 51435, cacheCreate5m: 88244, cacheCreate1h: 0 },
      wallMs: 600000,
      parentContext: { harness: 'claude-code', sessionId: '55eb86d4-c830-4070-b153-045e51d04e79', callId: 'toolu_01ABC' },
      sequence: 47,
    })
    expect(env.specversion).toBe('1.0')
    expect(env.id).toMatch(/^[0-9A-Z]{26}$/)
    expect(env.source).toBe('cnk://localhost/runtime/cnk/subagent/cf8187cc-bc4f-4b71-90b0-2bd922959b88')
    expect(env.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(env.subject).toBe('cf8187cc-bc4f-4b71-90b0-2bd922959b88')
    expect(env.dataschema).toBe('https://schemas.cnk.dev/subagent.terminal.v1.json')
    expect(env.protocolversion).toBe('1')
    expect(env.runtime).toBe('cnk')
    expect(env.agent).toBe('claude-code')
    expect(env.sequence).toBe('47')
    expect(env.data).toMatchObject({
      terminal: 'done',
      summary: '11 findings written',
      wallMs: 600000,
    })
    expect(env.data['tokenUsage']).toEqual({
      inputTokens: 6, outputTokens: 28951, cacheReadTokens: 51435, cacheCreate5m: 88244, cacheCreate1h: 0,
    })
    expect(env.data['parentContext']).toMatchObject({ harness: 'claude-code', sessionId: '55eb86d4-c830-4070-b153-045e51d04e79' })
  })

  it('error event maps to terminal:"error" + errorMessage', () => {
    const term: AgentEvent = { type: 'error', kind: 'unknown', message: 'invalid_request', retryable: false }
    const env = buildTerminalEnvelope({
      subagentId: '00000000-0000-4000-8000-000000000000',
      agent: 'claude-code',
      terminalEvent: term,
      tokenUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreate5m: 0, cacheCreate1h: 0 },
      wallMs: 1234,
      parentContext: {},
      sequence: 1,
    })
    expect(env.data['terminal']).toBe('error')
    expect(env.data['errorMessage']).toBe('invalid_request')
  })

  it('agent_init_failed event maps to terminal:"error"', () => {
    const term: AgentEvent = { type: 'agent_init_failed', reason: 'auth' }
    const env = buildTerminalEnvelope({
      subagentId: '00000000-0000-4000-8000-000000000000',
      agent: 'gemini',
      terminalEvent: term,
      tokenUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreate5m: 0, cacheCreate1h: 0 },
      wallMs: 100,
      parentContext: {},
      sequence: 1,
    })
    expect(env.data['terminal']).toBe('error')
    expect(env.data['errorMessage']).toBe('auth')
  })

  it('time is RFC3339 UTC with millisecond precision', () => {
    const env = buildTerminalEnvelope({
      subagentId: '00000000-0000-4000-8000-000000000000',
      agent: 'opencode',
      terminalEvent: { type: 'done', summary: 'ok' },
      tokenUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreate5m: 0, cacheCreate1h: 0 },
      wallMs: 0,
      parentContext: {},
      sequence: 1,
    })
    expect(env.time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/envelope.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/envelope.ts
import { ulid } from 'ulid'
import type { AgentEvent } from '../adapter.js'
import type { CEEnvelope } from './types.js'

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreate5m: number
  cacheCreate1h: number
}

export interface ParentContext {
  harness?: string
  sessionId?: string
  threadId?: string
  callId?: string
  [k: string]: unknown
}

export interface BuildTerminalArgs {
  subagentId: string
  agent: string
  terminalEvent: Extract<AgentEvent, { type: 'done' | 'error' | 'agent_init_failed' }>
  tokenUsage: TokenUsage
  wallMs: number
  parentContext: ParentContext
  sequence: number
  resultRef?: string
}

export function buildTerminalEnvelope(a: BuildTerminalArgs): CEEnvelope {
  let terminal: 'done' | 'error' | 'cancelled' | 'timeout'
  let summary = ''
  let errorMessage: string | undefined
  if (a.terminalEvent.type === 'done') {
    terminal = 'done'
    summary = a.terminalEvent.summary
  } else if (a.terminalEvent.type === 'error') {
    terminal = 'error'
    errorMessage = a.terminalEvent.message
    summary = a.terminalEvent.message.slice(0, 2048)
  } else {
    terminal = 'error'
    errorMessage = a.terminalEvent.reason
    summary = a.terminalEvent.reason.slice(0, 2048)
  }

  const data: Record<string, unknown> = {
    terminal,
    summary,
    tokenUsage: a.tokenUsage,
    wallMs: a.wallMs,
  }
  if (errorMessage !== undefined) data['errorMessage'] = errorMessage
  if (a.resultRef !== undefined) data['resultRef'] = a.resultRef
  if (Object.keys(a.parentContext).length > 0) data['parentContext'] = a.parentContext

  return {
    specversion: '1.0',
    id: ulid(),
    source: `cnk://localhost/runtime/cnk/subagent/${a.subagentId}`,
    type: 'dev.cnk.subagent.terminal.v1',
    subject: a.subagentId,
    time: new Date().toISOString(),
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1',
    runtime: 'cnk',
    agent: a.agent,
    sequence: String(a.sequence),
    data,
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/envelope.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/envelope.ts cnk/tests/unit/event-protocol/envelope.test.ts
git commit -m "feat(cnk): CE 1.0 terminal envelope builder (spec §2.6 + §3.2)"
```

---

### Task B3: JSONL CE-event store

**Files:**
- Create: `cnk/src/event-protocol/jsonl-events.ts`
- Test: `cnk/tests/unit/event-protocol/jsonl-events.test.ts`

(Lives at `~/.cnk/events/<subagentId>.jsonl`; deliberately separate from the legacy `~/.cnk/subagents/<id>.jsonl` written by `subagent-store.ts` so the two formats don't collide.)

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/jsonl-events.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { appendCEEvent, eventsPath } from '../../../src/event-protocol/jsonl-events.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

let cnkHome: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-jsonl-events-'))
  process.env.CNK_HOME = cnkHome
})

afterEach(() => {
  rmSync(cnkHome, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

function envFor(subject: string, seq: number): CEEnvelope {
  return {
    specversion: '1.0', id: `id-${seq}`,
    source: `cnk://localhost/runtime/cnk/subagent/${subject}`,
    type: 'dev.cnk.subagent.terminal.v1', subject,
    time: '2026-05-08T00:00:00.000Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
    sequence: String(seq),
    data: { terminal: 'done', summary: 'x', tokenUsage: {}, wallMs: 0 },
  }
}

describe('jsonl-events', () => {
  it('appends one CE envelope per line', () => {
    appendCEEvent(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    appendCEEvent(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 2))
    const text = readFileSync(eventsPath('cf8187cc-bc4f-4b71-90b0-2bd922959b88'), 'utf8')
    const lines = text.split('\n').filter(l => l.length > 0)
    expect(lines.length).toBe(2)
    const parsed1 = JSON.parse(lines[0]!) as CEEnvelope
    expect(parsed1.sequence).toBe('1')
  })

  it('eventsPath rejects non-UUID subject', () => {
    expect(() => eventsPath('not-a-uuid')).toThrow()
  })

  it('default home falls back to ~/.cnk when CNK_HOME unset', () => {
    delete process.env.CNK_HOME
    const p = eventsPath('cf8187cc-bc4f-4b71-90b0-2bd922959b88')
    expect(p.startsWith(join(homedir(), '.cnk', 'events'))).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/jsonl-events.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/jsonl-events.ts
import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { CEEnvelope } from './types.js'

const SUBAGENT_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function home(): string {
  return process.env.CNK_HOME ?? join(homedir(), '.cnk')
}

function eventsDir(): string {
  return join(home(), 'events')
}

export function eventsPath(subagentId: string): string {
  if (!SUBAGENT_ID_RE.test(subagentId)) {
    throw new Error(`invalid subagentId: ${JSON.stringify(subagentId.slice(0, 64))}`)
  }
  return join(eventsDir(), `${subagentId}.jsonl`)
}

export function appendCEEvent(env: CEEnvelope): void {
  mkdirSync(eventsDir(), { recursive: true })
  const line = JSON.stringify(env) + '\n'
  appendFileSync(eventsPath(env.subject), line, 'utf8')
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/jsonl-events.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/jsonl-events.ts cnk/tests/unit/event-protocol/jsonl-events.test.ts
git commit -m "feat(cnk): durable JSONL CE-event store (spec §7.4)"
```

---

### Task B4: `kind=file` driver

**Files:**
- Create: `cnk/src/event-protocol/drivers/file.ts`
- Test: `cnk/tests/unit/event-protocol/file-driver.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/file-driver.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileDriver } from '../../../src/event-protocol/drivers/file.js'
import type { CEEnvelope, SigBundle } from '../../../src/event-protocol/types.js'

let work: string

beforeEach(() => { work = mkdtempSync(join(tmpdir(), 'cnk-file-drv-')) })
afterEach(() => { rmSync(work, { recursive: true, force: true }) })

function env(): CEEnvelope {
  return {
    specversion: '1.0', id: 'id1',
    source: 'cnk://localhost/runtime/cnk/subagent/abc',
    type: 'dev.cnk.subagent.terminal.v1', subject: 'abc',
    time: '2026-05-08T00:00:00.000Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
    sequence: '1', data: { terminal: 'done', summary: 'x' },
  }
}

describe('fileDriver', () => {
  it('appends one NDJSON line per call (unsigned)', async () => {
    const path = join(work, 'out.ndjson')
    await fileDriver({ kind: 'file', path }, env(), undefined)
    await fileDriver({ kind: 'file', path }, { ...env(), id: 'id2', sequence: '2' }, undefined)
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean)
    expect(lines.length).toBe(2)
    expect(JSON.parse(lines[0]!).id).toBe('id1')
    expect(JSON.parse(lines[1]!).id).toBe('id2')
  })

  it('wraps in signature envelope when sig provided', async () => {
    const path = join(work, 'out2.ndjson')
    const sig: SigBundle = { signature: 'sha256=abc', nonce: '01HXY', timestamp: '2026-05-08T00:00:00Z' }
    await fileDriver({ kind: 'file', path }, env(), sig)
    const line = readFileSync(path, 'utf8').trim()
    const parsed = JSON.parse(line)
    expect(parsed.signature).toBe('sha256=abc')
    expect(parsed.nonce).toBe('01HXY')
    expect(parsed.event.id).toBe('id1')
  })

  it('throws on unwritable path', async () => {
    const path = join(work, 'no-such-dir', 'file.ndjson')
    await expect(fileDriver({ kind: 'file', path }, env(), undefined)).rejects.toThrow()
  })

  it('throws on permission-denied path', async () => {
    const denied = join(work, 'denied')
    require('node:fs').writeFileSync(denied, '')
    chmodSync(denied, 0o400)
    try {
      await expect(fileDriver({ kind: 'file', path: denied }, env(), undefined)).rejects.toThrow()
    } finally {
      chmodSync(denied, 0o600)
    }
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/file-driver.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/drivers/file.ts
import { open } from 'node:fs/promises'
import type { CEEnvelope, NotifyTarget, SigBundle } from '../types.js'

export async function fileDriver(
  target: Extract<NotifyTarget, { kind: 'file' }>,
  env: CEEnvelope,
  sig: SigBundle | undefined,
): Promise<void> {
  const payload = sig
    ? JSON.stringify({ signature: sig.signature, nonce: sig.nonce, timestamp: sig.timestamp, event: env })
    : JSON.stringify(env)
  const fd = await open(target.path, 'a')
  try {
    await fd.write(payload + '\n')
  } finally {
    await fd.close()
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/file-driver.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/drivers/file.ts cnk/tests/unit/event-protocol/file-driver.test.ts
git commit -m "feat(cnk): kind=file driver (spec §5.2)"
```

---

### Task B5: Pubsub queue with overflow tracking

**Files:**
- Create: `cnk/src/event-protocol/pubsub.ts`
- Test: `cnk/tests/unit/event-protocol/pubsub.test.ts`

(Pubsub is a thin in-proc bounded queue per subject. The MVP broker in Task B6 emits synchronously and bypasses pubsub. Phase G wires pubsub into the broker so synthetic `subagent.dropped.v1` events can be emitted on overflow. Shipping the class now keeps the dependency graph aligned with spec §1.2 architecture.)

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/pubsub.test.ts
import { describe, it, expect, beforeEach } from 'vitest'
import { Pubsub } from '../../../src/event-protocol/pubsub.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

function envFor(subject: string, seq: number): CEEnvelope {
  return {
    specversion: '1.0', id: `id-${seq}`,
    source: `cnk://localhost/runtime/cnk/subagent/${subject}`,
    type: 'dev.cnk.subagent.terminal.v1', subject,
    time: '2026-05-08T00:00:00.000Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
    sequence: String(seq), data: {},
  }
}

let pubsub: Pubsub

beforeEach(() => { pubsub = new Pubsub({ maxDepth: 3 }) })

describe('Pubsub', () => {
  it('publish + drain returns events in FIFO order', () => {
    pubsub.publish(envFor('a', 1))
    pubsub.publish(envFor('a', 2))
    const drained = pubsub.drain('a')
    expect(drained.map(e => e.sequence)).toEqual(['1', '2'])
  })

  it('drain on unknown subject returns []', () => {
    expect(pubsub.drain('zzz')).toEqual([])
  })

  it('overflow drops oldest + tracks dropped sequences', () => {
    pubsub.publish(envFor('a', 1))
    pubsub.publish(envFor('a', 2))
    pubsub.publish(envFor('a', 3))
    pubsub.publish(envFor('a', 4)) // forces drop of 1
    const dropped = pubsub.takeDroppedSeqs('a')
    expect(dropped).toEqual([1])
    const drained = pubsub.drain('a')
    expect(drained.map(e => e.sequence)).toEqual(['2', '3', '4'])
  })

  it('takeDroppedSeqs clears the dropped set', () => {
    pubsub.publish(envFor('a', 1))
    pubsub.publish(envFor('a', 2))
    pubsub.publish(envFor('a', 3))
    pubsub.publish(envFor('a', 4))
    expect(pubsub.takeDroppedSeqs('a').length).toBe(1)
    expect(pubsub.takeDroppedSeqs('a')).toEqual([])
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/pubsub.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/pubsub.ts
import type { CEEnvelope } from './types.js'

export interface PubsubOptions { maxDepth: number }

export class Pubsub {
  private queues = new Map<string, CEEnvelope[]>()
  private dropped = new Map<string, Set<number>>()
  constructor(private opts: PubsubOptions) {}

  publish(env: CEEnvelope): void {
    let q = this.queues.get(env.subject)
    if (q === undefined) { q = []; this.queues.set(env.subject, q) }
    q.push(env)
    while (q.length > this.opts.maxDepth) {
      const evicted = q.shift()!
      let d = this.dropped.get(env.subject)
      if (d === undefined) { d = new Set(); this.dropped.set(env.subject, d) }
      d.add(Number(evicted.sequence))
    }
  }

  drain(subject: string): CEEnvelope[] {
    const q = this.queues.get(subject)
    if (q === undefined) return []
    this.queues.delete(subject)
    return q
  }

  takeDroppedSeqs(subject: string): number[] {
    const d = this.dropped.get(subject)
    if (d === undefined) return []
    this.dropped.delete(subject)
    return [...d].sort((a, b) => a - b)
  }
}

let _singleton: Pubsub | null = null

export function getPubsub(): Pubsub {
  if (_singleton === null) {
    const max = Number(process.env.CNK_PUBSUB_MAX_DEPTH ?? '1000')
    _singleton = new Pubsub({ maxDepth: max })
  }
  return _singleton
}

export function _resetPubsubForTests(): void { _singleton = null }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/pubsub.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/pubsub.ts cnk/tests/unit/event-protocol/pubsub.test.ts
git commit -m "feat(cnk): bounded in-proc pubsub with overflow tracking (spec §1.2 + §7.7)"
```

---

### Task B6: Broker — JSONL-first emit + fan-out

**Files:**
- Create: `cnk/src/event-protocol/broker.ts`
- Test: `cnk/tests/unit/event-protocol/broker.test.ts`

(MVP broker only supports `kind=file`. `kind=exec` wires in Task C3. `kind=fifo` and `kind=http` are post-MVP.)

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/broker.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { _resetRegistryForTests, getRegistry } from '../../../src/event-protocol/registry.js'
import { subscribe } from '../../../src/mcp-tools/subscribe.js'
import { emit } from '../../../src/event-protocol/broker.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

let cnkHome: string
let work: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-broker-'))
  work = mkdtempSync(join(tmpdir(), 'cnk-broker-out-'))
  process.env.CNK_HOME = cnkHome
  _resetRegistryForTests()
})

afterEach(() => {
  closeDb()
  _resetRegistryForTests()
  rmSync(cnkHome, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

function envFor(subject: string, seq: number): CEEnvelope {
  return {
    specversion: '1.0', id: `id-${seq}`,
    source: `cnk://localhost/runtime/cnk/subagent/${subject}`,
    type: 'dev.cnk.subagent.terminal.v1', subject,
    time: '2026-05-08T00:00:00.000Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
    sequence: String(seq),
    data: { terminal: 'done', summary: 'x', tokenUsage: {}, wallMs: 0 },
  }
}

describe('broker.emit', () => {
  it('writes JSONL durably AND fans out to matching file subs', async () => {
    const path = join(work, 'a.ndjson')
    subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path } })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    const jsonlPath = join(cnkHome, 'events', 'cf8187cc-bc4f-4b71-90b0-2bd922959b88.jsonl')
    const jsonl = readFileSync(jsonlPath, 'utf8').trim().split('\n')
    expect(jsonl.length).toBe(1)
    const out = readFileSync(path, 'utf8').trim().split('\n')
    expect(out.length).toBe(1)
    expect(JSON.parse(out[0]!).id).toBe('id-1')
  })

  it('non-matching sub does not get the event', async () => {
    const matching = join(work, 'm.ndjson')
    const other = join(work, 'o.ndjson')
    subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path: matching } })
    subscribe({ filter: "subject = '11111111-1111-4111-8111-111111111111'", target: { kind: 'file', path: other } })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    expect(readFileSync(matching, 'utf8').length).toBeGreaterThan(0)
    expect(() => readFileSync(other, 'utf8')).toThrow()  // file never created
  })

  it('writes JSONL even with zero matching subs', async () => {
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    const jsonlPath = join(cnkHome, 'events', 'cf8187cc-bc4f-4b71-90b0-2bd922959b88.jsonl')
    expect(readFileSync(jsonlPath, 'utf8').length).toBeGreaterThan(0)
  })

  it('failed driver bumps failureCount; 3 failures → quarantine', async () => {
    const badPath = join(work, 'no-dir-here', 'x.ndjson')
    const out = subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path: badPath } })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 2))
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 3))
    const sub = getRegistry().get(out.subId)!
    expect(sub.status).toBe('quarantined')
  })

  it('one slow/failing sub does not block fast ones', async () => {
    const fast = join(work, 'fast.ndjson')
    const bad = join(work, 'no-dir', 'x.ndjson')
    subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path: fast } })
    subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path: bad } })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    expect(readFileSync(fast, 'utf8').length).toBeGreaterThan(0)
  })

  it('oneShot sub is removed after first matching delivery', async () => {
    const path = join(work, 'one.ndjson')
    const out = subscribe({ filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'", target: { kind: 'file', path }, oneShot: true })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    expect(getRegistry().get(out.subId)).toBeUndefined()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/broker.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/broker.ts
import { appendCEEvent } from './jsonl-events.js'
import { getRegistry } from './registry.js'
import { fileDriver } from './drivers/file.js'
import { quarantine, updateLastSeen, deleteSub, upsertSeq } from './sub-store.js'
import type { CEEnvelope, Sub } from './types.js'

const FAILURE_QUARANTINE_THRESHOLD = 3
const PER_DRIVER_TIMEOUT_MS = 10_000

function withTimeout<T>(ms: number, p: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`driver timeout after ${ms}ms`)), ms)
    p.then(v => { clearTimeout(t); resolve(v) }, e => { clearTimeout(t); reject(e) })
  })
}

async function deliver(sub: Sub, env: CEEnvelope): Promise<void> {
  // Phase B: file only. Phase C task C3 extends this to dispatch exec + signed.
  if (sub.target.kind === 'file') {
    return fileDriver(sub.target, env, undefined)
  }
  throw new Error(`unsupported transport kind in Phase B: ${sub.target.kind}`)
}

export async function emit(env: CEEnvelope): Promise<void> {
  // Durable JSONL FIRST (spec §7.4 invariant).
  appendCEEvent(env)

  const reg = getRegistry()
  const matched = reg.match(env)
  if (matched.length === 0) return

  const results = await Promise.allSettled(
    matched.map(s => withTimeout(PER_DRIVER_TIMEOUT_MS, deliver(s, env)))
  )

  const now = new Date().toISOString()
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!
    const sub = matched[i]!
    if (r.status === 'fulfilled') {
      sub.failureCount = 0
      sub.lastSeenAt = now
      sub.lastSeqByObject.set(env.subject, Number(env.sequence))
      updateLastSeen(sub.subId, now, 0)
      upsertSeq(sub.subId, env.subject, Number(env.sequence))
      if (sub.oneShot) {
        reg.remove(sub.subId)
        deleteSub(sub.subId)
      }
    } else {
      sub.failureCount += 1
      updateLastSeen(sub.subId, sub.lastSeenAt, sub.failureCount)
      if (sub.failureCount >= FAILURE_QUARANTINE_THRESHOLD) {
        sub.status = 'quarantined'
        quarantine(sub.subId)
      }
    }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/broker.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/broker.ts cnk/tests/unit/event-protocol/broker.test.ts
git commit -m "feat(cnk): event broker — JSONL-first emit + fan-out + quarantine (spec §1.3 + §5.6)"
```

---

### Task B7: Dispatch — accept `notify[]` + `parentContext`, desugar to transient subs

**Files:**
- Modify: `cnk/src/tools/dispatch.ts`
- Modify: `cnk/src/stdio-server.ts` (extend dispatch tool inputSchema)
- Test: `cnk/tests/unit/event-protocol/dispatch-notify.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/dispatch-notify.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../../src/event-protocol/sqlite.js'
import { _resetRegistryForTests, getRegistry } from '../../../src/event-protocol/registry.js'
import { dispatch, _resetTerminalEmittedForTests } from '../../../src/tools/dispatch.js'
import { _resetForTests as resetSubagentStore } from '../../../src/subagent-store.js'

let cnkHome: string
let work: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-disp-notify-'))
  work = mkdtempSync(join(tmpdir(), 'cnk-disp-out-'))
  process.env.CNK_HOME = cnkHome
  _resetRegistryForTests()
  _resetTerminalEmittedForTests()
  resetSubagentStore()
})

afterEach(() => {
  closeDb()
  _resetRegistryForTests()
  _resetTerminalEmittedForTests()
  resetSubagentStore()
  rmSync(cnkHome, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('dispatch with notify[]', () => {
  it('creates one transient sub per notify[] entry, oneShot:true, filtered to subagentId+terminal', async () => {
    const out = dispatch({
      intent: 'do nothing',
      agent: 'mock',
      notify: [
        { kind: 'file', path: join(work, 'a.ndjson') },
        { kind: 'file', path: join(work, 'b.ndjson') },
      ],
      parentContext: { harness: 'claude-code', sessionId: 's1' },
    })
    expect(getRegistry().size()).toBe(2)
    const all = [...getRegistry().all()]
    expect(all[0]!.oneShot).toBe(true)
    expect(all[0]!.filter).toContain(out.subagentId)
    expect(all[0]!.filter).toContain('dev.cnk.subagent.terminal.v1')
  })

  it('terminal event reaches both notify[] subs as CE envelopes; legacy JSONL still written', async () => {
    const out = dispatch({
      intent: 'do nothing',
      agent: 'mock',
      notify: [{ kind: 'file', path: join(work, 'a.ndjson') }],
      parentContext: { harness: 'claude-code', sessionId: 's1' },
    })
    // mock adapter emits done synchronously; await microtasks
    await new Promise(resolve => setTimeout(resolve, 50))
    const aOut = readFileSync(join(work, 'a.ndjson'), 'utf8').trim().split('\n')
    expect(aOut.length).toBe(1)
    const env = JSON.parse(aOut[0]!)
    expect(env.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(env.subject).toBe(out.subagentId)
    expect(env.data.parentContext.harness).toBe('claude-code')
    // Legacy JSONL is also still written
    expect(existsSync(join(cnkHome, 'subagents', `${out.subagentId}.jsonl`))).toBe(true)
  })

  it('oneShot sub is removed from registry after terminal fires', async () => {
    dispatch({
      intent: 'do nothing',
      agent: 'mock',
      notify: [{ kind: 'file', path: join(work, 'a.ndjson') }],
    })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(getRegistry().size()).toBe(0)
  })

  it('omitting notify[] does not create transient subs', () => {
    dispatch({ intent: 'do nothing', agent: 'mock' })
    expect(getRegistry().size()).toBe(0)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/dispatch-notify.test.ts`
Expected: FAIL — `dispatch` does not accept `notify` / `parentContext`.

- [ ] **Step 3: Modify `cnk/src/tools/dispatch.ts`**

Add imports near the top:

```typescript
import { ulid } from 'ulid'
import { getRegistry } from '../event-protocol/registry.js'
import { insertSub } from '../event-protocol/sub-store.js'
import { genSigningKey } from '../event-protocol/hmac.js'
import { parse } from '../event-protocol/cesql/parser.js'
import { buildTerminalEnvelope, type ParentContext, type TokenUsage } from '../event-protocol/envelope.js'
import { nextSeq } from '../event-protocol/sequencer.js'
import { emit } from '../event-protocol/broker.js'
import type { NotifyTarget, Sub } from '../event-protocol/types.js'
```

Extend `DispatchInput`:

```typescript
export interface DispatchInput {
  intent: string
  agent: AdapterName
  model?: string
  cwd?: string
  permissionMode?: 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions'
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  /** Per-dispatch transient subscriptions; spec §4.3. */
  notify?: NotifyTarget[]
  /** Opaque object echoed back into terminal envelope; spec §3.2. */
  parentContext?: ParentContext
  _adapterOptions?: GetAdapterOptions
}
```

Add a helper above the `dispatch` function:

```typescript
function createTransientSubs(subagentId: string, notify: NotifyTarget[]): void {
  const reg = getRegistry()
  for (const target of notify) {
    const filter = `subject = '${subagentId}' AND type = 'dev.cnk.subagent.terminal.v1'`
    const subId = `sub_${ulid()}`
    const now = new Date().toISOString()
    const sub: Sub = {
      subId,
      filter,
      filterAST: parse(filter),
      target,
      mode: 'structured',
      signed: false,
      oneShot: true,
      signingKey: genSigningKey(),
      signingKeyPrev: null,
      signingKeyPrevValidUntil: null,
      expiresAt: null,
      lastSeenAt: now,
      lastSeqByObject: new Map(),
      failureCount: 0,
      status: 'active',
      consumerLabel: `transient:${subagentId}`,
      createdAt: now,
    }
    insertSub(sub)
    reg.add(sub)
  }
}
```

Inside `dispatch(...)`, immediately after `appendEvent(subagentId, { type: 'subagent_started', ... })` succeeds, add:

```typescript
  if (input.notify !== undefined && input.notify.length > 0) {
    createTransientSubs(subagentId, input.notify)
  }
```

Inside the detached pump, accumulate token usage + walltime so the terminal envelope can include them. Add this state at the top of the IIFE:

```typescript
    const startedAt = Date.now()
    const tokenUsage: TokenUsage = {
      inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreate5m: 0, cacheCreate1h: 0,
    }
```

Inside the `for await` loop, before the existing terminal-detection block, add a usage accumulator:

```typescript
        if (evt.type === 'usage') {
          tokenUsage.inputTokens += evt.inputTokens ?? 0
          tokenUsage.outputTokens += evt.outputTokens ?? 0
          tokenUsage.cacheReadTokens += evt.cachedTokens ?? 0
          tokenUsage.cacheCreate5m += evt.ephemeral5mInputTokens ?? 0
          tokenUsage.cacheCreate1h += evt.ephemeral1hInputTokens ?? 0
        }
```

Add a helper for emitting the CE terminal envelope. Place above `dispatch`:

```typescript
async function emitTerminalEnvelope(
  subagentId: string,
  agent: string,
  terminalEvent: Extract<import('../adapter.js').AgentEvent, { type: 'done' | 'error' | 'agent_init_failed' }>,
  tokenUsage: TokenUsage,
  startedAt: number,
  parentContext: ParentContext | undefined,
): Promise<void> {
  const env = buildTerminalEnvelope({
    subagentId,
    agent,
    terminalEvent,
    tokenUsage,
    wallMs: Date.now() - startedAt,
    parentContext: parentContext ?? {},
    sequence: nextSeq(subagentId),
  })
  try {
    await emit(env)
  } catch (err) {
    console.error('event-protocol emit failed', err)
  }
}
```

Inside the detached pump, when a terminal event is detected (the `if (evt.type === 'done' || evt.type === 'error' || evt.type === 'agent_init_failed')` branch), AFTER `appendEvent` succeeds, call:

```typescript
          await emitTerminalEnvelope(subagentId, input.agent, evt, tokenUsage, startedAt, input.parentContext)
```

In the `catch (err)` arm of the pump (the synthetic terminal), AFTER `appendEvent` succeeds, also emit:

```typescript
          await emitTerminalEnvelope(
            subagentId,
            input.agent,
            { type: 'error', kind: 'unknown', message: err instanceof Error ? err.message : String(err), retryable: false },
            tokenUsage,
            startedAt,
            input.parentContext,
          )
```

- [ ] **Step 4: Modify `cnk/src/stdio-server.ts` dispatch tool inputSchema**

Add `notify` + `parentContext` to the `dispatch` tool definition's `properties`:

```typescript
        notify: {
          type: 'array',
          description: 'Per-dispatch transient subscriptions; each entry creates a oneShot sub for terminal events of this subagent.',
          items: { type: 'object' },
        },
        parentContext: {
          type: 'object',
          description: 'Opaque metadata echoed back in the terminal CE envelope; commonly { harness, sessionId, callId }.',
        },
```

- [ ] **Step 5: Run test to verify it passes**

Run: `cd cnk && npm run build && npx vitest run tests/unit/event-protocol/dispatch-notify.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 6: Run full suite (regression check)**

Run: `cd cnk && npx vitest run`
Expected: PASS — every existing test still green.

- [ ] **Step 7: Commit**

```bash
git add cnk/src/tools/dispatch.ts cnk/src/stdio-server.ts cnk/tests/unit/event-protocol/dispatch-notify.test.ts
git commit -m "feat(cnk): dispatch.notify[] + parentContext → transient subs + CE terminal emit (spec §4.3)"
```

---

### Task B8: Publish `subagent.terminal.v1` JSON Schema

**Files:**
- Create: `cnk/schemas/subagent.terminal.v1.json`
- Modify: `cnk/package.json` (publishConfig — keep `cnk/schemas/**` shipped via `files`)
- Test: `cnk/tests/unit/event-protocol/schema-presence.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/schema-presence.test.ts
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

describe('subagent.terminal.v1 schema', () => {
  it('exists at cnk/schemas/subagent.terminal.v1.json', () => {
    const text = readFileSync(join(__dirname, '../../../schemas/subagent.terminal.v1.json'), 'utf8')
    const json = JSON.parse(text) as Record<string, unknown>
    expect(json.$id).toBe('https://schemas.cnk.dev/subagent.terminal.v1.json')
    expect(json.title).toBe('subagent.terminal v1')
    expect((json as { required?: string[] }).required).toContain('terminal')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/schema-presence.test.ts`
Expected: FAIL — file does not exist.

- [ ] **Step 3: Create the schema file**

Write `cnk/schemas/subagent.terminal.v1.json` with the schema body verbatim from spec §3.2:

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
    "errorMessage": { "type": "string" },
    "resultRef":    { "type": "string", "format": "uri" },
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

- [ ] **Step 4: Add `schemas/**` to `cnk/package.json` `files`**

Open `cnk/package.json`. If a `files` field is absent, add:

```json
  "files": ["dist", "schemas"],
```

If it already exists, append `"schemas"` to the array.

- [ ] **Step 5: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/schema-presence.test.ts`
Expected: PASS (1 test).

- [ ] **Step 6: Commit**

```bash
git add cnk/schemas/subagent.terminal.v1.json cnk/package.json cnk/tests/unit/event-protocol/schema-presence.test.ts
git commit -m "feat(cnk): publish subagent.terminal.v1 JSON Schema (spec §3.2)"
```

---

### Task B9: End-to-end Phase-B integration test (mock agent)

**Files:**
- Create: `cnk/tests/integration/phase-b-e2e.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/integration/phase-b-e2e.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../src/event-protocol/sqlite.js'
import { _resetRegistryForTests } from '../../src/event-protocol/registry.js'
import { dispatch, _resetTerminalEmittedForTests } from '../../src/tools/dispatch.js'
import { _resetForTests as resetSubagentStore } from '../../src/subagent-store.js'

let cnkHome: string
let work: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-phase-b-'))
  work = mkdtempSync(join(tmpdir(), 'cnk-phase-b-out-'))
  process.env.CNK_HOME = cnkHome
  _resetRegistryForTests()
  _resetTerminalEmittedForTests()
  resetSubagentStore()
})

afterEach(() => {
  closeDb()
  _resetRegistryForTests()
  _resetTerminalEmittedForTests()
  resetSubagentStore()
  rmSync(cnkHome, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

describe('Phase B end-to-end (mock adapter, file transport)', () => {
  it('dispatch → mock done → 2 file subs each receive one CE terminal envelope', async () => {
    const aPath = join(work, 'a.ndjson')
    const bPath = join(work, 'b.ndjson')
    const out = dispatch({
      intent: 'mvp smoke',
      agent: 'mock',
      notify: [
        { kind: 'file', path: aPath },
        { kind: 'file', path: bPath },
      ],
      parentContext: { harness: 'claude-code', sessionId: 'sess-1', callId: 'toolu_1' },
    })
    await new Promise(resolve => setTimeout(resolve, 100))
    const a = JSON.parse(readFileSync(aPath, 'utf8').trim())
    const b = JSON.parse(readFileSync(bPath, 'utf8').trim())
    expect(a.specversion).toBe('1.0')
    expect(b.specversion).toBe('1.0')
    expect(a.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(a.subject).toBe(out.subagentId)
    expect(a.data.terminal).toBe('done')
    expect(a.data.parentContext).toMatchObject({ harness: 'claude-code', sessionId: 'sess-1', callId: 'toolu_1' })
    expect(a.data.tokenUsage).toMatchObject({ inputTokens: 0, outputTokens: 0 })
    expect(a.data.wallMs).toBeGreaterThanOrEqual(0)
    expect(a.sequence).toBe('1')
    // Durable JSONL exists too
    const eventsJsonl = join(cnkHome, 'events', `${out.subagentId}.jsonl`)
    expect(existsSync(eventsJsonl)).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/integration/phase-b-e2e.test.ts`
Expected: PASS already if Tasks B1–B8 are correct; FAIL only if integration boundaries leaked.

If it passes, that's the green-bar handoff to Phase C — proceed.

- [ ] **Step 3: Commit**

```bash
git add cnk/tests/integration/phase-b-e2e.test.ts
git commit -m "test(cnk): Phase B end-to-end — dispatch → mock done → 2 file subs receive CE terminal"
```

---

## Phase C — `kind=exec` driver + HMAC sign opt-in + reference `cc-notify` shim

(Spec phase (c). Adds the second transport. Closes the MVP gate from spec §10.2.)

### Task C1: HMAC envelope signing

**Files:**
- Modify: `cnk/src/event-protocol/hmac.ts` (add `signEnvelope`)
- Test: `cnk/tests/unit/event-protocol/hmac.test.ts` (append)

- [ ] **Step 1: Append failing tests**

Append to `cnk/tests/unit/event-protocol/hmac.test.ts`:

```typescript
import { signEnvelope, verifyEnvelope } from '../../../src/event-protocol/hmac.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

const env: CEEnvelope = {
  specversion: '1.0', id: 'id1',
  source: 'cnk://localhost/runtime/cnk/subagent/abc',
  type: 'dev.cnk.subagent.terminal.v1', subject: 'abc',
  time: '2026-05-08T00:00:00.000Z',
  datacontenttype: 'application/json',
  dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
  protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
  sequence: '1', data: { terminal: 'done', summary: 'x' },
}

describe('signEnvelope / verifyEnvelope', () => {
  it('produces signature, nonce, timestamp; round-trips via verify with same key', async () => {
    const key = Buffer.from('a'.repeat(48))
    const sig = await signEnvelope(key, env)
    expect(sig.signature.startsWith('sha256=')).toBe(true)
    expect(sig.nonce).toMatch(/^[0-9A-Z]{26}$/)
    const ok = verifyEnvelope([key], sig.signature, sig.nonce, sig.timestamp, env)
    expect(ok.ok).toBe(true)
  })

  it('verify fails with wrong key', async () => {
    const k1 = Buffer.from('a'.repeat(48))
    const k2 = Buffer.from('b'.repeat(48))
    const sig = await signEnvelope(k1, env)
    const r = verifyEnvelope([k2], sig.signature, sig.nonce, sig.timestamp, env)
    expect(r.ok).toBe(false)
    if (r.ok) throw new Error('shape')
    expect(r.reason).toBe('bad_signature')
  })

  it('verify fails on tampered body', async () => {
    const key = Buffer.from('a'.repeat(48))
    const sig = await signEnvelope(key, env)
    const tampered = { ...env, data: { ...env.data, summary: 'tampered' } }
    const r = verifyEnvelope([key], sig.signature, sig.nonce, sig.timestamp, tampered)
    expect(r.ok).toBe(false)
  })

  it('verify fails on stale timestamp', async () => {
    const key = Buffer.from('a'.repeat(48))
    const sig = await signEnvelope(key, env)
    const stale = '2000-01-01T00:00:00.000Z'
    const r = verifyEnvelope([key], sig.signature, sig.nonce, stale, env)
    expect(r.ok).toBe(false)
    if (r.ok) throw new Error('shape')
    expect(r.reason).toBe('timestamp_outside_window')
  })

  it('rotation grace: verify accepts either current or prev key', async () => {
    const cur = Buffer.from('a'.repeat(48))
    const prev = Buffer.from('b'.repeat(48))
    const sig = await signEnvelope(prev, env)
    const r = verifyEnvelope([cur, prev], sig.signature, sig.nonce, sig.timestamp, env)
    expect(r.ok).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/hmac.test.ts`
Expected: FAIL — `signEnvelope`/`verifyEnvelope` not exported.

- [ ] **Step 3: Append to `cnk/src/event-protocol/hmac.ts`**

```typescript
import { createHmac, timingSafeEqual } from 'node:crypto'
import { ulid } from 'ulid'
import type { CEEnvelope, SigBundle } from './types.js'

const TIMESTAMP_SKEW_MS = 5 * 60_000

export async function signEnvelope(signingKey: Buffer, envelope: CEEnvelope): Promise<SigBundle> {
  const nonce = ulid()
  const timestamp = new Date().toISOString()
  const body = canonicalize(envelope)
  const mac = createHmac('sha256', signingKey)
  mac.update(timestamp)
  mac.update('\n')
  mac.update(nonce)
  mac.update('\n')
  mac.update(body)
  return {
    signature: `sha256=${mac.digest('hex')}`,
    nonce,
    timestamp,
  }
}

export type VerifyResult = { ok: true } | { ok: false; reason: string }

export function verifyEnvelope(
  signingKeys: Buffer[],
  signatureHeader: string,
  nonce: string,
  timestamp: string,
  envelope: CEEnvelope,
): VerifyResult {
  const tsMs = Date.parse(timestamp)
  if (!Number.isFinite(tsMs)) return { ok: false, reason: 'bad_timestamp_format' }
  if (Math.abs(Date.now() - tsMs) > TIMESTAMP_SKEW_MS) return { ok: false, reason: 'timestamp_outside_window' }
  if (!signatureHeader.startsWith('sha256=')) return { ok: false, reason: 'bad_signature_format' }
  const expectedHex = signatureHeader.slice(7)
  if (expectedHex.length === 0) return { ok: false, reason: 'bad_signature_format' }
  const expectedBuf = Buffer.from(expectedHex, 'hex')
  const body = canonicalize(envelope)
  for (const key of signingKeys) {
    const mac = createHmac('sha256', key)
    mac.update(timestamp)
    mac.update('\n')
    mac.update(nonce)
    mac.update('\n')
    mac.update(body)
    const computed = mac.digest()
    if (computed.length === expectedBuf.length && timingSafeEqual(computed, expectedBuf)) {
      return { ok: true }
    }
  }
  return { ok: false, reason: 'bad_signature' }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/hmac.test.ts`
Expected: PASS (10 tests).

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/hmac.ts cnk/tests/unit/event-protocol/hmac.test.ts
git commit -m "feat(cnk): hmac sign + verify envelope (spec §6.3 + §6.5)"
```

---

### Task C2: `kind=exec` driver

**Files:**
- Create: `cnk/src/event-protocol/drivers/exec.ts`
- Test: `cnk/tests/unit/event-protocol/exec-driver.test.ts`

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/unit/event-protocol/exec-driver.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, chmodSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execDriver } from '../../../src/event-protocol/drivers/exec.js'
import type { CEEnvelope } from '../../../src/event-protocol/types.js'

let work: string

beforeEach(() => { work = mkdtempSync(join(tmpdir(), 'cnk-exec-drv-')) })
afterEach(() => { rmSync(work, { recursive: true, force: true }) })

function env(): CEEnvelope {
  return {
    specversion: '1.0', id: 'id1',
    source: 'cnk://localhost/runtime/cnk/subagent/abc',
    type: 'dev.cnk.subagent.terminal.v1', subject: 'abc',
    time: '2026-05-08T00:00:00.000Z',
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
    sequence: '1', data: { terminal: 'done', summary: 'hello' },
  }
}

function makeShim(name: string, body: string): string {
  const path = join(work, name)
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`, 'utf8')
  chmodSync(path, 0o755)
  return path
}

describe('execDriver', () => {
  it('writes envelope to child stdin; child sees CNK_* env vars', async () => {
    const out = join(work, 'received.json')
    const cmd = makeShim('echo.sh', `cat > "${out}"; echo "$CNK_SUBAGENT_ID|$CNK_PROTOCOL_VERSION|$CNK_EVENT_TYPE|$CNK_SEQUENCE" >> "${out}.env"`)
    await execDriver({ kind: 'exec', cmd }, env(), undefined)
    const stdin = readFileSync(out, 'utf8')
    expect(JSON.parse(stdin).id).toBe('id1')
    const envline = readFileSync(`${out}.env`, 'utf8').trim()
    expect(envline).toBe('abc|1|dev.cnk.subagent.terminal.v1|1')
  })

  it('signed-mode adds CNK_SIGNATURE / CNK_NONCE / CNK_TIMESTAMP', async () => {
    const out = join(work, 'sig.env')
    const cmd = makeShim('sig.sh', `echo "$CNK_SIGNATURE|$CNK_NONCE|$CNK_TIMESTAMP" > "${out}"; cat > /dev/null`)
    await execDriver({ kind: 'exec', cmd }, env(), { signature: 'sha256=abc', nonce: '01HXY', timestamp: '2026-05-08T00:00:00Z' })
    const text = readFileSync(out, 'utf8').trim()
    expect(text).toBe('sha256=abc|01HXY|2026-05-08T00:00:00Z')
  })

  it('throws on non-zero exit and surfaces stderr', async () => {
    const cmd = makeShim('fail.sh', 'echo "boom" >&2; cat > /dev/null; exit 7')
    await expect(execDriver({ kind: 'exec', cmd }, env(), undefined)).rejects.toThrow(/boom|exit/i)
  })

  it('times out and SIGKILLs hung child', async () => {
    const cmd = makeShim('hang.sh', 'sleep 30')
    await expect(execDriver({ kind: 'exec', cmd, args: [] }, env(), undefined)).rejects.toThrow(/timeout|killed/i)
  }, 10_000)

  it('does not invoke a shell — args do not expand', async () => {
    const out = join(work, 'arg.txt')
    // If the driver ran via shell, $(date) would expand; with execve it stays literal.
    const cmd = makeShim('arg.sh', `echo "$1" > "${out}"; cat > /dev/null`)
    await execDriver({ kind: 'exec', cmd, args: ['$(date)'] }, env(), undefined)
    expect(readFileSync(out, 'utf8').trim()).toBe('$(date)')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/exec-driver.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```typescript
// cnk/src/event-protocol/drivers/exec.ts
import { spawn } from 'node:child_process'
import type { CEEnvelope, NotifyTarget, SigBundle } from '../types.js'

const EXEC_TIMEOUT_MS = 5_000
const EXEC_KILL_GRACE_MS = 1_000

export class ExecError extends Error {
  constructor(public exitCode: number, public stderr: string) {
    super(`exec exited ${exitCode}: ${stderr.slice(0, 256)}`)
  }
}

export async function execDriver(
  target: Extract<NotifyTarget, { kind: 'exec' }>,
  env: CEEnvelope,
  sig: SigBundle | undefined,
): Promise<void> {
  const childEnv: Record<string, string> = {
    ...process.env as Record<string, string>,
    ...(target.env ?? {}),
    CNK_PROTOCOL_VERSION: '1',
    CNK_SUBAGENT_ID: env.subject,
    CNK_EVENT_TYPE: env.type,
    CNK_SEQUENCE: env.sequence,
  }
  if (sig !== undefined) {
    childEnv['CNK_SIGNATURE'] = sig.signature
    childEnv['CNK_NONCE'] = sig.nonce
    childEnv['CNK_TIMESTAMP'] = sig.timestamp
  }

  return await new Promise<void>((resolve, reject) => {
    const child = spawn(target.cmd, target.args ?? [], {
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stderr = ''
    let killed = false
    const sigtermTimer = setTimeout(() => {
      killed = true
      child.kill('SIGTERM')
      setTimeout(() => { try { child.kill('SIGKILL') } catch { /* ignore */ } }, EXEC_KILL_GRACE_MS)
    }, EXEC_TIMEOUT_MS)
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    child.on('error', err => { clearTimeout(sigtermTimer); reject(err) })
    child.on('exit', (code, signal) => {
      clearTimeout(sigtermTimer)
      if (killed) return reject(new Error(`exec timeout after ${EXEC_TIMEOUT_MS}ms (signal=${signal ?? 'none'})`))
      if (code === 0) return resolve()
      reject(new ExecError(code ?? -1, stderr))
    })
    try {
      child.stdin.write(JSON.stringify(env))
      child.stdin.end()
    } catch (err) {
      reject(err)
    }
  })
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/exec-driver.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/drivers/exec.ts cnk/tests/unit/event-protocol/exec-driver.test.ts
git commit -m "feat(cnk): kind=exec driver — spawn + stdin envelope + CNK_* env (spec §5.4)"
```

---

### Task C3: Wire exec + signed delivery into broker

**Files:**
- Modify: `cnk/src/event-protocol/broker.ts`
- Test: `cnk/tests/unit/event-protocol/broker.test.ts` (append)

- [ ] **Step 1: Append failing tests**

Append to `cnk/tests/unit/event-protocol/broker.test.ts`:

```typescript
import { writeFileSync, chmodSync } from 'node:fs'
import { signEnvelope, verifyEnvelope } from '../../../src/event-protocol/hmac.js'

describe('broker — exec + signed', () => {
  it('emits to a kind=exec sub via execDriver', async () => {
    const out = join(work, 'exec-recv.json')
    const cmd = join(work, 'echo.sh')
    writeFileSync(cmd, `#!/usr/bin/env bash\ncat > "${out}"\n`, 'utf8')
    chmodSync(cmd, 0o755)
    subscribe({
      filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'",
      target: { kind: 'exec', cmd },
    })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    expect(readFileSync(out, 'utf8').length).toBeGreaterThan(0)
  })

  it('signed sub receives a signed envelope verifiable with its key', async () => {
    const fileOut = join(work, 'signed-out.ndjson')
    const r = subscribe({
      filter: "subject = 'cf8187cc-bc4f-4b71-90b0-2bd922959b88'",
      target: { kind: 'file', path: fileOut },
      signed: true,
    })
    await emit(envFor('cf8187cc-bc4f-4b71-90b0-2bd922959b88', 1))
    const line = readFileSync(fileOut, 'utf8').trim()
    const parsed = JSON.parse(line)
    expect(parsed.signature).toMatch(/^sha256=/)
    expect(parsed.event.id).toBe('id-1')
    const key = Buffer.from(r.signingKey, 'base64')
    const v = verifyEnvelope([key], parsed.signature, parsed.nonce, parsed.timestamp, parsed.event)
    expect(v.ok).toBe(true)
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/broker.test.ts -t "broker — exec"`
Expected: FAIL — broker rejects exec target.

- [ ] **Step 3: Update `cnk/src/event-protocol/broker.ts`**

Replace the `deliver` function with:

```typescript
import { fileDriver } from './drivers/file.js'
import { execDriver } from './drivers/exec.js'
import { signEnvelope } from './hmac.js'

async function deliver(sub: Sub, env: CEEnvelope): Promise<void> {
  const sig = sub.signed ? await signEnvelope(sub.signingKey, env) : undefined
  if (sub.target.kind === 'file') return fileDriver(sub.target, env, sig)
  if (sub.target.kind === 'exec') return execDriver(sub.target, env, sig)
  throw new Error(`unsupported transport kind in MVP: ${sub.target.kind}`)
}
```

Remove the now-stale top-of-file `import { fileDriver } from './drivers/file.js'` if duplicated.

- [ ] **Step 4: Run tests**

Run: `cd cnk && npx vitest run tests/unit/event-protocol/broker.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 5: Commit**

```bash
git add cnk/src/event-protocol/broker.ts cnk/tests/unit/event-protocol/broker.test.ts
git commit -m "feat(cnk): broker dispatches exec + applies HMAC sign when sub.signed"
```

---

### Task C4: `cc-notify` reference shim package

**Files:**
- Create: `tools/cc-notify/package.json`
- Create: `tools/cc-notify/tsconfig.json`
- Create: `tools/cc-notify/src/main.ts`
- Create: `tools/cc-notify/tests/main.test.ts`
- Create: `tools/cc-notify/.gitignore`

(Separate npm package, not part of `@cnk/relay`. Lives in `tools/` so the cnk dist stays lean. Reads CE envelope from stdin; reads `CNK_INBOX` env var for output dir; appends to `<inbox>/<sessionId>/<callId>.json`. Verifies HMAC iff `CNK_SIGNATURE` is set.)

- [ ] **Step 1: Create `tools/cc-notify/package.json`**

```json
{
  "name": "@cnk/cc-notify",
  "version": "0.0.1",
  "private": true,
  "description": "Reference shim binary for cnk's kind=exec subscriber transport",
  "type": "module",
  "main": "./dist/main.js",
  "bin": { "cc-notify": "./dist/main.js" },
  "scripts": {
    "build": "tsc",
    "test": "vitest run"
  },
  "dependencies": {},
  "devDependencies": {
    "@types/node": "^22.0.0",
    "typescript": "^5.6.0",
    "vitest": "^4.1.0"
  }
}
```

- [ ] **Step 2: Create `tools/cc-notify/tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ES2022",
    "moduleResolution": "bundler",
    "outDir": "./dist",
    "rootDir": "./src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "declaration": false,
    "sourceMap": true,
    "resolveJsonModule": true,
    "noEmitOnError": true
  },
  "include": ["src/**/*"]
}
```

- [ ] **Step 3: Create `tools/cc-notify/.gitignore`**

```
dist/
node_modules/
```

- [ ] **Step 4: Write the failing test**

```typescript
// tools/cc-notify/tests/main.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleEnvelope } from '../src/main.js'

let inbox: string

beforeEach(() => { inbox = mkdtempSync(join(tmpdir(), 'cc-notify-')) })
afterEach(() => { rmSync(inbox, { recursive: true, force: true }) })

const baseEnv = {
  specversion: '1.0', id: 'id1',
  source: 'cnk://localhost/runtime/cnk/subagent/abc',
  type: 'dev.cnk.subagent.terminal.v1', subject: 'abc',
  time: '2026-05-08T00:00:00Z',
  datacontenttype: 'application/json',
  dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
  protocolversion: '1', runtime: 'cnk', agent: 'claude-code',
  sequence: '1',
  data: {
    terminal: 'done', summary: 'ok', tokenUsage: {}, wallMs: 0,
    parentContext: { harness: 'claude-code', sessionId: 'sess1', callId: 'call1' },
  },
}

describe('cc-notify shim', () => {
  it('writes envelope to <inbox>/<sessionId>/<callId>.json', () => {
    handleEnvelope(baseEnv, { CNK_INBOX: inbox })
    const written = readFileSync(join(inbox, 'sess1', 'call1.json'), 'utf8')
    expect(JSON.parse(written).id).toBe('id1')
  })

  it('falls back to <inbox>/orphans/<id>.json when sessionId / callId absent', () => {
    const env = { ...baseEnv, data: { terminal: 'done' } }
    handleEnvelope(env, { CNK_INBOX: inbox })
    const written = readFileSync(join(inbox, 'orphans', 'id1.json'), 'utf8')
    expect(JSON.parse(written).id).toBe('id1')
  })

  it('exits non-zero (throws) when CNK_INBOX is missing', () => {
    expect(() => handleEnvelope(baseEnv, {})).toThrow(/CNK_INBOX/)
  })
})
```

- [ ] **Step 5: Write `tools/cc-notify/src/main.ts`**

```typescript
#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { stdin } from 'node:process'

interface CEEnvelope {
  id: string
  type: string
  subject: string
  data?: { parentContext?: { sessionId?: string; callId?: string } }
}

export function handleEnvelope(env: CEEnvelope, vars: Record<string, string | undefined>): void {
  const inbox = vars['CNK_INBOX']
  if (inbox === undefined || inbox.length === 0) throw new Error('CNK_INBOX is required')
  const pc = env.data?.parentContext
  const sessionId = pc?.sessionId
  const callId = pc?.callId
  let outPath: string
  if (sessionId !== undefined && callId !== undefined) {
    outPath = join(inbox, sessionId, `${callId}.json`)
  } else {
    outPath = join(inbox, 'orphans', `${env.id}.json`)
  }
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, JSON.stringify(env, null, 2), 'utf8')
}

async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of stdin) chunks.push(typeof c === 'string' ? Buffer.from(c) : c)
  return Buffer.concat(chunks).toString('utf8')
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void (async () => {
    try {
      const text = await readAllStdin()
      const env = JSON.parse(text) as CEEnvelope
      handleEnvelope(env, process.env)
    } catch (err) {
      process.stderr.write(String(err instanceof Error ? err.message : err) + '\n')
      process.exit(1)
    }
  })()
}
```

- [ ] **Step 6: Install + build cc-notify**

```bash
cd tools/cc-notify && npm install && npm run build
```

- [ ] **Step 7: Run test to verify it passes**

Run: `cd tools/cc-notify && npx vitest run`
Expected: PASS (3 tests).

- [ ] **Step 8: Commit**

```bash
git add tools/cc-notify/package.json tools/cc-notify/tsconfig.json tools/cc-notify/.gitignore tools/cc-notify/src/main.ts tools/cc-notify/tests/main.test.ts tools/cc-notify/package-lock.json
git commit -m "feat(cc-notify): reference shim binary for cnk kind=exec transport"
```

---

### Task C5: MVP gate — end-to-end integration test

**Files:**
- Create: `cnk/tests/integration/event-protocol-mvp.test.ts`

(This is the spec §10.2 MVP gate test: dispatch → `notify[]` with file + exec entries → both fire → JSONL has terminal event.)

- [ ] **Step 1: Write the failing test**

```typescript
// cnk/tests/integration/event-protocol-mvp.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, chmodSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb } from '../../src/event-protocol/sqlite.js'
import { _resetRegistryForTests } from '../../src/event-protocol/registry.js'
import { dispatch, _resetTerminalEmittedForTests } from '../../src/tools/dispatch.js'
import { _resetForTests as resetSubagentStore } from '../../src/subagent-store.js'

let cnkHome: string
let work: string
let inbox: string

beforeEach(() => {
  cnkHome = mkdtempSync(join(tmpdir(), 'cnk-mvp-'))
  work = mkdtempSync(join(tmpdir(), 'cnk-mvp-out-'))
  inbox = mkdtempSync(join(tmpdir(), 'cnk-mvp-inbox-'))
  process.env.CNK_HOME = cnkHome
  _resetRegistryForTests()
  _resetTerminalEmittedForTests()
  resetSubagentStore()
})

afterEach(() => {
  closeDb()
  _resetRegistryForTests()
  _resetTerminalEmittedForTests()
  resetSubagentStore()
  rmSync(cnkHome, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
  rmSync(inbox, { recursive: true, force: true })
  delete process.env.CNK_HOME
})

function makeShim(name: string, body: string): string {
  const path = join(work, name)
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`, 'utf8')
  chmodSync(path, 0o755)
  return path
}

describe('Event Protocol MVP gate (spec §10.2)', () => {
  it('dispatch with notify[file, exec] — both fire and JSONL has terminal event', async () => {
    const filePath = join(work, 'a.ndjson')
    const execShim = makeShim('cc-notify-mvp.sh', `mkdir -p "$CNK_INBOX/${'$'}{$:-orphans}"; cat > "$CNK_INBOX/orphans/$CNK_SEQUENCE.json"`)
    const out = dispatch({
      intent: 'mvp gate',
      agent: 'mock',
      notify: [
        { kind: 'file', path: filePath },
        { kind: 'exec', cmd: execShim, env: { CNK_INBOX: inbox } },
      ],
      parentContext: { harness: 'claude-code', sessionId: 'sess-mvp', callId: 'tool-mvp' },
    })
    await new Promise(resolve => setTimeout(resolve, 200))

    // (1) file sub got the CE envelope
    const fileText = readFileSync(filePath, 'utf8').trim()
    const fileEnv = JSON.parse(fileText)
    expect(fileEnv.type).toBe('dev.cnk.subagent.terminal.v1')
    expect(fileEnv.subject).toBe(out.subagentId)
    expect(fileEnv.data.terminal).toBe('done')

    // (2) exec sub got the CE envelope
    const orphans = readdirSync(join(inbox, 'orphans'))
    expect(orphans.length).toBe(1)
    const execText = readFileSync(join(inbox, 'orphans', orphans[0]!), 'utf8').trim()
    const execEnv = JSON.parse(execText)
    expect(execEnv.subject).toBe(out.subagentId)
    expect(execEnv.data.terminal).toBe('done')

    // (3) durable JSONL has the terminal event
    const jsonl = readFileSync(join(cnkHome, 'events', `${out.subagentId}.jsonl`), 'utf8').trim().split('\n')
    expect(jsonl.length).toBe(1)
    expect(JSON.parse(jsonl[0]!).type).toBe('dev.cnk.subagent.terminal.v1')
  })
})
```

- [ ] **Step 2: Run test**

Run: `cd cnk && npx vitest run tests/integration/event-protocol-mvp.test.ts`
Expected: PASS (1 test).

If it fails on the exec arm, double-check that Phase B's broker `deliver` dispatches `kind=exec` via dynamic import of `./drivers/exec.js` (Task B6 step 3).

- [ ] **Step 3: Run the entire test suite for regression**

Run: `cd cnk && npm run build && npx vitest run`
Expected: PASS — every prior test plus the new event-protocol tests stay green.

- [ ] **Step 4: Commit**

```bash
git add cnk/tests/integration/event-protocol-mvp.test.ts
git commit -m "test(cnk): MVP gate — dispatch+notify[file,exec] both fire + JSONL has terminal (spec §10.2)"
```

---

### Task C6: Document MVP completion + flag follow-up plans

**Files:**
- Create: `docs/superpowers/plans/2026-05-08-cnk-event-protocol-mvp.followups.md`

(One-pager listing the post-MVP plans to write next, so the next implementer sees the trail.)

- [ ] **Step 1: Write the followups doc**

```markdown
# cnk Event Protocol — Post-MVP follow-ups

After the MVP plan (`2026-05-08-cnk-event-protocol-mvp.md`) lands, write the following plans in this order:

1. **`...-phase-d-http.md`** — `kind=http` driver, structured + binary modes, mandatory HMAC for cross-host, redirect handling, status-code map. Spec §5.5 + §6.2.
2. **`...-phase-e-progress.md`** — `subagent.progress.v1` events, tool-boundary instrumentation in adapters, heartbeat scheduler, `progressMode` per-dispatch knob. Spec §3.3 + §3.5.
3. **`...-phase-f-fifo.md`** — `kind=fifo` driver, PIPE_BUF compliance, EPIPE handling, summary truncation + resultRef substitution. Spec §5.3 + §5.7.
4. **`...-phase-g-replay.md`** — `subagent.dropped.v1` synthetic events, pubsub overflow handling, `startFromSeq` + `includeReplay` in subscribe, JSONL truncation handling. Spec §3.4 + §4.8 + §7.6 + §7.7.
5. **`...-phase-h-conformance.md`** — `@chanakya/event-watcher` TS SDK, `@chanakya/event-protocol-tests` conformance runner, JSON Schemas published. Spec §8.
6. **`...-phase-i-tail-deprecation.md`** — Mark `mcp__cnk__tail` deprecated in MCP tool description, document migration path to subscribe + watcher SDK, remove in v2 cycle. Spec §10.1.

Each phase is separable + shippable per spec §10.1.
```

- [ ] **Step 2: Commit**

```bash
git add docs/superpowers/plans/2026-05-08-cnk-event-protocol-mvp.followups.md
git commit -m "docs(cnk): post-MVP follow-up plans roadmap"
```

---

## Self-Review

### Spec coverage

Each spec section the MVP touches is implemented by at least one task. Items deferred to post-MVP plans are flagged below.

| Spec section | Tasks |
|---|---|
| §1.2 Components — Adapter, pubsub, broker, registry, drivers, subscribers | A8, B5 (pubsub class only; not wired), B6, B4, C2 |
| §1.3 Data flow (single event) — JSONL first, then match, then fan-out | B6 |
| §1.4 Failure isolation — `Promise.allSettled`, per-driver timeout, no producer block | B6 |
| §2.2–§2.4 CE 1.0 envelope mandatory + extension attrs | B2 |
| §2.6 Structured-mode envelope | B2 |
| §3.1 Lifecycle invariants — sequence per subject, terminal=last | B1, B7 |
| §3.2 `subagent.terminal.v1` data schema | B2, B8 |
| §4.1 MCP tool surface (`subscribe`/`unsubscribe`/`list_subscriptions`/`sub_ping`/`rotate_signing_key`) | A11–A14, A16 |
| §4.2 NotifyTarget shape | A2, A11 (validateTarget) |
| §4.3 Per-dispatch `notify[]` → transient subs | B7 |
| §4.4 CESQL-subset filter — `=`, `<>`, `<`, `<=`, `>`, `>=`, `IN`, `LIKE`, `EXISTS`, `AND`/`OR`/`NOT`, parens | A4, A5, A6 |
| §4.5 Sub object + AST cache | A2, A11 |
| §4.6 sqlite schema — subscriptions + subscription_seq + subagent_seq | A3 |
| §4.7 Subscription lifecycle — quarantine + GC | A15, B6 |
| §5.2 `kind=file` driver — append-only NDJSON, HMAC wrapper opt | B4 |
| §5.4 `kind=exec` driver — no shell, env vars, timeout, signal | C2 |
| §5.6 Driver fan-out concurrency — `Promise.allSettled` + per-driver timeout | B6 |
| §6.1 Threat model — FS ACL trust on `~/.cnk/cnk.db` (mode 0600) | A3 |
| §6.3 HMAC sign protocol — canonical JSON, HMAC-SHA-256, nonce, timestamp | A10, C1 |
| §6.4 Key rotation — old key valid 5min grace | A14 |
| §6.5 Subscriber-side verification reference | C1 |
| §6.6 Key zeroing on unsubscribe | A7 (deleteSub), A2 (Sub) |
| §7.2 Sequencing — strictly monotonic per subject, sqlite-rehydrated | B1 |
| §7.4 JSONL writer ordering — JSONL append BEFORE fan-out | B3, B6 |
| §10.2 MVP gate test (single integration test) | C5 |
| §10.3 Cleanup — delete `docs/event-protocol-plan.md` | already done in branch creation commit |

**Deferred to post-MVP plans (out of scope here):**
- `kind=fifo` (§5.3), `kind=http` (§5.5), `kind=ws/grpc/nats/kafka` (§5.8)
- `subagent.progress.v1` + heartbeat + `progressMode` (§3.3, §3.5)
- `subagent.dropped.v1` + pubsub overflow + JSONL truncation + replay (§3.4, §4.8, §7.6, §7.7)
- Watcher SDK + conformance suite (§8)
- `tail` deprecation (§10.1 phase i)

### Placeholder scan

No `TBD`, `TODO`, `implement later`, `Add appropriate error handling`, `Similar to Task N`, or stub-only steps. Every code step shows the actual code; every test step shows the actual assertions; every commit step shows the actual command.

### Type consistency check

- `Sub` shape declared in `cnk/src/event-protocol/types.ts` (Task A2). Used by sub-store (A7), registry (A8), gc (A15), broker (B6) with the same field names and types throughout.
- `CEEnvelope` declared once in A2; used by envelope.ts (B2), jsonl-events.ts (B3), drivers (B4, C2), broker (B6, C3), hmac (C1) — same `id`, `subject`, `sequence`, `data` fields throughout.
- `NotifyTarget` declared once in A2; used by validateTarget (A11), drivers (B4, C2), dispatch (B7).
- `SigBundle` declared once in A2; produced by `signEnvelope` (C1); consumed by `fileDriver` (B4) and `execDriver` (C2).
- MCP tool names match across stdio-server (A16) and the test in A16: `subscribe` / `unsubscribe` / `list_subscriptions` / `sub_ping` / `rotate_signing_key`. Lower snake_case to match existing `dispatch` / `tail` / `cancel`.
- `signEnvelope` signature `(key: Buffer, env: CEEnvelope) => Promise<SigBundle>` consistent between hmac.ts (C1) and broker.ts (C3).

### Failure-mode pre-check (executor reading this plan)

- **Task B6 broker.ts uses dynamic dispatch:** Phase B's broker imports `fileDriver` only. Phase C task C3 changes the broker to also dispatch `execDriver` and call `signEnvelope`. Tests in B6 only exercise the file path — they pass on the file-only broker. Tests in C3 then exercise exec + signed.
- **`mock` adapter emits `done`** (verified: `cnk/src/adapters/mock.ts:31` ships the default sequence ending in `{ type: 'done', summary: 'mock done' }`). The Phase B + MVP integration tests rely on this.
- **Existing dispatch test invariants** (`cnk/tests/unit/dispatch-cancel.test.ts`, `cnk/tests/unit/subagent-store-c1c2.test.ts`, `cnk/tests/dispatch.audit.test.ts`) must remain green after the dispatch.ts edits in Task B7. Step 6 of B7 runs the full suite.
- **`process.env.CNK_HOME` isolation** — every event-protocol test sets and cleans `CNK_HOME` per spec dir. Important: `closeDb()` on tear-down so the next test re-opens against the new tmp dir, otherwise the singleton `_db` retains a handle to the stale path.

---

## Execution Handoff

**Plan complete and saved to `docs/superpowers/plans/2026-05-08-cnk-event-protocol-mvp.md`. Two execution options:**

**1. Subagent-Driven (recommended)** — Dispatch a fresh subagent per task, review between tasks, fast iteration. Resilient to per-task context bloat.

**2. Inline Execution** — Execute tasks in this session via `superpowers:executing-plans`, batched checkpoints for review. Higher-throughput when context fits.

**Which approach?**
