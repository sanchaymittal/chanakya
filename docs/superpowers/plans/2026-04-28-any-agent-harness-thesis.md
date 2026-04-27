# Any-Agent-as-Harness Thesis — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make chanakya's "any coding-agent CLI can be the harness, any other can be the sub-agent" thesis legible — fix the broken orchestrator skill path, de-Geminify the harness contract, add the missing host-install scaffolds, and consolidate the dispatch path so CLI and MCP surfaces share one engine.

**Architecture:** Two surfaces (CLI `chanakya run`, MCP `chanakya serve --stdio`) front a single dispatcher. Sub-agents (Gemini / Claude / Antigravity / OpenCode) plug in through `CodingAgent` + `AGENT_CATALOG`. Harnesses (the same four CLIs, plus Codex) consume `chanakya serve --stdio` over MCP. The same binary plays both roles depending on which side calls it.

**Tech Stack:** Node 20+ / TypeScript, MCP stdio + HTTP transports, git worktrees, SQLite (better-sqlite3), vitest.

---

## Decision: two surfaces, one engine

A perception problem exists today: `chanakya run` (CLI) and `chanakya serve --stdio` (MCP) look like two different tools. They are not — they are two entry points into the same dispatcher. This plan treats that as a doc + code problem to solve, not an architectural choice to revisit.

**Why both are required.**

| Drop CLI | Drop MCP |
|---|---|
| Lose bootstrap (no harness yet on a fresh machine). Lose CI / scripting / cron. Lose human-direct dispatch. Demos break. | Lose the "any agent as harness" thesis. Coding-agent CLIs cannot orchestrate sub-agents from inside their own session. README "two ways to use" goes away. |

Only "keep both" preserves the thesis. The remediation is positioning + code consolidation, not deletion.

**Requirements per surface.**

### CLI (`chanakya run`, `chanakya run-parallel`, `chanakya status`, ...)
- **When to use:** human typing in a terminal; CI step; bootstrap on a fresh machine with no MCP-capable host; scripting / cron / pipelines; smoke-testing the dispatcher itself.
- **Guarantees:** every CLI command exits with a non-zero code on failure; results print to stdout/stderr; no host agent required; works without any MCP server config on the user's machine.
- **NOT in scope:** orchestration from inside another agent's session (use MCP). Streaming partial output to a parent process (use MCP `get_run_status` polling instead). Multi-tenant orchestration (CLI is single-user).

### MCP (`chanakya serve --stdio`)
- **When to use:** the user's harness is itself a coding-agent CLI (Claude Code, Gemini, OpenCode, `ag run`, Codex). The agent registers chanakya as an MCP server and calls `start_run` / `spawn_agent` from inside its session.
- **Guarantees:** stdio transport (no port conflicts, no firewall config); same dispatcher as CLI (Wave B enforces this); tool schemas published via MCP `ListTools`; per-tool errors returned as `{status: 'failure', error}` JSON, not thrown.
- **NOT in scope:** standalone use without a host agent (use CLI). HTTP transport for the host-facing server (per-run *agent-facing* MCP is HTTP; host-facing is stdio only — see `docs/mcp-server.md`).

### Shared engine (the "one tool" guarantee)
Both surfaces MUST call the same dispatcher. After Wave B Task 11, `dispatchOneTask()` in `src/core/dispatch-one-task.ts` is the single place that creates a sandbox, runs the harness, commits, pushes, and returns the result. CLI and MCP are thin shells around it. Any feature added to one surface must either land in the shared engine (where both inherit it) or be explicitly documented as surface-specific.

**Failure mode this prevents:** CLI gets a feature (e.g. `--skip-review`); MCP doesn't. User reports inconsistency; root cause is divergent dispatch. After Wave B, this class of bug cannot exist without modifying `dispatchOneTask` itself.

---

## Context

Chanakya already ships ~80% of the thesis:

- `CodingAgent` interface + `AGENT_CATALOG` (`src/agents/catalog.ts`) + drop-in registry (`~/.chanakya/agents.d/*.json`, `src/agents/registry.ts`). Four sub-agents wired (Gemini, Claude, Antigravity, OpenCode); adding a fifth is a single file (see `docs/adding-an-agent.md`).
- Two harness pathways exist:
  - **CLI-driver harness**: `chanakya run` is itself the harness, sub-agents spawn in worktrees (`src/coordinator/run-coordinator.ts` → `src/runtime/harness.ts`).
  - **Host-MCP harness**: `chanakya serve --stdio` exposes `start_run / spawn_agent / spawn_agents_parallel / spawn_reviewer / get_run_status` (`src/runtime/chanakaya-stdio-server.ts`) so any MCP-capable coding agent (Claude Code, Gemini, OpenCode, `ag run`) can be the harness.
- Per-host install scaffolds for Claude (`.claude-plugin/`) and Codex (`.codex/INSTALL.md`); top-level `GEMINI.md` wires Gemini as harness via `@./skills/...`.

What's broken or missing relative to the thesis (Wave A):

1. **Orchestrator skill path is broken.** `src/agents/bootstrap-content.ts:12`, `tests/unit/bootstrap-content.test.ts:11/25`, `tests/unit/claude-agent.test.ts:58`, `tests/integration/spawn-gemini.test.ts:102`, `.claude-plugin/plugin.json:13-14`, `.codex/INSTALL.md:21,28`, `skills/session-handover/SKILL.md:107`, and the skill's own announcement line all reference `chanakya-harness`, but the file lives at `skills/chanakya/SKILL.md`. When chanakya bootstraps a sub-agent in *orchestrator mode*, the harness skill never loads — silent no-op. **Decision: the canonical skill name is `chanakya`. Fix all references to match the directory, do not rename the directory.**
2. **Harness skill is hardcoded to "Claude harness, Gemini sub-agent."** `skills/chanakya/SKILL.md:11` opens with *"All implementation delegated to Gemini sub-agents"*; every dispatch example is `--agent gemini`. Contradicts thesis.
3. **Host install scaffolds incomplete.** `.opencode/INSTALL.md` and `.ag/INSTALL.md` absent.
4. **No single doc states the "any agent → harness" matrix.** README architecture section only shows CLI-driver mode; host-MCP mode buried in `docs/mcp-server.md`.

Additional findings from 2026-04-28 diagnosis (Wave B):

5. **Dispatch divergence.** `src/cli/commands/run.ts` → `core/orchestrator.run()` → `RunCoordinator._spawnTask` (`src/coordinator/run-coordinator.ts:162-208`) is the CLI path. `src/runtime/chanakaya-stdio-server.ts._runOneTask` (lines 230-277) reimplements Sandbox / Session / Harness / commit / push / PR inline rather than delegating to RunCoordinator. Two code paths for the same operation; drift inevitable.
6. **`docs/cli.md` self-contradiction.** Line 19: *"`claude-code` is currently unsupported"*. Lines 22-26: *"`chanakya run --agent claude-code` uses Claude CLI as a sub-agent via a stdio MCP transport"*. Per `project_chanakya_claude_code_fixed.md` memory, PR #128 fixed claude-code stdio transport — line 19 is the stale half.
7. **README line 31 stale.** *"`--agent claude-code` is not supported (Claude CLI 2.1.x MCP init bug, upstream-unfixable)"* — same PR #128 staleness as above.
8. **`docs/architecture.md` component map.** Lines 47-60 show `CLI (commander) → Orchestrator → RunCoordinator → Harness` only. The `chanakya serve --stdio` → `ChanakayaStdioServer` pathway is invisible.

---

## Shape of the change

```
                 ┌────────────── Harness (any of) ──────────────┐
                 │  Claude Code   Gemini   OpenCode   ag run    │
                 │     │            │         │         │       │
                 │     └────────────┴─────────┴─────────┘       │
                 │                  │                            │
                 │      MCP stdio   ▼                            │
                 │     ┌──────────────────────────┐              │
                 │     │  chanakya serve --stdio  │  (host MCP)  │
                 │     │  start_run, spawn_agent  │              │
                 │     └──────────────────────────┘              │
                 └──────────────┬───────────────────────────────┘
                                │ spawns
                                ▼
                 ┌──────────── Sub-agents (any of) ─────────────┐
                 │  Gemini   Claude   Antigravity   OpenCode    │
                 │  selected by selectAgent() in catalog.ts     │
                 │  isolated in git worktree per task           │
                 │  per-run HTTP MCP toolset (13 tools)         │
                 └──────────────────────────────────────────────┘

  install scaffolds (today)        install scaffolds (after Wave A)
  ─────────────────────────        ─────────────────────────────────
  .claude-plugin/   ✓              .claude-plugin/    ✓ (path fixed)
  .codex/           ✓              .codex/            ✓ (path fixed)
  GEMINI.md         ✓              GEMINI.md          ✓ (path fixed)
  .opencode/        ✗      ───►    .opencode/         ✓ (new)
  .ag/              ✗              .ag/               ✓ (new)
```

---

## Wave A — Thesis alignment (doc / skill only, no `src/` changes)

### Task 1: Rename every `chanakya-harness` reference → `chanakya`

> **Direction:** the directory `skills/chanakya/` (and its frontmatter `name: chanakya`) is the canonical name. Every `chanakya-harness` reference is the bug. Do **not** rename the directory.

**Files (all change `chanakya-harness` → `chanakya`):**
- Modify: `src/agents/bootstrap-content.ts:12` — bootstrap path
- Modify: `tests/unit/bootstrap-content.test.ts:11,25` — assertion strings
- Modify: `tests/unit/claude-agent.test.ts:58` — assertion string
- Modify: `tests/integration/spawn-gemini.test.ts:102` — assertion string
- Modify: `.claude-plugin/plugin.json:13-14` — skill `name` and `path`
- Modify: `.codex/INSTALL.md:21,28` — symlink/copy source paths
- Modify: `skills/chanakya/SKILL.md:11` — announcement line
- Modify: `skills/session-handover/SKILL.md:107` — heading text
- Verify: `GEMINI.md` already references `@./skills/chanakya/...` style (or `chanakya-harness`); align if needed

**Files NOT touched:**
- `tests/unit/harness-stderr-capture.test.ts:88,219` — these use `chanakya-harness-test-` as a `mkdtemp` prefix; that's just a tmpdir disambiguator, not a skill ref. Leave alone.
- `skills/chanakya/SKILL.md` frontmatter (`name: chanakya`, `trigger: /chanakya`) — already correct.

- [ ] **Step 1: Update bootstrap path in source**

  In `src/agents/bootstrap-content.ts:12`, change:
  ```typescript
  '@./skills/chanakya-harness/SKILL.md',
  ```
  to:
  ```typescript
  '@./skills/chanakya/SKILL.md',
  ```

- [ ] **Step 2: Update test assertions**

  In `tests/unit/bootstrap-content.test.ts`, change both occurrences (lines 11 and 25):
  ```typescript
  expect(WORKER_BOOTSTRAP_RULES).not.toContain('@./skills/chanakya-harness/SKILL.md')
  // ... line 25
  expect(ORCHESTRATOR_BOOTSTRAP_RULES).toContain('@./skills/chanakya-harness/SKILL.md')
  ```
  to:
  ```typescript
  expect(WORKER_BOOTSTRAP_RULES).not.toContain('@./skills/chanakya/SKILL.md')
  // ... line 25
  expect(ORCHESTRATOR_BOOTSTRAP_RULES).toContain('@./skills/chanakya/SKILL.md')
  ```

  In `tests/unit/claude-agent.test.ts:58`, change `'@./skills/chanakya-harness/SKILL.md'` → `'@./skills/chanakya/SKILL.md'`.

  In `tests/integration/spawn-gemini.test.ts:102`, change `'@./skills/chanakya-harness/SKILL.md'` → `'@./skills/chanakya/SKILL.md'`.

- [ ] **Step 3: Update plugin manifest**

  In `.claude-plugin/plugin.json`, change lines 12-15 from:
  ```json
      {
        "name": "chanakya-harness",
        "path": "../skills/chanakya-harness/SKILL.md"
      },
  ```
  to:
  ```json
      {
        "name": "chanakya",
        "path": "../skills/chanakya/SKILL.md"
      },
  ```

- [ ] **Step 4: Update Codex install doc**

  In `.codex/INSTALL.md`:
  - Line 21: `ln -s /path/to/your/chanakya/skills/chanakya-harness ~/.codex/skills/chanakya/chanakya-harness` → `ln -s /path/to/your/chanakya/skills/chanakya ~/.codex/skills/chanakya/chanakya`
  - Line 28: `cp -r /path/to/your/chanakya/skills/chanakya-harness ~/.codex/skills/chanakya/` → `cp -r /path/to/your/chanakya/skills/chanakya ~/.codex/skills/chanakya/`

- [ ] **Step 5: Update skill body text**

  In `skills/chanakya/SKILL.md:11`, change:
  ```
  **Announce at start:** "I'm using chanakya-harness discipline. All implementation delegated to Gemini sub-agents."
  ```
  to:
  ```
  **Announce at start:** "I'm using chanakya orchestrator discipline. All implementation delegated to sub-agents."
  ```

  (Task 2 will tighten this further when it de-Geminifies the rest of the skill.)

- [ ] **Step 6: Update session-handover skill heading**

  In `skills/session-handover/SKILL.md:107`, change `## Integration with chanakya-harness` → `## Integration with chanakya`.

- [ ] **Step 7: Verify GEMINI.md path is canonical**

  ```bash
  grep -n "chanakya-harness\|skills/chanakya" GEMINI.md
  ```
  If any line references `skills/chanakya-harness/`, change it to `skills/chanakya/`.

- [ ] **Step 8: Repository-wide sweep**

  ```bash
  grep -rn "chanakya-harness" . \
    --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=.git \
    --exclude-dir=.chanakya --exclude-dir=docs/superpowers
  ```
  Expected output: only the two `mkdtemp` lines in `tests/unit/harness-stderr-capture.test.ts` (intentionally kept) and any historical mentions in `handover/` markdown files (leave alone — historical record).

  No matches should exist in `src/`, `tests/` (other than the carve-outs above), `skills/`, `.claude-plugin/`, `.codex/`, `GEMINI.md`, or `README.md`.

- [ ] **Step 9: Build + run test suite**

  ```bash
  npm run build && npm test
  ```
  Expected: all 147 tests pass. The bootstrap/claude-agent/spawn-gemini assertions now reference the real file path.

- [ ] **Step 10: Commit**

  ```bash
  git add src/agents/bootstrap-content.ts \
          tests/unit/bootstrap-content.test.ts \
          tests/unit/claude-agent.test.ts \
          tests/integration/spawn-gemini.test.ts \
          .claude-plugin/plugin.json \
          .codex/INSTALL.md \
          skills/chanakya/SKILL.md \
          skills/session-handover/SKILL.md \
          GEMINI.md
  git commit -m "fix(skills): canonicalize skill name to 'chanakya' (was inconsistent chanakya-harness)"
  ```

### Task 2: De-Geminify `skills/chanakya/SKILL.md`

> Task 1 already retitled the announcement to drop `chanakya-harness`. This task only handles the agent-pinning changes.

**Files:**
- Modify: `skills/chanakya/SKILL.md`

- [ ] **Step 1: Tighten announcement line**

  Refine the line set in Task 1 step 5 to be the final form:

  ```
  **Announce at start:** "I'm using chanakya orchestrator discipline. All implementation delegated to sub-agents (auto-selected, or `--agent <name>`)."
  ```

- [ ] **Step 2: Replace every `--agent gemini` example with `--agent auto`**

  Use Edit with `replace_all: true`:
  - `--agent gemini` → `--agent auto`

  Then add a single line below the first dispatch example block:

  ```
  > Pin a specific sub-agent with `--agent gemini|claude-code|antigravity|opencode`. Default is `auto` (catalog-scored).
  ```

- [ ] **Step 3: Add "Harness from inside another agent" section**

  Append before the Iron Rules / Leak Detector / Per-Task Loop sections:

  ````markdown
  ## Harness from inside another agent (host-MCP mode)

  When the orchestrator session is itself a coding-agent CLI (Claude Code, Gemini, OpenCode, `ag run`), call `spawn_agent` via the `chanakya` MCP server instead of shelling out to `node dist/cli/index.js run`.

  Register chanakya as an MCP server in your host agent's config (see `.claude-plugin/INSTALL.md`, `.codex/INSTALL.md`, `.opencode/INSTALL.md`, `.ag/INSTALL.md`, `GEMINI.md`). The host agent then sees `start_run`, `spawn_agent`, `spawn_agents_parallel`, `spawn_reviewer`, `get_run_status` as tools.

  Tool reference: `docs/mcp-server.md`. Capability matrix: `docs/harness.md`.
  ````

- [ ] **Step 4: Verify Iron Rules / Leak Detector / Per-Task Loop unchanged**

  ```bash
  git diff skills/chanakya-harness/SKILL.md
  ```
  Expected: only edits in the announcement, dispatch examples, and the new host-MCP section. No edits to discipline rules.

- [ ] **Step 5: Commit**

  ```bash
  git add skills/chanakya/SKILL.md
  git commit -m "docs(skills): de-Geminify chanakya skill, add host-MCP section"
  ```

### Task 3: Create `.opencode/INSTALL.md`

**Files:**
- Create: `.opencode/INSTALL.md`

- [ ] **Step 1: Write file**

  ```markdown
  # OpenCode harness install for Chanakya

  Use OpenCode as a chanakya harness — OpenCode dispatches sub-agents via the chanakya MCP server.

  ## Steps

  1. Clone chanakya:
     ```bash
     git clone https://github.com/sanchaymittal/chanakya
     cd chanakya && npm install && npm run build
     ```

  2. Symlink (or copy) skills into OpenCode's skills root:
     ```bash
     mkdir -p ~/.config/opencode/skills/chanakya
     ln -s "$(pwd)/skills/chanakya" ~/.config/opencode/skills/chanakya/chanakya
     ln -s "$(pwd)/skills/session-handover" ~/.config/opencode/skills/chanakya/session-handover
     ```

  3. Register chanakya in `~/.config/opencode/opencode.json`:
     ```json
     {
       "mcp": {
         "chanakya": {
           "type": "local",
           "command": ["node", "/abs/path/to/chanakya/dist/cli/index.js", "serve", "--stdio"]
         }
       },
       "instructions": ["AGENTS.md"]
     }
     ```

  4. Copy chanakya's `AGENTS.md` (or `skills/chanakya/SKILL.md`) into the project root where OpenCode runs.

  5. Verify:
     ```bash
     opencode run "list chanakya tools"
     ```
     Expected: model lists `start_run`, `spawn_agent`, `spawn_agents_parallel`, `spawn_reviewer`, `get_run_status`.

  ## Sub-agent mode

  OpenCode also works as a chanakya sub-agent (the inverse direction). See `src/agents/opencode-agent.ts` for the adapter; no extra config needed.
  ```

- [ ] **Step 2: Commit**

  ```bash
  git add .opencode/INSTALL.md
  git commit -m "docs(opencode): add harness install scaffold"
  ```

### Task 4: Create `.ag/INSTALL.md`

**Files:**
- Create: `.ag/INSTALL.md`

- [ ] **Step 1: Write file**

  ```markdown
  # Antigravity (`ag run`) harness install for Chanakya

  Use `ag run` as a chanakya harness — Antigravity dispatches sub-agents via the chanakya MCP server.

  ## Prerequisites

  - Antigravity desktop sidecar running (see https://antigravity.dev). Without it, `ag` exits 1 with "sidecar not found".
  - chanakya built: `cd /path/to/chanakya && npm install && npm run build`.

  ## Steps

  1. In any project where `ag` will act as harness, create `.ag/mcp.json`:
     ```json
     {
       "mcpServers": {
         "chanakya": {
           "transport": "stdio",
           "command": "node",
           "args": ["/abs/path/to/chanakya/dist/cli/index.js", "serve", "--stdio"]
         }
       }
     }
     ```

  2. Drop chanakya's `skills/chanakya/SKILL.md` content into the project's `AGENTS.md` (ag reads `AGENTS.md`).

  3. Verify:
     ```bash
     ag run "use chanakya.spawn_agent to write hello.txt"
     ```
     Expected: ag calls `start_run` then `spawn_agent`; chanakya creates a sub-agent worktree, the sub-agent writes the file, ag reports the PR URL.

  ## Sub-agent mode

  `ag` also works as a chanakya sub-agent. See `src/agents/antigravity-cli-agent.ts` (uses HTTP MCP transport from chanakya's per-run server).

  ## Notes

  - Stdio transport is required here (chanakya serve only speaks stdio).
  - The per-run sub-agent MCP server uses HTTP — that's the inverse direction (chanakya → ag) and is configured automatically by the adapter.
  ```

- [ ] **Step 2: Commit**

  ```bash
  git add .ag/INSTALL.md
  git commit -m "docs(antigravity): add harness install scaffold"
  ```

### Task 5: Create `docs/harness.md` capability matrix

**Files:**
- Create: `docs/harness.md`

- [ ] **Step 1: Write file**

  ```markdown
  # Use any agent as the harness

  Chanakya is symmetric: the same binary plays *harness* (orchestrator, dispatches sub-agents) or *sub-agent* (does one task in a sandbox) depending on who calls whom.

  > **Two surfaces, one engine.** `chanakya run` (CLI) and `chanakya serve --stdio` (MCP) are both thin shells over `dispatchOneTask()` in `src/core/`. Pick by who is the harness:
  >
  > - **CLI** — you (or CI / a script) are the harness.
  > - **MCP** — another coding-agent CLI is the harness.
  >
  > The engine is the same. Don't think of them as two tools.

  ## Capability matrix

  | Agent        | Harness mode                | Sub-agent mode | Install ref                           |
  |--------------|-----------------------------|----------------|---------------------------------------|
  | Claude Code  | host-MCP via stdio          | yes            | [`.claude-plugin/INSTALL.md`](../.claude-plugin/INSTALL.md) |
  | Gemini CLI   | host-MCP via stdio          | yes (default)  | [`GEMINI.md`](../GEMINI.md) (root)    |
  | OpenCode     | host-MCP via stdio          | yes            | [`.opencode/INSTALL.md`](../.opencode/INSTALL.md) |
  | Antigravity  | host-MCP via stdio          | yes            | [`.ag/INSTALL.md`](../.ag/INSTALL.md) |
  | Codex        | host-MCP via stdio          | not yet wired  | [`.codex/INSTALL.md`](../.codex/INSTALL.md) |
  | chanakya CLI | CLI-driver (the orchestrator) | n/a          | [README quick demo](../README.md)     |

  ## Sub-agent adapters

  Each sub-agent is a `CodingAgent` implementation in `src/agents/`:

  - `gemini-agent.ts` — spawns `gemini --yolo`
  - `claude-agent.ts` — spawns `claude` via stdio MCP
  - `antigravity-cli-agent.ts` — spawns `ag run` via H2 ConnectRPC
  - `opencode-agent.ts` — spawns `opencode run`

  Adding a new one: see [`docs/adding-an-agent.md`](./adding-an-agent.md).

  ## Harness modes

  ### CLI-driver
  `chanakya run "intent"` — chanakya itself is the harness. Sub-agent auto-selected by `selectAgent()` (effort × bench × priority × quota × availability scorers in `src/agents/scorers/`).

  ### Host-MCP
  `chanakya serve --stdio` — exposes `start_run`, `spawn_agent`, `spawn_agents_parallel`, `spawn_reviewer`, `get_run_status` over MCP stdio. Any MCP-capable coding agent registers chanakya as an MCP server and orchestrates from inside its own session.

  Tool reference: [`docs/mcp-server.md`](./mcp-server.md).
  ```

- [ ] **Step 2: Commit**

  ```bash
  git add docs/harness.md
  git commit -m "docs: add any-agent-as-harness capability matrix"
  ```

### Task 6: README "Two ways to use chanakya" section + positioning callouts

> **Positioning requirement.** Each subsection must lead with *when to use this surface*. Readers must not have to deduce the choice from the JSON snippets. The "Decision" section at the top of this plan is the canonical wording — copy the "When to use" bullets verbatim into README.

**Files:**
- Modify: `README.md` (insert section between "Quick demo" and "Architecture")

- [ ] **Step 1: Insert new section**

  After the parallel agents code block (around line 60) and before `## Architecture`:

  ```markdown
  ---

  ## Two ways to use chanakya

  Same engine, two entry points. Both call the same dispatcher (`src/core/dispatch-one-task.ts`); pick by *who is the harness*.

  ### As the orchestrator CLI — `chanakya run`
  **Use when:** you are typing in a terminal, running CI, scripting, or have no other coding-agent CLI installed. `chanakya` itself is the harness; sub-agents run in worktrees. This is the quick-demo flow above.

  ### As an MCP server inside your existing coding agent — `chanakya serve --stdio`
  **Use when:** your harness is *itself* a coding-agent CLI (Claude Code, Gemini, OpenCode, `ag run`, Codex). Register chanakya as an MCP server; the host agent then calls `start_run` and `spawn_agent` from inside its own session.

  ```json
  {
    "mcpServers": {
      "chanakya": {
        "command": "node",
        "args": ["/path/to/chanakya/dist/cli/index.js", "serve", "--stdio"]
      }
    }
  }
  ```

  Your host agent then calls `start_run` and `spawn_agent` to dispatch sub-agents in the same way `chanakya run` does. See [docs/harness.md](./docs/harness.md) for the per-host install matrix.

  > Both surfaces share `dispatchOneTask()` in `src/core/`. Any feature on one surface lands on the other automatically. There are not two tools — there is one tool with two doors.
  ```

- [ ] **Step 2: Commit**

  ```bash
  git add README.md
  git commit -m "docs(readme): add 'Two ways to use chanakya' section"
  ```

### Task 6.1: Create `docs/tooling.md` — unified tooling reference (with decision-tree section)

> **Why:** README + `docs/cli.md` + `docs/mcp-server.md` + `docs/architecture.md` each cover a slice. Nothing answers "what does chanakya actually offer?" in one place. The model-selection decision tree (`src/agents/scorers/`, Phase 34 spec at `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md`) has zero user-facing docs — only the spec.

**Files:**
- Create: `docs/tooling.md`

- [ ] **Step 1: Write file**

  ```markdown
  # Chanakya Tooling Guide

  Single reference for what chanakya offers as a tool. Cross-links to deeper docs.

  ## Two entry points, one engine

  | Entry point                  | Use when                                                                 |
  |------------------------------|--------------------------------------------------------------------------|
  | `chanakya run` (CLI)         | Human in terminal, CI/cron/scripting, no other coding-agent CLI present  |
  | `chanakya serve --stdio` (MCP host) | Your harness is itself a coding-agent CLI (Claude Code, Gemini, OpenCode, `ag run`, Codex) |

  Both call the same dispatcher (`src/core/dispatch-one-task.ts` after Wave B). Any feature on one surface lands on the other automatically.

  ## CLI commands

  Full reference: [`docs/cli.md`](./cli.md).

  | Command                | Purpose                                                                |
  |------------------------|------------------------------------------------------------------------|
  | `run <intent>`         | Dispatch one agent on an intent. Auto-selects agent via decision tree. |
  | `run-parallel [...]`   | Dispatch N agents concurrently (`Promise.allSettled`).                 |
  | `resume <run-id>`      | Resume an interrupted run from its last persisted state.               |
  | `status [run-id]`      | List runs or inspect one.                                              |
  | `tokens <run-id>`      | Per-task token breakdown for one run.                                  |
  | `usage [--last N]`     | Cost summary across recent runs (input/output/cached × pricing).       |
  | `replay <run-id>`      | Raw event log for a run (chronological JSON lines).                    |
  | `observe`              | Ship events to Arize Phoenix as OTel spans.                            |
  | `bench {fetch,show,clear,categories,resolve}` | ZeroEval benchmark cache management.        |
  | `select --intent <s>`  | Print the decision tree's chosen agent + model for an intent (no run). |
  | `decisions {list,clear}` | Inspect or invalidate the 24h decision cache.                        |
  | `agent <subcommand>`   | Inspect agent catalog and drop-in registry.                            |
  | `threads`              | List thread (sub-agent) records for a run.                             |
  | `list-models`          | Print catalog × drop-in resolved model list.                           |
  | `serve --stdio`        | Run as MCP host server (no run; long-lived).                           |

  ## Model & agent selection (decision tree)

  When you call `chanakya run "..."` (or `spawn_agent` via MCP) with `--agent auto` (the default), chanakya scores every available agent × model pair and picks the highest-scoring combination. Five scorers compose the decision:

  | Scorer       | Source                                | What it weights                                              |
  |--------------|---------------------------------------|--------------------------------------------------------------|
  | `effort`     | `src/agents/scorers/effort.ts`        | Token-budget tier: low / medium / high / xhigh / max.        |
  | `bench`      | `src/agents/scorers/bench.ts`         | ZeroEval (llm-stats) benchmark scores per model × intent category. |
  | `priority`   | `src/agents/scorers/priority.ts`      | User-supplied `--priority` flag (default medium).            |
  | `quota`      | `src/agents/scorers/quota.ts`         | Marks an agent unavailable when its API quota is exhausted (e.g. Gemini free tier). |
  | `availability`| `src/agents/scorers/availability.ts` | Binary: agent CLI installed and probe-able on this machine.  |

  Agent catalog: `src/agents/catalog.ts` (`AGENT_CATALOG`). Drop-in extensions: see [Agent registry drop-ins](#agent-registry-drop-ins) below.

  **Default ladder** when `--agent auto` ties: Gemini (free tier) → Claude → Antigravity → OpenCode.

  **Inspect a decision without running:**
  ```bash
  chanakya select --intent "refactor the payment module" --effort medium --json
  ```
  Prints the chosen agent + model + the score breakdown that produced it.

  **Cache:** decisions are cached for 24h keyed by `(intent-hash, effort, priority, available-agents)`. Clear via `chanakya decisions clear` if you change agents.d configuration mid-day.

  **Override:** pass `--agent <name>` (`gemini`, `claude-code`, `antigravity`, `opencode`) and optionally `--model <id>` to bypass the tree entirely.

  Full design: [`docs/superpowers/specs/2026-04-20-model-decision-tree-design.md`](./superpowers/specs/2026-04-20-model-decision-tree-design.md).

  ## Sub-agent adapters

  Each sub-agent implements the `CodingAgent` interface (`src/agents/index.ts`):

  ```typescript
  interface CodingAgent {
    name: string
    available(): Promise<boolean>
    bootstrap(sandboxRoot: string): Promise<void>
    start(sessionId: string, mcpUrl: string, intent: string, workdir?: string): Promise<ChildProcess>
    wait?(proc: ChildProcess): Promise<{ exitCode: number | null }>
  }
  ```

  Shipped adapters:

  | Adapter                              | Spawn command         | Token source                                |
  |--------------------------------------|-----------------------|---------------------------------------------|
  | `src/agents/gemini-agent.ts`         | `gemini --yolo`       | `~/.gemini/tmp/<run>/chats/*.json`           |
  | `src/agents/claude-agent.ts`         | `claude` (stdio MCP)  | `~/.claude/projects/...`                    |
  | `src/agents/antigravity-cli-agent.ts`| `ag run` (H2 ConnectRPC)| stderr OTel parse                         |
  | `src/agents/opencode-agent.ts`       | `opencode run`        | event log parse                             |

  Adding a new adapter: [`docs/adding-an-agent.md`](./adding-an-agent.md).

  ## Agent registry drop-ins

  Without code changes, declare a new agent in `~/.chanakya/agents.d/<name>.json`:

  ```json
  {
    "name": "my-coder",
    "command": ["mycoder", "run"],
    "models": ["mycoder-pro", "mycoder-mini"],
    "default_model": "mycoder-mini",
    "supports": ["impl", "review"],
    "probe": "mycoder --version"
  }
  ```

  Loaded by `src/agents/registry.ts` `loadDropIns()` on each run. Verify with `chanakya list-models` and `chanakya agent ls`.

  ## Harness symmetry

  The same binary plays harness or sub-agent depending on who calls whom. A Claude Code session (harness) can call `chanakya.spawn_agent` to dispatch a Gemini sub-agent, which can in turn use `register_task` to create child threads handled by Antigravity. See [`docs/harness.md`](./harness.md) for the per-host install matrix.

  ## MCP tool reference

  - **Host-facing tools** (consumed by your harness agent): `start_run`, `spawn_agent`, `spawn_agents_parallel`, `spawn_reviewer`, `get_run_status`, `get_thread_events`.
  - **Agent-facing tools** (consumed by sub-agents inside their sandbox): file (`read_file`, `write_file`), shell (`run_command`), completion (`task_complete`, `task_failed`), DAG (`register_task`, `get_task_status`, `get_task_result`, `get_run_graph`), utility (`git_diff`, `session_read`, `graphify_query`, `report_tokens`).

  Full schemas: [`docs/mcp-server.md`](./mcp-server.md).

  ## Observability

  - `chanakya tokens <run-id>` — per-task breakdown.
  - `chanakya usage [--last N]` — cost rollup with model pricing.
  - `chanakya observe` — Phoenix OTel adapter; see [`docs/observability.md`](./observability.md).

  ## State machine

  Runs progress through: `queued → planning → decomposed → scheduled → context_built → executing → reviewing → approved → merged → learning → completed` (`src/core/state-machine.ts`). On failure: any state → `failed`. `chanakya resume <run-id>` re-enters from the last persisted state.
  ```

- [ ] **Step 2: Commit**

  ```bash
  git add docs/tooling.md
  git commit -m "docs: add unified tooling guide with decision-tree section"
  ```

### Task 6.2: Document missing CLI commands in `docs/cli.md`

**Files:**
- Modify: `docs/cli.md`

> The audit found 8 commands shipped but not documented: `resume`, `usage`, `bench`, `select`, `decisions`, `agent`, `threads`, `list-models`. Add a section per command after the existing `chanakya replay` section.

- [ ] **Step 1: Add `chanakya resume <run-id>` section**

  ```markdown
  ## `chanakya resume <run-id>`

  Resume an interrupted run from its last persisted state. Useful when a run was killed mid-execution or paused at the review checkpoint.

  ```bash
  chanakya resume a1b2c3d4-...
  chanakya resume a1b2c3d4-... --skip-review
  ```

  | Flag | Description |
  |------|-------------|
  | `--skip-review` | Skip the reviewing → approved transition. |

  Re-uses the original run's sandbox if still present; otherwise reconstructs from event log.
  ```

- [ ] **Step 2: Add `chanakya usage` section**

  ```markdown
  ## `chanakya usage [--last N]`

  Cost summary across recent runs. Aggregates `token_usage` rows by run and applies per-model pricing.

  ```bash
  chanakya usage             # default: last 1 run
  chanakya usage --last 5    # five most recent
  ```

  Shows: input / output / cached tokens × cost. Pricing table is documented in `docs/observability.md`.
  ```

- [ ] **Step 3: Add `chanakya bench` section**

  ```markdown
  ## `chanakya bench <subcommand>`

  Manage the ZeroEval benchmark cache used by the `bench` scorer in the decision tree.

  | Subcommand              | Purpose                                                |
  |-------------------------|--------------------------------------------------------|
  | `bench fetch [--force]` | Download latest scores from ZeroEval into local cache. |
  | `bench show <model>`    | Print cached scores for one model.                     |
  | `bench categories`      | List benchmark categories used for routing.            |
  | `bench resolve <intent>`| Show which category an intent maps to.                 |
  | `bench clear`           | Drop the cache (next `fetch` re-populates).            |
  ```

- [ ] **Step 4: Add `chanakya select` section**

  ```markdown
  ## `chanakya select --intent <s>`

  Run the decision tree without dispatching. Prints the chosen agent + model and the score breakdown that produced the choice.

  ```bash
  chanakya select --intent "refactor the payment module"
  chanakya select --intent "fix typo" --effort low --json
  ```

  | Flag                  | Description                                                  |
  |-----------------------|--------------------------------------------------------------|
  | `--intent <s>`        | Required. The intent string the run would dispatch.          |
  | `--effort <tier>`     | `low / medium / high / xhigh / max`. Default `medium`.       |
  | `--priority <tier>`   | Override priority scorer (default `medium`).                 |
  | `--json`              | Machine-readable output.                                     |
  ```

- [ ] **Step 5: Add `chanakya decisions` section**

  ```markdown
  ## `chanakya decisions <subcommand>`

  Inspect or invalidate the 24h decision cache. Useful after editing `~/.chanakya/agents.d/`.

  | Subcommand        | Purpose                                              |
  |-------------------|------------------------------------------------------|
  | `decisions list`  | Print all cached decisions with TTL remaining.       |
  | `decisions clear` | Drop the cache; next run re-decides.                 |
  ```

- [ ] **Step 6: Add `chanakya agent` section**

  ```markdown
  ## `chanakya agent <subcommand>`

  Inspect the agent catalog (`AGENT_CATALOG` + drop-ins from `~/.chanakya/agents.d/`).

  | Subcommand        | Purpose                                              |
  |-------------------|------------------------------------------------------|
  | `agent ls`        | List all known agents with availability + quota.     |
  | `agent show <n>`  | Print one agent's full config.                       |
  ```

- [ ] **Step 7: Add `chanakya threads <run-id>` and `chanakya list-models` sections**

  ```markdown
  ## `chanakya threads <run-id>`

  List sub-agent threads for one run. Each thread = one `spawn_agent` call.

  ## `chanakya list-models`

  Print every (agent, model) pair the catalog × drop-ins resolve to. Useful when authoring `agents.d/` files.
  ```

- [ ] **Step 8: Commit**

  ```bash
  git add docs/cli.md
  git commit -m "docs(cli): document resume/usage/bench/select/decisions/agent/threads/list-models"
  ```

### Task 6.3: Add `get_thread_events` to `docs/mcp-server.md` + fix tool-count

**Files:**
- Modify: `docs/mcp-server.md`

- [ ] **Step 1: Add `get_thread_events` tool entry**

  After the `get_run_status` section (around line 86), insert:

  ```markdown
  #### `get_thread_events`

  Read the event log for one sub-agent thread. Returns `agent_started`, `tool_call`, `tool_result`, `agent_complete` events in order.

  ```json
  { "threadId": "b2c3d4e5-..." }
  ```
  ```

- [ ] **Step 2: Fix per-run tool count**

  README claims "13 sandboxed MCP tools per run" (line 80) and "13 tools" (line 104). Audit confirms 13 actual tools — the docs/mcp-server.md narrative is fine. Verify `README.md` line 80 / line 104 still match after the rest of this plan's README edits.

- [ ] **Step 3: Commit**

  ```bash
  git add docs/mcp-server.md
  git commit -m "docs(mcp): document get_thread_events host-facing tool"
  ```

### Task 6.4: Fix `docs/adding-an-agent.md` (broken refs + agents.d schema)

**Files:**
- Modify: `docs/adding-an-agent.md`

> Audit found two staleness bugs: (a) reference to `src/adapters/gemini-adapter.ts` — that directory does not exist; the actual file is `src/agents/gemini-agent.ts`. (b) Path B describes a single `~/.chanakya/agents.json` file, but Phase 34 ships `~/.chanakya/agents.d/*.json` drop-in directory.

- [ ] **Step 1: Fix broken adapter reference**

  Find any line referencing `src/adapters/` and replace with `src/agents/`. The canonical example file is `src/agents/gemini-agent.ts`.

- [ ] **Step 2: Replace `agents.json` (single file) with `agents.d/` (drop-in directory)**

  Rewrite Path B / config-driven section to describe the `~/.chanakya/agents.d/<name>.json` mechanism. Schema:

  ```json
  {
    "name": "my-coder",
    "command": ["mycoder", "run"],
    "models": ["mycoder-pro", "mycoder-mini"],
    "default_model": "mycoder-mini",
    "supports": ["impl", "review", "architect"],
    "probe": "mycoder --version",
    "quota_check": "mycoder quota --json",
    "bench_aliases": { "mycoder-pro": "openai:gpt-4-turbo" }
  }
  ```

  Mention `chanakya list-models` and `chanakya agent ls` for verification.

- [ ] **Step 3: Add `CodingAgent` interface to the doc body**

  Currently the interface is in code only. Copy from `src/agents/index.ts` into the doc as a code block with prose explaining each method (especially `bootstrap()` and the optional `wait()`).

- [ ] **Step 4: Commit**

  ```bash
  git add docs/adding-an-agent.md
  git commit -m "docs(adding-an-agent): fix broken adapters ref, document agents.d drop-ins, inline CodingAgent interface"
  ```

### Task 6.5: Update `docs/architecture.md` agent-backends section

**Files:**
- Modify: `docs/architecture.md` (around lines 80-99)

> Audit flagged: lines 96-99 still describe hardcoded *"`RunCoordinator` calls `agent.available()` for gemini first, then claude-code, uses first available."* That predates the decision tree.

- [ ] **Step 1: Replace stale auto-selection text**

  Change the "Auto-selection" paragraph to:

  ```markdown
  **Auto-selection.** When `--agent auto` (default), `selectAgent()` (`src/agents/catalog.ts`) scores every available (agent, model) pair via five composable scorers (`effort`, `bench`, `priority`, `quota`, `availability`) and returns the highest-scoring combination. Catalog entries: `AGENT_CATALOG` in `src/agents/catalog.ts`. Drop-in extensions: `~/.chanakya/agents.d/*.json` loaded by `src/agents/registry.ts`. Full design: `docs/superpowers/specs/2026-04-20-model-decision-tree-design.md`. User-facing reference: `docs/tooling.md`.
  ```

- [ ] **Step 2: Commit**

  ```bash
  git add docs/architecture.md
  git commit -m "docs(architecture): replace stale gemini-first auto-selection with decision-tree summary"
  ```

### Task 6.6: Document `tokens` + `usage` in `docs/observability.md`

**Files:**
- Modify: `docs/observability.md`

- [ ] **Step 1: Add CLI commands subsection near top**

  Insert before the Phoenix walkthrough:

  ```markdown
  ## CLI commands

  - **`chanakya tokens <run-id>`** — per-task token breakdown for one run. One row per `report_tokens` call.
  - **`chanakya usage [--last N]`** — cost rollup across recent runs. Applies per-model pricing (see [Pricing](#pricing)).
  - **`chanakya observe`** — ship events to Phoenix as OTel spans (full setup below).

  Tokens are written to SQLite at `.chanakya/db/chanakya.db` (`token_usage` table). Sources:
  - **Sub-agent self-report**: agents call `report_tokens` MCP tool from inside their session.
  - **Harness parsing**: chanakya parses tokens from agent stdout/JSONL where the agent doesn't self-report (e.g. Claude CLI output format).
  ```

- [ ] **Step 2: Fix dead memory-link**

  Line 100 references `../memory/project_chanakya_token_usage.md` which does not exist in the repo. Either remove the link or replace with the relevant in-repo doc.

- [ ] **Step 3: Commit**

  ```bash
  git add docs/observability.md
  git commit -m "docs(observability): document chanakya tokens + usage CLI commands"
  ```

### Task 6.7: Add decision-tree blurb to README

**Files:**
- Modify: `README.md` (already touched in Task 6 + Task 9)

- [ ] **Step 1: Add a one-paragraph "Smart agent selection" section**

  After the "Two ways to use chanakya" section and before "Architecture":

  ```markdown
  ---

  ## Smart agent selection

  `chanakya run "..."` picks the agent + model for you via a decision tree (`src/agents/scorers/`): five composable scorers — effort, benchmarks (ZeroEval), priority, quota, availability. Inspect a decision without dispatching:

  ```bash
  chanakya select --intent "refactor the payment module" --json
  ```

  Override with `--agent <name>` and `--model <id>`. Full reference: [docs/tooling.md](./docs/tooling.md#model--agent-selection-decision-tree).
  ```

- [ ] **Step 2: Commit**

  ```bash
  git add README.md
  git commit -m "docs(readme): add smart agent selection section pointing at decision tree"
  ```

### Task 7: Wave A verification

- [ ] **Step 1: Build + test green**

  ```bash
  npm run build && npm test
  ```
  Expected: all tests pass.

- [ ] **Step 2: Dead-link sweep**

  ```bash
  grep -rn "chanakya-harness" . \
    --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=.git \
    --exclude-dir=.chanakya --exclude-dir=docs/superpowers --exclude-dir=handover
  ```
  Expected: only the two `mkdtemp` lines in `tests/unit/harness-stderr-capture.test.ts` (intentional carve-out). Everything else canonicalized to `chanakya`.

- [ ] **Step 3: Orchestrator-mode smoke**

  From `../chanakya-harness` worktree:
  ```bash
  chanakya run --agent gemini "echo hello to /tmp/chanakya-thesis-check.txt"
  ```
  Then:
  ```bash
  RUN_ID=<from output>
  ls .chanakya/runs/$RUN_ID/sandbox/GEMINI.md
  grep "skills/chanakya/SKILL.md" .chanakya/runs/$RUN_ID/sandbox/GEMINI.md
  ```
  Expected: file exists; grep matches.

- [ ] **Step 4: Host-MCP smoke (the thesis itself)**

  Launch a Claude Code or Gemini session with `chanakya serve --stdio` registered. Ask it: *"call chanakya.start_run with intent 'write hello.txt'; then chanakya.spawn_agent with that runId"*. The sub-agent should run in a worktree and return a PR URL.

- [ ] **Step 5: Doc-row link sweep**

  For each row in `docs/harness.md`'s capability matrix, follow the install link and confirm the file exists with valid steps.

- [ ] **Step 5b: New-doc cross-link verification**

  ```bash
  for f in docs/tooling.md docs/harness.md docs/cli.md docs/mcp-server.md \
           docs/architecture.md docs/observability.md docs/adding-an-agent.md \
           README.md; do
    echo "== $f =="
    grep -nE '\]\(\.?\.?/?docs/' "$f" || true
  done
  ```
  Manually verify each link resolves to a real file. New `docs/tooling.md` should be linked from README and from the existing per-feature docs.

- [ ] **Step 5c: CLI command coverage check**

  ```bash
  for cmd in run run-parallel resume status tokens usage replay observe \
             bench select decisions agent threads list-models serve; do
    grep -q "## \`chanakya $cmd" docs/cli.md && echo "OK $cmd" || echo "MISS $cmd"
  done
  ```
  Expected: all 15 commands print `OK`.

- [ ] **Step 5d: Decision-tree presence check**

  ```bash
  grep -c "decision tree\|selectAgent\|scorer" docs/tooling.md
  grep -c "decision tree\|smart selection" README.md
  ```
  Expected: both > 0.

- [ ] **Step 6: Open PR**

  ```bash
  git push -u origin feat/any-agent-harness-thesis
  gh pr create --title "feat: make any-agent-as-harness thesis legible" \
    --body "$(cat <<'EOF'
  ## Summary
  - Canonicalize skill name to `chanakya` (fix every `chanakya-harness` reference; directory and frontmatter already correct)
  - De-Geminify the chanakya skill (agent-agnostic, --agent auto default, host-MCP section)
  - Add .opencode/INSTALL.md and .ag/INSTALL.md (parity with .claude-plugin and .codex)
  - Add docs/harness.md capability matrix
  - Add docs/tooling.md unified guide with decision-tree section
  - Document 8 missing CLI commands (resume, usage, bench, select, decisions, agent, threads, list-models)
  - Document `get_thread_events` MCP host tool; fix docs/adding-an-agent.md staleness
  - Refresh docs/architecture.md auto-selection text; document tokens+usage in docs/observability.md
  - README "Two ways to use chanakya" + "Smart agent selection" sections

  ## Test plan
  - [ ] npm run build && npm test green
  - [ ] grep -rn "chanakya-harness" returns only intentional carve-outs
  - [ ] orchestrator-mode smoke (Gemini sub-agent loads chanakya-harness skill)
  - [ ] host-MCP smoke (Claude Code calls spawn_agent via chanakya MCP)
  EOF
  )"
  ```

---

## Wave B — Code clarity + doc consistency (optional follow-up PR)

Wave A makes the thesis legible without touching `src/`. Wave B fixes the underlying drift. Ship as a separate PR — easier to revert if the dispatcher extraction breaks something subtle.

### Task 8: Fix `docs/cli.md` claude-code contradiction

**Files:**
- Modify: `docs/cli.md:19`

- [ ] **Step 1: Edit line 19**

  Change:
  ```
  | `--agent` | string | auto | Agent: `gemini`, `antigravity`, `opencode`, `auto`. `claude-code` is currently unsupported — see below. |
  ```
  to:
  ```
  | `--agent` | string | auto | Agent: `gemini`, `claude-code`, `antigravity`, `opencode`, `auto`. See `--agent claude-code` below for transport details. |
  ```

- [ ] **Step 2: Update sub-section header**

  Lines 22-26 (`### --agent claude-code — stdio MCP transport` block) — leave the body unchanged. Optionally retitle to `### --agent claude-code` since the transport detail is now incidental rather than a workaround note.

- [ ] **Step 3: Commit**

  ```bash
  git add docs/cli.md
  git commit -m "docs(cli): mark --agent claude-code supported (PR #128 fixed stdio MCP)"
  ```

### Task 9: Fix README claude-code stale line

**Files:**
- Modify: `README.md:31`

- [ ] **Step 1: Edit line 31**

  Change:
  ```
  `--agent claude-code` is **not supported** (Claude CLI 2.1.x MCP init bug, upstream-unfixable). Use the Claude Agent SDK directly for Claude integration.
  ```
  to:
  ```
  `--agent claude-code` is supported via stdio MCP transport (PR #128). The earlier upstream MCP init bug is bypassed by `subagent-mcp-stdio.js`.
  ```

- [ ] **Step 2: Add `Claude Code` row to the agent table**

  In the "Prerequisites" table around lines 23-28, add:
  ```
  | Claude Code  | https://claude.com/claude-code | `claude --version` |
  ```

- [ ] **Step 3: Commit**

  ```bash
  git add README.md
  git commit -m "docs(readme): claude-code is supported (PR #128); add to prereqs table"
  ```

### Task 10: Update `docs/architecture.md` component map

**Files:**
- Modify: `docs/architecture.md:46-60`

- [ ] **Step 1: Replace component map**

  Change the component-map fenced block to:

  ```
  CLI (commander)                       MCP host-server (stdio)
    │ chanakya run                        │ chanakya serve --stdio
    ▼                                     ▼
  Orchestrator (core/orchestrator.ts)   ChanakayaStdioServer
    └─► RunCoordinator ◄────── shared dispatcher ──────┘
          ├─► Sandbox.create()           — git worktree
          ├─► ObserverServer.start()     — HTTP status /state
          ├─► RunBus                     — event pub/sub
          ├─► TaskGraph                  — DAG of tasks
          └─► Harness.run(agent, toolset, session, sandbox)
                ├─► agent.bootstrap()
                ├─► ChanakayMCPServer.start()  — HTTP MCP on random port
                ├─► agent.start(...)           — spawns process
                └─► poll session.isComplete()
  ```

  And add one paragraph immediately after:

  > Both surfaces share the same dispatcher. After Task 11, `ChanakayaStdioServer.spawn_agent` delegates to `RunCoordinator` rather than reimplementing Sandbox / Session / Harness inline.

- [ ] **Step 2: Commit**

  ```bash
  git add docs/architecture.md
  git commit -m "docs(architecture): show MCP host-server pathway in component map"
  ```

### Task 11: Extract shared task dispatcher (kill `_runOneTask` duplication)

**Files:**
- Create: `src/core/dispatch-one-task.ts` (new shared helper)
- Modify: `src/runtime/chanakaya-stdio-server.ts:230-277` (replace `_runOneTask` body)
- Modify: `src/coordinator/run-coordinator.ts:162-217` (use the helper from `_spawnTask`)
- Test: `tests/unit/dispatch-one-task.test.ts`

> **TDD note.** RunCoordinator's `_spawnTask` is the canonical path (it has DAG + RunBus + thread bookkeeping); ChanakayaStdioServer's `_runOneTask` is the duplicate. The cleanest refactor is to extract the bare task-execution slice (Sandbox → Session → Toolset → selectAgent → Harness.run → commit/push/PR) into `dispatchOneTask()`, then have BOTH callers wrap it with their own bookkeeping.

- [ ] **Step 1: Write failing test for `dispatchOneTask`**

  Create `tests/unit/dispatch-one-task.test.ts`:
  ```typescript
  import { describe, it, expect, vi, beforeEach } from 'vitest'
  import { dispatchOneTask } from '../../src/core/dispatch-one-task'

  describe('dispatchOneTask', () => {
    it('returns success + diff + summary on harness success', async () => {
      const harness = { run: vi.fn().mockResolvedValue({ status: 'success', summary: 'ok', artifacts: [] }) }
      const sandboxFactory = vi.fn().mockResolvedValue({
        commitAll: vi.fn().mockResolvedValue(undefined),
        diffSinceBase: vi.fn().mockResolvedValue('--- a/foo\n+++ b/foo\n'),
        push: vi.fn().mockResolvedValue(undefined),
        createPR: vi.fn().mockResolvedValue('https://pr-url'),
        remove: vi.fn().mockResolvedValue(undefined),
        root: '/tmp/sandbox',
        branch: 'feat/x',
      })
      const result = await dispatchOneTask({
        runId: 'r1', taskId: 't1', name: 'task', intent: 'do thing',
        agentType: 'gemini', baseBranch: 'main',
        _harness: harness as any, _sandboxFactory: sandboxFactory as any,
      })
      expect(result.status).toBe('success')
      expect(result.diff).toContain('+++ b/foo')
      expect(result.prUrl).toBe('https://pr-url')
    })

    it('returns failure on harness failure, removes sandbox', async () => {
      const harness = { run: vi.fn().mockResolvedValue({ status: 'failure', summary: 'boom', artifacts: [] }) }
      const remove = vi.fn().mockResolvedValue(undefined)
      const sandboxFactory = vi.fn().mockResolvedValue({
        commitAll: vi.fn(), diffSinceBase: vi.fn().mockResolvedValue(''),
        push: vi.fn(), createPR: vi.fn(), remove, root: '/tmp/sandbox', branch: 'feat/x',
      })
      const result = await dispatchOneTask({
        runId: 'r1', taskId: 't1', name: 'task', intent: 'do thing',
        agentType: 'gemini', baseBranch: 'main',
        _harness: harness as any, _sandboxFactory: sandboxFactory as any,
      })
      expect(result.status).toBe('failure')
      expect(remove).toHaveBeenCalled()
    })
  })
  ```

- [ ] **Step 2: Run test — verify failure**

  ```bash
  npx vitest run tests/unit/dispatch-one-task.test.ts
  ```
  Expected: FAIL — module not found.

- [ ] **Step 3: Implement `dispatchOneTask`**

  Create `src/core/dispatch-one-task.ts`:
  ```typescript
  import { Sandbox } from '../runtime/sandbox'
  import { Session } from '../runtime/session'
  import { Harness } from '../runtime/harness'
  import { ToolRegistry } from '../runtime/tool-registry'
  import { selectAgent } from '../agents/catalog'

  export interface DispatchOneTaskInput {
    runId: string
    taskId: string
    name: string
    intent: string
    agentType: string
    baseBranch: string
    model?: string
    /** Test-injection hooks. Production code leaves these undefined. */
    _harness?: { run: Harness['run'] }
    _sandboxFactory?: typeof Sandbox.create
  }

  export interface DispatchOneTaskResult {
    taskId: string
    status: 'success' | 'failure'
    prUrl?: string
    diff: string
    summary: string
    artifacts: string[]
    error?: string
  }

  export async function dispatchOneTask(input: DispatchOneTaskInput): Promise<DispatchOneTaskResult> {
    const { runId, taskId, name, intent, agentType, baseBranch, model } = input
    const sandboxCreate = input._sandboxFactory ?? Sandbox.create
    const sandbox = await sandboxCreate(runId, taskId, baseBranch)
    const session = new Session(runId, taskId)
    const toolset = ToolRegistry.assemble(sandbox, session)
    const agent = await selectAgent(agentType, model, {
      intent, effort: 'medium', config: {},
      benchProvider: { name: 'mock', fetchBenches: async () => [], listCategories: async () => [] },
    })
    const harness = input._harness ?? new Harness()
    const output = await harness.run(agent, toolset, session, sandbox, {
      runGoal: intent, taskName: name, taskId, taskIntent: intent,
    })

    if (output.status === 'failure' || (output.status === 'partial' && !output.diff)) {
      await sandbox.remove().catch(() => {})
      return { taskId, status: 'failure', diff: '', summary: output.summary, artifacts: [], error: output.summary }
    }

    await sandbox.commitAll(`chanakya: ${name} (${taskId.slice(0, 8)})`)
    const diff = await sandbox.diffSinceBase().catch(() => '')

    let prUrl: string | undefined
    try {
      await sandbox.push()
      prUrl = await sandbox.createPR(
        `chanakya: ${name}`,
        `Automated task by chanakya\n\n**Intent:** ${intent}\n\n**Summary:** ${output.summary}`
      )
    } catch (e) {
      console.error(`Failed to create PR for task ${taskId}:`, e)
    }

    await sandbox.remove().catch(() => {})
    return { taskId, status: 'success', prUrl, diff, summary: output.summary, artifacts: output.artifacts ?? [] }
  }
  ```

- [ ] **Step 4: Run test — verify pass**

  ```bash
  npx vitest run tests/unit/dispatch-one-task.test.ts
  ```
  Expected: PASS.

- [ ] **Step 5: Replace `ChanakayaStdioServer._runOneTask` body**

  Edit `src/runtime/chanakaya-stdio-server.ts`. Replace the entire `_runOneTask` method body (currently lines 230-277) with a single call:

  ```typescript
  private async _runOneTask(
    runId: string, taskId: string, name: string, intent: string,
    agentType: string, baseBranch: string, model?: string
  ): Promise<SpawnAgentResult> {
    const { dispatchOneTask } = await import('../core/dispatch-one-task')
    return dispatchOneTask({ runId, taskId, name, intent, agentType, baseBranch, model })
  }
  ```

- [ ] **Step 6: Update `RunCoordinator._spawnTask` to use `dispatchOneTask` for the dispatch slice**

  In `src/coordinator/run-coordinator.ts`, the existing method does extra DAG/RunBus/thread bookkeeping. Replace the inner Sandbox→Session→Toolset→selectAgent→Harness.run→commit slice (lines ~163-208 of `_spawnTask`) with a `dispatchOneTask` call, keeping the surrounding DAG/RunBus logic intact:

  ```typescript
  // existing: this._graph.transition(task.taskId, 'running'); ... emit 'task:running'

  const result = await dispatchOneTask({
    runId: this._runId,
    taskId: task.taskId,
    name: task.name,
    intent: task.spec.intent,
    agentType,
    baseBranch: this._coordinatorSandbox.branch,
    model,
  })

  // existing: this._sandboxes.set(...) | emit 'task:complete' or 'task:failed' | DAG transition
  ```

  Note: RunCoordinator currently keeps the sandbox alive after dispatch for `_mergeIntoCoordinator`. `dispatchOneTask` removes the sandbox on completion. To preserve coordinator's merge step, add an optional `keepSandbox: boolean` flag to `DispatchOneTaskInput`:

  ```typescript
  // In dispatch-one-task.ts:
  if (!input.keepSandbox) {
    await sandbox.remove().catch(() => {})
  }
  return { ..., _sandbox: input.keepSandbox ? sandbox : undefined } as DispatchOneTaskResult & { _sandbox?: Sandbox }
  ```

  RunCoordinator passes `keepSandbox: true`; ChanakayaStdioServer passes `keepSandbox: false` (default).

- [ ] **Step 7: Run full test suite**

  ```bash
  npm run build && npm test
  ```
  Expected: all 147 tests pass + 2 new dispatch-one-task tests = 149 green.

- [ ] **Step 8: Commit**

  ```bash
  git add src/core/dispatch-one-task.ts \
          tests/unit/dispatch-one-task.test.ts \
          src/runtime/chanakaya-stdio-server.ts \
          src/coordinator/run-coordinator.ts
  git commit -m "refactor(core): extract dispatchOneTask, share between CLI and MCP surfaces"
  ```

### Task 12: Wave B verification + PR

- [ ] **Step 1: CLI dispatch smoke**

  ```bash
  chanakya run "write /tmp/wave-b-cli.txt with 'cli path'"
  ```
  Expected: success, file written.

- [ ] **Step 2: MCP dispatch smoke**

  Run `chanakya serve --stdio` from a host agent. Call `start_run` then `spawn_agent` with intent *"write /tmp/wave-b-mcp.txt with 'mcp path'"*. Expected: success, file written, PR URL returned. (Same code path now.)

- [ ] **Step 3: Open PR**

  ```bash
  git push -u origin refactor/dispatch-consolidation
  gh pr create --title "refactor: consolidate CLI and MCP dispatch into one engine" \
    --body "$(cat <<'EOF'
  ## Summary
  - Extract dispatchOneTask() in src/core/ as the shared dispatch slice
  - ChanakayaStdioServer._runOneTask now delegates (was reimplementing Sandbox/Session/Harness/commit/push/PR inline)
  - RunCoordinator._spawnTask uses the same helper, with keepSandbox=true to preserve its merge step
  - Fix docs/cli.md, README, and docs/architecture.md to reflect the unified shape

  ## Test plan
  - [ ] 2 new unit tests for dispatchOneTask (success + failure)
  - [ ] CLI dispatch smoke: chanakya run "..."
  - [ ] MCP dispatch smoke: chanakya serve --stdio + spawn_agent
  - [ ] All 147 existing tests still pass
  EOF
  )"
  ```

---

## Files to modify / create — full list

| Path                                              | Wave | Action  |
|---------------------------------------------------|------|---------|
| `src/agents/bootstrap-content.ts`                 | A    | edit (line 12: `chanakya-harness` → `chanakya`) |
| `tests/unit/bootstrap-content.test.ts`            | A    | edit (lines 11, 25) |
| `tests/unit/claude-agent.test.ts`                 | A    | edit (line 58) |
| `tests/integration/spawn-gemini.test.ts`          | A    | edit (line 102) |
| `.claude-plugin/plugin.json`                      | A    | edit (lines 13-14: skill `name` and `path`) |
| `.codex/INSTALL.md`                               | A    | edit (lines 21, 28: source paths) |
| `skills/chanakya/SKILL.md`                        | A    | rewrite (announcement + de-Geminify + host-MCP section) |
| `skills/session-handover/SKILL.md`                | A    | edit (line 107: heading text) |
| `GEMINI.md`                                       | A    | verify / edit if any `chanakya-harness` reference |
| `.opencode/INSTALL.md`                            | A    | create  |
| `.ag/INSTALL.md`                                  | A    | create  |
| `docs/harness.md`                                 | A    | create (capability matrix) |
| `docs/tooling.md`                                 | A    | create (unified tooling guide + decision-tree section) |
| `docs/cli.md`                                     | A+B  | edit (8 missing commands documented + claude-code contradiction) |
| `docs/mcp-server.md`                              | A    | edit (add `get_thread_events`) |
| `docs/adding-an-agent.md`                         | A    | edit (fix `src/adapters/` ref, replace `agents.json` with `agents.d/`, inline `CodingAgent` interface) |
| `docs/architecture.md`                            | A+B  | edit (auto-selection text + component map + dispatcher paragraph) |
| `docs/observability.md`                           | A    | edit (document `chanakya tokens` + `chanakya usage`, fix dead memory-link) |
| `README.md`                                       | A+B  | edit ("Two ways" section + smart-selection blurb + claude-code stale-line fix + Claude Code prereq row) |
| `docs/architecture.md`                            | B    | edit (component map + dispatcher paragraph) |
| `src/core/dispatch-one-task.ts`                   | B    | create  |
| `tests/unit/dispatch-one-task.test.ts`            | B    | create  |
| `src/runtime/chanakaya-stdio-server.ts`           | B    | edit (delegate `_runOneTask` to `dispatchOneTask`) |
| `src/coordinator/run-coordinator.ts`              | B    | edit (use `dispatchOneTask` with `keepSandbox: true`) |
| `tests/unit/harness-stderr-capture.test.ts`       | —    | NOT touched (`chanakya-harness-test-` is a tmpdir prefix, not a skill ref) |

---

## Open questions / decisions

1. **Skill trigger naming.** Resolved 2026-04-28: the canonical name is `chanakya`. Frontmatter (`name: chanakya`, `trigger: /chanakya`) is already correct; Task 1 fixes every `chanakya-harness` reference to match. Closed.
2. **Wave B `keepSandbox` flag.** Slight API smell — `dispatchOneTask` now has a behavioral switch. Alternative: split into `executeAgentTask` (sandbox stays) and `executeAgentTaskWithCleanup` (sandbox removed). Decision deferred to PR-review.
3. **Codex harness mode.** Doc matrix says "host-MCP via stdio". `.codex/INSTALL.md` exists but Codex sub-agent adapter doesn't (`src/agents/`). Sub-agent wiring is out of scope for this plan.
4. **Surface-parity test.** Wave B Task 11 enforces shared dispatch in code, but nothing fails CI if a future PR re-introduces divergence. Worth adding a snapshot test that asserts `ChanakayaStdioServer._runOneTask` and `RunCoordinator._spawnTask` both reach `dispatchOneTask` (e.g. via a spy). Defer until Wave B lands; track as a follow-up issue.
5. **`docs/tooling.md` vs `docs/harness.md` scope split.** `tooling.md` is the unified entry point (covers commands, decision tree, adapters, drop-ins, observability, state machine, MCP tool reference). `harness.md` is the install matrix per host (Claude / Gemini / OpenCode / Antigravity / Codex). They could merge, but leaving them separate keeps `tooling.md` short and lets `harness.md` evolve as a how-to-set-up-each-host page. Revisit after PR review.
6. **`docs/cli.md` vs `docs/tooling.md` overlap.** Tooling guide has a one-table summary of CLI commands; cli.md has full reference per command. The plan keeps both — tooling.md links to cli.md for full flag reference. If the overlap turns out to drift, collapse cli.md into tooling.md as a follow-up.

---

## Iteration anchor

This plan is the iteration target. Edit this file (not chat scrollback) for scope/priority changes. Wave A is shippable independently; Wave B can be deferred or split further.
