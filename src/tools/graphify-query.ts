import { querySubgraph } from '../memory/graphify'
import type { ToolFn } from './index'

export const graphifyQuery: ToolFn = async (input) => {
  const raw = input as { question: string; files?: string | string[] }
  const question = raw.question
  // files can be an array (from MCP) or a JSON string
  let files: string[] = []
  if (Array.isArray(raw.files)) {
    files = raw.files
  } else if (typeof raw.files === 'string' && raw.files.trim()) {
    try { files = JSON.parse(raw.files) } catch { files = [raw.files] }
  }
  try {
    const subgraph = querySubgraph(files)
    return JSON.stringify({ question, ...subgraph }, null, 2)
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`
  }
}
