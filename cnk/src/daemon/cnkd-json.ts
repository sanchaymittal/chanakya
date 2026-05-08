import fs from 'node:fs'
import { jsonPath } from '../client/paths.js'

export interface CnkdJson { pid: number; version: string; sockPath: string; startedAt: number }

export function writeCnkdJson(rec: Omit<CnkdJson, 'startedAt'>): void {
  const full: CnkdJson = { ...rec, startedAt: Date.now() }
  fs.writeFileSync(jsonPath(), JSON.stringify(full), { mode: 0o600 })
}

export function readCnkdJson(): CnkdJson | null {
  try { return JSON.parse(fs.readFileSync(jsonPath(), 'utf8')) as CnkdJson }
  catch { return null }
}

export function isVersionMatch(rec: CnkdJson, expected: string): boolean { return rec.version === expected }
