import { querySubgraph } from '../memory/graphify'
import { summarize } from '../memory/mempalace'
import type { TaskSpec, ContextPacket } from '../types/artifacts'

const CHARS_PER_TOKEN = 4 // rough estimate

function estimateTokens(obj: unknown): number {
  return Math.ceil(JSON.stringify(obj).length / CHARS_PER_TOKEN)
}

export async function build(task: TaskSpec, runId: string): Promise<ContextPacket> {
  const tokenBudget = task.capabilityPack.constraints.tokenBudget

  // Graphify subgraph
  const graphifySubgraph = querySubgraph(task.files)

  // MemPalace recent events as context
  let mempalaceContext = summarize(runId, 30).map(e => ({
    type: e.type,
    payload: e.payload,
    ts: e.ts,
  }))

  // Truncate if over budget
  const constraints = {
    tokenBudget,
    costBudget: task.capabilityPack.constraints.costBudget,
    allowedPaths: task.capabilityPack.constraints.allowedPaths,
    tools: task.capabilityPack.tools,
    skills: task.capabilityPack.skills,
  }

  let usedTokens = estimateTokens(graphifySubgraph) + estimateTokens(constraints)
  while (mempalaceContext.length > 0 && usedTokens + estimateTokens(mempalaceContext) > tokenBudget) {
    mempalaceContext = mempalaceContext.slice(1) // drop oldest events first
  }

  return {
    graphifySubgraph,
    mempalaceContext,
    constraints,
    tokenBudget,
  }
}
