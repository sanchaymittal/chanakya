# PR C — Adding-an-agent documentation

Spec: `docs/superpowers/specs/2026-04-20-agent-registration-redesign.md` (Layer 3 section)

## What to build

New doc: `docs/adding-an-agent.md`.

## Contents outline

1. **Title + one-line intro**: "How to make any CLI coding tool work as a chanakya sub-agent."
2. **Minimum requirements** — direct copy from the spec's normative requirements section. Use a bulleted list with "required" vs "nice-to-have" callouts.
3. **How chanakya spawns an agent** — a short sequence diagram or numbered list explaining:
   - chanakya creates worktree sandbox
   - chanakya starts MCP HTTP server on random port
   - chanakya calls `agent.bootstrap(sandboxRoot)` to write config files
   - chanakya calls `agent.start(sessionId, mcpUrl, intent, workdir)` which spawns the CLI
   - CLI does work, writes files, calls `task_complete` via MCP OR exits (one-shot)
   - chanakya detects completion and tears down the sandbox
4. **Two integration paths** — use these headings:
   - **Path A: Built-in adapter (contributors)** — when to write a new `<name>-agent.ts` in `src/agents/`; point at `src/agents/gemini-agent.ts` as the canonical reference
   - **Path B: Config-driven (end users)** — drop a config in `~/.chanakya/agents.json`. NOTE: mark this as "coming in Layer 2 / PR B" since it may not have shipped yet. Stub the schema and example so the doc is future-ready.
5. **Worked example** — walk through adding a hypothetical CLI called `mycoder`:
   - Installed via `brew install mycoder`
   - Supports `mycoder run --dir <d> --model <m> --json "<prompt>"`
   - Show the adapter class skeleton AND the future config.json skeleton
6. **Testing your integration** — a short checklist:
   - `chanakya list | grep <name>` shows it
   - `chanakya agent probe <name>` returns availability
   - `chanakya run --agent <name> "write ok to /tmp/x"` creates the file
7. **Troubleshooting** — common failure modes (CLI not in PATH, MCP config wrong key, exit without task_complete).

## Files

1. **New** `docs/adding-an-agent.md` — contents per outline above.
2. **Modify** `README.md` — add a single link line under an existing "Sub-agents" or "Docs" section pointing to `docs/adding-an-agent.md`. Do not refactor or restyle the README.
3. **Modify** `docs/architecture.md` — add a cross-reference link if the file has a section on agents.

## Constraints

- IMPORTANT: Shell tool is MCP `run_bash`, NOT `run_shell_command`.
- Keep tone/style consistent with existing `docs/architecture.md` and README (per memory: punchy + fragmented prose, not marketing).
- Do NOT document PR B schema as final — mark as proposed / future, since PR B may not be merged when this lands.
- No code changes beyond docs + README link.

## Branch & PR

- Branch: `docs/adding-an-agent`
- Commit: `docs: how to add a new sub-agent (minimum requirements + walkthrough)`
- PR title: same

## Finish

`task_complete("<PR URL>")` after push + PR create.
