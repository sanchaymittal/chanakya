phase: 22
status: planned
title: Agent Registry — Model Discovery, Auth & Benchmarks
updated: 2026-04-16

## Goal

Formal agent/model registry with: availability probing, auth method tracking, quota checking, and benchmark scores. Chanakya uses this registry to auto-select the best available model for a task.

Today: agents hardcoded in `catalog.ts`, selection is first-available, no quota awareness at registry level, no benchmark-driven ranking.

After: registry knows each agent's auth method, can probe quota, stores benchmark scores → `selectAgent()` picks optimal model for task type.

## Extended Schema

```ts
interface AgentDefinition {
  name: string                    // unique id (e.g. "gemini-flash", "antigravity")
  command: string                 // CLI command or 'mcp' or 'api'
  args?: string[]
  model?: string                  // default model string to pass
  costTier: 'free' | 'subscription' | 'api'

  // Auth
  authMethod: 'oauth' | 'api_key' | 'env_home' | 'none'
  authConfig?: {
    envVar?: string               // e.g. GEMINI_CLI_HOME, ANTHROPIC_API_KEY
    envValue?: string             // e.g. ~/.gemini-account2 for account2
    oauthProvider?: 'google' | 'anthropic'
  }

  // Availability
  availableCmd?: string           // shell probe, e.g. "which gemini"

  // Quota
  quotaCheckCmd?: string          // probe command, e.g. "gemini -p hi"
  quotaErrorPattern?: string      // regex to detect quota error, e.g. "TerminalQuotaError|quota"
  quotaResetHours?: number        // how long until quota resets (e.g. 24)

  // Benchmarks (0-100 scale, higher=better; null=unknown)
  benchmarks?: {
    reasoning?: number            // logical/analytical tasks
    coding?: number               // code generation, debugging
    speed?: number                // tokens/sec relative score
    context?: number              // large context handling
  }

  // Task routing
  specialties: string[]           // e.g. ['coding', 'testing', 'reasoning']
  skills?: string[]
  callableAgents?: string[]
}
```

## Known Agents (initial registry)

| name | command | authMethod | quotaCheck | coding | reasoning |
|------|---------|-----------|-----------|--------|-----------|
| gemini-flash | gemini | oauth/google | `gemini -p hi` | 78 | 72 |
| gemini-flash-account2 | gemini | env_home (GEMINI_CLI_HOME=~/.gemini-account2) | same | 78 | 72 |
| gemini-pro | gemini --model pro | oauth/google | `gemini -p hi` | 85 | 88 |
| antigravity | ag chat | none (sidecar) | `ag status` | 82 | 85 |
| claude-code | claude | oauth/anthropic | n/a (always available) | 90 | 92 |

Benchmark scores: rough calibration from public leaderboards + internal testing. User can override.

## Quota Check Flow

```
selectAgent(taskType) →
  1. filter by specialties match
  2. for each candidate: run availableCmd → skip if not found
  3. for each candidate: run quotaCheckCmd → parse quotaErrorPattern → skip if quota exhausted
  4. rank remaining by benchmarks[taskType]
  5. return top candidate
```

Quota check results cached in SQLite with TTL = quotaResetHours (avoid re-probing every run).

## CLI

```
chanakya agent list                          # show all registered agents with status
chanakya agent list --available              # probe availability + quota for each
chanakya agent get gemini-flash              # show full definition + cached quota state
chanakya agent create --name my-agent ...   # register new agent
chanakya agent delete my-agent
chanakya agent probe gemini-flash            # force quota re-check
chanakya agent benchmark gemini-flash        # run standard benchmark suite
```

## Storage

SQLite tables:
- `agents` — AgentDefinition (persistent)
- `agent_quota_cache` — { agentName, exhausted: bool, checkedAt, resetAt }

On first boot: migrate static `catalog.ts` entries into `agents` table.

## Benchmark Suite (optional, future)

`chanakya agent benchmark <name>` runs standard prompts and scores:
- Coding: "implement a binary search in TypeScript" → parse + execute
- Reasoning: "river crossing puzzle" → check answer
- Speed: token throughput test

Scores stored in `agents.benchmarks` column (JSON).

## MCP Tools

- `list_agents` — returns available agents with quota state
- `register_agent` — add/update agent definition
- `probe_agent_quota` — force quota check for agent

## selectAgent() Logic (updated)

```ts
async function selectAgent(taskType: string, dataDir: string): Promise<AgentDefinition> {
  const agents = await db.listAgents();
  const candidates = agents.filter(a => a.specialties.includes(taskType));

  for (const agent of candidates) {
    // availability
    if (agent.availableCmd && !await probe(agent.availableCmd)) continue;
    // quota
    if (agent.quotaCheckCmd) {
      const cached = await db.getQuotaCache(agent.name);
      if (!cached || isExpired(cached)) {
        const exhausted = await checkQuota(agent);
        await db.setQuotaCache(agent.name, exhausted);
        if (exhausted) continue;
      } else if (cached.exhausted) continue;
    }
    return agent; // first passing candidate by benchmark rank
  }
  throw new Error('No available agent for task type: ' + taskType);
}
```

## Tasks

1. Extend `AgentDefinition` schema with auth/quota/benchmark fields
2. Create `agents` + `agent_quota_cache` SQLite tables + migration
3. Implement `checkQuota(agent)` — run quotaCheckCmd, parse quotaErrorPattern
4. Update `selectAgent()` with quota-aware + benchmark-ranked selection
5. `chanakya agent` CLI subcommands (list/get/create/delete/probe)
6. `chanakya agent list --available` — parallel probe all agents
7. Migrate static catalog.ts → SQLite on first run
8. MCP tools: list_agents, register_agent, probe_agent_quota
9. Tests: quota cache TTL, selectAgent ranking, probe parsing
