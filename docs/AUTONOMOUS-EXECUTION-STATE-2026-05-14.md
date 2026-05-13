# Autonomous Execution State — 2026-05-14

**Single source of truth for the overnight autonomous run.** Open this first when reviewing in the morning.

## User authorization

User authorized full-autonomy execution on 2026-05-14 verbatim:

> "use advisor to make the further decisons and once the spec is ready have a 4.7 opus review it. and then implement it using subagents parallel. once implemented then use code reviewer on it. make the fixes. then merge the pr. then move to the UI task. and follow the same process use any skill at disposal. once everything is ready check it again."
>
> "share screenshots for the UI task, i want something like this to be implemented. Use skills and experts. I will be reviewing the stack once i wake up in morning so complete all the tasks, without waiting for my approval."

This explicitly overrides the `superpowers:brainstorming` HARD-GATE that normally requires user approval of design before implementation. Proceeding under explicit user override is recorded here for audit trail.

## Phases

| # | Phase | Status | Evidence | Next |
|---|-------|--------|----------|------|
| 1 | Storage spec | DONE | commits `c4c00c9` (initial) + Opus-fixes (pending commit) | Spec written 561 LOC; codex+advisor+Opus 4.7 all consulted; P1+P2 fixes applied |
| 2 | Storage plan | IN PROGRESS | — | invoke `superpowers:writing-plans` next |
| 3 | Storage impl | PENDING | — | parallel subagents via `subagent-driven-development` |
| 4 | Storage code review | PENDING | — | `/code-review:code-review` OR `/review` (decide by diff size) |
| 5 | Storage PR + merge | PENDING | — | `/ship`, gate on green CI |
| 6 | Post-merge verification gate | PENDING | — | Daemon boots clean + 88 baseline regressions count unchanged |
| 7 | UI brainstorm + spec | PENDING | — | brainstorm Claude Code-style polish (scope-honest subset) |
| 8 | UI plan + impl | PENDING | — | same as 2-3 |
| 9 | UI code review + merge | PENDING | — | same as 4-5 |
| 10 | Final full-stack check | PENDING | — | full test suite + manual PTY visual + no regressions |

## Decisions locked

### Storage rewrite (codex consult + advisor approved)

1. **Rip SQLite entirely** — Claude Code path, pure JSONL + filesystem control plane. No SQLite anywhere.
2. **Layout**: 4 per-concern JSONL append-only logs under `~/.cnk/` — `subs.jsonl` + `pids.jsonl` + `sub-seqs.jsonl` + `subject-seqs.jsonl`. Plus existing `~/.cnk/subagents/<id>.jsonl` event logs.
3. **Runtime**: unify under Bun (daemon + cnkcli both Bun). Kill `CNK_NODE_PATH` workaround from PR #424.
4. **Migration**: single-PR clean cutover. No compat read of old `cnk.db`. Existing subs lost on first daemon restart (acceptable).
5. **Signing keys**: base64-encoded in `subs.jsonl` line (NOT sidecar files). File-level chmod 0o600 on `subs.jsonl` provides protection. Per codex: "One append-only log, one atomic write path, one replay path. Sidecar keys create two-phase commit garbage."
6. **Daemon-only writer** for control-plane logs. Child processes notify daemon via existing IPC; daemon appends. No multi-writer.
7. **Fsync policy**: batched `fdatasync` every 100-250ms + sync on critical boundaries (subscription mutations, terminal events, shutdown, snapshot completion). NOT per-line.
8. **Compaction**: snapshot per concern at `>= 50k` lines OR `>= 16 MiB` bytes. Algorithm = freeze appends briefly + materialize projection + write `*.jsonl.next` + `fsync` + atomic rename + `fsync` parent dir + resume appends.
9. **Boot replay**: scan line-by-line, accept valid JSON only, truncate trailing partial line + warn, refuse-boot on bad-interior-record unless `--repair` flag.
10. **`proper-lockfile` replacement**: atomic `fs.mkdir(path, {recursive:false})` singleton-daemon lock. Stale detection = read `pid` file inside lockdir + `kill(0, pid)`. Cross-runtime safe (Node + Bun both support node:fs mkdir atomicity).
11. **Perf bars**: cold replay 100k control-plane records < 500ms on dev SSD. Steady-state hot-path append < 1ms p50 / < 5ms p95 per event (1 subscriber, excluding downstream notify I/O). Compaction critical section bounded.
12. **Test matrix**: replay determinism + crash safety (5 scenarios: post-append-pre-sync, mid-snapshot, post-snapshot-fsync-pre-rename, post-rename-pre-dirfsync, partial-trailing-line) + ordering + compaction correctness + Bun parity (full daemon suite under Bun + spawn/lock without `CNK_NODE_PATH`) + 1M-update soak + security (chmod 0o600 + key rotation replay).

### UI task

Scope-honest scoping per advisor:

- **First UI PR (highest leverage)**: user-message identification block (gray inverted + padding) + color theme (kill monochrome) + markdown render in assistant turns.
- **Deferred follow-up PRs**: collapsed tool-call rendering + token counts + context% in statusline + slash dropdown with timing + live agent reply streaming + ASCII banner.

This avoids PR #420's mega-PR mistake recurring.

## Stop conditions (BLOCKED-not-YOLO triggers)

If any of these fire, write `## BLOCKED` here with reason + attempted path + recommendation. Do NOT push through.

1. `proper-lockfile` → mkdir lock replacement fails after 3 attempts.
2. Post-impl test failure rate > 25% (signals locked decisions wrong).
3. Bun-compat surprise in a dep NOT on codex's audit list (codex audited proper-lockfile/ws/express/chokidar/commander/pino/nanoid/tweetnacl).
4. Subagent dispatched via `subagent-driven-development` reports irrecoverable git conflict.
5. Either PR's CI red after 2 fix iterations.
6. Daemon doesn't boot post-storage merge (blocks UI start).
7. Discover spec contradiction surfaced by Opus 4.7 review that requires user input.

## Skill chain used

- `superpowers:brainstorming` (active, wrapper) — gated by user override
- `superpowers:writing-plans` — pending
- `superpowers:subagent-driven-development` — pending
- `/codex` consult — DONE (139k tokens, 8 questions answered)
- `advisor` — DONE (pre-spec), pending re-call at phase boundaries
- `/code-review:code-review` OR `/review` — pending (decide at time by diff size)
- `/ship` — pending

## Reference docs

- Storage spec: `docs/superpowers/specs/2026-05-14-cnkcli-storage-rearchitecture-design.md` (writing now)
- UI spec: TBD (post-storage merge)
- Codex source patterns: `codex-rs/message-history/src/lib.rs` + `codex-rs/rollout/src/session_index.rs` + `codex-rs/thread-store/src/local/mod.rs`
- Related memory: `~/.claude/projects/-Users-sanchaymittal-github-chanakya/memory/project_chanakya_cnkcli_storage_rearch_brainstorm_2026_05_14.md`

## Updates log

- 2026-05-14 (start): branch `feat/cnk-storage-rearchitecture` created off main `8738a4e`. State doc + spec land in `c4c00c9`.
- 2026-05-14 (Opus review applied): Opus 4.7 review returned PASS WITH FIXES (2 P1 + 7 P2 + 3 P3 findings). P1.1 = `cnkd.lock` file/dir name collision → renamed singleton lock dir to `cnkd.lock.d/` + added legacy file unlink in §10.2 first-boot housekeeping. P1.2 = compaction critical section <50ms unachievable → split into Phase A (μs pointer-swap under mutex) + Phase B (background I/O <200ms outside mutex). P2 fixes = struck "modeled after Codex" misframing / expanded §10.3 file map by 17 sites (cli/status.ts + daemon/re-attach.ts ad-hoc-CREATE-TABLE + 15 test rewrites) / tiered §8.1 per-log repair (state-of-record hard-fail + hot-path auto-truncate) / added §8.2 cross-recovery scan from subagents/*.jsonl for subject-seq reconciliation / added sub_id reuse-forbidden invariant + appendBatchAndSync GC API + dirty-queue backpressure cap / added §6.4 per-RPC durability contract table / added Bun fdatasync+fs.watch parity smokes in §11.3 / soak demoted (merge-gate 100k×5 / nightly 1M) / added §16 operational contracts (cnk daemon stop cleanup + ~/.cnk hot-reload undefined + chokidar coalesce). P3 findings carried into impl plan as tasks.
