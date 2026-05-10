import { homedir } from 'node:os'
import { join } from 'node:path'

const SUBAGENT_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function isValidSubagentId(id: string): boolean {
  return SUBAGENT_ID_RE.test(id)
}

export function cnkHome(): string {
  return process.env.CNK_HOME ?? join(homedir(), '.cnk')
}

export function stateDir(): string {
  return cnkHome()
}

export function dbPath(): string {
  return join(cnkHome(), 'cnk.db')
}

export function jsonlDir(): string {
  return join(cnkHome(), 'subagents')
}

export function jsonlPath(subagentId: string): string {
  return join(jsonlDir(), `${subagentId}.jsonl`)
}
