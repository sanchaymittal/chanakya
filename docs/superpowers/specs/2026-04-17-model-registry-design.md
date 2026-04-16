# Model Registry + Smart Selection Design

**Date:** 2026-04-17  
**Status:** Approved  
**Replaces:** `2026-04-15-agent-registry-design.md` (Phase 22 spec — superseded)

---

## Problem

`catalog.ts` has hardcoded agents + models with no intent tags, no effort tiers, no quota awareness. `skills/spawn-agent.md` has a static model table — stale the moment a model is added or removed. The harness can't make smart model choices without burning tokens reasoning over a wall of text.

---

## Goal

- User registers agents/models in a JSON config file
- `chanakya list --intent X --effort Y` returns a sorted, live-filtered list
- Harness reads the skill, calls chanakya, uses the result — zero reasoning overhead
- Adding a new agent/model = edit JSON, done

---

## 1. Config File: `~/.chanakya/models.json`

Source of truth. User edits this to register agents and models.

```json
{
  "agents": [
    {
      "name": "gemini",
      "cli": "gemini",
      "checkAvailable": "which gemini",
      "quotaCheckCmd": "gemini -p 'hi' 2>&1",
      "quotaErrorPattern": "quota|TerminalQuotaError|RESOURCE_EXHAUSTED",
      "quotaCheckTTLHours": 6,
      "models": [
        {
          "id": "gemini-3.1-flash-lite-preview",
          "effort": "low",
          "intents": ["coding"]
        },
        {
          "id": "gemini-3-flash-preview",
          "effort": "medium",
          "intents": ["coding", "reviewing"]
        },
        {
          "id": "gemini-3.1-pro-preview",
          "effort": "high",
          "intents": ["coding", "reasoning", "reviewing"]
        }
      ]
    },
    {
      "name": "gemini-account2",
      "cli": "gemini",
      "authConfig": {
        "envVar": "GEMINI_CLI_HOME",
        "envValue": "~/.gemini-account2"
      },
      "checkAvailable": "which gemini",
      "quotaCheckCmd": "gemini -p 'hi' 2>&1",
      "quotaErrorPattern": "quota|TerminalQuotaError|RESOURCE_EXHAUSTED",
      "quotaCheckTTLHours": 6,
      "models": [
        {
          "id": "gemini-3.1-flash-lite-preview",
          "effort": "low",
          "intents": ["coding"]
        },
        {
          "id": "gemini-3.1-pro-preview",
          "effort": "high",
          "intents": ["coding", "reasoning"]
        }
      ]
    },
    {
      "name": "claude-code",
      "cli": "claude",
      "checkAvailable": "which claude",
      "quotaCheckCmd": null,
      "models": [
        {
          "id": "claude-haiku-4-5-20251001",
          "effort": "low",
          "intents": ["coding", "reviewing", "text"]
        },
        {
          "id": "claude-sonnet-4-6",
          "effort": "medium",
          "intents": ["coding", "reviewing", "reasoning", "text"]
        },
        {
          "id": "claude-opus-4-5",
          "effort": "high",
          "intents": ["coding", "reviewing", "reasoning", "text"]
        },
        {
          "id": "claude-opus-4-6",
          "effort": "xhigh",
          "intents": ["coding", "reviewing", "reasoning", "text"]
        },
        {
          "id": "claude-opus-4-7",
          "effort": "max",
          "intents": ["coding", "reviewing", "reasoning", "text"]
        }
      ]
    },
    {
      "name": "antigravity",
      "cli": "ag",
      "checkAvailable": "ag chat --help",
      "quotaCheckCmd": null,
      "models": [
        {
          "id": "antigravity-claude-sonnet-4-6",
          "effort": "medium",
          "intents": ["coding", "reviewing", "text"]
        },
        {
          "id": "antigravity-claude-opus-4-6-thinking",
          "effort": "xhigh",
          "intents": ["coding", "reasoning"]
        },
        {
          "id": "antigravity-gemini-3.1-pro-high",
          "effort": "high",
          "intents": ["coding", "reasoning"]
        },
        {
          "id": "antigravity-gemini-3-flash",
          "effort": "medium",
          "intents": ["coding"]
        }
      ]
    }
  ]
}
```

### Types

```ts
type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
type Intent = 'coding' | 'reasoning' | 'reviewing' | 'text' | 'image'

interface ModelEntry {
  id: string
  effort: Effort
  intents: Intent[]
}

interface AgentConfig {
  name: string
  cli: string
  checkAvailable: string
  quotaCheckCmd: string | null
  quotaErrorPattern?: string
  quotaCheckTTLHours?: number
  authConfig?: {
    envVar: string
    envValue: string
  }
  models: ModelEntry[]
}
```

---

## 2. Quota Cache: `~/.chanakya/quota-cache.json`

Written by chanakya after each probe. Keyed by agent name.

```json
{
  "gemini": {
    "exhausted": false,
    "checkedAt": "2026-04-17T10:00:00Z",
    "resetAt": "2026-04-18T10:00:00Z"
  },
  "gemini-account2": {
    "exhausted": true,
    "checkedAt": "2026-04-17T08:00:00Z",
    "resetAt": "2026-04-18T08:00:00Z"
  }
}
```

TTL = `quotaCheckTTLHours` per agent. On `chanakya list`, expired entries are re-probed live. Fresh entries use cached value.

---

## 3. CLI

### `chanakya list`

```bash
# Human-readable output
chanakya list --intent coding --effort medium

# Machine-readable (for harness use)
chanakya list --intent coding --effort medium --json

# Show all registered models (no filter)
chanakya list
```

**Output (human):**
```
agent          model                           effort   intents
─────────────────────────────────────────────────────────────────
gemini         gemini-3-flash-preview          medium   coding, reviewing   ✓ available
claude-code    claude-sonnet-4-6               medium   coding, reviewing   ✓ available
antigravity    antigravity-gemini-3-flash      medium   coding              ✓ available
gemini-account2 gemini-3-flash-preview         medium   coding, reviewing   ✗ quota exhausted
```

**Output (--json):**
```json
[
  { "agent": "gemini", "model": "gemini-3-flash-preview", "effort": "medium", "intents": ["coding", "reviewing"], "available": true, "quotaOk": true },
  { "agent": "claude-code", "model": "claude-sonnet-4-6", "effort": "medium", "intents": ["coding", "reviewing", "reasoning", "text"], "available": true, "quotaOk": true }
]
```

**Sort order:**
1. Available + quota-passing first
2. Exact effort tier match before adjacent tiers (adjacent = one step away: e.g. `high` when `medium` requested → shown after exact matches)
3. Within tier: order from `models.json` (user controls priority by ordering entries)

### `chanakya agent probe <name>`

Force quota re-check for one agent, update cache.

```bash
chanakya agent probe gemini
chanakya agent probe gemini-account2
```

### `chanakya list` (no filters)

Shows all registered models with live status. Good for `chanakya doctor`-style health check.

---

## 4. Skill Rewrite: `skills/spawn-agent.md`

Replace static model table with dynamic query instructions:

```markdown
## Before spawning — get live model list

Run chanakya to get available models for your task:

    chanakya list --intent <intent> --effort <effort> --json

Where:
- intent: coding | reasoning | reviewing | text | image
- effort: low | medium | high | xhigh | max

Pick the top result from the returned list (first = best available match).

## Spawning

    chanakya run --agent <agent> --model <model> ...

## On unavailability

If list returns empty or all exhausted → stop and report to user. Do NOT fallback silently.
```

No hardcoded model names. Skill stays valid as `models.json` evolves.

---

## 5. Fallback in `catalog.ts`

`catalog.ts` remains as the built-in default registry (used if `~/.chanakya/models.json` doesn't exist). On first run, chanakya merges `catalog.ts` defaults into `models.json` so the user has a starting point to edit.

---

## Implementation Tasks

1. Define `AgentConfig` / `ModelEntry` types in `src/agents/registry.ts`
2. `loadRegistry()` — reads `~/.chanakya/models.json`, falls back to `catalog.ts` defaults
3. `loadQuotaCache()` / `saveQuotaCache()` — reads/writes `~/.chanakya/quota-cache.json`
4. `probeQuota(agent)` — runs `quotaCheckCmd` with `authConfig` env, parses `quotaErrorPattern`
5. `listModels(intent?, effort?)` — filter + sort + live quota check
6. `chanakya list` CLI command with `--intent`, `--effort`, `--json` flags
7. `chanakya agent probe <name>` CLI command
8. Update `skills/spawn-agent.md`
9. On first boot: write `~/.chanakya/models.json` from `catalog.ts` defaults
10. Tests: filter logic, sort order, quota TTL, cache read/write
