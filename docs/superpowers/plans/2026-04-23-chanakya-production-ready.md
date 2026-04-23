# Chanakya Production-Ready — Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Harden sub-agent adapter reliability and close cross-adapter observability gaps surfaced by the 2026-04-23 5-way audit.

**Architecture:** Sequenced PRs by severity — P0 ship-blocker first (unblocks PR #116), then P1 correctness fixes (3 independent PRs), then P2 observability parity (3 PRs touching shared files), finally P4 doc cleanup. P3 (orchestrator-as-agent) is deferred to a separate spec cycle and is explicitly out of scope here.

**Tech Stack:** TypeScript, Vitest, Node.js child_process/spawn, MCP (Model Context Protocol), SQLite.

**Source spec:** `docs/superpowers/specs/2026-04-23-chanakya-production-ready-design.md` (commit `dc32c92`).

---

## Task 1 — P0 ship-blocker: unstick antigravity test suite on PR #116

**Context:** PR #116 swapped `ag chat` → `ag run` in `src/agents/antigravity-cli-agent.ts` to wire MCP support. The test file `tests/unit/antigravity-cli-agent.test.ts` still asserts the old `ag chat` contract. Current impl also writes `.ag/mcp.json` and `AGENTS.md` which the tests do not cover. PR #116 cannot merge until tests pass against the new contract.

**Files:**
- Modify: `tests/unit/antigravity-cli-agent.test.ts` (lines 28, 30, 37, 48, 60–65, 69, 87–102, 115–124)
- Reference (do not modify): `src/agents/antigravity-cli-agent.ts` lines 23–97

**Branch:** `fix/adapter-ag-run-not-chat` (active PR #116 branch — add the fix here, do not open a new branch).

- [ ] **Step 1: Run existing test suite to confirm failures**

```bash
npm test -- tests/unit/antigravity-cli-agent.test.ts
```

Expected: FAIL on at least `start()` tests (`spawns ag chat with the correct arguments`, `does not use mcpUrl`) and on `bootstrap()` test (`is a no-op — resolves without writing any files`). Capture the failure messages — they confirm the three contract shifts (subcommand, session-id flag, MCP wiring).

- [ ] **Step 2: Rewrite the `available()` describe block (lines 27–58)**

Replace all three `available()` tests. The probe is now `ag run --help`, and success is detected by matching any of `antigravity | Antigravity | agentic task` in stdout.

```typescript
  describe('available()', () => {
    it('returns true when `ag run --help` output identifies antigravity-cli', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) =>
        Buffer.from('Usage: ag run [options]\n\nRun an agentic task'),
      )

      const agent = new AntigravityCliAgent()
      const result = await agent.available()
      expect(result).toBe(true)
    })

    it('returns false when `ag run` is unavailable (command not found)', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) => {
        throw new Error('command not found: ag')
      })

      const agent = new AntigravityCliAgent()
      const result = await agent.available()
      expect(result).toBe(false)
    })

    it('returns false when `ag` is the_silver_searcher (no run subcommand)', async () => {
      const cp = await import('child_process')
      vi.spyOn(cp, 'execSync').mockImplementation((_cmd: unknown) =>
        Buffer.from('Usage: ag [OPTIONS] PATTERN [PATH]'),
      )

      const agent = new AntigravityCliAgent()
      const result = await agent.available()
      expect(result).toBe(false)
    })
  })
```

- [ ] **Step 3: Add `vi.mock('fs')` factory at top of test file**

`vi.spyOn(fs, ...)` fails silently on Node built-ins in ESM vitest unless a factory mock exists (same reason the existing `vi.mock('child_process', ...)` at line 5 is required). Add this alongside it:

```typescript
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  return { ...actual }
})
```

- [ ] **Step 4: Rewrite the `bootstrap()` describe block (lines 60–66)**

Current impl writes `AGENTS.md` to `sandboxRoot` (not a no-op).

```typescript
  describe('bootstrap()', () => {
    it('writes AGENTS.md into the sandbox root', async () => {
      const fs = await import('fs')
      const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => undefined)

      const agent = new AntigravityCliAgent()
      await agent.bootstrap('/tmp/fake-sandbox')

      const calls = writeSpy.mock.calls
      const agentsMdCall = calls.find((c) => String(c[0]).endsWith('AGENTS.md'))
      expect(agentsMdCall).toBeDefined()
      expect(String(agentsMdCall![1])).toContain('task_complete')
    })
  })
```

- [ ] **Step 5: Update the `isOneShot()` test comment (line 69)**

```typescript
  describe('isOneShot()', () => {
    it('returns true — harness fallback path handles ag run exits without task_complete', () => {
      const agent = new AntigravityCliAgent()
      expect(agent.isOneShot()).toBe(true)
    })
  })
```

- [ ] **Step 6: Rewrite the `start()` describe block (lines 75–125)**

Replace all `start()` tests to cover: `ag run` subcommand, no `-s` flag (session folded into prompt), `.ag/mcp.json` written when workdir provided, MCP URL included in `.ag/mcp.json`.

```typescript
  describe('start()', () => {
    it('uses default model antigravity-claude-sonnet-4-6 in spawn args', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new AntigravityCliAgent()
      await agent.start('sess-default', 'http://localhost:4000', 'any task', undefined)

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('antigravity-claude-sonnet-4-6')
    })

    it('spawns `ag run` with `-m <model>` and prompt (no `-s` flag)', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new AntigravityCliAgent()
      await agent.start('session-123', 'http://localhost:4000', 'write hello.txt', undefined)

      expect(spawnSpy).toHaveBeenCalledOnce()
      const [cmd, args] = spawnSpy.mock.calls[0]
      expect(cmd).toBe('ag')
      expect(args[0]).toBe('run')
      expect(args).toEqual(expect.arrayContaining(['-m', 'antigravity-claude-sonnet-4-6']))
      expect(args).not.toContain('-s') // session folded into prompt, not a flag
      const prompt = args[args.length - 1] as string
      expect(prompt).toContain('session-123')
      expect(prompt).toContain('write hello.txt')
    })

    it('writes .ag/mcp.json with HTTP transport when workdir is provided', async () => {
      const cp = await import('child_process')
      const fs = await import('fs')
      vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)
      vi.spyOn(fs, 'mkdirSync').mockImplementation(() => undefined)
      const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => undefined)

      const agent = new AntigravityCliAgent()
      await agent.start('sess-mcp', 'http://localhost:4000', 'task', '/tmp/workdir')

      const mcpJsonCall = writeSpy.mock.calls.find((c) => String(c[0]).endsWith('mcp.json'))
      expect(mcpJsonCall).toBeDefined()
      const parsed = JSON.parse(String(mcpJsonCall![1]))
      expect(parsed.mcpServers.chanakya.transport).toBe('http')
      expect(parsed.mcpServers.chanakya.url).toBe('http://localhost:4000/mcp')
    })

    it('does not write mcp.json when workdir is omitted', async () => {
      const cp = await import('child_process')
      const fs = await import('fs')
      vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)
      const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => undefined)

      const agent = new AntigravityCliAgent()
      await agent.start('sess-no-workdir', 'http://localhost:4000', 'task', undefined)

      const mcpJsonCall = writeSpy.mock.calls.find((c) => String(c[0]).endsWith('mcp.json'))
      expect(mcpJsonCall).toBeUndefined()
    })

    it('uses the custom model passed to the constructor', async () => {
      const cp = await import('child_process')
      const spawnSpy = vi.spyOn(cp, 'spawn').mockReturnValue({} as ReturnType<typeof cp.spawn>)

      const agent = new AntigravityCliAgent('antigravity-gemini-3.1-pro-high')
      await agent.start('sess-456', 'http://localhost:4000', 'some task', undefined)

      const [, args] = spawnSpy.mock.calls[0]
      expect(args).toContain('antigravity-gemini-3.1-pro-high')
    })
  })
```

- [ ] **Step 7: Run the suite and verify all tests pass**

```bash
npm test -- tests/unit/antigravity-cli-agent.test.ts
```

Expected: all tests pass. If a test still fails, the failure reveals a real contract mismatch — do not patch the test to hide it; check against `src/agents/antigravity-cli-agent.ts` to find the actual contract.

- [ ] **Step 8: Run the full unit suite to check for unintended regressions**

```bash
npm test -- tests/unit/
```

Expected: all green. If any other antigravity-related test fails (e.g. integration tests that spy on spawn args), fix them in the same commit since they are all part of the same contract shift.

- [ ] **Step 9: Commit and push to PR #116**

```bash
git add tests/unit/antigravity-cli-agent.test.ts
git commit -m "$(cat <<'EOF'
test(antigravity): sync unit tests to ag run contract

Updates assertions for the ag chat → ag run swap in 9597ef1:
- available() probe is now `ag run --help` matching antigravity|agentic task
- bootstrap() writes AGENTS.md (not a no-op)
- start() uses `ag run`, folds session id into prompt, writes .ag/mcp.json
  with HTTP transport when workdir is provided

Closes the PR #116 ship-blocker flagged in the 2026-04-23 audit.
EOF
)"
git push origin fix/adapter-ag-run-not-chat
```

---

## Task 2 — P1a: close the AGENT_BOOTSTRAP_RULES worker-leak

**Context:** `src/agents/bootstrap-content.ts` injects `@./skills/spawn-agent.md` into every spawned agent's `GEMINI.md` / `CLAUDE.md` bootstrap. Workers then inherit the orchestrator's dispatch capability and can recursively call `chanakya run`, contradicting worker-role semantics. Documented in `docs/tasks/fix-worker-bootstrap-leak.md` (unfixed).

**Files:**
- Modify: `src/agents/bootstrap-content.ts`
- Modify (possibly): `src/agents/gemini-agent.ts`, `src/agents/antigravity-cli-agent.ts`, `src/agents/opencode-agent.ts` — any adapter whose `bootstrap()` emits rules
- Test: `tests/unit/bootstrap-content.test.ts` (create if absent)
- Reference: `docs/tasks/fix-worker-bootstrap-leak.md`, `feedback_chanakya_recursive_dispatch.md` in memory

**Branch:** `fix/p1a-bootstrap-worker-leak` from main.

**Dispatch brief:**
- Read `docs/tasks/fix-worker-bootstrap-leak.md` for the existing problem statement.
- Split `AGENT_BOOTSTRAP_RULES` into `ORCHESTRATOR_BOOTSTRAP_RULES` and `WORKER_BOOTSTRAP_RULES`. Worker variant MUST NOT include `@./skills/spawn-agent.md` or `@./skills/chanakya-harness/SKILL.md`.
- Adapters default to worker bootstrap. Orchestrator bootstrap is only emitted by the orchestrator entry path — do not wire it up yet; write the split + tests and leave the orchestrator flag wiring for Phase 2.
- TDD: add a test that reads the emitted bootstrap file and asserts `spawn-agent.md` and `chanakya-harness` are absent.
- Delete `docs/tasks/fix-worker-bootstrap-leak.md` in the same PR since it's being resolved.

**Success criteria:**
- Unit test proves worker bootstrap excludes dispatch skills.
- A manual `chanakya run --agent gemini "run ls"` followed by a grep of the emitted GEMINI.md (in the sandbox) shows no `spawn-agent` reference.
- PR title: `fix(bootstrap): split worker vs orchestrator rules to close dispatch leak`.

---

## Task 3 — P1b: disambiguate gemini quota exhaustion from failure

**Context:** Gemini free-tier quota exhausts silently — process exits 0 with empty stdout, indistinguishable from real completion. Currently classified as generic `failure` in `src/runtime/harness.ts`. Also: `harness.ts` line 203 discards the exit code from `proc.on('exit')` — the exit code is never recorded in `run_complete` events.

**Files:**
- Modify: `src/agents/gemini-agent.ts` — add post-exit quota probe helper
- Modify: `src/runtime/harness.ts` — new branch in one-shot classification for `quota_exhausted`; retain exit code
- Modify: `src/agents/quota.ts` — extract probe to reusable function if not already
- Modify: `src/runtime/session.ts` — add `quota_exhausted` to permitted `run_complete` statuses
- Test: `tests/unit/gemini-adapter.test.ts`, `tests/unit/harness.test.ts`
- Reference: `feedback_gemini_quota.md` in memory; `catalog.ts:42` existing probe pattern

**Branch:** `fix/p1b-gemini-quota-vs-failure` from main.

**Dispatch brief:**
- Adapter-level probe: after a gemini one-shot exits with empty stdout AND no tool_call events, run `gemini -p "hi" 2>&1` and grep stdout/stderr for `quota` (case-insensitive). If match, return `quota_exhausted`.
- Cache the probe result per-process (quota state does not change mid-run) to avoid duplicate probes.
- TDD: mock `execSync` so the probe returns a quota error string; assert harness emits `run_complete { status: 'quota_exhausted' }`. Separate test: mock no-quota-error, assert `status: 'failure'` remains.
- Independently in this PR: in `harness.ts` `_waitForSignal` (line ~199–206), capture `(code, signal)` from the exit event and pass it through to `run_complete`'s payload. This is cheap and unlocks P2.3.

**Success criteria:**
- `run_complete` event schema includes new `quota_exhausted` status (documented in spec already).
- Exit code appears in `run_complete` payload for all one-shot adapters.
- `chanakya usage` shows quota-exhausted runs distinctly (if tests exist for usage formatting, update them).
- PR title: `fix(gemini): surface quota_exhausted status + record exit code`.

---

## Task 4 — P1c: opencode MCP integration smoke test

**Context:** `src/agents/opencode-agent.ts` writes `opencode.json` with remote MCP config but nothing verifies opencode actually invokes MCP tools via that config. Unit tests cover spawn args only. A regression (e.g., opencode CLI changes config format) would be silent.

**Files:**
- Create: `tests/integration/opencode-mcp.test.ts`
- Reference (read-only): `src/agents/opencode-agent.ts`, existing integration tests `tests/integration/multi-agent-dag.test.ts` for patterns

**Branch:** `test/p1c-opencode-mcp-integration` from main.

**Dispatch brief:**
- Write an integration test that spins up a stub HTTP MCP server (re-use `tests/helpers` or the existing `ChanakayMCPServer` in minimal mode) with one registered tool (e.g., `echo`) that records its invocation.
- Spawn opencode via the adapter with a prompt that MUST invoke the `echo` tool (e.g., `"Call the echo MCP tool with input 'ping' and then call task_complete."`).
- Assert the stub server recorded the tool invocation.
- Gate the test behind `opencode --version` availability — skip if opencode is not installed locally (document in the test file; the test must not be CI-required until opencode is a CI dependency).
- TDD: start with a failing test (stub server records zero invocations), then confirm opencode is actually calling through before moving on.

**Success criteria:**
- Running the test locally with `opencode` installed exercises the full MCP round-trip.
- Test suite runs green; skipped on CI until opencode is a CI dep.
- PR title: `test(opencode): add MCP invocation integration smoke test`.

---

## Task 5 — P2a: token extraction parity

**Context:** All three working adapters return `{input:0, output:0, cached:0}` today. Gemini has a known workaround (read `~/.gemini/tmp/<runId>/chats/*.json` and sum `msg.tokens`) that is documented in `feedback_gemini_token_limitation.md` but not wired into the adapter. Opencode falls through to `parseClaudeTokens(stdout)` which is a silent wrong answer. Antigravity has no CLI token surface — that gap is structural and should be documented, not "fixed".

**Files:**
- Modify: `src/runtime/token-parser.ts` — real `parseGeminiTokens(runId)` reader; new `parseOpencodeTokens(stdout)` stub that returns zero explicitly with a comment explaining why (or real impl if opencode `--format json` exposes counts; inspect its schema first)
- Modify: `src/runtime/harness.ts` — pass `runId` to gemini token parser; route opencode to its own parser not `parseClaudeTokens`
- Test: `tests/unit/token-parser.test.ts`
- Reference: `~/.gemini/tmp/` directory structure; `feedback_gemini_token_limitation.md`, `project_chanakya_phase19_usage.md`

**Branch:** `fix/p2a-token-extraction-parity` from main.

**Dispatch brief:**
- For gemini: glob `~/.gemini/tmp/<runId>/chats/*.json`, parse each file, sum `msg.tokens` across all messages. Fall back to zero if directory absent or parse fails (log at debug level, do not throw).
- For opencode: first inspect `opencode run --format json` stdout locally (or read upstream source) to determine whether token counts are in the stream. If present, extract. If not, document the gap in a `// gap:` comment and return zeros explicitly — do not silently reuse `parseClaudeTokens`.
- For antigravity: no change. Add an `// intentional: ag does not expose tokens` comment at the call site.
- TDD: fixture JSON matching gemini's chat log format, assert sum; fixture stdout for opencode (real or synthetic), assert correct extraction or documented zero.

**Success criteria:**
- `chanakya usage` shows non-zero gemini tokens for runs where gemini produced output.
- Opencode token path is explicit (documented gap or real impl) — never a silent wrong answer.
- PR title: `feat(tokens): parity across gemini/opencode, document antigravity gap`.

---

## Task 6 — P2b: uniform eager stderr file creation

**Context:** PR #115 made harness eagerly create `.chanakya/runs/<runId>/stderr.log` before spawning. Current opencode path relies on lazy creation via `proc.stderr.on('data')` — if opencode crashes synchronously before emitting stderr, the file is never created and diagnostic signal is lost.

**Files:**
- Modify: `src/runtime/harness.ts` lines 61–69 — verify the pre-create pattern runs for ALL adapters, not just antigravity
- Test: `tests/unit/harness.test.ts` — add a test that spawns a stubbed adapter which exits synchronously (mock a process that errors before any stderr data), assert `stderr.log` exists (even if empty)

**Branch:** `fix/p2b-stderr-eager-create` from main.

**Dispatch brief:**
- Read harness.ts line 60–80 to confirm whether pre-create is gated on adapter or unconditional.
- If gated: remove the gate so all adapters get eager creation.
- TDD: stub ChildProcess that emits `exit` without `stderr.data`; assert file exists on disk after `_waitForSignal` resolves.

**Success criteria:**
- Test passes for all 3 working adapters (antigravity, gemini, opencode).
- `ls .chanakya/runs/<runId>/stderr.log` succeeds even for sync-crash runs.
- PR title: `fix(harness): eager-create stderr.log for all adapters`.

---

## Task 7 — P2c: exit code in run_complete events

**Context:** Task 3 already captures exit code in harness as part of the gemini quota fix. This task ensures the exit code is persisted to `events.jsonl` and readable by `chanakya replay` / `chanakya observe`.

**Files:**
- Modify: `src/runtime/session.ts` — extend `run_complete` event schema to include `exit_code: number | null` and `signal: string | null`
- Modify: `src/runtime/harness.ts` — emit the captured code/signal in the `run_complete` payload
- Modify (if needed): `src/cli/commands/replay.ts`, `src/cli/commands/observe.ts` — surface exit code in their output
- Test: `tests/unit/session.test.ts`, `tests/unit/harness.test.ts`

**Branch:** `fix/p2c-exit-code-in-events` from main.

**Dispatch brief:**
- Depends on Task 3 landing exit-code capture in harness (sequence Task 7 AFTER Task 3).
- TDD: spawn stub adapter with known exit code `7`, assert `run_complete` event in `events.jsonl` contains `"exit_code": 7`.
- Update `replay.ts` formatter to print exit code alongside status when non-zero.

**Success criteria:**
- Events.jsonl run_complete entries carry exit_code and signal fields.
- `chanakya replay <runId>` surfaces exit code for failed runs.
- PR title: `feat(observability): persist exit code + signal in run_complete events`.

---

## Task 8 — P4: archive stale claude-code fix tasks

**Context:** `docs/tasks/fix-claude-code-subagent.md` and `docs/tasks/fix-claude-code-deep.md` describe fix attempts for the Claude CLI adapter. PR #113 conclusively established the root cause is upstream-unfixable (Claude 2.1.x silent MCP init failure). The task briefs should be archived with a closing note pointing at the audit spec.

**Files:**
- Delete: `docs/tasks/fix-claude-code-subagent.md`
- Delete: `docs/tasks/fix-claude-code-deep.md`
- Modify (optional): update `feedback_chanakya_claude_agent_broken.md` in memory to point at spec commit `dc32c92`

**Branch:** `chore/p4-archive-claude-fix-tasks` from main.

- [ ] **Step 1: Verify neither file has been edited recently with new context**

```bash
git log --oneline -5 -- docs/tasks/fix-claude-code-subagent.md docs/tasks/fix-claude-code-deep.md
```

If either was touched after 2026-04-21 (PR #113 merge), stop and re-read the file before deleting.

- [ ] **Step 2: Delete both files**

```bash
git rm docs/tasks/fix-claude-code-subagent.md docs/tasks/fix-claude-code-deep.md
```

- [ ] **Step 3: Commit and push**

```bash
git commit -m "$(cat <<'EOF'
chore(docs): archive stale claude-code fix tasks

Claude CLI 2.1.x silently marks chanakya's StreamableHTTPServerTransport
MCP server as status:"failed" with no JSON-RPC traffic and no stderr.
Upstream-unfixable; the adapter is correctly gated via available()=false
and the CLI guard in src/cli/index.ts. Production Claude integration is
the Agent SDK / built-in Agent tool, not this adapter.

See docs/superpowers/specs/2026-04-23-chanakya-production-ready-design.md.
EOF
)"
git push origin chore/p4-archive-claude-fix-tasks
```

- [ ] **Step 4: Open PR**

```bash
gh pr create --title "chore(docs): archive stale claude-code fix tasks" --body "$(cat <<'EOF'
## Summary
- Archives two fix-task briefs for the Claude CLI adapter now that PR #113 has conclusively established the issue is upstream-unfixable
- References the 2026-04-23 production-ready audit spec

## Test plan
- [x] Both files deleted
- [x] Commit message cites the root cause
EOF
)"
```

---

## Parallel-dispatch plan

Tasks 1, 2, 3, 4, 5, 6, 8 touch non-overlapping files and can run in parallel. Task 7 depends on Task 3 (exit code capture) and must start after Task 3 lands.

Recommended wave structure:

- **Wave 1 (dispatch in parallel):** Task 1 (P0 ship-blocker — Claude Sonnet worktree), Task 2 (P1a — any agent), Task 4 (P1c — any agent), Task 8 (P4 — any agent, trivial)
- **Wave 2 (after Wave 1 PRs merge):** Task 3 (P1b), Task 5 (P2a), Task 6 (P2b) — all independent
- **Wave 3 (after Task 3 lands):** Task 7 (P2c — depends on Task 3's exit-code capture)

Per `feedback_parallel_dispatch_file_conflict.md`, verify file-conflict matrix before each wave. Task 3 and Task 7 both touch `harness.ts` + `session.ts` — do not parallelize them.

---

## Out of scope for this plan

- **P3 base-proposition (orchestrator-as-agent).** Deferred to a separate spec + plan cycle. The design spec (Phase 2) may be written in parallel with Phase 1 execution.
- **Claude CLI adapter repair.** Upstream-unfixable. The adapter remains gated; Task 8 archives the fix-task briefs.
- **Agent catalog / selection changes.** Not flagged by the audit; out of scope.
