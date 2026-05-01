# Audit Follow-up Task List

Live tracker for the 2026-05-01 audit work. Mirrors the Claude Code session TaskList. Each task has a brief at `docs/tasks/p39-*.md` (committed).

**Last updated:** 2026-05-01 (post-cascade reconciliation — merged-today rows refreshed)

## Legend

- ✅ done (PR merged)
- 🔄 in_progress (PR open or work dispatched)
- ⏸ pending (not started)
- ❌ closed / superseded

## Audit B-tasks (original audit findings)

| ID | Subject | Status | PR | Brief |
|----|---------|--------|----|-------|
| B.1 | Fix RollingBuffer one-shot truncation (CRITICAL) | ✅ | #273 | `docs/tasks/p39-b1-rolling-buffer.md` |
| B.2 | Cleanup stale `'expert'` refs | ✅ | #267 | `docs/tasks/p39-b2-expert-cleanup.md` |
| B.2.1 | Drop stale model-router row from CLAUDE.md skills index | ✅ | #268 | `docs/tasks/p39-b21-claudemd-cleanup.md` |
| B.3 | Finish F-09 cross-process completion | ✅ | #266 | `docs/tasks/p39-b3-session-complete-sqlite.md` |
| B.4 | LRU-bound Phoenix exportedRuns Set | ✅ | #265 | `docs/tasks/p39-b4-phoenix-lru.md` |
| B.5 | Move antigravity probe to catalog | ✅ | #256 | `docs/tasks/p39-b5-antigravity-catalog.md` |
| B.5.1 | Fix #256 (catalog.test.ts:50 + revert OOS registry.ts:130) | ✅ | #262 | inline 2-line fix on existing branch |
| B.6 | Centralize agent default model literals | ✅ | #274 | `docs/tasks/p39-b6-agent-defaults.md` |
| B.7 | Correct scorer count + drop "decision tree" wording | ✅ | #240 | `docs/tasks/p39-b7-scorer-count.md` |
| B.8 | Fix atomic-write tmp-name race (CRITICAL) | ✅ | #246 | `docs/tasks/p39-b8-atomic-write-race.md` |

## Meta-fixes (chanakya cascade + observability)

| ID | Subject | Status | PR | Notes |
|----|---------|--------|----|-------|
| M.1 | claude-code skips task_complete → cascade | ✅ | #255 | bundled |
| M.2 | Reduce 5-min hardcoded agent timeout | ✅ | #255 | bundled |
| M.3 | Cascade discards prior agent work | ✅ | #255 | bundled |
| M.4 | `chanakya usage` shows $0.00 for Claude | ✅ | #270 | codeburn-inspired multi-agent usage TUI |
| M.5 | Live monitor + push on cascade event | ✅ | #275 | observe --notify emits cascade transitions |
| M.6 | Worker scope-adherence + OOS file revert | ❌ | — | superseded by M.14 commitAllowlisted + M.27 pre-push |
| M.7 | `task:decision` events not logged | ✅ | #272 | scorer postmortem events |
| M.8 | PR-URL regex too broad (M.1 follow-up) | ❌ | — | superseded by M.12 |
| M.9 | Idle watchdog default-on for all `_waitForSignal` | ✅ | (M.2 #255) | already wired: `DEFAULT_AGENT_IDLE_TIMEOUT_MS=120s` default at harness.ts:85+290 |
| M.10 | M.1 success path → duplicate `gh pr create` | ❌ | — | superseded by M.13 + tracked as M.19 |
| M.11 | Salvage partial-failure orphan | ✅ | #276 | salvage push 1-retry + push_failed event |

## Cascade-fix-fix (M.12+M.13+M.14 bundle)

| ID | Subject | Status | PR | Notes |
|----|---------|--------|----|-------|
| M.12 | Implicit-complete: scope PR-URL + AND-gate commits | ✅ | #259 | fixes #257 disaster vector |
| M.13 | createPR uses worker's intended branch | ✅ | #259 | bundled |
| M.14 | commitAllowlisted (no destructive commitAll) | ✅ | #259 | bundled |

## CI infra

| ID | Subject | Status | PR | Notes |
|----|---------|--------|----|-------|
| M.15 | Drop `continue-on-error: true` from CI test step | ✅ | #260 | unmasked 10 reds → M.20 + M.21 |
| M.20 | Sandbox.create fails on detached-HEAD CI | ✅ | #264 | skip-on-CI per brief (production path unaffected) |
| M.21 | `chanakya replay` exit code regression | ✅ | #264 | bundled with M.20 |
| M.22 | Salvage path UUID-branch refusal + commitAllowlisted | ✅ | #263 | no more CLAUDE.md destruction |
| M.27 | Sandbox.pushWithAllowlist refuses OOS at push time | ✅ | #271 | `docs/tasks/p39-m27-pre-push-allowlist.md` |

## Reviewer follow-ups (post-#259 minor coverage)

| ID | Subject | Status | Notes |
|----|---------|--------|-------|
| M.16 | Missing positive M.13 integration test | ✅ | #277 | merged 2026-05-01 |
| M.17 | `FEATURE_BRANCH_RE` misses `revert\|perf\|style\|build\|ci` | ✅ | #269 | regex expanded |
| M.19 | Extract prUrl from summary on createPR fail | 🔄 | — | dispatched (Agent worktree, this session) |

## How to continue

If this session ends and you want to pick up:

1. Read this file + the latest committed brief under `docs/tasks/p39-*.md` for any 🔄 / ⏸ task.
2. **DO NOT use `chanakya run` for non-trivial impl work** until you've verified: (a) `git log --oneline | grep -E "p39-(b8|m12m13m14)"` shows BOTH merged (atomic-write race + cascade-regression), AND (b) `gh pr list --state merged --search "p39-m20m21"` is non-empty (CI honest).
3. For any pending B-task: dispatch via chanakya with `node dist/cli/index.js run "Read docs/tasks/p39-bN-xxx.md and execute step-by-step. Push branch + open PR + call task_complete(<URL>). Title MUST use dashes (lint regex)." --agent auto 2>&1` (background).
4. For each opened PR: dispatch reviewer via Agent tool with `subagent_type: superpowers:code-reviewer`, model: `sonnet`, `run_in_background: true`. Pass: PR URL, BASE/HEAD SHAs, brief path, acceptance criteria, format spec.
5. **Orchestrator never auto-merges** — surface verdict + let user merge (per memory `feedback_per_pr_review_then_user_merge.md`).

## Recent disasters (for the bus-factor reader)

- **PR #257** (closed) — first M.1 implicit-complete dispatch produced a destructive garbage PR (CLAUDE.md +2/-125, UUID branch, foreign-org PR URL). Root cause: PR_URL_RE was repo-agnostic, fired on test fixture URL. Fixed by M.12+M.13+M.14 in PR #259.
- **CI was lying** — `continue-on-error: true` on `.github/workflows/test.yml` test step → all "CI green" verdicts pre-#260 should be re-verified.
