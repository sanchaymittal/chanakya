# AGENTS.md — cnk coding-agent contract

This file is the single contract for AI coding agents working in this
repository. It supersedes the deleted `CLAUDE.md` and `GEMINI.md`.

## Repo shape

`chanakya` is the repo/origin-story name. The public product is `cnk`:
a provider-agnostic aggregator for coding-agent adapters with model selection
per provider. Any parent harness can spawn another coding agent as an
ephemeral subagent using that provider's native auth and subscription. The
repo is an npm workspace:

- `packages/daemon/` — daemon + thin CLI + MCP shim + integrated OpenTUI TUI.
  `cnk` with no args opens the TUI; `cnk tui` does the same; `cnkcli` is
  only an alias to the same binary. The TUI is k9s-for-cnk: bottom-anchored
  composer, bounded inline LiveTail of the selected subagent's events,
  2-row statusline, modal AgentPicker (Tab to open), slash commands
  (`/codingagent`, `/dispatch`, `/cancel`, `/help`, `/quit`). It is a
  read+write client of the cnk daemon (UDS-RPC `dispatch` / `cancel`) plus
  `fs.watch` on `~/.cnk/subagents/<id>.jsonl`. It auto-spawns the daemon on
  launch. Zero LLM tokens are charged for the TUI itself.
  **Runtime: Bun ≥1.3.0** — `@opentui/core` ships native Zig bindings via
  FFI which Node `--experimental-ffi` does not support in Node 24.
  **The cnk daemon also runs under Bun ≥1.3.** `cnk-notify` stays on Node ≥20.
- `packages/notify/` — `cnk-notify` CLI shim for `kind=exec` subscriber transport

The root workspace remains `private: true`; publishable workspace packages are
scoped under `@sanchaymittal/cnk*` with real release versions. The public CLI
package is `@sanchaymittal/cnk` and exposes `cnk` plus compatibility alias
`cnkcli`.

## Where to add code

- New cnk feature → `packages/daemon/src/...`
- New adapter → `packages/adapters/src/adapters/<name>.ts` + register in
  `packages/adapters/src/adapters/index.ts`. CLI/MCP/TUI adapter enums are
  derived from `SUPPORTED_ADAPTERS`; search for adapter names anyway to catch
  docs, tests, golden output, and provider-specific notes. Adapter default
  models, effort routing, and manual-only pins live only in
  `packages/adapters/src/adapters/catalog.ts`; regenerate
  `docs/model-catalog.md` after catalog edits.
- New CLI subcommand → `packages/daemon/src/cli/<name>.ts` + register in
  `packages/daemon/src/cli.ts`
- New cnkcli slash command → `packages/daemon/src/tui/slash/handlers.ts`
  switch arm. Should compose existing daemon RPCs; cnkcli adds no new
  daemon capability (parity with the CLI/MCP shim).
- New cnkcli UI component → `packages/daemon/src/tui/ui/<Component>.tsx`
  (OpenTUI + React; lowercase JSX `<box>` / `<text>`). If the component
  registers `useKeyboard`, gate it via a `disabled` prop early-return OR
  ensure its keybindings don't overlap with sibling components — App
  and Composer both register `useKeyboard` and `useKeyboard` is broadcast
  in `@opentui/react` (every active handler fires per keypress, same as
  Ink's `useInput`). Pattern in App.tsx: ↑/↓ owned by Composer for
  history cycle; sidebar subagent nav uses Ctrl-N / Ctrl-P (no overlap).
  See PR #411 (Ink-era) + PR #420 review for the bug class and fix.
- New transport for `cnk sub create --kind <kind>` → extend
  `packages/daemon/src/mcp-tools/subscribe.ts` validator + add a delivery path
- Cross-cutting helper used by multiple packages → propose a new package
  under `packages/<name>/` rather than reaching across paths

## Daemon discipline

cnk is daemon-first. The CLI and MCP shim are thin proxies over the same
UDS-RPC daemon. Don't add features to one surface without the other —
behavior parity is enforced.

- **Ephemeral subagents**: a dispatched agent starts with one bounded task,
  uses its provider-native memory/auth, emits structured events, and exits.
  Do not assume persistent chat state across dispatches.
- **Notify-default**: register a `NotifyTarget`
  (`{kind: 'file'|'exec', path|cmd, args?}`) per dispatch. Polling via `tail`
  is for streaming, not terminal-event detection.
- **Provider-native auth**: each adapter reads its provider's home dir
  (`~/.claude/`, `~/.codex/`, `~/.gemini/`, etc). cnk holds no API keys.

## Storage — JSONL append-only logs

The cnk daemon uses **no SQLite**. All persistent state is JSONL append-only
logs with in-memory projections and threshold-driven snapshots. No
`better-sqlite3` or `proper-lockfile` dependencies exist anywhere in the
codebase.

### Store lifecycle

Call `bootStores()` before any store access; call `closeStores()` on shutdown.
Both are exported from `packages/event/src/event-protocol/registry.ts` and the
workspace package `@sanchaymittal/cnk-event`.

```ts
import { bootStores, closeStores } from '@sanchaymittal/cnk-event'

await bootStores()   // replays all 4 JSONL logs; initialises projections
// ... daemon work ...
await closeStores()  // flushes, releases file handles
```

### Store accessors

All three store accessors throw if `bootStores()` has not run:

| Accessor | Type | File |
|---|---|---|
| `getSubStore()` | `SubStore` | `~/.cnk/subs.jsonl` + `subs.snap.json` |
| `getSeqStore()` | `SeqStore` | `~/.cnk/sub-seqs.jsonl` + `subject-seqs.jsonl` + snaps |
| `getPidStore()` | `PidStore` | `~/.cnk/pids.jsonl` + `pids.snap.json` |

Mutations go through store methods (e.g. `getSubStore().create(...)`) — never
write to the JSONL files directly. The `Compactor` runs inline after mutations;
it is threshold-driven (≥50k lines or ≥16 MiB) and handles its own Phase A
(in-memory pointer-swap) + Phase B (background rename).

### Singleton lock

The daemon acquires a singleton lock before writing any control-plane file:

```ts
import { acquireSingletonLock, singletonLockDir } from '@sanchaymittal/cnk-runtime'

const { acquired, ownerPid } = await acquireSingletonLock(singletonLockDir())
// singletonLockDir() → ~/.cnk/cnkd.lock.d/
// acquires via atomic fs.mkdir; writes pid file inside; heals stale lock
```

### Graceful shutdown

```ts
import { gracefulShutdown } from '@sanchaymittal/cnk-runtime'

gracefulShutdown('SIGTERM')   // closes stores, releases lock, unlinks sock
```

### Event logs

CloudEvents (CEEnvelope) are appended to `~/.cnk/events/<subject>.jsonl`,
one record per line (top-level fields — not nested). Access via
`eventsPath(subagentId)` from `@sanchaymittal/cnk-event`.

Adapter event streams are appended to `~/.cnk/subagents/<id>.jsonl`. `cnk tail`,
`cnk usage`, and the TUI LiveTail read this stream via `subagentsDir()` from
`@sanchaymittal/cnk-runtime`.

### File layout summary

```
~/.cnk/                          # mode 0o700
├── cnkd.json                    # daemon PID + port registry
├── cnkd.sock                    # UDS socket
├── cnkd.lock.d/                 # atomic-mkdir singleton lock (mode 0o700)
│   └── pid                      # owning daemon PID (mode 0o600)
├── subs.jsonl                   # subscription mutations   (mode 0o600)
├── subs.snap.json
├── pids.jsonl                   # pid registry mutations   (mode 0o600)
├── pids.snap.json
├── sub-seqs.jsonl               # sub sequence counters    (mode 0o600)
├── sub-seqs.snap.json
├── subject-seqs.jsonl           # subject seq counters     (mode 0o600)
├── subject-seqs.snap.json
├── subagents/
│   └── <id>.jsonl               # adapter event stream     (mode 0o600)
└── events/
    └── <subject>.jsonl          # per-subagent CE log      (mode 0o600)
```

All top-level files are `0o600`; `~/.cnk/` is `0o700`. Signing keys are
base64-encoded in `subs.jsonl` records — there are no sidecar key files.

## Conventions

- Tests live next to source under `packages/<pkg>/tests/`. Vitest. Run with
  `npm test` at repo root (or per-package).
- TDD where the work is logic-bearing. Mechanical changes (renames,
  relocations, doc edits) don't need tests, but require a verification step.
- Commits should be small and descriptive. Conventional-commits prefixes
  (`feat:`, `fix:`, `chore:`, `docs:`, `test:`).
- Branches: `feat/<short>` for features, `fix/<short>` for bugs,
  `chore/<short>` for refactors and cleanup.
- Open PRs against `main`. Do not push directly to `main`.

## Agent skills

### Issue tracker

GitHub Issues via `gh` for this repo. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the default canonical labels for triage state. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repo: root `CONTEXT.md` plus `docs/adr/` for architectural decisions. See `docs/agents/domain.md`.

## Subagent dispatch (this repo's own dogfood path)

When working on cnk inside an agent harness, you can dispatch sibling
subagents via cnk itself. Use the `cnk-subagents` skill when deciding whether
to delegate, which adapter/model to use, and how to frame specialist prompts.
This one skill is the repo's canonical CNK subagent path, including when
another skill wants to spawn agents or when fan-out should go through CNK
instead of provider-native subagent APIs.

From an MCP-speaking parent (Claude Code etc.):
```ts
mcp__cnk__dispatch({
  agent: 'gemini',
  intent: '...',
  notify: [{ kind: 'file', path: '/abs/inbox/done.json' }],
})
```

From a shell (sync, gh-style):
```bash
cnk run --agent gemini --effort medium '...' --format summary
# blocks until terminal; exit code carries terminal kind
# --format summary keeps orchestrator output small
```

For async / fan-out, `cnk dispatch` returns `{subagentId}` immediately
and takes `--notify-exec` or `--notify-file` for push delivery.

See `packages/daemon/README.md` for the full CLI/MCP surface.

## Adding a new adapter

1. Create `packages/adapters/src/adapters/<name>.ts` implementing the adapter
   interface (see existing adapters for the shape).
2. Register in `packages/adapters/src/adapters/index.ts`.
3. Add the agent name to `AdapterName` / `SUPPORTED_ADAPTERS`. Search for
   existing adapter names (`'aider'`, `'amp'`, `'antigravity'`, `'auggie'`,
   `'claude-code'`, `'codex'`, `'cursor'`, `'gemini'`, `'goose'`, `'opencode'`,
   `'openhands'`, `'qwen'`, `'mock'`) to find docs, tests, golden output, and
   any remaining enum sites.
4. Add default/effort/manual-only routes in
   `packages/adapters/src/adapters/catalog.ts`, then regenerate
   `docs/model-catalog.md`.
5. Add tests under `packages/adapters/tests/<name>-adapter.test.ts` covering
   happy path + error path + token usage shape parity with `claude.ts`.
6. Update `packages/daemon/README.md` adapter list.
7. Document any provider-side quirks in the adapter's source comments
   (kept minimal — README captures user-facing notes).

## Things to avoid

- Don't reach into `packages/<other>/src/...` via relative paths. Use the
  workspace package name (`@sanchaymittal/cnk`, `@sanchaymittal/cnk-notify`).
- Don't re-introduce harness-wiring directories (`.claude-plugin/`,
  `.codex/`, `.opencode/`, `.ag/`). Users self-wire per
  `packages/daemon/README.md`.
- Don't recreate `CLAUDE.md` or `GEMINI.md`. This file is the contract.
- Don't `npm publish` without an explicit decision recorded in a spec.
- Don't add `_underscore`-prefixed fields to RPC inputs without stripping
  them at the trust boundary (see `packages/daemon/src/mcp-tools/dispatch.ts`
  for the pattern).
- Don't claim work complete on the strength of a build pass alone — verify
  against the documented baseline (`npm test`: adapters 270 pass + 10 skip;
  client 2 pass; cnk 439 pass + 1 skip; event 158 pass; notify 4 pass;
  runtime 71 pass; storage 62 pass).
- Don't use `CNK_NODE_PATH` — that workaround is retired. The daemon spawns
  under Bun directly; `process.execPath` inside a Bun process correctly
  resolves to the Bun binary.
