# Claude Code — architecture, design & implementation as a coding agent

Evidence depth: **medium-high**. Closed-source agent, but cnk drives it
in-process through `@anthropic-ai/claude-agent-sdk@0.2.141` (types fully
readable), the `claude` 2.1.177 CLI is local, and the CE corpus has 88
claude-code dispatches (~10% error). Confidence legend in `00-method-and-legend.md`.

---

## 1. Snapshot

- `claude` 2.1.177. cnk drives the **Agent SDK in-process** (`@anthropic-ai/claude-agent-sdk@0.2.141`), which spawns a bundled `claude` binary (`claude-agent-sdk-darwin-arm64`). [V/S]
- Auth: OAuth subscription auto-discovered from `~/.claude/` — no API key in cnk's path. [S]
- Empirically the most-used real agent in the corpus: 88 dispatches, 79 done / 9 error (~10%). [V]
- **Only one of the three with first-class native subagents** (Agent/Task tool) — and cnk drives claude *as* a subagent using that very mechanism. [S]
- Richest event stream and the **only agent that reports real cost** (`total_cost_usd`) to cnk. [S]

## 2. Agentic loop & turn model

- `query({ prompt, options })` → `AsyncIterable<SDKMessage>`. Message types cnk consumes: `assistant`, `user` (carries `tool_result` blocks), `result` (terminal, carries session usage + subtype), `auth_status`. [S]
- A turn = one model round-trip; `result.num_turns` counts them; `maxTurns` can cap (cnk leaves it uncapped). [S]
- The loop, tools, and permission prompts are all inside the SDK/binary; cnk only consumes the translated stream. [S]

## 3. System prompt & prompting surface

- Default top-level "claude_code preset" is large — skill catalog + CC instructions + hook plumbing, ~30–50K tokens. [S-comment, claude.ts:21]
- **cnk deliberately runs the worker in *subagent shape*** via the SDK `agent` + `agents` options, which **replaces the top-level preset entirely** with a minimal task prompt (`CNK_AGENT_PROMPT`). Rationale is empirical (claude.ts:22-33): cnk top-level `cache_create` was 80–95K tok vs a CC subagent's whole run at 79K — i.e. the preset overhead alone exceeded an entire subagent run. Subagent shape closes that gap. [S]
- Prompting knobs available: `systemPrompt` (string = fully custom; or `{preset, append}`), `appendSystemPrompt`, `--exclude-dynamic-system-prompt-sections` (move cwd/env/git-status to first user message for cache reuse). [S/V]
- `settingSources`: **when omitted, all filesystem sources load (matches CLI defaults); must include `'project'` to load `CLAUDE.md`.** cnk omits it → sources load by default. [S]
- **Project-contract gap [V — live-verified, see §3a]:** claude-code's auto-loaded project memory is `CLAUDE.md` / `CLAUDE.local.md`, **not** `AGENTS.md`. The bundled SDK binary has 171 `CLAUDE.md` + 23 `CLAUDE.local.md` refs vs only 2 `AGENTS.md` — and those 2 are inside an `/init` codebase-survey template ("look at existing CLAUDE.md, .claude/rules/, AGENTS.md…"), not the auto-memory path. This repo has **no `CLAUDE.md`**; its contract is `AGENTS.md`. A live probe (below) confirms the consequence: cnk's claude worker loads the **user's global `~/.claude/CLAUDE.md`** but **not the repo's `AGENTS.md`** — i.e. it gets the *wrong context layer* (personal global prefs), not the project contract.

### 3a. Live probe — what context the claude worker actually receives [V]

A controlled dispatch mirroring the adapter exactly (subagent shape via `agent`/`agents`, `bypassPermissions`, `thinking:disabled`, `model: haiku`, `cwd` = this worktree which contains `AGENTS.md`, **`tools: []`** so the answer can only come from auto-loaded context, not a file read). Prompt: *"answer from context only, no tools — is this repo's AGENTS.md/CLAUDE.md in your context? quote its first line, else say NO_PROJECT_CONTEXT_LOADED."*

Result (1 turn, $0.014): **"YES. File: CLAUDE.md — first non-empty line: `# graphify`."** `# graphify` is verbatim the first line of the **user's global `~/.claude/CLAUDE.md`**; the repo's `AGENTS.md` (first line `# AGENTS.md — cnk coding-agent contract`) was **absent**. So, empirically:
- ✗ repo `AGENTS.md` contract — **not** in context.
- ✓ user-global `~/.claude/CLAUDE.md` — **is** in context (loaded despite subagent shape).

Net: the worker imports the user's *personal* global rules (graphify/gstack workflow — irrelevant to an isolated subagent and pointing at tools it doesn't have) while missing the *project* rules it actually needs. This is a concrete "poor results / bad context" driver, now measured rather than hypothesized.

## 4. Subagent / delegation model

- **Native and first-class.** Subagents are invoked via the Agent/Task tool; defined by `AgentDefinition` and passed as `agents: Record<string, AgentDefinition>`; `agent` selects which one runs as the main thread. [S]
- `AgentDefinition` fields: `description, tools, disallowedTools, prompt, model, mcpServers, skills (preload), initialPrompt, maxTurns, background (fire-and-forget), memory ('user'|'project'|'local' auto-loaded agent memory), effort, permissionMode`. [S]
- `background: true` makes an invoked agent a non-blocking task — claude-code can fan out concurrent subagents itself. [S]
- **This is the closest native analog to what cnk does.** claude-code already *is* a multi-agent orchestrator over one model family; cnk's pitch is to widen that to other providers. cnk reuses claude's own `agent`/`agents` mechanism to run a claude worker — so cnk's claude worker is "a subagent shaped like main," sharing the same code path claude uses internally. [S]
- cnk uses only `description, prompt, tools, permissionMode` of the AgentDefinition; everything else (per-agent `model`, `effort`, `maxTurns`, `memory`, `skills` preload, `mcpServers`) is unused. [S]
- **File-based defs + richer fields [V-doc].** Subagents also live as Markdown+YAML in `.claude/agents/` (project) or `~/.claude/agents/` (user), scanned recursively; identity is the `name` field. The `--agents` JSON flag (= SDK `agents` option) accepts the same fields: `description, prompt, tools, disallowedTools, model, permissionMode, mcpServers, hooks, maxTurns, skills, initialPrompt, memory, effort, background, isolation, color`.
- **`isolation: worktree` [V-doc]** gives a subagent an **isolated git-worktree copy of the repo** — a *native* answer to cnk's worktree/branch-safety problem.
- **`skills` preloads the FULL skill content** into the subagent's context at startup (not just the description); the subagent can still invoke unlisted skills via the Skill tool. This is the non-deprecated channel cnk should use.
- **A subagent receives ONLY its own system prompt + basic env (cwd), not the full CC preset** [V-doc] — exactly what cnk's "subagent shape" reproduces, so cnk is *already on* claude's native mechanism (it just under-configures it).
- **Built-in personas:** `Explore` (Haiku, all tools, **skips CLAUDE.md + git status** for cheap fast research), `Plan` (skips CLAUDE.md too); all other built-in/custom subagents load CLAUDE.md + git. Claude **auto-delegates** by matching a task to a subagent's `description`. The doc's explicit cost lever: *"route tasks to faster, cheaper models like Haiku."*

## 5. Skills mechanism

- The correct knob is **`skills: string[] | 'all'`** on Options / AgentDefinition — "the single place to turn skills on; you do not need to add `'Skill'` to `allowedTools`." Putting `'Skill'` in `tools`/`allowedTools` is **explicitly deprecated** (sdk.d.ts:44, 1206). [S]
- Skills are filesystem-discovered (`~/.claude/skills`, plugin skills, `.claude/skills`); `settingSources` includes a `'skills'` source; `--disable-slash-commands` disables *all* skills (skills == slash commands in the CLI). [S/V]
- `skills` is "a context filter, not a sandbox": unlisted skills are hidden from the model and rejected by the Skill tool, **but their files remain readable via Read/Bash** ("do not store secrets in skill files"). [S]
- **cnk's behavior:** uses the deprecated `'Skill'`-in-`tools` path, sets **no** `skills` field, and **never forwards `skillManifest`**. Net effect: the worker has the Skill *tool* and can discover whatever the CLI defaults expose from the filesystem, but cnk neither preloads a parent skill nor pins `skills:'all'`. So skills work *by filesystem accident*, not by cnk intent — and the future-proof path (`skills`) is unused. [S]

## 6. Worktree / cwd / branch handling

- `cwd` is passed in query options (claude.ts:60). No branch abstraction in the SDK; claude operates on whatever is checked out at `cwd` and is git-aware via Bash. [S]
- Like codex, claude is **deterministic to `cwd`** — it does not search the filesystem for a "better" checkout. Branch mix-ups are a cnk-supplied-cwd problem, not claude roaming. [S/I]
- `additionalDirectories` (sdk.d.ts:1165) / `--add-dir` widen tool access beyond cwd; cnk sets neither. [S]

## 7. Sandbox / confinement

- claude has a `sandbox?: SandboxSettings` option (command-execution isolation; bubblewrap on Linux, Seatbelt on macOS) with `failIfUnavailable` defaulting true. [S/I]
- **Crucially, the actual filesystem/network boundary comes from *permission rules* (`Read`/`Edit`/`WebFetch` allow-deny), not from the sandbox toggle.** The sandbox controls isolation behavior; permissions control what's reachable. [S]
- **cnk runs `permissionMode: 'bypassPermissions'` + `allowDangerouslySkipPermissions: true` and sets no permission rules and no `sandbox`.** Result: **the claude worker is fully unconfined** — it can read/write/execute anywhere the user can, exactly like the antigravity worker. [S]
- This confirms memory's "**only codex truly confines**" [M→S]: codex enforces at the OS layer unconditionally; claude *could* be confined via permission rules + sandbox, but cnk's bypass posture removes all of it for automation convenience.

## 8. Headless / programmatic invocation surface (what cnk drives)

Two surfaces: CLI `claude -p/--print` (one-shot) and the in-process **Agent SDK** (cnk's choice). Orchestrator-relevant flags/options [V from `claude --help`, S from sdk.d.ts]:

- `--agent` / `--agents <json>`, `--allowedTools`/`--disallowedTools`, `--add-dir`, `--append-system-prompt`, `--effort {low..max}`, `--fallback-model`, `--max-turns`.
- `--bare`: minimal mode — skips hooks, LSP, plugin sync, auto-memory, **CLAUDE.md auto-discovery**; "Skills still resolve via `/skill-name`." A cleaner isolation primitive than cnk's hand-rolled subagent shape, worth comparing.
- `--exclude-dynamic-system-prompt-sections`: better cross-run cache reuse.
- SDK Options cnk uses: `cwd, model, permissionMode, allowDangerouslySkipPermissions, agent, agents, thinking:{disabled}, env`. SDK Options cnk ignores: `skills, settingSources, sandbox, additionalDirectories, maxTurns, mcpServers, includePartialMessages, forkSession/resume, effort`. [S]

## 9. Event stream & telemetry

- Translator maps SDKMessages to AgentEvents: assistant text→message, `tool_use`/`mcp_tool_use`→tool_call, user `tool_result`→tool_result, `result`→session usage + done/error. [S]
- **Best telemetry of the three.** The `result` message yields a session-level usage event with `input/output/cache_read/cache_creation` tokens, **`total_cost_usd`**, `service_tier`, `num_turns`, `duration_ms/duration_api_ms`, `stop_reason`, and per-tier ephemeral cache counts. claude is the only target agent where cnk gets **real cost**. [S]
- Terminal subtypes mapped: `error_max_turns`→context_overflow; `error_*`→unknown; else done. [S]
- cnk pins `thinking:{type:'disabled'}` because r25 showed silent thinking blocks billed-but-not-emitted (output 46938 vs 5464 at equal turns); disabling targets <$0.30/run. [S]

## 10. Auth, session & state side-effects

- OAuth subscription from `~/.claude/`. cnk forces `FORCE_PROMPT_CACHING_5M=1` to avoid the binary's 1h cache tier (the 1h allowlist contains "sdk"); one-shot audits don't need the 1h premium. [S]
- Sessions persist to `~/.claude/projects/` and are resumable (`resume`/`forkSession`), but cnk doesn't resume — each dispatch is fresh. Less home-dir pollution than codex (no global config mutation), but transcripts still land in `~/.claude/projects/`. [S]
- The `memory` AgentDefinition scope (auto-load `~/.claude/agent-memory/<type>/`) is **unused** by cnk — good for isolation, but no cross-task learning. [S]

## 11. How cnk integrates today (adapter mapping) + gaps

`packages/adapters/src/adapters/claude.ts` — in-process SDK, subagent shape, thinking off, 5m cache, bypassPermissions.

Works well:
- Token-optimized subagent shape (empirically justified). [S]
- Rich native events + real cost telemetry. [S]
- Careful cancellation handling (preserves usage on abort; multiple fix-list patches). [S]

Gaps:
- **Skills:** deprecated `'Skill'`-in-tools path; no `skills` preload; `skillManifest` never forwarded. [S]
- **Project contract:** repo uses `AGENTS.md`; claude reads `CLAUDE.md` — possible empty-context dispatch. Needs live verification. [I]
- **Unconfined:** bypassPermissions removes permission rules + sandbox → full filesystem/network access. [S]
- **Per-task controls unused:** `effort`, `maxTurns`, per-agent `model`, `mcpServers`, `additionalDirectories`, `sandbox`. [S]
- **Version coupling:** SDK-bundled claude binary vs PATH `claude` 2.1.177 may diverge. [V/I]

## 12. Symptom → root cause (claude-code)

| Observed symptom | Claude-side root cause | Confidence |
|---|---|---|
| "Poor results / weak context" | Live-probed: worker loads the user's **global** `~/.claude/CLAUDE.md` (personal prefs) but **not** the repo's `AGENTS.md` contract → wrong context layer. Codex injects the repo AGENTS.md; claude pulls personal global memory instead. | V |
| "Skills not fed" | Deprecated Skill-in-tools path; no `skills` preload; `skillManifest` ignored. Skills only reachable by filesystem-discovery accident. | S |
| "Branch mix-up" | Deterministic to `cwd`; mismatches are cnk handing the wrong cwd, not claude roaming. | S/I |
| "Subagent escaped its workspace" | `bypassPermissions` + no permission rules + no sandbox = fully unconfined. | S |
| Hidden cost spikes (historical) | Adaptive thinking billed-but-unemitted — already mitigated by `thinking:disabled`. | S |
| Per-task tuning impossible | `effort`/`maxTurns`/per-agent model unused; one global posture. | S |

**One-line takeaway:** claude-code is the most capable and best-instrumented worker (native subagents, real cost) but cnk drives it with a bypass-everything posture — unconfined, skills unforwarded via a deprecated path, and (live-verified) fed the **wrong context layer**: the user's global `~/.claude/CLAUDE.md` instead of the repo's `AGENTS.md` contract.
