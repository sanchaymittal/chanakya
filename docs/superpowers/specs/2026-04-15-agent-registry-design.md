# Agent Registry Design

**Date:** 2026-04-15  
**Phase:** 20  
**Status:** Approved

## Problem

Current model selection uses raw strings passed via `--model` CLI flag. No catalog, no validation, no awareness of what agents/models are available. Harness orchestrator cannot make informed spawn decisions.

## Goal

Provide a single source of truth for available coding agents and their models, plus operational commands to check availability and quota. Enable the harness to make informed spawn decisions via a skill loaded on demand.

## Out of Scope (deferred)

- Specialty/task-type assignment to models (e.g. "this model is good for reasoning")
- Automatic fallback between agents — errors surface to user, user decides

## Approach: Static TS Catalog + Skill Layer

Two components with distinct purposes:

1. **`src/agents/catalog.ts`** — machine-readable typed data, single source of truth for runtime + skill
2. **`skills/spawn-agent.md`** — LLM-readable inventory + commands, loaded by harness on demand via GEMINI.md

## Section 1: `src/agents/catalog.ts`

New file. Exports typed catalog and lookup helpers.

```ts
export type AgentName = 'gemini' | 'claude-code'

export interface ModelEntry {
  id: string
  description: string
}

export interface AgentEntry {
  name: AgentName
  cli: string            // binary name, e.g. "gemini", "claude"
  defaultModel: string
  models: ModelEntry[]
  checkAvailable: string   // shell cmd: verify CLI installed
  checkQuota: string | null // shell cmd: test quota; null = no quota concept (e.g. Claude Code)
  listModels: string       // shell cmd: list available models
}

export const AGENT_CATALOG: AgentEntry[] = [
  {
    name: 'gemini',
    cli: 'gemini',
    defaultModel: 'gemini-2.5-flash',
    models: [
      { id: 'gemini-2.5-flash', description: 'Fast, low cost, general purpose' },
      { id: 'gemini-2.5-pro',   description: 'More capable, higher cost' },
    ],
    checkAvailable: 'which gemini',
    checkQuota:     'gemini -p "hi" 2>&1 | grep -i quota',
    listModels:     'gemini models list',
  },
  {
    name: 'claude-code',
    cli: 'claude',
    defaultModel: 'claude-sonnet-4-6',
    models: [
      { id: 'claude-haiku-4-5-20251001', description: 'Fastest, cheapest' },
      { id: 'claude-sonnet-4-6',         description: 'Balanced, default' },
      { id: 'claude-opus-4-6',           description: 'Most capable, highest cost' },
    ],
    checkAvailable: 'which claude',
    checkQuota:     null,  // Claude Code uses API key billing — no quota concept
    listModels:     'claude models',
  },
]

// Lookup helpers
export function getAgent(name: AgentName): AgentEntry | undefined
export function getDefaultModel(name: AgentName): string | undefined
export function listAgents(): AgentName[]
```

## Section 2: `skills/spawn-agent.md`

Loaded by GEMINI.md on demand. Logic only — no model data duplication.

```markdown
# Available Coding Agents

## Agents + Models

| Agent       | Model                      | Description           |
|-------------|----------------------------|-----------------------|
| gemini      | gemini-2.5-flash (default) | Fast, low cost        |
| gemini      | gemini-2.5-pro             | More capable          |
| claude-code | claude-haiku-4-5-20251001  | Fastest, cheapest     |
| claude-code | claude-sonnet-4-6 (default)| Balanced              |
| claude-code | claude-opus-4-6            | Most capable          |

## Before spawning — check availability

# Is agent installed?
which gemini
which claude

# Check gemini quota
gemini -p "hi" 2>&1 | grep -i quota

# List gemini models
gemini models list

# List claude models
claude models

## On error
If unavailable → stop, report to user. Do not fallback silently.
```

GEMINI.md: add `@./skills/spawn-agent.md`

## Section 3: Integration

- `_selectAgent()` is duplicated in `run-coordinator.ts` and `chanakaya-stdio-server.ts` — extract to `selectAgent(agentType, model?)` exported from `src/agents/catalog.ts`, both callers import from there
- `GeminiAgent` / `ClaudeAgent` constructors: warn (don't throw) if model ID not found in catalog
- No `register_task` schema change needed — already accepts `{ agent?, model? }`

## Files

| File | Action |
|------|--------|
| `src/agents/catalog.ts` | Create |
| `skills/spawn-agent.md` | Create |
| `GEMINI.md` | Add `@./skills/spawn-agent.md` |
| `src/agents/gemini-agent.ts` | Optional: warn on unknown model |
| `src/agents/claude-agent.ts` | Optional: warn on unknown model |
| `src/coordinator/run-coordinator.ts` | Deduplicate `_selectAgent()` |
| `src/runtime/chanakaya-stdio-server.ts` | Deduplicate `_selectAgent()` |
