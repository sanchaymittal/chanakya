import { v4 as uuidv4 } from 'uuid'
import { buildDAG } from '../core/dag'
import { querySubgraph } from '../memory/graphify'
import type { ReasoningProvider } from '../types/provider'
import type { TaskSpec } from '../types/artifacts'

const SYSTEM_PROMPT = `You are a task planning agent. Given a user intent and codebase context, decompose the work into concrete implementation tasks.

Output ONLY a valid JSON array of TaskSpec objects with this exact shape:
[
  {
    "id": "<uuid>",
    "intent": "<specific sub-task description>",
    "files": ["<path/to/file>"],
    "dependencies": [],
    "acceptanceCriteria": ["<criterion>"],
    "branch": "chanakya/<short-slug>",
    "capabilityPack": {
      "tools": ["read_file", "write_file"],
      "skills": [],
      "constraints": {
        "tokenBudget": 50000,
        "costBudget": 0.5,
        "allowedPaths": ["."]
      }
    }
  }
]

Rules:
- Each task must have a unique UUID as id
- dependencies is a list of other task ids (may be empty)
- Keep tasks atomic — one concern per task
- Output ONLY the JSON array, no prose`

export async function plan(intent: string, provider: ReasoningProvider): Promise<TaskSpec[]> {
  const graphCtx = querySubgraph([])
  const report = graphCtx.report ?? 'No graphify report available.'

  const prompt = `## User Intent
${intent}

## Codebase Context
${report.slice(0, 3000)}

Decompose this intent into tasks. Output the JSON array only.`

  const raw = await provider.complete(prompt, SYSTEM_PROMPT)

  // Extract JSON array from response (handle potential prose wrapping)
  const jsonMatch = raw.match(/\[[\s\S]*\]/)
  if (!jsonMatch) {
    throw new Error(`Planner returned no JSON array. Response: ${raw.slice(0, 200)}`)
  }

  let tasks: TaskSpec[]
  try {
    tasks = JSON.parse(jsonMatch[0]) as TaskSpec[]
  } catch (e) {
    throw new Error(`Planner returned invalid JSON: ${e}. Response: ${raw.slice(0, 200)}`)
  }

  // Ensure all tasks have UUIDs
  tasks = tasks.map(t => ({ ...t, id: t.id || uuidv4() }))

  // Validate DAG (throws on cycles or missing deps)
  buildDAG(tasks)

  return tasks
}
