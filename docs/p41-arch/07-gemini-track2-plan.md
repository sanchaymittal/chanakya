# Gemini Track 2 Adapter Implementation Plan (P41-r2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Ship `GeminiAgentAdapter` implementing the `AgentAdapter` interface via in-process `@google/gemini-cli-core@nightly` Config — replaces the CLI-tier subprocess wrap (Track 1, currently on main) for the SDK tier (`--adapter-tier=sdk`).

**Architecture:** New `src/agents/adapters/gemini.ts` instantiates `Config` from `@google/gemini-cli-core` directly, drives the agent loop in-process. Translates `Config`-emitted events into chanakya's `AgentEvent` union. Adapter registry (`src/agents/adapters/index.ts`) extended with a `'gemini'` case.

**Tech Stack:** TypeScript, Node ≥20, Vitest, `@google/gemini-cli-core@nightly` (latest verified `0.42.0-nightly.20260502.g4e175527a`), existing chanakya runtime.

**Scope:** Gemini Track 2 SDK adapter. Track 1 (stream-json CLI wrap, on main) stays as fallback for `--adapter-tier=cli` — do NOT remove it.

**References:**
- `docs/p41-arch/04-gemini-streamjson-plan.md` — Track 1 (current CLI tier)
- `docs/p41-arch/03-opencode-adapter-plan.md` — sibling SDK adapter, defines `AgentAdapter` interface
- `docs/p41-arch/05-codex-adapter-plan.md` — sibling SDK adapter
- `docs/p41-arch/06-ag-adapter-plan.md` — sibling SDK adapter
- `~/.claude/projects/.../memory/project_chanakya_p41_gemini_streamjson_2026_05_01.md` — Track 2 context: SDK is unpublished but core@nightly Config works in-process; OAuth Pro via `GOOGLE_GENAI_USE_GCA=true` reuses `~/.gemini/oauth_creds.json`

**Out of scope (deferred to Phase 2):**
- Per-(agent, model) tuple scoring
- Settings.json snapshot for MCP injection (Track 2 uses programmatic `mcpEnabled` config; settings.json is Track 1's pattern)

**Pre-requisite:** AgentAdapter interface from `src/agents/adapter.ts` is on main (✓ landed via P41-r3).

---

## File Structure

| File | Status | Responsibility |
|------|--------|----------------|
| `src/agents/adapters/gemini.ts` | Create | `GeminiAgentAdapter` class implementing `AgentAdapter` |
| `src/agents/adapters/index.ts` | Modify | Add `'gemini'` case to `getAdapter()` (alongside opencode/codex/antigravity) |
| `tests/unit/agents/adapters/gemini.test.ts` | Create | Mocked SDK tests for adapter lifecycle + event translation |
| `tests/integration/gemini-sdk-adapter-smoke.test.ts` | Create | Live smoke gated on `GEMINI_SDK_LIVE_SMOKE=1` |
| `package.json` | Modify | Add `@google/gemini-cli-core@nightly` (pin specific nightly) |

---

## Tasks

### Task 1: Install `@google/gemini-cli-core@nightly`

**Files:** Modify `package.json`, `package-lock.json`.

- [ ] **Step 1: Install pinned nightly**

```bash
npm install @google/gemini-cli-core@0.42.0-nightly.20260502.g4e175527a --save
```

Pin a specific nightly so reproducibility doesn't depend on whatever the latest is.

- [ ] **Step 2: Verify import**

```bash
node --input-type=module -e "import('@google/gemini-cli-core').then(m => console.log('exports:', Object.keys(m).slice(0,12)))"
```

Expected: includes `Config` class. If anything else, install failed or API drifted.

- [ ] **Step 3: Commit**

```
git commit -m "chore(p41-r2): add @google/gemini-cli-core@nightly dependency"
```

---

### Task 2: Define `GeminiAgentAdapter` stub with `name` + `supportedModels()`

**Files:** Create `src/agents/adapters/gemini.ts`, `tests/unit/agents/adapters/gemini.test.ts`.

- [ ] **Step 1: Write failing test**

```ts
// tests/unit/agents/adapters/gemini.test.ts
import { describe, it, expect } from 'vitest'
import { GeminiAgentAdapter } from '../../../../src/agents/adapters/gemini'

describe('GeminiAgentAdapter', () => {
  it('has name "gemini"', () => {
    expect(new GeminiAgentAdapter({}).name).toBe('gemini')
  })

  it('returns gemini-prefixed supportedModels list', () => {
    const ms = new GeminiAgentAdapter({}).supportedModels()
    expect(ms.length).toBeGreaterThan(0)
    expect(ms.every(m => m.startsWith('gemini-'))).toBe(true) // CI-allow-literal
  })
})
```

- [ ] **Step 2: Run test, expect FAIL** (`Cannot find module .../gemini`).

- [ ] **Step 3: Implement stub**

```ts
// src/agents/adapters/gemini.ts
//
// Why lazy ESM dynamic import: @google/gemini-cli-core is ESM-only with
// package.json "exports" map. Same pattern as opencode.ts / codex.ts.
// See reference_opencode_sdk_esm_tsconfig.md.
import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent, QuotaState } from '../adapter'

// @ts-ignore TS2307 — moduleResolution:node10 cannot resolve ESM "exports"; remove on tsconfig upgrade
type GeminiSdk = typeof import('@google/gemini-cli-core') // CI-allow-literal
let _sdkPromise: Promise<GeminiSdk> | null = null
function loadSdk(): Promise<GeminiSdk> {
  if (!_sdkPromise) {
    // @ts-ignore TS2307 — see note above
    _sdkPromise = import('@google/gemini-cli-core') // CI-allow-literal
  }
  return _sdkPromise
}

export interface GeminiAdapterOptions {
  /** Override OAuth creds path (default ~/.gemini/oauth_creds.json via GOOGLE_GENAI_USE_GCA). */
  oauthCredsPath?: string
}

const DEFAULT_SUPPORTED_MODELS = [
  'gemini-3.1-pro-preview', // CI-allow-literal
  'gemini-3.1-flash', // CI-allow-literal
  'gemini-3.1-flash-lite-preview', // CI-allow-literal
  'gemini-2.5-pro', // CI-allow-literal
  'gemini-2.5-flash', // CI-allow-literal
] as const

export class GeminiAgentAdapter implements AgentAdapter {
  readonly name = 'gemini' as const
  constructor(private readonly options: GeminiAdapterOptions) {}
  supportedModels(): readonly string[] { return DEFAULT_SUPPORTED_MODELS }
  async quota(): Promise<QuotaState> { return { remaining: 'unknown', healthy: true } }
  async *start(_args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    throw new Error('not implemented yet')
  }
  async cancel(): Promise<void> { /* no active session yet */ }
}
```

- [ ] **Step 4: Run test, expect PASS.**
- [ ] **Step 5: Commit** `feat(p41-r2-t2): stub GeminiAgentAdapter with supportedModels`.

---

### Task 3: `start()` opens Config + drives agent loop

**Files:** Modify `gemini.ts` + test.

The `Config` class from `@google/gemini-cli-core` is the in-process agent driver. Public surface (per memory `project_chanakya_p41_gemini_streamjson_2026_05_01.md`): `new Config({ targetDir, model, mcpEnabled, ... })` then iterate via async-iterator interface or callback.

- [ ] **Step 1: Inspect SDK shape live** (worker should `node -e "..."` to confirm exact API before writing test):

```bash
node --input-type=module -e "
import('@google/gemini-cli-core').then(async (m) => {
  const c = new m.Config({ targetDir: '/tmp', model: 'gemini-2.5-flash', mcpEnabled: true })
  console.log('Config methods:', Object.keys(Object.getPrototypeOf(c)))
})
"
```

Adapt the start() impl to match the actual API surface. The plan below assumes a `runStream(intent)` or `processInput(intent)` method that yields events; verify and adjust.

- [ ] **Step 2: Write failing test** for `start()` yielding `thought` + `done` for trivial intent (mock `Config` via `vi.mock`).

- [ ] **Step 3: Implement** `start()` to construct Config, drive the agent loop, translate emitted events to `AgentEvent`. Pattern to mirror: `OpencodeAgentAdapter.start()` for SSE → AgentEvent translation, `CodexAgentAdapter.start()` for `runStreamed` shape.

- [ ] **Step 4: Run test PASS, commit** `feat(p41-r2-t3): start() drives in-process Gemini Config`.

---

### Task 4: Translate Config event variants

**Files:** Modify `gemini.ts` + test.

Map Config's emitted event types to chanakya's `AgentEvent` union. Likely shape (verify against actual SDK):
- Tool-call event → `{ type: 'tool_call', name, args, callId }`
- Tool-result event → `{ type: 'tool_result', callId, result }`
- Text/message event → `{ type: 'message', text }` or `{ type: 'thought', text }` for reasoning
- Token-usage event → `{ type: 'usage', inputTokens, outputTokens, cachedTokens }`
- Terminal completion → `{ type: 'done', summary }`
- Error → `{ type: 'error', kind, message, retryable, retryAfterMs? }`

- [ ] **Step 1: Parametrized test rows** for each event type → expected AgentEvent.
- [ ] **Step 2: Implement `translateConfigEvent()` helper** (export for test).
- [ ] **Step 3: Wire into `start()`'s event loop.**
- [ ] **Step 4: Run test PASS, commit** `feat(p41-r2-t4): translate Config events to AgentEvent union`.

---

### Task 5: MCP server URL injection

**Files:** Modify `gemini.ts` + test.

Per memory `project_chanakya_p41_gemini_streamjson_2026_05_01.md`: Track 2's primary advantage over Track 1 is per-call MCP injection. Pass `args.mcpServerUrl` into `Config({ mcpServers: { chanakya: { url } } })`.

- [ ] **Step 1: Test** that `mcpServerUrl: 'http://127.0.0.1:55555/mcp'` is passed into `Config` constructor's `mcpServers.chanakya.url`.
- [ ] **Step 2: Implement** the plumbing in `start()`.
- [ ] **Step 3: Verify** the existing settings.json snapshot pattern is NOT used here (Track 1's hack, replaced by programmatic MCP).
- [ ] **Step 4: Commit** `feat(p41-r2-t5): inject chanakya MCP server URL via Config.mcpServers`.

---

### Task 6: Cancellation via AbortController

**Files:** Modify `gemini.ts` + test.

Same pattern as P41-r5 Codex per `feedback_sdk_adapter_must_bypass_selectagent_cli_probe.md` companion: use `Promise.race(iter.next(), abortPromise)` so `for await` exits promptly.

- [ ] **Step 1: Test** that `cancel()` causes the for-await loop to exit via an `error` event.
- [ ] **Step 2: Implement** with `AbortController` + signal propagation. Wire `args.signal?.addEventListener('abort', ...)` for parity with sibling adapters.
- [ ] **Step 3: Commit** `feat(p41-r2-t6): cancel() interrupts Config via AbortController`.

---

### Task 7: Adapter registry — `'gemini'` case

**Files:** Modify `src/agents/adapters/index.ts`, `tests/unit/agents/adapters/index.test.ts`.

- [ ] **Step 1: Test** that `getAdapter('gemini', {})` returns a `GeminiAgentAdapter` instance.
- [ ] **Step 2: Implement** the `'gemini'` case in the switch.
- [ ] **Step 3: Update `AdapterName` union + `AdapterOptions`.**
- [ ] **Step 4: Commit** `feat(p41-r2-t7): register GeminiAgentAdapter in adapter registry`.

**CAUTION:** rebase onto current main BEFORE pushing this commit per `feedback_pr_branched_from_old_main_drops_intermediate_merges.md` — the registry file is shared and any new adapter merges since dispatch will conflict.

---

### Task 8: Wire into dispatch-one-task SDK branch

**Files:** Verify only — should require zero new code.

- [ ] **Step 1: Run** `chanakya run "echo hello, then call task_complete" --agent gemini --adapter-tier sdk --skip-review`.
- [ ] **Step 2: Verify** the run completes via the SDK path (events JSONL shows agent=gemini + adapter-tier=sdk decision reason).
- [ ] **Step 3: Verify** F-13 token-usage rollup: `chanakya tokens <runId>` shows non-zero counts post-run (Track B accumulator already wired for any SDK-tier adapter).
- [ ] **Step 4: Commit** `test(p41-r2-t8): verify gemini routes through adapter-tier=sdk`.

---

### Task 9: Live smoke test (gated)

**Files:** Create `tests/integration/gemini-sdk-adapter-smoke.test.ts`.

- [ ] Pattern: `describe.skipIf(process.env.GEMINI_SDK_LIVE_SMOKE !== '1')(...)`.
- [ ] Test: instantiate `GeminiAgentAdapter`, run trivial intent, assert at least one event + a `done` event.
- [ ] Run locally with `GEMINI_SDK_LIVE_SMOKE=1 GOOGLE_GENAI_USE_GCA=true npx vitest ...` to verify OAuth Pro path works.
- [ ] Commit `test(p41-r2-t9): live smoke for Gemini SDK adapter`.

---

### Task 10: Documentation

**Files:** Modify `docs/architecture.md`, `docs/harness.md`, `README.md`, `CLAUDE.md`.

- [ ] Add Gemini SDK row to the adapter-tier capability matrix in `docs/harness.md`.
- [ ] Update `README.md` adapter-tier column for gemini: `cli (P41-r4) + sdk (P41-r2)`.
- [ ] Brief note in `docs/architecture.md` referencing the new adapter under "Agent backends" → "Adapter tier".
- [ ] Commit `docs(p41-r2-t10): document Gemini SDK adapter shipping in adapter-tier matrix`.

---

### Task 11: Open the PR

- [ ] Push branch + `gh pr create --base main --title "feat(p41-r2): Gemini Track 2 SDK adapter — in-process via @google/gemini-cli-core" --body "..."`.
- [ ] Body includes task checklist + test plan + reference to `docs/p41-arch/07-gemini-track2-plan.md`.

---

## Notes for the implementing worker

1. **CI-allow-literal:** any `gemini-*` model strings in `src/agents/adapters/gemini.ts` MUST have `// CI-allow-literal` on the SAME line. The CI guard at `tests/ci/no-id-literals.test.ts` is per-line (see `feedback_per_line_ci_guard_annotation_traps.md`).

2. **Lazy ESM dynamic import** is mandatory — Track 1's static `import` would break `dist/cli/index.js` at runtime if `@google/gemini-cli-core` is ESM-only. Use the `loadSdk()` pattern from `opencode.ts`.

3. **`selectAgent` bypass:** dispatch-one-task already skips the CLI binary probe when `adapterTier='sdk'` (P41-r5 fix `8fada57`). No changes needed there. Just verify Task 8.

4. **F-13 token rollup:** the SDK branch in `dispatch-one-task.ts` already accumulates `usage` events into `token_usage` table (P41-r3 Track B PR #313). Your `translateConfigEvent` MUST emit `{type:'usage', inputTokens, outputTokens, cachedTokens}` events when the SDK reports token counts, otherwise costs will show $0.

5. **OAuth Pro auth:** the worker session needs `GOOGLE_GENAI_USE_GCA=true` env var set so the SDK reuses `~/.gemini/oauth_creds.json` instead of looking for a `GEMINI_API_KEY`. Adapter should NOT require an API key — let the SDK pick up OAuth from the standard location.

6. **Rebase before merge:** registry changes will conflict with any other adapter merges. Always `git rebase origin/main` from the PR branch before merging.

7. **Test isolation:** `vitest.config.ts` sets `CHANAKYA_DB_PATH=:memory:`. Don't pollute `~/.chanakya/db/`.

8. **Brief size:** if your dispatch brief exceeds 500 chars, point at this plan file directly: `Implement P41-r2 per docs/p41-arch/07-gemini-track2-plan.md, all tasks sequentially with TDD.` Don't inline the plan content.

## Decision tree on completion

- All 11 tasks done + CI green → caller merges, T17 closed.
- Tasks 1-7 done but live smoke fails (Task 9) → file follow-up issue, merge anyway with smoke as known-broken (Tier B-minus classification, similar to AG).
- Cascade out mid-implementation → resume with the partial branch state; do NOT restart from scratch.
