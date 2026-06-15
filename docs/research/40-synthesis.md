# Synthesis — why cnk gets poor results, and what each agent's design implies

Read the per-agent docs first (`10-codex.md`, `20-claude-code.md`,
`30-antigravity.md`). This doc is the cross-agent diff and the symptom →
root-cause → recommendation map. **Research findings, not patches** — no
adapter edits in this pass. Confidence markers per the legend in
`00-method-and-legend.md`.

---

## 0. The one root cause behind most symptoms

The cnk adapter contract is:

```ts
AgentAdapterStartArgs = { intent, model?, cwd, signal?, skillManifest? }
```

It has **no field for confinement, branch/worktree intent, project-context
injection, reasoning effort, turn budget, or skill activation**. So every
integration seam is improvised per-adapter, and **each agent's *defaults* leak
through unmanaged**. The symptoms the user observes (poor results, bad
prompting, skills not fed, branch/worktree mix-ups, confinement escapes) are
all instances of: *cnk asks for "do this task in this cwd" and inherits
whatever the underlying agent does by default — which differs wildly across
the three.* The three agents sit at very different points on a
**capability-vs-controllability** curve, and cnk currently drives all of them
with the same thin call.

## 1. Cross-agent comparison (the 12 dimensions)

| Dimension | codex | claude-code | antigravity (`agy`) |
|---|---|---|---|
| Transport to cnk | SDK→binary, JSONL events [S] | in-process SDK, SDKMessage stream [S] | CLI print mode, **plain text** [S] |
| Native subagents | **first-class, TOML** `~/.codex/agents/`, built-in worker/explorer, max_threads/depth [V-doc] (earlier draft wrongly said "none" — SDK 0.128 skew) | **first-class** `.claude/agents/` + `--agents`, `isolation:worktree`, auto-delegate [V-doc] | internal `SubagentSteps`, **no config surface** [V-string] |
| Project contract | **auto-injects repo AGENTS.md** from cwd [A] | live-probed: loads user-**global** `~/.claude/CLAUDE.md`, **not** repo AGENTS.md → wrong layer [V] | injects **nothing** via cnk [V/I] |
| Skills (native) | config-registered `~/.codex/skills` [V] | filesystem-discovered + `skills:'all'` [S] | server-side "Workflows"/jetski skills [V] |
| Skills fed by cnk | **no** (`skillManifest` ignored) [S] | **no** (deprecated `Skill`-in-tools, no preload) [S] | **no** (lost `load_skill` hook in switch) [A] |
| Prompt shaping by cnk | task text only; rest self-assembled [A] | full system prompt (subagent shape) [S] | **task text only; system prompt fixed/internal** [V] |
| cwd determinism | deterministic to cwd [A] | deterministic to cwd [S] | **escapes via code-search/workspace** [M→V/I] |
| Confinement | **OS sandbox (workspace-write), model told boundary** [A] | could (perm rules+sandbox) but cnk runs **bypassPermissions → none** [S] | `--sandbox`=terminal-only; write path unconfined; cnk passes **none** [V/I] |
| Telemetry to cnk | tokens yes, **cost no** (`$0`) [S] | **tokens + real cost** (`total_cost_usd`) [S] | **none** (synthetic `$0`, no tools/tokens) [S] |
| Effort/turn control | available, **unused** (inherits global `xhigh`) [V/S] | available, **unused** [S] | not exposed [V] |
| State side-effects | **mutates global config.toml + sessions** [V] | sessions in `~/.claude/projects` [S] | server-side; **hard app/backend dependency** [V] |
| Corpus error rate | ~20% [V] | ~10% [V] | ~30% (old `ag` adapter) [V] |

> **Caveat on the error-rate row:** small N (9, 7, 11 errors over 88/35/37
> dispatches) and a terminal of `done` only means the agent exited cleanly —
> it does **not** grade output quality. A clean `done` can still be a poor
> result. Treat the rates as a coarse availability signal, not a quality
> ranking; the antigravity figure is from the *old* `ag` adapter and needs
> re-measuring on the agy path.

**Headline inversion (live-verified):** people assume claude-code is the
best-integrated target. In *this* repo, **codex provably injects the repo's
12 KB `AGENTS.md`** (rollout `[A]`), while a controlled claude dispatch
(`20-claude-code.md §3a`) loaded the **user's global `~/.claude/CLAUDE.md`**
(personal prefs) and **not** the repo's `AGENTS.md` contract — i.e. claude gets
the *wrong context layer*, not "more" context. Antigravity injects neither.
Integration quality ≠ agent quality, and the gap is in *which* context reaches
the worker, not just how much.

## 2. Symptom → per-agent root cause → recommendation

### Symptom A — "poor results / bad output"
- **codex:** good *iff* cwd is the repo (AGENTS.md auto-injected) and the skill is named; degrades into a context-free temp dir. [A]
- **claude:** live-probed — worker loads the user's **global** `~/.claude/CLAUDE.md` (personal prefs, often pointing at tools it lacks) but **not** the repo's `AGENTS.md` contract; subagent shape also strips the preset. Wrong-layer context, not absent context. [V]
- **antigravity:** only the raw intent reaches a fixed internal prompt; no contract, no skills. [V/I]
- **Finding:** the dominant lever is **project-context injection**, and it is *unmanaged*. Recommend a contract field that lets the daemon guarantee the relevant context reaches each agent **via its native mechanism** (codex: ensure cwd has AGENTS.md / pass repo root; claude: synthesize a CLAUDE.md or pass `settingSources:['project']` + an AGENTS-derived prompt via `appendSystemPrompt`; antigravity: prepend a compact contract block into `--print` since it has no other channel). Per-agent, not one-size.

### Symptom B — "bad prompting"
- Each agent assembles its prompt very differently (codex: developer+AGENTS+turn_context; claude: subagent prompt; antigravity: fixed jetski). cnk supplies only `intent`. [A/S/V]
- **Finding:** cnk's `intent` is doing too many jobs (task + context + skill activation + constraints). Recommend separating **task** from **context** from **policy** in the contract so each adapter can route them to the right native channel instead of concatenating into one string.

### Symptom C — "skills not fed" (the clearest dead-letter)
- `skillManifest` is defined in the contract but **wired into zero adapters** [S]; its doc comment even forbids inlining it as prompt text. So it is a **dead field**.
- codex skills come only from the user's globally-enabled `~/.codex/skills`; claude only via filesystem-discovery accident on the deprecated `Skill`-in-tools path; antigravity **lost its only hook** (`load_skill`) in the agy switch. [S/A]
- **Finding (highest-leverage, lowest-risk):** make `skillManifest` actually do something, **per native mechanism**:
  - codex → ensure the named skill is enabled in config (or pass `-c`/profile) and **name it in the intent** (proven to work: "Use the code-reviewer skill" [A]).
  - claude → stop using `Skill`-in-tools; set `skills: 'all'` or the manifest's names on the AgentDefinition (the non-deprecated path). [S]
  - antigravity → no flag exists; either restore a cnk-side `load_skill`-style tool (regression from the switch) or accept skills are unavailable and document it. [A/V]

### Symptom D — "branch / worktree mix-up"
- codex & claude are **deterministic to cwd** — any mix-up is **cnk handing the wrong cwd** (fixable upstream of the adapter). [A/S]
- antigravity **escapes intrinsically**: `agy` has no `--cwd`, `--add-dir` is additive, and its `code search` (`allowDirs`/`onlyPaths`) can rank a sibling/main checkout above the spawn cwd. [M→V/I]
- **Finding:** split the fix. For codex/claude, audit cnk's worktree/cwd resolution (the bug is on cnk's side of the boundary). For antigravity, **no cwd argument can guarantee containment** — it needs an external OS jail or restriction to read-only tasks.
- **Live reproduction [V, 2026-06-15]:** while *implementing* this contract via Sonnet/Haiku subagents (Claude Code's own Agent/Task mechanism), the first dispatched subagent's default cwd was the **main checkout repo-root**, not the caller's worktree — despite an explicit "work from `<worktree>`" instruction. It wrote files and **committed to an unrelated branch (`chore/cnk-landing-page-spec`)**; recovered via `git cherry-pick`→worktree + `reset --hard` on the polluted branch. Root cause is general: a spawned subagent inherits the *project root* as cwd, not the orchestrator's worktree, and per-call shell state doesn't persist — so a single "work from X" line is silently ignored. **Fix that worked:** absolute worktree paths for every file op + `cd <abs-worktree> &&` prefixed on *every* Bash call + a pre-commit `git branch --show-current` assertion. This is the same class of failure cnk hits dispatching codex/antigravity into worktrees, now confirmed against Claude Code's own subagents — strengthening the case for a contract-level `confinement.isolation:'worktree'` that the daemon *constructs and enforces*, rather than passing a cwd hint and hoping.

### Symptom E — "confinement escape"
- **Only codex self-confines** (OS sandbox `workspace-write`, boundary stated in-prompt). [A]
- claude *could* (permission rules + `sandbox`) but cnk's `bypassPermissions` removes all of it. [S]
- antigravity `--sandbox` is **terminal-only**; the write path is unconfined; cnk doesn't even pass `--sandbox`. [V/I]
- **Finding:** confinement must move into the **contract** (a `confinement` field on `AgentAdapterStartArgs`), with a **3-tier strategy** matching each agent's reality:
  1. **codex** → keep `workspace-write` (already confines); just stop polluting global config (use `--ephemeral` + isolated `CODEX_HOME`).
  2. **claude** → switch from blanket `bypassPermissions` to permission rules scoped to cwd (+ optional `sandbox:{enabled:true}`), trading some automation friction for real containment.
  3. **antigravity** → **un-confinable from the CLI**; wrap the whole `agy` process in an OS sandbox (Seatbelt/Landlock) or gate it to read-only/low-stakes work. This matches memory's "block-only / only codex truly confines" conclusion. [M→V/I]

## 3. Secondary findings (worth a ticket each)

- **Cost blindness:** only claude reports real cost; codex emits `$0`, antigravity emits synthetic `$0`. Routing decisions ("delegate when cheaper") can't be cost-aware for 2 of 3 agents. [S]
- **Reasoning-effort leak (codex):** cnk omits `modelReasoningEffort`, so codex inherits the user's global `model_reasoning_effort = "xhigh"` — max cost/latency for "cheap bounded subagents." Pin it per dispatch. [V/S]
- **Ephemerality leak (codex):** no `--ephemeral`/isolated home → dozens of `trust_level="trusted"` entries + 141 rollouts accumulate in the user's `~/.codex`. The "ephemeral subagent" promise leaks state. [V]
- **Availability coupling (antigravity):** hard dependency on the Antigravity backend/app; biggest contributor to its error rate. Health-check before dispatch; fall back to another provider. [V]
- **Version skew:** codex (SDK-bundled 0.128.0 vs PATH 0.139.0) and claude (SDK-bundled vs PATH 2.1.177) — cnk's tested contract can diverge from what the user runs interactively. [V]
- **Antigravity skill regression:** the 2026-06-15 agy switch dropped the `load_skill` tool; codex's own review flagged it. If antigravity skills matter, this is a regression to reopen. [A]
- **Global-memory leak (claude):** the same live probe showed cnk's claude worker pulls in the user's **global `~/.claude/CLAUDE.md`** (personal graphify/gstack workflow). Beyond being wrong-layer context, this leaks the operator's personal instructions into every isolated subagent — a context-pollution and mild confidentiality concern. `--bare` or `settingSources: []` would suppress it (then inject the *project* contract explicitly). [V]

## 4. Recommended next steps (still research-shaped)

1. **Promote the contract.** Add `confinement`, `projectContext`, and make `skillManifest` live — three fields, each routed per-adapter to the native mechanism. This is the structural fix behind 4 of the 5 symptoms. *(Design spike, then plan.)*
2. **Per-agent confinement strategy** (codex keep+ephemeral, claude permission-rules, antigravity OS-jail-or-restrict). *(Highest safety value.)*
3. **Live A/B on context injection:** dispatch the same task to claude with vs without an injected AGENTS-derived prompt; measure output quality. Confirms Symptom A's dominant lever. *(Cheap empirical follow-up.)*
4. **Re-measure antigravity error rate on the new agy path** (corpus is old-`ag`). *(Data hygiene.)*
5. **Reopen the antigravity `load_skill` regression** decision. *(Product call.)*

**Bottom line:** cnk's "any agent as a subagent" works mechanically, but the
three agents differ most exactly where cnk is thinnest — context, skills,
confinement, branch resolution. codex is the best-behaved leaf (self-confining,
free AGENTS.md, deterministic) yet under-driven; claude is the most capable yet
unconfined and, in this repo, context-starved; antigravity is the most powerful
internal agent yet the least controllable and intrinsically escape-prone. The
fix is not per-adapter patches but **a richer contract that lets the daemon
drive each agent's native mechanism for context, skills, and confinement.**
