import fs from 'node:fs'
import { registryPath } from '../runtime/state-paths.js'
import { writePrivateFileSync } from '../runtime/private-state.js'

export interface CnkdJson { pid: number; version: string; sockPath: string; startedAt: number }

export function writeCnkdJson(rec: Omit<CnkdJson, 'startedAt'>): void {
  const full: CnkdJson = { ...rec, startedAt: Date.now() }
  writePrivateFileSync(registryPath(), JSON.stringify(full))
}

export function readCnkdJson(): CnkdJson | null {
  try { return JSON.parse(fs.readFileSync(registryPath(), 'utf8')) as CnkdJson }
  catch { return null }
}

/**
 * Best-effort delete of `~/.cnk/cnkd.json`. Called by daemon graceful exit
 * handlers (SIGTERM/SIGINT) and by client spawn.ts when it detects a stale
 * registry pointing at a dead pid. Silent ENOENT.
 */
export function unlinkCnkdJson(): void {
  try { fs.unlinkSync(registryPath()) } catch { /* already gone */ }
}

export function isVersionMatch(rec: CnkdJson, expected: string): boolean { return rec.version === expected }
