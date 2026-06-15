# Ideal subagent contract — design spec

**Status:** design approved in brainstorming (2026-06-15); **research/thinking
session only — no implementation here**. Build happens in a later session on
Sonnet (per operator preference). Terminal of this doc = a reviewable spec, not
code.

**Reads on:** `10-codex.md`, `20-claude-code.md`, `30-antigravity.md`,
`40-synthesis.md`. This spec turns the synthesis's "richer contract"
recommendation into a concrete design.

---

## 1. Motivation

cnk dispatches subagents through one thin call —
`AgentAdapterStartArgs = { intent, model?, cwd, signal?, skillManifest? }` —
which has no field for the dimensions that actually drive quality: persona,
project context, skills, confinement, cost. So each agent's *defaults* leak
through unmanaged, and the three agents diverge most exactly where cnk is
thinnest. Evidence (from the research docs):

- **claude** loads the operator's **global `~/.claude/CLAUDE.md`** but not the repo's `AGENTS.md` — wrong context layer (live-verified).
- **codex** auto-injects `AGENTS.md` and self-confines (`workspace-write`), but cnk inherits its global `xhigh` reasoning effort and pollutes `~/.codex/config.toml`.
- **antigravity** runs unconfined (terminal-only `--sandbox`, unconfined write path) with no skills hook.
- **`skillManifest` is a dead-letter** — wired into zero adapters.

All three **have native subagents** (codex TOML `worker`/`explorer`; claude
`.claude/agents/` with `isolation:worktree`; antigravity internal
`SubagentSteps` with no external surface). The native subagent is each
vendor's best-tuned config for delegated work.

## 2. Goal & success criterion

**Goal:** cnk dispatches *into* each agent's native subagent mechanism,
configured to reproduce that agent's own tuned subagent — so a cnk-dispatched
task is "indistinguishable from the agent delegating to its own subagent."

**Success criterion (operator-chosen): config-fidelity.** Reproduce native
configuration per agent. Quality is the primary axis; **cost is a second,
subordinate pass** ("quality of the task and then the cost factor").

**Non-goals:** rewriting each agent's loop; making antigravity confinable from
its CLI (impossible — see §7); solving the codex/antigravity `$0` cost
telemetry gap (flagged, out of scope).

## 3. Architecture

Three pieces:

1. `AgentAdapterStartArgs` gains one nested optional field **`spec?: SubagentSpec`**. `skillManifest` is absorbed into `spec.skills` and deprecated.
2. Each adapter routes every `spec` field to its **native mechanism**.
3. Each adapter returns an **`AppliedSpec`** fidelity report (mirroring the existing `AdapterStreamContract` self-description idiom), declaring what it honored, *how*, and its config-fidelity `ceiling`. The daemon logs it; surfaces unmet dimensions to the caller/TUI.

`spec` is optional and backward-compatible: absent → exact current behavior.

## 4. Types

```ts
interface SubagentSpec {
  // WHAT native persona to reproduce. Maps to native built-ins where they exist.
  persona?: 'worker' | 'explorer' | 'reviewer' | 'planner' | 'custom'
  personaPrompt?: string        // body for 'custom'; → codex developer_instructions / claude agent prompt / antigravity prepend

  projectContext?: {            // fixes the wrong-context-layer finding
    contractText?: string       // AGENTS.md/CLAUDE.md content to GUARANTEE reaches the worker
    contractPath?: string
    loadGlobalUserMemory?: boolean   // default FALSE — suppress the ~/.claude/CLAUDE.md leak
  }

  skills?: {                    // makes skillManifest live
    preload?: string[]          // full content injected (claude `skills`); codex enables named skills
    available?: string[]        // discoverable on-demand only
  }

  confinement?: {               // the missing field
    mode: 'read-only' | 'workspace-write' | 'unconfined'
    writableRoots?: string[]
    isolation?: 'none' | 'worktree'   // claude native isolation:worktree; cnk-created worktree for codex
    network?: boolean
  }

  costBudget?: {                // quality-first, cost-second
    model?: string
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    maxTurns?: number
    ephemeral?: boolean         // codex --ephemeral; no state pollution
    maxConcurrency?: number     // codex max_threads
    maxDepth?: number           // codex max_depth
  }
}

interface AppliedSpec {         // returned by adapter; mirrors AdapterStreamContract
  persona:        { requested?: string; appliedAs: string; fidelity: 'native'|'reproduced'|'prompt-only'|'unsupported' }
  projectContext: { method: 'native-inject'|'prompt-prepend'|'none'; globalMemorySuppressed: boolean }
  skills:         { preloaded: string[]; method: 'native-preload'|'config-enable'|'unsupported' }
  confinement:    { mode: string; enforcedBy: 'os-sandbox'|'permission-rules'|'external-jail'|'none' }
  costBudget:     { model?: string; effort?: string; ephemeral: boolean; appliedConcurrency?: number }
  ceiling:        number        // 0..1 config-fidelity estimate for this dispatch
  unsupported:    string[]      // dimensions this adapter could not honor
}
```

Adapter contract change:

```ts
interface AgentAdapter {
  readonly name: string
  supportedModels(): readonly string[]
  start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent>
  cancel(): Promise<void>
  // NEW: pure, no side effects — lets the daemon preview fidelity before dispatch.
  planSpec?(spec: SubagentSpec, args: AgentAdapterStartArgs): AppliedSpec
}
```

`planSpec` is pure so the daemon (and tests) can compute the `AppliedSpec`
without launching the agent. `start` applies the same mapping and may emit the
final `AppliedSpec` as an event for the JSONL record.

## 5. Per-adapter mapping

| Spec field | codex (ceiling ~0.85) | claude (ceiling ~1.0) | antigravity (ceiling ~0.3) |
|---|---|---|---|
| **persona / personaPrompt** | Reproduce built-in `worker`/`explorer` `developer_instructions`; exec can't *select* a persona → inject text via instructions channel/prompt-prefix. `fidelity: reproduced` | `agents[].prompt` (cnk already does) + persona→tool/model preset (explorer=read-only+haiku, reviewer=read-only). `fidelity: native` | Prepend persona instructions to `--print`. `fidelity: prompt-only` |
| **projectContext** | Native: write `contractText`→`cwd/AGENTS.md` or pass repo root; codex auto-injects. `native-inject` | Not native for AGENTS.md: inject via `appendSystemPrompt` (or synthesize `cwd/CLAUDE.md`); `loadGlobalUserMemory=false`→`settingSources:[]`/`--bare` kills global leak. `prompt-prepend`, `globalMemorySuppressed:true` | Prepend contract block to `--print`. `prompt-prepend` |
| **skills.preload** | Enable named skills via `-c skills.config=[…]` (tool-invoked, not full-content). `config-enable` | `agents[].skills:[…]` injects **full** content at startup. `native-preload` | No hook (lost `load_skill`). `unsupported` |
| **confinement** | `sandboxMode:'workspace-write'` + `additionalDirectories=writableRoots` + `networkAccessEnabled`; isolation:worktree→cnk makes worktree the cwd. `enforcedBy: os-sandbox` | Drop `bypassPermissions`→scoped permission rules + optional `sandbox:{enabled}` + native `isolation:'worktree'`. `enforcedBy: permission-rules` | Terminal-only `--sandbox` + unconfined writes → wrap `agy` in external Seatbelt/Landlock, else `read-only`/block. `enforcedBy: external-jail \| none` |
| **costBudget** | Pin `modelReasoningEffort` (stop inheriting `xhigh`) + `--ephemeral` + `max_threads`/`max_depth` via `-c`. | `model:'haiku'` (doc-recommended) + `effort` + `maxTurns` + `background`. | `--model` + `--print-timeout` only. |

**Honesty rule:** never silently degrade. Unmappable field → `AppliedSpec`
marks it `unsupported`/`none` and adds it to `unsupported[]`.

## 6. Persona definitions (cross-agent)

cnk ships canonical persona presets; each adapter resolves to native:

| persona | intent | codex | claude |
|---|---|---|---|
| `explorer` | read-heavy mapping, cheap | built-in `explorer` instructions, low effort | read-only tools, haiku, skip-CLAUDE.md-style |
| `worker` | execution/implementation | built-in `worker` instructions | edit tools, sonnet |
| `reviewer` | read-only critique | `explorer`+review instructions, read-only sandbox | read-only tools, sonnet |
| `planner` | plan, no edits | read-only sandbox, plan instructions | plan permission mode |
| `custom` | caller-supplied | `personaPrompt`→developer_instructions | `personaPrompt`→agent prompt |

antigravity: all personas degrade to a prompt prefix.

## 7. Confinement strategy (3-tier, from synthesis)

1. **codex** — already confines (`workspace-write`); add `--ephemeral` + isolated `CODEX_HOME` to stop global-config pollution.
2. **claude** — switch off blanket `bypassPermissions`; use cwd-scoped permission rules + optional `sandbox` + native `isolation:'worktree'`.
3. **antigravity** — **un-confinable from the CLI**; either wrap the whole `agy` process in an OS jail (Seatbelt profile / Linux Landlock — separate sub-design) or restrict to `read-only`/low-stakes personas. Default when no jail available: refuse `workspace-write` and downgrade to `read-only` with a loud `AppliedSpec`.

## 8. Cost layer (second pass)

Applied only after fidelity is satisfied. Defaults: codex effort `medium` + ephemeral; claude haiku for explorer/reviewer, sonnet for worker, `maxTurns` cap; antigravity model + `--print-timeout`. `maxConcurrency`/`maxDepth` bound fan-out (codex doc: subagent workflows burn more tokens). `AppliedSpec.costBudget` is emitted so routing can be cost-aware (codex/antigravity still report `$0` — known gap).

## 9. Testing

- **Golden config tests (build session):** assert each adapter's `planSpec`/invocation matches the expected native config for representative specs (codex `ThreadOptions` pins effort+ephemeral; claude `agents[]` carries `skills`+`isolation`; antigravity prepends context). Pure unit, no live calls.
- **Live parity probe (build session, the empirical proof):** run the same task (a) via cnk `SubagentSpec` and (b) as the agent's own native subagent; diff output + record `ceiling`. Validates "config-fidelity."
- **Fidelity-report tests:** assert `unsupported[]` is populated for known-unmappable combos (antigravity + skills.preload).

## 10. Backward-compat & migration

- `spec?` optional; absent → current behavior unchanged.
- `skillManifest` → absorbed into `spec.skills.available`; keep a one-cycle deprecation shim that maps the old field and logs a warning.
- `planSpec?` optional on the interface; adapters without it get a default `AppliedSpec` of all-`unsupported` (honest).

## 11. Fidelity ceilings (summary)

| agent | ceiling | binding constraint |
|---|---|---|
| claude | ~1.0 | already on native subagent mechanism; just configure it fully |
| codex | ~0.85 | exec can't *select* a persona; reproduce config; SDK 0.128 lags CLI 0.139 |
| antigravity | ~0.3 | no config surface; prompt-only; un-confinable from CLI |

## 12. Open questions

**RESOLVED (2026-06-15 codex spike):**

1. **codex developer_instructions injection** → **prompt-prefix** the persona's developer_instructions onto the intent. Confirmed: `codex exec` has no flag/config to select an agent persona (native subagents are interactive-parent-only); codex's system prompt is the `base_instructions` config key (embedded tuned "You are Codex…" persona). Overriding `base_instructions` would clobber codex's tool scaffolding/permissions block → *lower* quality. Prompt-prefix is additive on top of the tuned base — simpler **and** higher quality. Persona fidelity = `reproduced` (not `native`).
2. **codex SDK vs CLI** → **stay on SDK 0.128.** `ThreadOptions` already exposes `model, sandboxMode, modelReasoningEffort, additionalDirectories, networkAccessEnabled, approvalPolicy` — enough for confinement + cost fidelity. The current adapter only sets 3 of them; the plan threads the rest from `spec`.
3. **codex alternative transport (app-server/mcp-server)** → **not needed**; reproduce-config-in-exec via the SDK is sufficient. (`ephemeral` is not a `ThreadOptions` field → reported `unsupported` under SDK 0.128.)

**Still open:**

4. **claude context delivery** — confirm via live parity probe that `appendSystemPrompt` + `settingSources:[]` both suppresses the global CLAUDE.md and delivers `contractText`. (Implemented in PR #456; probe is verification.)
5. **antigravity OS-jail** — separate sub-design for the Seatbelt/Landlock wrapper; until then default `read-only`.

## 13. Implementation sequencing (for the build session, not this one)

1. Contract types (`SubagentSpec`, `AppliedSpec`, `planSpec`) + `skillManifest` shim.
2. claude adapter (highest ceiling, already native) — full fidelity + golden tests.
3. codex adapter — persona-config reproduction + ephemeral + effort pin.
4. antigravity adapter — prompt-prepend + read-only default + fidelity honesty.
5. Live parity probe across all three.
