import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { BenchRecord } from './types'

export type BenchCache = Record<string, BenchRecord> // keyed by alias

function cachePath(): string {
  const home = process.env.CHANAKYA_HOME ?? path.join(os.homedir(), '.chanakya')
  return path.join(home, 'bench-cache.json')
}

export async function loadBenchCache(): Promise<BenchCache> {
  try {
    const raw = await fs.readFile(cachePath(), 'utf-8')
    return JSON.parse(raw) as BenchCache
  } catch (err: any) {
    if (err?.code === 'ENOENT') return {}
    throw err
  }
}

export async function saveBenchCache(cache: BenchCache): Promise<void> {
  const p = cachePath()
  await fs.mkdir(path.dirname(p), { recursive: true })
  await fs.writeFile(p, JSON.stringify(cache, null, 2), 'utf-8')
}

export function isFresh(rec: BenchRecord, ttlHours: number): boolean {
  const ageMs = Date.now() - new Date(rec.fetchedAt).getTime()
  return ageMs < ttlHours * 3_600_000
}
