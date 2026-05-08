# Race-28 Consolidated Fix List

**Source:** CC Agent (Sonnet 4.6) 20 findings + cnk dispatch (Sonnet 4.6) 37 findings, deduped.
**Baseline:** `origin/main` HEAD `60bad50` (post PR #387).
**Branch:** `fix/race28-findings`.
**Scope:** all 🔴 + all 🟡 (no nits).

## Counts

- 🔴 CRIT: 8 unique (3 CC + 6 cnk - 1 overlap = 8)
- 🟡 risk: 36 unique (15 CC + 28 cnk - 7 overlap = 36)
- **Total: 44 unique findings**

## Fix order (per fix-sweep-2026-05-08 precedent)

1. gemini.ts
2. cancel.ts
3. opencode.ts
4. claude.ts
5. subagent-store.ts
6. dispatch.ts
7. codex.ts
8. antigravity.ts
9. usage.ts
10. tail.ts (NEW this round)
11. stdio-server.ts (NEW this round)

---

## 1. cnk/src/adapters/gemini.ts

- 🔴 **L208** — `spawnArgs.push('-p', args.intent)` LLM-controlled intent → CLI argv. Intent starting with `--` corrupts arg list. Fix: validate intent doesn't start with `-`, OR write intent to temp file + pass `--file path`.
- 🟡 **L119-127** — brace-recovery JSON parse accepts partial garbage; lines containing fragments parse cleanly. Validate required `type` enum before accepting recovered parse.
- 🟡 **L208** (also size-class) — long intents (>256KB) hit OS ENAMETOOLONG on spawn. Use temp-file path for >32KB.
- 🟡 **L227** — SIGTERM not propagated cleanly to child on parent abort. Verify kill-tree behavior.
- 🟡 **L313** — terminal `return` on done doesn't kill child if `done` came from `sawResult` path (child still running, no SIGTERM).
- 🟡 **L408** — result-always-done branch: usage-only result events still emit `done` instead of pass-through.
- 🟡 **L415** — status compare typo-intolerant (`'SUCCESS'` etc fail equality). Case-normalize.
- 🟡 **L445** — `result-always-done` branch: same as L408 logic.

## 2. cnk/src/tools/cancel.ts

- ❓ **L45** — cancel returns same shape for "already terminal" + "unknown id". Distinct status? (Verify via tests; downgrade if intentional.)

## 3. cnk/src/adapters/opencode.ts

- 🔴 **L146** — `const sid: string = sessionResult?.data?.id ?? sessionResult?.id` typed `string` but both can be `undefined`. Type lie. Add runtime guard + narrow type.
- 🟡 **L93** — `args.signal?.addEventListener` listener leak; not removed on normal exit. Use `AbortSignal.any()` or removeEventListener in finally.
- 🟡 **L161** — `firstEvtPromise.catch(()=>{})` silently consumes connection errors; race may not re-throw at L187 → silent SSE failure + spurious `retryable:true` retry.
- 🟡 **L200** — SSE-no-terminal when stream ends without done/error event. Synthesize cancelled-error or check signal first.
- 🟡 **L213** — `yieldedTerminal` overwrite on synthetic done.
- 🟡 **L226** — partial finding (race-26 cnk-unique).
- 🟡 **L236** — SSE-no-terminal detail.
- 🟡 **L286** — `session.abort` failure silently swallowed via `.catch(()=>{})`. Log error.
- 🟡 **L291** — gemini-style result-always-done (race-21 cnk-unique).
- 🟡 **L300** — callId-empty MED.
- 🟡 **L320** — `isError` not propagated to terminal.
- 🟡 **L322** — ToolStateError CRIT (race-20 cnk-unique).

## 4. cnk/src/adapters/claude.ts

- 🔴 **L97** — `{ ...process.env }` passes `undefined`-valued keys; SDK serialization may coerce to literal `"undefined"` strings. Fix: filter undefined values before spread. **9th repro** of this finding across races.
- 🟡 **L107** — usage emit gap.
- 🟡 **L121** — `args.signal?.addEventListener` listener leak (same pattern as opencode L93).
- 🟡 **L136-146** — claude.ts:97 line-shift after migration.
- 🟡 **L163** — synthetic-done-no-usage.
- 🟡 **L171** — clean drain after abort yields done not cancelled. Check `ac.signal.aborted` first; emit cancelled-error.
- 🟡 **L175** — abort throw classified as `kind:'unknown'` not `'cancelled'`. Pre-check `ac.signal.aborted` in classifyClaudeError.
- 🟡 **L201** — race-21 NEW (line-shifted).
- 🟡 **L245** — result-subtype-mishandled.

## 5. cnk/src/subagent-store.ts

- 🔴 **L96** — `readFileSync(...).split('\n')` reads entire JSONL into memory — unbounded OOM for long-running sessions. Add byte/line cap; or stream via readline.
- 🟡 **L101** — malformed JSONL lines silently skipped (truncated writes invisible). Log warn with line + subagentId.
- 🟡 **L122** — LRU absence (race-21).
- 🟡 **L129** — `sweepIdle()` called on EVERY `appendEvent` — O(n) iteration of `_hotLastAccess` per append. Gate with timestamp.
- 🟡 **L151-154** — terminal clears `_hotEvents`/`_hotLastAccess` but NOT `_eventCounters`. Counter map grows unboundedly across many short runs.
- 🟡 **L219** — partial-cache fallback condition `> since+1` — exactly-equal case returns stale. Use `>=`.
- 🟡 **L239** — `terminalReached=true` even when terminal event past pagination limit. Caller stops early. Fix: only set true if terminal in returned batch.

## 6. cnk/src/tools/dispatch.ts

- 🔴 **L154-155** — `_markTerminalEmitted` set before `appendEvent`; on appendEvent throw mark=true + no terminal in JSONL → tail polls forever. Fix: rollback mark on throw (mirror cancel.ts:55 pattern).
- 🟡 **L43** — `_terminalEmitted` unbounded growth (race-25 NEW).
- 🟡 **L59-66** — FIFO eviction uses Set iterator across deletes — spec-undefined for all engines. Snapshot with `Array.from` first.
- 🟡 **L165** — non-terminal `appendEvent` throw drops original event silently. Log dropped event id.

## 7. cnk/src/adapters/codex.ts

- 🔴 **L109** — `runStreamed(args.intent, ...)` — untrusted LLM intent → SDK call, no sanitization. Trust boundary violation. Validate intent shape + length.
- 🟡 **L109-117** — error always `kind:'unknown'`, `retryable:false`. Add `classifyCodexError` parallel to `classifyClaudeError`/`classifyOpencodeError` for retry ladder.
- 🟡 **L122** — abort-drops-turn-completed CRIT (race-26 NEW, blind spot).
- 🟡 **L147** — abort→done misclassification. Add signal check, emit cancelled-error.
- 🟡 **L148-154** — catch always emits `kind:'unknown' retryable:false`. Same classification gap as L109.

## 8. cnk/src/adapters/antigravity.ts

- 🔴 **L207-220** — `if (ac.signal.aborted)` in finally is a snapshot check, not reactive. Signal aborted between `break outer` and finally check → wrong race path, potential hang on cancel. Make race-aware.
- 🟡 **L12** — race-26 NEW.
- 🟡 **L66** — `args.signal?.addEventListener` cleanup missing on normal exit.
- 🟡 **L103** — race-26 NEW (logger.error→terminal pattern).
- 🟡 **L152** — race-25 logger.error→terminal verified, MED severity gap (cnk MED, CC HIGH).
- 🟡 **L200** — race-26 NEW.

## 9. cnk/src/usage.ts

- 🟡 **L102** — `sanitizeCwdForProjectDir` differs from CC's exact sanitizer (special chars, case). Read project dir from cnk session event instead of recomputing OR validate against actual CC structure.
- 🟡 **L165** — `readCnkSubagentCwd` near-identical to `readCwdFromCnkJsonl` (L365). Will drift. Consolidate.
- 🟡 **L350** — `sessionId` via `split('/').pop()` from path; URL-encoded paths break. Use `path.basename` + `path.parse`.
- 🟡 **L365** — duplicate of L165 (see).

## 10. cnk/src/tools/tail.ts

- 🔴 **L16** — `Number(non-numeric since)→NaN`, `Math.max(0, NaN)→NaN`, `e.id > NaN` always false → empty events silently. Add `isNaN` guard, default `0`. (cnk demoted to nit; CC ground truth = CRIT.)

## 11. cnk/src/stdio-server.ts

- 🔴 **L102/L107** — no runtime validation of `DispatchInput` from MCP. `cwd` path-traversal, empty `intent` bypassing dispatch L102 guard (cast skips), arbitrary `agent` bypassing L105 guard. Parse with Zod or manual guards before cast. (cnk demoted to risk; CC ground truth = CRIT.)

---

## Test policy

- TDD: write failing test first per finding (`*.test.ts` adjacent), then fix.
- Build verify: `npm run build` after each file group.
- Suite verify: `npm test` after each file group; no regressions.

## Commit policy

- One commit per file (per fix-sweep precedent).
- Commit subject: `fix(cnk): <file> — N audit findings (<C>C+<H>H)`.
- Body: bullet list of finding L<line>:<problem>:<resolution>.
- Defer items must be noted in commit body with reason.

## Out of scope

- 🔵 nits (3 from cnk: gemini.ts:453, usage.ts:287, tail.ts:16-as-nit).
- ❓ q items (cancel.ts:45 — verify behavior in tests, downgrade if intentional).
