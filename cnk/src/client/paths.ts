import { homedir } from 'node:os'
import path from 'node:path'

export function stateDir(): string {
  return process.env.CNK_HOME ?? path.join(homedir(), '.cnk')
}

export function sockPath(): string { return path.join(stateDir(), 'cnkd.sock') }
export function lockPath(): string { return path.join(stateDir(), 'cnkd.lock') }
export function jsonPath(): string { return path.join(stateDir(), 'cnkd.json') }
export function logPath(): string { return path.join(stateDir(), 'cnkd.log') }
export function dbPath(): string { return path.join(stateDir(), 'cnk.db') }
export function jsonlDir(): string { return path.join(stateDir(), 'subagents') }
