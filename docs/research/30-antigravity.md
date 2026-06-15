# Antigravity (`agy`) — architecture, design & implementation as a coding agent

Evidence depth: **low-medium / mostly inferred**. The official `agy` is a
closed Go binary; there are no types or open source. Evidence here is (a) live
`agy --help` / `agy models` [V], (b) binary `strings` mining [V-extracted /
I-interpreted], (c) the user's own `@sanchaymittal/antigravity-cli` (`ag`)
package as a **Rosetta stone** for the shared Antigravity sidecar [S], (d)
prior probe memory [M], (e) the cnk CE corpus [V]. Confidence legend in
`00-method-and-legend.md`. **Treat agy-internal claims as inference unless
marked [V].**

> **Naming caution.** Two different things both called "antigravity":
> - **`ag`** = user's npm `@sanchaymittal/antigravity-cli` — Node, reverse-engineers the **Antigravity.app sidecar** (`language_server`) via gRPC. cnk used this *before* 2026-06-15.
> - **`agy`** = the **official Google Antigravity CLI** (Go binary, v1.0.8). cnk's adapter switched to it in commit `4fdc4bb` (2026-06-15). This is what cnk drives *now*.

---

## 1. Snapshot

- `agy` 1.0.8, Go binary at `~/.local/bin/agy`. cnk shells out to it in print mode. [V]
- Multi-model over the **Antigravity subscription**: `agy models` → Gemini 3.5 Flash (L/M/H), Gemini 3.1 Pro (L/H), Claude Sonnet 4.6 (Thinking), Claude Opus 4.6 (Thinking), GPT-OSS 120B. [V] So agy is itself a provider-agnostic front-end — cnk-over-agy stacks two routers.
- The binary embeds Google's internal **"jetski"** agent prompt scaffolding (`google3/third_party/jetski/prompt/template_provider/templates/system_prompts/{skills,artifacts}.tmpl`, `step_strings/run_command.tmpl`). [V-string] So agy is a full, opinionated IDE-grade agent compressed into a CLI — not a thin wrapper.
- Highest error rate of the three real agents in the corpus (~30%), but **that data is from the OLD `ag`-sidecar adapter** (mostly "sidecar not discovered"), not the new `agy` path. [V, caveated]
- To cnk it is **text-only**: no structured event stream, so cnk reports stdout lines + synthetic usage. [S]

## 2. Agentic loop & turn model

Observed via the `ag` Rosetta (`src/agent.js`), which mirrors the sidecar's loop; the official `agy` loop is analogous but richer. [S→I]

- `MAX_TURNS = 50`. Messages = `[system, user]`; each turn calls inference with the tool defs; tool calls are executed and their observations appended; loop ends when the model stops calling tools or calls **`task_complete`**. [S]
- Turn 0 excludes `task_complete` to force at least one real action. [S]
- The official agy adds: a "workspace root" concept, **code search**, **Workflows** (markdown step-by-step guides), **artifacts**, screenshot/click feedback (IDE heritage), and strong verification discipline baked into the prompt ("NEVER GIVE UP verifying… NEVER submit unverified code"). [V-string]

## 3. System prompt & prompting surface

- `ag` system prompt (minimal): *"You are a coding agent working in `${cwd}`. Use tools… call `task_complete` when done. Do not ask for clarification. Do not hallucinate tool results."* [S]
- Official `agy` system prompt is **fixed and internal** (jetski templates compiled into the binary). cnk **cannot shape it** — there is no `--system-prompt` / `--append-system-prompt` flag (`agy --help` shows none). [V]
- cnk's only prompt lever is the **`--print=<intent>`** payload. The adapter passes `args.intent` verbatim as the flag value (to survive prompts starting with `-`). [S] No project-contract injection, no skills, no system shaping. Compare codex (auto-injects AGENTS.md) — agy does **not** ingest the repo's AGENTS.md/CLAUDE.md through any cnk-visible mechanism. [V/I]

## 4. Subagent / delegation model

- **agy DOES have internal subagents** — the binary strings contain `SubagentSteps` / `subagent` [V-string] (jetski internal fan-out). But there is **no external config surface**: no `agy --help` flag, no agents dir, no TOML/markdown agent files. The `plugin`/`plugins` subcommands manage *plugins*, not agents.
- So unlike codex (TOML `~/.codex/agents/`) and claude (`.claude/agents/`), **cnk cannot define, name, or configure an antigravity subagent**. agy decides internally whether/when to fan out; cnk only supplies the intent. It is a **leaf worker** to cnk in the sense that matters: the only lever is the prompt. [V/I]
- Extension is otherwise via **MCP**: `ag` reads `.ag/mcp.json`; agy has `plugin`/`plugins` subcommands + `import [gemini|claude]`. [V/S]
- **Consequence:** of the three, antigravity is the **only one whose native subagent quality cnk cannot reproduce** — there is no config handle. The best cnk can do is craft the single `--print` intent well; it cannot select a tuned `worker` persona the way it can (in principle) for codex/claude.

## 5. Skills mechanism

- agy **has** a skills system server-side: the binary embeds `system_prompts/skills.tmpl`, and **Workflows** are "markdown-based guides providing step-by-step instructions for specific tasks" — the antigravity analog of skills/slash-commands. [V-string]
- But there is **no cnk-visible flag to register or inject a skill/workflow** at print time. agy resolves skills/workflows from its own config + the Antigravity backend, not from anything cnk passes. [V/I]
- **Regression confirmed by codex's own review** of the agy-switch PR: the *old* antigravity adapter exposed a CNK-specific `load_skill` tool; the new pure-text `agy` path drops it. So switching to official agy **removed cnk's only skill-feeding hook for antigravity**. [A]
- Net: `skillManifest` is unused (as for all adapters) **and** there is no fallback — antigravity is the **worst** of the three for skills: not even filesystem-discovery accident helps, because cnk can't point agy at the parent's skills. [V/I]

## 6. Worktree / cwd / branch handling — the escape

This is the headline failure and the best-understood antigravity risk.

- `agy` has **no `--cwd` / `-C` flag** (verified absent from `--help`). The working directory is only the **process cwd** that cnk's `spawn` sets (`headless-cli.ts` passes `cwd: args.cwd`). [V/S]
- `--add-dir` = "**Add** a directory to the workspace (repeatable)" → maps to the protobuf `AddWorkspace`/`NewWorkspace` calls in the binary. It is **additive**, not a jail. cnk passes `--add-dir args.cwd`, which *adds* the worktree to the workspace set but does not restrict agy to it. [V]
- agy has a **`code search`** tool: `Use code search with the following arguments: query=(…), onlyPaths=(…), allowDirs=(…)`. [V-string] This searches across `allowDirs`, not just cwd.
- **Escape mechanism (memory `c64378f` probe, now mechanistically explained):** cnk dispatched agy with `--cwd <worktree>` semantics (spawn cwd) but agy's `code search` ranked the **main checkout** above the hidden `.claude/worktrees/…` path and edited the *wrong* tree. The cause was agy's **own filesystem search ranking**, not git resolution. The strings confirm the tool (`allowDirs`/`onlyPaths` code search) and the workspace-root model that make this possible. [M→V/I]
- Consequence: **branch mix-ups with antigravity are intrinsic to agy's design**, not just cnk passing the wrong cwd. Even a correct cwd can be overridden by agy's workspace/search resolution preferring a more "rooted-looking" sibling checkout. This is qualitatively worse than codex/claude (both deterministic to cwd).

## 7. Sandbox / confinement

- `agy --sandbox` = "Run in a sandbox with **terminal restrictions** enabled." [V] Key word **terminal**: it constrains the shell/`run_command` tool, **not** the file-write path.
- The `ag` Rosetta makes the mechanism concrete: `write_file` does `fs.writeFileSync(path.resolve(filePath), …)` with **no cwd jail** — an absolute or `../` path writes anywhere. `run_bash` is `execSync(…, {shell:true})`. So a "terminal sandbox" leaves the **write tool fully unconfined**. [S]
- This explains memory's empirical probes [M→V/I]: **`agy --sandbox` did not block writes** (V4 wrote to an absolute outside-path) precisely because sandbox ⇒ terminal-only, while writes bypass it.
- **cnk does not even pass `--sandbox`** — it passes `--dangerously-skip-permissions`. [V/S] So the antigravity worker runs with auto-approved tools, no terminal sandbox, and an unconfined write path. **Zero confinement.**
- `GetIsSandbox`/`GetSandboxId` protobuf strings suggest any real sandbox is a **server-side** Antigravity concept (cloud workspace), not a local OS jail cnk can rely on. [V-string/I]
- Verdict: antigravity is **un-confinable from cnk's current surface**. The only safe posture is OS-level external sandboxing (run the whole `agy` process under a Seatbelt/Landlock jail) — consistent with memory's corrected conclusion that antigravity must be **block-only / deferred-OS-sandbox**, while only codex self-confines. [M→V/I]

## 8. Headless / programmatic invocation surface (what cnk drives)

`agy --help` flags [V]: `--print=<prompt>` (alias `--prompt`, `-p`), `--print-timeout` (default 5m; cnk sets 30m), `--add-dir` (repeatable), `--model`, `--dangerously-skip-permissions`, `--sandbox`, `--continue`/`-c`, `--conversation <id>`, `--prompt-interactive`/`-i`, `--log-file`. Subcommands: `changelog, help, install, models, plugin(s), update`.

cnk's `buildAntigravityCommand` emits: `--dangerously-skip-permissions --print-timeout 30m0s --add-dir <cwd> [--model <m>] --print=<intent>`. [S] Notably it **omits `--sandbox`**, never uses `--continue`/`--conversation`, and has no way to inject skills/system-prompt/AGENTS.md.

## 9. Event stream & telemetry

- agy print mode emits **plain text** to stdout, not a structured stream. cnk's `HeadlessCliAgentAdapter` splits stdout into lines, emits each as a `message` event, and synthesizes a single zero-valued `usage` event (`costUsd:0`, tokens 0, `numTurns:1`, `serviceTier:'antigravity'`). [S]
- So for antigravity cnk has **no tool-call/tool-result visibility, no token counts, no cost, no per-turn telemetry** — the weakest observability of the three. The TUI LiveTail shows raw text only. [S]
- Terminal classification is heuristic: zero-exit + "please sign in"/"authentication required" → `auth` error; non-zero exit → classified from stderr; SIGTERM/cancel → `cancelled`. [S]

## 10. Auth, session & state side-effects

- Auth is via the **Antigravity subscription**, brokered through the Antigravity.app sidecar (`language_server_macos_arm`, discovered by `ag` via ps/lsof + CSRF token) or agy's own login. The adapter's auth classifier keys on "please sign in"/"authentication required" → instructs the user to `run \`agy\` interactively to sign in`. [V/S]
- **Hard external dependency:** the antigravity worker needs the Antigravity backend reachable (and historically Antigravity.app running). The corpus shows 11/37 antigravity dispatches failed, dominated by **"Antigravity sidecar not discovered"** (old `ag` adapter). [V] Even on the new agy path, a backend/auth dependency remains — an availability risk codex/claude (subscription tokens on disk) don't share to the same degree.
- Sessions persist server-side / via `--conversation` ids; cnk doesn't resume. State side-effects on the local home are smaller than codex, but the **availability coupling is larger**.

## 11. How cnk integrates today (adapter mapping) + gaps

`packages/adapters/src/adapters/antigravity.ts` (≈⅛ the size of claude/codex adapters) → `HeadlessCliAgentAdapter` running `agy --print`. [V/S]

Gaps (most severe of the three):
- **No confinement** — no `--sandbox`, additive `--add-dir`, unconfined write path, code-search escape. [V/I]
- **Branch/worktree escape is intrinsic** to agy's workspace/search resolution. [M→V/I]
- **No skills** — lost the `load_skill` hook in the switch; no flag to inject. [A/V]
- **No project contract** — agy ingests no AGENTS.md/CLAUDE.md via any cnk lever. [V/I]
- **No prompt shaping** — only the raw intent; agy's system prompt is fixed/internal. [V]
- **Blind telemetry** — text-only, synthetic zero usage, no cost/tokens/tools. [S]
- **Availability coupling** — needs the Antigravity backend/app up. [V]

What the switch *did* gain: an official, maintained CLI (vs a reverse-engineered sidecar wrapper), multi-model routing, and a richer internal agent — at the cost of cnk's `load_skill` hook and any structured stream.

## 12. Symptom → root cause (antigravity)

| Observed symptom | Antigravity-side root cause | Confidence |
|---|---|---|
| "Branch mix-up / edited wrong tree" | agy `code search` + workspace-root resolution can rank a sibling checkout above the spawn cwd; no `--cwd`, additive `--add-dir`. Intrinsic, not just cnk's cwd. | M→V/I |
| "Subagent escaped workspace" | `--sandbox` is terminal-only; write path unconfined; cnk doesn't even pass `--sandbox`; `--dangerously-skip-permissions`. | V/I |
| "Skills not fed" | Switch to official agy dropped the `load_skill` hook; no flag to inject skills/workflows. Worst of the three. | A/V |
| "Poor results / weak context" | No AGENTS.md/CLAUDE.md ingestion via cnk; only the raw intent reaches a fixed internal prompt. | V/I |
| High error rate (~30%) | Mostly old-`ag` "sidecar not discovered"; antigravity has a hard backend/app availability dependency. (Re-measure on the new agy path.) | V, caveated |
| No cost/usage in TUI | Text-only print mode → synthetic zero usage. | S |

**One-line takeaway:** antigravity is the highest-capability internal agent but the lowest-controllability target for cnk — fixed prompt, no skills hook, blind telemetry, a hard backend dependency, and a confinement model (`--sandbox` = terminal-only, additive workspaces, code-search escape) that makes its worktree/branch escapes *intrinsic*. It must be treated as **un-confinable from the CLI surface** and either externally OS-sandboxed or restricted to read-only/low-stakes tasks until cnk can wrap it.
