# Agent Registry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create a typed agent/model catalog and a harness skill so the orchestrator can make informed spawn decisions based on available agents and their models.

**Architecture:** A static TypeScript file (`src/agents/catalog.ts`) holds all agent/model data and the shared `selectAgent()` helper, replacing the duplicated `_selectAgent()` in two places. A markdown skill (`skills/spawn-agent.md`) gives the harness LLM-readable awareness of agents, models, and how to check availability.

**Tech Stack:** TypeScript, Vitest, Node.js child_process

---

## File Map

| File | Action | Responsibility |
|------|--------|----------------|
| `src/agents/catalog.ts` | **Create** | Types, AGENT_CATALOG data, lookup helpers, `selectAgent()` |
| `tests/unit/catalog.test.ts` | **Create** | Unit tests for pure catalog helpers |
| `src/coordinator/run-coordinator.ts` | **Modify** | Remove `_selectAgent()`, import from catalog |
| `src/runtime/chanakaya-stdio-server.ts` | **Modify** | Remove `_selectAgent()`, import from catalog |
| `skills/spawn-agent.md` | **Create** | LLM-readable agent inventory + availability commands |
| `GEMINI.md` | **Modify** | Add `@./skills/spawn-agent.md` reference |

> Note: Model validation in agent constructors is skipped — `catalog.ts` imports agent classes; agent classes importing back would create a circular dependency.

---

### Task 1: Create `src/agents/catalog.ts` with types, data, and helpers

**Files:**
- Create: `src/agents/catalog.ts`
- Create: `tests/unit/catalog.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
// tests/unit/catalog.test.ts
import { describe, it, expect } from 'vitest'
import {
  AGENT_CATALOG,
  getAgent,
  getDefaultModel,
  listAgents,
} from '../../src/agents/catalog'

describe('AGENT_CATALOG', () => {
  it('contains gemini and claude-code entries', () => {
    const names = AGENT_CATALOG.map(a => a.name)
    expect(names).toContain('gemini')
    expect(names).toContain('claude-code')
  })

  it('gemini entry has correct shape', () => {
    const entry = AGENT_CATALOG.find(a => a.name === 'gemini')!
    expect(entry.cli).toBe('gemini')
    expect(entry.defaultModel).toBe('gemini-2.5-flash')
    expect(entry.models.map(m => m.id)).toEqual(['gemini-2.5-flash', 'gemini-2.5-pro'])
    expect(entry.checkAvailable).toBe('which gemini')
    expect(entry.checkQuota).toBe('gemini -p "hi" 2>&1 | grep -i quota')
    expect(entry.listModels).toBe('gemini models list')
  })

  it('claude-code entry has correct shape', () => {
    const entry = AGENT_CATALOG.find(a => a.name === 'claude-code')!
    expect(entry.cli).toBe('claude')
    expect(entry.defaultModel).toBe('claude-sonnet-4-6')
    expect(entry.models.map(m => m.id)).toEqual([
      'claude-haiku-4-5-20251001',
      'claude-sonnet-4-6',
      'claude-opus-4-6',
    ])
    expect(entry.checkAvailable).toBe('which claude')
    expect(entry.checkQuota).toBeNull()
    expect(entry.listModels).toBe('claude models')
  })

  it('every model has a non-empty description', () => {
    for (const agent of AGENT_CATALOG) {
      for (const model of agent.models) {
        expect(model.description.length).toBeGreaterThan(0)
      }
    }
  })
})

describe('getAgent', () => {
  it('returns entry for gemini', () => {
    const entry = getAgent('gemini')
    expect(entry).toBeDefined()
    expect(entry!.name).toBe('gemini')
  })

  it('returns entry for claude-code', () => {
    const entry = getAgent('claude-code')
    expect(entry).toBeDefined()
    expect(entry!.name).toBe('claude-code')
  })

  it('returns undefined for unknown agent', () => {
    // @ts-expect-error intentional unknown value
    expect(getAgent('unknown')).toBeUndefined()
  })
})

describe('getDefaultModel', () => {
  it('returns gemini default model', () => {
    expect(getDefaultModel('gemini')).toBe('gemini-2.5-flash')
  })

  it('returns claude-code default model', () => {
    expect(getDefaultModel('claude-code')).toBe('claude-sonnet-4-6')
  })

  it('returns undefined for unknown agent', () => {
    // @ts-expect-error intentional unknown value
    expect(getDefaultModel('unknown')).toBeUndefined()
  })
})

describe('listAgents', () => {
  it('returns all agent names', () => {
    expect(listAgents()).toEqual(['gemini', 'claude-code'])
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd /path/to/chanakya && npx vitest run tests/unit/catalog.test.ts
```

Expected: FAIL — `Cannot find module '../../src/agents/catalog'`

- [ ] **Step 3: Implement `src/agents/catalog.ts`**

```ts
// src/agents/catalog.ts
import type { CodingAgent } from './index'
import { GeminiAgent } from './gemini-agent'
import { ClaudeAgent } from './claude-agent'

export type AgentName = 'gemini' | 'claude-code'

export interface ModelEntry {
  id: string
  description: string
}

export interface AgentEntry {
  name: AgentName
  cli: string             // binary name used to invoke the agent
  defaultModel: string
  models: ModelEntry[]
  checkAvailable: string   // shell cmd: verify CLI installed
  checkQuota: string | null // shell cmd: test quota; null = no quota concept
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
    checkQuota:     null,
    listModels:     'claude models',
  },
]

export function getAgent(name: AgentName): AgentEntry | undefined {
  return AGENT_CATALOG.find(a => a.name === name)
}

export function getDefaultModel(name: AgentName): string | undefined {
  return AGENT_CATALOG.find(a => a.name === name)?.defaultModel
}

export function listAgents(): AgentName[] {
  return AGENT_CATALOG.map(a => a.name)
}

export async function selectAgent(type: string, model?: string): Promise<CodingAgent> {
  if (type === 'gemini') {
    const g = new GeminiAgent(model)
    if (await g.available()) return g
  } else if (type === 'claude-code') {
    const c = new ClaudeAgent(model)
    if (await c.available()) return c
  } else {
    // 'auto' or unknown — try gemini first, then claude
    const g = new GeminiAgent()
    if (await g.available()) return g
    const c = new ClaudeAgent()
    if (await c.available()) return c
  }
  throw new Error(
    `No coding agent available for type "${type}". ` +
    `Install the required CLI and verify with: which gemini / which claude`
  )
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npx vitest run tests/unit/catalog.test.ts
```

Expected: all tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/agents/catalog.ts tests/unit/catalog.test.ts
git commit -m "feat(agents): add agent/model catalog with typed registry and selectAgent helper"
```

---

### Task 2: Replace `_selectAgent()` in `run-coordinator.ts`

**Files:**
- Modify: `src/coordinator/run-coordinator.ts`

- [ ] **Step 1: Update imports — remove GeminiAgent/ClaudeAgent, add selectAgent**

Replace lines 12-13 in `src/coordinator/run-coordinator.ts`:

```ts
// REMOVE these two lines:
import { GeminiAgent } from '../agents/gemini-agent'
import { ClaudeAgent } from '../agents/claude-agent'

// ADD this line in their place:
import { selectAgent } from '../agents/catalog'
```

- [ ] **Step 2: Replace the call site (line 160)**

Find this line in `src/coordinator/run-coordinator.ts`:

```ts
const agent = await this._selectAgent(agentType, model)
```

Change to:

```ts
const agent = await selectAgent(agentType, model)
```

- [ ] **Step 3: Delete the `_selectAgent` method (lines ~276-292)**

Remove the entire private method:

```ts
  private async _selectAgent(type: string, model?: string): Promise<CodingAgent> {
    if (type === 'gemini') {
      const g = new GeminiAgent(model)
      if (await g.available()) return g
    } else if (type === 'claude-code') {
      const c = new ClaudeAgent(model)
      if (await c.available()) return c
    } else {
      const g = new GeminiAgent()
      if (await g.available()) return g
      const c = new ClaudeAgent()
      if (await c.available()) return c
    }
    throw new Error(
      'No coding agent available. Install gemini-cli or claude CLI.'
    )
  }
```

Also remove the now-unused `import type { CodingAgent } from '../agents/index'` if `CodingAgent` is no longer referenced directly in the file. Check first with grep:

```bash
grep -n 'CodingAgent' src/coordinator/run-coordinator.ts
```

If no other references remain, remove that import line too.

- [ ] **Step 4: Run full test suite**

```bash
npx vitest run
```

Expected: all tests PASS (same count as before)

- [ ] **Step 5: Commit**

```bash
git add src/coordinator/run-coordinator.ts
git commit -m "refactor(coordinator): use selectAgent from catalog, remove duplicated _selectAgent"
```

---

### Task 3: Replace `_selectAgent()` in `chanakaya-stdio-server.ts`

**Files:**
- Modify: `src/runtime/chanakaya-stdio-server.ts`

- [ ] **Step 1: Update imports — remove GeminiAgent/ClaudeAgent, add selectAgent**

Find the import lines in `src/runtime/chanakaya-stdio-server.ts`:

```ts
import { GeminiAgent } from '../agents/gemini-agent'
import { ClaudeAgent } from '../agents/claude-agent'
```

Replace with:

```ts
import { selectAgent } from '../agents/catalog'
```

- [ ] **Step 2: Replace the call site (line ~219)**

```ts
// BEFORE:
const agent = await this._selectAgent(agentType, model)

// AFTER:
const agent = await selectAgent(agentType, model)
```

- [ ] **Step 3: Delete the `_selectAgent` method (lines ~252-262)**

Remove the entire private method:

```ts
  private async _selectAgent(type: string, model?: string): Promise<CodingAgent> {
    if (type === 'gemini') {
      const g = new GeminiAgent(); if (await g.available()) return g
    } else if (type === 'claude-code') {
      const c = new ClaudeAgent(); if (await c.available()) return c
    } else {
      const g = new GeminiAgent(); if (await g.available()) return g
      const c = new ClaudeAgent(); if (await c.available()) return c
    }
    throw new Error('No coding agent available. Install gemini-cli or claude CLI.')
  }
```

Note: the server version did NOT pass `model` to agent constructors — this was a bug. The new `selectAgent(agentType, model)` call fixes this.

Check if `CodingAgent` type is still used elsewhere in the file:

```bash
grep -n 'CodingAgent' src/runtime/chanakaya-stdio-server.ts
```

Remove the import if no other references remain.

- [ ] **Step 4: Run full test suite**

```bash
npx vitest run
```

Expected: all tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/runtime/chanakaya-stdio-server.ts
git commit -m "refactor(server): use selectAgent from catalog, fix model not passed to agent constructor"
```

---

### Task 4: Create `skills/spawn-agent.md` and update `GEMINI.md`

**Files:**
- Create: `skills/spawn-agent.md`
- Modify: `GEMINI.md`

- [ ] **Step 1: Create `skills/spawn-agent.md`**

```markdown
# Available Coding Agents

Load this skill before calling `register_task` with `agent` + `model` fields,
to pick the right agent and model for a task.

## Agents + Models

| Agent       | Model                      | Description            |
|-------------|----------------------------|------------------------|
| gemini      | gemini-2.5-flash (default) | Fast, low cost         |
| gemini      | gemini-2.5-pro             | More capable           |
| claude-code | claude-haiku-4-5-20251001  | Fastest, cheapest      |
| claude-code | claude-sonnet-4-6 (default)| Balanced               |
| claude-code | claude-opus-4-6            | Most capable           |

## Before spawning — check availability

```bash
# Is agent installed?
which gemini
which claude

# Check gemini quota (free-tier may exhaust silently)
gemini -p "hi" 2>&1 | grep -i quota

# List available gemini models
gemini models list

# List available claude models
claude models
```

## On unavailability

If the chosen agent/model is unavailable → **stop immediately and report the error to the user**.
Do NOT fallback silently. The user decides what to do next.

## How to request a specific agent/model

Pass `agent` and `model` to `register_task`:

```json
{ "name": "my-task", "intent": "...", "agent": "gemini", "model": "gemini-2.5-pro" }
```

Omit `model` to use the agent's default.
```

- [ ] **Step 2: Add skill reference to `GEMINI.md`**

Read the current `GEMINI.md` to find the right place to add the reference. Add this line in the skills/references section (or at the top if no such section exists):

```
@./skills/spawn-agent.md
```

- [ ] **Step 3: Verify skill file is well-formed**

```bash
# Check file exists and has content
wc -l skills/spawn-agent.md
# Expected: >20 lines

# Verify GEMINI.md references it
grep 'spawn-agent' GEMINI.md
# Expected: @./skills/spawn-agent.md
```

- [ ] **Step 4: Run full test suite one final time**

```bash
npx vitest run
```

Expected: all tests PASS

- [ ] **Step 5: Commit**

```bash
git add skills/spawn-agent.md GEMINI.md
git commit -m "feat(skills): add spawn-agent skill with agent/model inventory and availability commands"
```

---

## Final verification

```bash
npx vitest run
# All tests pass

grep -r '_selectAgent' src/
# No results — duplication gone

grep 'spawn-agent' GEMINI.md
# @./skills/spawn-agent.md present
```
