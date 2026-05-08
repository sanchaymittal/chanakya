import { homedir } from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

export function stateDir(): string {
  return process.env.CNK_HOME ?? path.join(homedir(), '.cnk')
}

/** Idempotent: ensures stateDir() and jsonlDir() exist with mode 0700.
 * First-run users have no `~/.cnk/`; without this, writes to cnkd.json /
 * cnkd.lock / subagents/<id>.jsonl all ENOENT. Safe to call multiple times. */
export function ensureStateDir(): void {
  fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 })
  fs.mkdirSync(jsonlDir(), { recursive: true, mode: 0o700 })
}

export function sockPath(): string { return path.join(stateDir(), 'cnkd.sock') }
export function lockPath(): string { return path.join(stateDir(), 'cnkd.lock') }
export function jsonPath(): string { return path.join(stateDir(), 'cnkd.json') }
export function logPath(): string { return path.join(stateDir(), 'cnkd.log') }
export function dbPath(): string { return path.join(stateDir(), 'cnk.db') }
export function jsonlDir(): string { return path.join(stateDir(), 'subagents') }
