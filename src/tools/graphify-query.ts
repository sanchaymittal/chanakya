import { querySubgraph } from '../memory/graphify'
import type { ToolFn } from './index'

export const graphifyQuery: ToolFn = async (input) => {
  const { question, files = [] } = input as { question: string; files?: string[] }
  try {
    const subgraph = querySubgraph(files)
    return JSON.stringify({ question, ...subgraph }, null, 2)
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`
  }
}
