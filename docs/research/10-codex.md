# Codex — architecture, design & implementation as a coding agent

Evidence depth: **high**. Open-source agent (`codex-rs`), local SDK
(`@openai/codex-sdk@0.128.0`) with bundled binary, local config
(`~/.codex/config.toml`), 141 session rollouts, and a captured cnk→codex run
that reviewed the agy-switch PR. Confidence legend in `00-method-and-legend.md`.

---

## 1. Snapshot

- `codex-cli 0.139.0` installed via Homebrew cask; cnk drives `@openai/codex-sdk@0.128.0`, which **bundles its own `codex` binary** (`node_modules/@openai/codex/codex-darwin-arm64`). [V] So cnk's codex version is pinned by the SDK, *not* by the user's PATH codex — a version-skew surface.
- Rust core (`codex-rs`). Single-threaded agent loop. Subscription auth via ChatGPT tier (`~/.codex/auth.json`) or `OPENAI_API_KEY`. [V/S]
- Transport to cnk: SDK spawns the bundled binary as a child and streams **JSONL `ThreadEvent`s** over stdio. [S]
- Of the three agents, codex has the **strongest, most legible confinement** (OS sandbox + model is told its boundaries in-prompt). [V/A]

## 2. Agentic loop & turn model

- A **`Thread`** holds the conversation; each prompt is a **`Turn`**; a turn encompasses all events while the model processes one prompt. `runStreamed(input)` → `{ events: AsyncGenerator<ThreadEvent> }`; `run()` returns the completed `Turn { items, finalResponse, usage }`. [S]
- Turn lifecycle events: `thread.started` → `turn.started` → (`item.started`/`item.updated`/`item.completed`)\* → `turn.completed` (carries `Usage`) | `turn.failed`. Fatal stream errors → top-level `error`. [S]
- Items the agent can emit: `agent_message`, `reasoning`, `command_execution` (bash), `file_change` (patch apply), `mcp_tool_call`, `web_search`, `todo_list`, `error`. [S]
- The loop is **linear and single-agent**: there is no "spawn a child agent" item or event in the SDK surface. Planning is surfaced as a `todo_list` item, not as sub-agents. [S]

## 3. System prompt & prompting surface

Reconstructed from a real cnk→codex rollout (`~/.codex/sessions/2026/06/14/rollout-...019ec6d2....jsonl`, originator `codex_sdk_ts`). [A]

Codex assembles the context as distinct messages:

1. **`developer` message (~20 KB)** — the system/policy prompt. Notable embedded blocks:
   - `<permissions instructions>`: tells the model in plain language *"`sandbox_mode` is `workspace-write`: read anywhere, edit `cwd` + `writable_roots`, other dirs need approval, network restricted, approval policy never."* The model is explicitly told its sandbox boundary. [A]
   - `<apps_instructions>`: "Apps (Connectors)" == sets of MCP tools under a `codex_apps` MCP; triggerable by `[name](app://id)` or implicitly; lazy-loaded via a `tool_search` tool. [A]
2. **First `user` message (~12 KB)** — `# AGENTS.md instructions for <cwd>` wrapping the repo's `AGENTS.md` verbatim in `<INSTRUCTIONS>…</INSTRUCTIONS>`. **Codex auto-discovers and injects `AGENTS.md` from `cwd`.** [A]
3. **`turn_context`** record — machine-readable mirror of the policy: `approval_policy`, `sandbox_policy {type, writable_roots, network_access}`, `permission_profile`, date, timezone. [A]
4. **The cnk-supplied `intent`** as the final `user` message (in the captured run: *"Use the code-reviewer skill. Review PR #455 / branch … Do not edit files…"*, 499 chars). [A]

Design implication: codex's prompt quality is **mostly self-assembled** from `cwd`. cnk only supplies the task text. The single biggest lever cnk has over codex output quality is **what `cwd` points at** (determines AGENTS.md) and **whether the intent names the skill**.

## 4. Subagent / delegation model

> **Correction (2026-06-15):** an earlier draft of this doc claimed codex had
> "no native sub-agent primitive." **That was wrong** — read off the bundled
> SDK 0.128.0 type surface, which predates the feature. The codex **CLI 0.139.0
> ships first-class subagents** (https://developers.openai.com/codex/subagents).
> The SDK cnk drives (0.128) simply doesn't expose them yet — a version-skew
> blind spot, not an absence.

Real mechanism [V-doc + V-local]:

- **Custom agents are standalone TOML files** in `~/.codex/agents/` (personal) or `.codex/agents/` (project-scoped) — one agent per file.
- Fields: required `name`, `description`, `developer_instructions`; optional `nickname_candidates`, `model`, `model_reasoning_effort`, `sandbox_mode`, `mcp_servers`, `skills.config` — **all optional fields inherit from the parent session when omitted**.
- **Three built-in agents ship by default:** `default` (general), `worker` (execution-focused), `explorer` (read-heavy exploration). A custom agent whose `name` matches a built-in takes precedence.
- **Invocation is explicit:** "Codex only spawns a new agent when you explicitly ask it to" (natural language, e.g. "spawn one agent per point"); named delegation by `name`; `/agent` switches/inspects active agent threads.
- **Inheritance:** subagents inherit the parent's sandbox + approval policy, and codex "reapplies the parent turn's live runtime overrides when it spawns a child." Skills/MCP are per-agent via `[skills.config]` / `[mcp_servers]`.
- **Parallelism & cost controls** in the `[agents]` config block: `max_threads` (concurrent cap, default 6), `max_depth` (nesting, default 1, blocks deep recursion), `job_max_runtime_seconds` (per-worker timeout for batch). Experimental `spawn_agents_on_csv` fans one worker per CSV row; workers call `report_agent_job_result` once.
- Explicit cost note from the doc: *"Because each subagent does its own model and tool work, subagent workflows consume more tokens than comparable single-agent runs."*

**Consequence for cnk:** codex is NOT just a leaf — it has the **richest, most configurable native subagent surface of the three** (per-agent model/effort/sandbox/skills + parallelism caps). The `worker`/`explorer` built-ins are codex's own tuned personas for delegated work. cnk currently bypasses all of this (drives a generic `codex exec` via SDK 0.128), so a cnk-dispatched codex task does **not** get codex's tuned `worker` config. Reproducing it is the core of the "ideal implementation" (see `50-ideal-subagent-implementation.md`).

## 5. Skills mechanism

- Codex has a **native skills system**, config-registered rather than purely auto-discovered. `~/.codex/skills/` holds 62 skill dirs (e.g. `code-reviewer/SKILL.md`, `gstack-*`, `figma`). [V]
- Registration/visibility is controlled in `~/.codex/config.toml` via `[[skills.config]] path=".../SKILL.md" enabled=<bool>` entries (figma/figma-implement-design observed `enabled=false`). [V]
- Plugins layer on top: `[plugins."superpowers@openai-curated"] enabled=true`, `[plugins."github@openai-curated"]`. [V]
- **Invocation is by name in the prompt.** In the captured run the intent said *"Use the code-reviewer skill"* and codex complied: *"Using `code-reviewer` as requested."* [A]
- Key integration fact: these skills load from the **user's `~/.codex/` home**, not from anything cnk passes. cnk's `skillManifest` is **never forwarded to codex**; codex sees only whatever happens to be enabled in the user's global config. [S] So cnk's "feed the parent's skills to the child" intent is entirely unmet for codex — it works only by the accident that the user's codex home already has overlapping skills.

## 6. Worktree / cwd / branch handling

- cnk passes `workingDirectory: args.cwd` to `startThread()` (and the SDK's child gets that cwd). [S]
- Codex records git state at session start: the rollout `session_meta.git` captured `commit_hash`, `branch` (`feat/antigravity-cli-official`), `repository_url`. [A] Codex is **git-aware** and pins to whatever branch is checked out **in `cwd`**.
- `skipGitRepoCheck` (cnk sets it false by default) gates whether codex refuses to run outside a git repo. [S]
- Codex does **not** resolve a repo by name or search the filesystem for a better checkout — it uses the literal `cwd`. [A/I] This is the opposite of the antigravity escape: codex's branch == the worktree's branch, deterministically. Branch mix-ups with codex therefore come from **cnk handing it the wrong cwd**, not from codex roaming.

## 7. Sandbox / confinement

- **Real OS-level sandbox.** `SandboxMode = read-only | workspace-write | danger-full-access`. cnk default is `workspace-write`. [S]
- Under `workspace-write` the captured `turn_context.sandbox_policy` showed: writable roots = `cwd` + `/private/tmp` + `$TMPDIR` + `~/.codex/memories`; `network_access: false`. The model is *told* this and edits outside require approval (and approval policy is `never`, so they're rejected). [A]
- macOS implementation is Seatbelt (`sandbox-exec` profiles); Linux uses Landlock + seccomp. [I — from codex-rs general knowledge, not re-verified from source here.] The `codex sandbox` and `codex debug` subcommands exist to run/inspect it. [V]
- This is the load-bearing confirmation of memory's "**only codex truly confines**" [M→V]: codex enforces write-confinement at the OS layer regardless of model behavior, and additionally hard-codes the boundary into the prompt. Caveat: `~/.codex/memories` and TMPDIR are writable outside `cwd` — a bounded cross-task persistence/leak surface.

## 8. Headless / programmatic invocation surface (what cnk drives)

`codex exec` is the non-interactive surface. Flags relevant to an orchestrator [V from `codex exec --help`]:

- `-s, --sandbox {read-only|workspace-write|danger-full-access}` — sandbox policy.
- `-C, --cd <DIR>` — working root (codex *does* have an explicit working-root flag).
- `--add-dir <DIR>` — additional **writable** dirs alongside the primary workspace.
- `--dangerously-bypass-approvals-and-sandbox` — full bypass.
- `--skip-git-repo-check`, `--ephemeral` (don't persist session files), `--ignore-user-config`, `--ignore-rules`.
- `-c key=value` / `--config` — override any config.toml value (dotted TOML path). `--profile` layers a named config.

cnk instead drives the **SDK** (`@openai/codex-sdk`), whose `ThreadOptions` are:
`model, sandboxMode, workingDirectory, skipGitRepoCheck, modelReasoningEffort, networkAccessEnabled, webSearchMode, webSearchEnabled, approvalPolicy, additionalDirectories`; and `CodexOptions`: `codexPathOverride, baseUrl, apiKey, config (dotted overrides), env (replaces process.env if set)`. [S]

**cnk's `buildCodexStartOptions` sets only `sandboxMode` (workspace-write), `approvalPolicy` (never), `skipGitRepoCheck` (false)** plus `model` + `workingDirectory`. Unused knobs that matter (see §11/§12):
`modelReasoningEffort`, `additionalDirectories`, `networkAccessEnabled`, `webSearchMode`, `--ephemeral`, `env` isolation, `config` overrides. [S]

## 9. Event stream & telemetry

- cnk's `translateThreadEvent` maps each `ThreadEvent` to AgentEvents: `command_execution`/`file_change`/`mcp_tool_call`/`web_search`/`todo_list` each become a paired `tool_call`+`tool_result`; `agent_message`→message, `reasoning`→thought, `turn.completed`→per-turn usage, `turn.failed`/`error`→classified error. [S]
- **Cost/model are not exposed by the SDK JSONL layer.** cnk emits `costUsd: 0` and echoes `args.model` because the Rust `SessionConfiguredEvent` (model/provider/service_tier) is stripped before the JSONL exec output. [S — documented in `codex.ts:225`] So codex telemetry in cnk is token-accurate but cost-blind and model-unconfirmed.
- Codex `Usage` = `{input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens}` per turn; cnk accumulates across turns into a session-level usage event. [S]

## 10. Auth, session & state side-effects

- Auth: ChatGPT subscription (`~/.codex/auth.json`) or `OPENAI_API_KEY`. [S]
- **State pollution (notable, observed live):** cnk codex dispatches mutate the user's **global** `~/.codex/config.toml`. It now contains dozens of `[projects."/private/var/folders/.../cnk-live-cwd-*"] trust_level = "trusted"` entries plus at least one block carrying `approval_policy = "never"` / `sandbox_mode = "danger-full-access"`. [V] Because cnk runs with `approval_policy=never`, codex auto-persists trust for each new cwd. Every dispatch also writes a rollout under `~/.codex/sessions/**` (141 present) since cnk does not use `--ephemeral`. [V]
- Implication: cnk's "ephemeral subagent" promise leaks. Codex runs leave durable trust grants + transcripts in the user's home. `--ephemeral` + an isolated `CODEX_HOME`/`env` would close this.

## 11. How cnk integrates today (adapter mapping) + gaps

`packages/adapters/src/adapters/codex.ts` — in-process via `@openai/codex-sdk`, daemon path wraps it in an out-of-process `cnk run-subagent` (Bun) child, which itself spawns the SDK's codex binary. [S/A]

What works well:
- Rich native event translation (tool calls, reasoning, todos, usage). [S]
- Real OS confinement preserved (`workspace-write`). [S/A]
- AGENTS.md auto-injection gives codex project context **for free when `cwd` is the repo**. [A]
- Intent validation (non-empty, ≤256 KiB) at the trust boundary. [S]

Gaps:
- **Skills not forwarded.** `skillManifest` is ignored; codex only sees skills enabled in the *user's* global config. cnk-as-parent cannot make a parent skill available to the codex child. [S]
- **Reasoning effort uncontrolled.** cnk omits `modelReasoningEffort`, so codex inherits the user's global `model_reasoning_effort = "xhigh"` [V] — maximum cost/latency, the opposite of what a cheap bounded subagent wants.
- **Not ephemeral / not env-isolated.** No `--ephemeral`, no isolated `CODEX_HOME`; pollutes global config + sessions. [V]
- **Cost-blind telemetry** (`costUsd: 0`) — orchestration can't budget codex. [S]
- **Version skew:** SDK-bundled codex (0.128.0) ≠ PATH codex (0.139.0); the contract cnk tested against may differ from what the user sees interactively. [V]

## 12. Symptom → root cause (codex)

| Observed symptom | Codex-side root cause | Confidence |
|---|---|---|
| "Poor results / weak context" | Codex relies on `cwd`'s `AGENTS.md`. If cnk dispatches into a bare/empty worktree or non-repo temp dir, codex gets **no project contract** and degrades. | A/I |
| "Skills not fed" | `skillManifest` never reaches codex; codex sees only the user's globally-enabled `~/.codex/skills`. Overlap is coincidental. The agy-switch PR even shows codex *noticing* an analogous `load_skill` tool was dropped. | S/A |
| "Branch mix-up" | Codex pins to the branch checked out in `cwd` — deterministic. Any mismatch is **cnk handing the wrong cwd**, not codex roaming. | A |
| Unexpected cost / slowness | Inherited `model_reasoning_effort=xhigh` from global config; cnk never pins effort. | V/S |
| "Subagent wasn't ephemeral" | No `--ephemeral`; trust grants + rollouts persist in user home. | V |
| Cost can't be tracked | SDK JSONL strips cost/model; cnk emits `costUsd:0`. | S |

**One-line takeaway:** codex is the best-behaved leaf worker of the three — strong OS confinement, deterministic branch, free AGENTS.md context — but cnk under-drives it: skills unfed, reasoning effort/ephemerality/env left to the user's global state, and cost telemetry blind.
