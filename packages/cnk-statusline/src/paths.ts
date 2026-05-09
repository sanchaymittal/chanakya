import { homedir } from 'node:os'
import { join } from 'node:path'

export function cnkHome(): string {
  return process.env.CNK_HOME ?? join(homedir(), '.cnk')
}

export function dbPath(): string {
  return join(cnkHome(), 'cnk.db')
}

export function jsonlPath(subagentId: string): string {
  return join(cnkHome(), 'subagents', `${subagentId}.jsonl`)
}
