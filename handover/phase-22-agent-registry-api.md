phase: 22
status: planned
title: Agent Registry API
updated: 2026-04-15

## Goal

Formal agent registration — `chanakya agent create/list/get/delete`. Maps to Anthropic Managed Agents `POST /v1/agents`. Today agents are hardcoded in `catalog.ts`. Phase 22 makes them dynamic, registerable, and persistent.

## Anthropic MA mapping

| Anthropic | Chanakya |
|-----------|---------|
| `POST /v1/agents` | `chanakya agent create` |
| `GET /v1/agents/:id` | `chanakya agent get <name>` |
| `GET /v1/agents` | `chanakya agent list` |
| `DELETE /v1/agents/:id` | `chanakya agent delete <name>` |
| Agent: model + system + tools + MCP + skills + callable_agents | AgentEntry: name + command + model + specialties + skills |

## Schema

```ts
interface AgentDefinition {
  name: string               // unique id
  command: string            // CLI command or 'mcp' or 'gui'
  args?: string[]
  model?: string             // default model
  costTier: 'free' | 'subscription' | 'api'
  specialties: Specialty[]
  skills?: string[]          // skill files this agent can load
  callableAgents?: string[]  // agents this agent can delegate to
  available?: string         // check command (e.g. 'which gemini')
}
```

## CLI

```
chanakya agent create --name gemini --command gemini --cost-tier free --specialties coding,testing
chanakya agent list
chanakya agent get gemini
chanakya agent delete gemini
```

## Storage

SQLite `agents` table (persistent across sessions). Replaces static `catalog.ts` for dynamic entries. Static catalog entries migrate on first boot.

## MCP tool

New `register_agent` MCP tool so the harness prompt can register new agents mid-session.

## Tasks

1. Create `agents` SQLite table + migration
2. `chanakya agent` CLI subcommand (create/list/get/delete)
3. MCP `register_agent` / `list_agents` tools
4. Auto-migrate static catalog.ts entries to SQLite on first run
5. `selectAgent()` reads from SQLite, falls back to catalog.ts
