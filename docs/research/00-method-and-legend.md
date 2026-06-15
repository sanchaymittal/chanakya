# Coding-agent architecture research — method & legend

Research goal: understand **claude-code**, **codex**, and **antigravity** as
coding agents in enough depth to explain why cnk gets poor results when it
drives them as ephemeral subagents (bad prompting, skills not fed, worktree /
branch mix-ups, confinement escapes) and what each agent's design implies for
the fix.

This is **research only** — no adapter edits. Recommendations live in the
synthesis doc as findings, not patches.

## Documents

- `00-method-and-legend.md` — this file
- `10-codex.md`
- `20-claude-code.md`
- `30-antigravity.md`
- `40-synthesis.md` — symptom → root-cause → recommendation, cross-agent

All three agent docs use the **same section headers** so the synthesis is a
diff:

1. Snapshot
2. Agentic loop & turn model
3. System prompt & prompting surface
4. Subagent / delegation model
5. Skills mechanism
6. Worktree / cwd / branch handling
7. Sandbox / confinement
8. Headless / programmatic invocation surface (what cnk drives)
9. Event stream & telemetry
10. Auth, session & state side-effects
11. How cnk integrates today (adapter mapping) + gaps
12. Symptom → root cause

Every dimension is addressed for every agent, even when the honest answer is
"could not verify — inference: X." Coverage is symmetric; depth is not (codex
is open-source + local SDK + local config + transcripts; antigravity is an
opaque Go binary).

## Confidence legend (per claim)

- **[V]** Verified live this session — ran the command / read the file / parsed the artifact.
- **[S]** From installed source or type definitions (SDK `.d.ts`, adapter `.ts`).
- **[A]** From a captured run artifact (codex session rollout, `~/.cnk/subagents/*.jsonl`).
- **[M]** From prior project memory — treat as hypothesis; re-confirm before a synthesis leans on it.
- **[I]** Inference or external knowledge (e.g. knowledge-cutoff facts about codex-rs internals), not freshly verified here.

## Environment captured (2026-06-15)

| Agent | Binary | Version [V] | Lang | cnk adapter | Config home |
|---|---|---|---|---|---|
| claude-code | `~/.local/bin/claude` | 2.1.177 | — | `claude.ts` (in-process SDK) | `~/.claude/` |
| codex | `/opt/homebrew/bin/codex` | codex-cli 0.139.0 | Rust | `codex.ts` (`@openai/codex-sdk` 0.128.0, bundles own binary) | `~/.codex/` |
| antigravity | `~/.local/bin/agy` | 1.0.8 | Go | `antigravity.ts` (`agy` CLI print-mode) | `~/.antigravity/` + `/Applications/Antigravity.app` |

Corpus on this machine: **1010** `~/.cnk/subagents/*.jsonl` dispatch records,
**908** `~/.cnk/events/` CE logs, **141** `~/.codex/sessions/**/rollout-*.jsonl`
transcripts.

cnk adapter contract (`packages/adapters/src/adapter.ts`) — load-bearing for
all three docs: `AgentAdapterStartArgs = { intent, model?, cwd, signal?, skillManifest? }`.
**There is no confinement / branch / sandbox field.** `skillManifest` exists but
its doc comment forbids the daemon from inlining it as prompt text.
