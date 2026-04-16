import * as fs from 'fs/promises'
import * as path from 'path'
import * as os from 'os'
import { exec } from 'child_process'
import type { AgentConfig } from './registry'

const QUOTA_CACHE_PATH = path.join(os.homedir(), '.chanakya', 'quota-cache.json')

export interface QuotaCacheEntry {
  exhausted: boolean
  checkedAt: string
  resetAt: string
}

export type QuotaCache = Record<string, QuotaCacheEntry>

export async function loadQuotaCache(): Promise<QuotaCache> {
  try {
    const raw = await fs.readFile(QUOTA_CACHE_PATH, 'utf-8')
    return JSON.parse(raw) as QuotaCache
  } catch (err: any) {
    if (err?.code === 'ENOENT') return {}
    throw err
  }
}

export async function saveQuotaCache(cache: QuotaCache): Promise<void> {
  await fs.mkdir(path.dirname(QUOTA_CACHE_PATH), { recursive: true })
  await fs.writeFile(QUOTA_CACHE_PATH, JSON.stringify(cache, null, 2), 'utf-8')
}

export function isCacheExpired(entry: QuotaCacheEntry, ttlHours: number): boolean {
  const checkedAt = new Date(entry.checkedAt).getTime()
  const ttlMs = ttlHours * 60 * 60 * 1000
  return Date.now() - checkedAt > ttlMs
}

export function parseQuotaExhausted(stdout: string, pattern: string): boolean {
  return new RegExp(pattern, 'i').test(stdout)
}

function execCmd(cmd: string, env?: Record<string, string>): Promise<string> {
  return new Promise((resolve) => {
    exec(cmd, { env: { ...process.env, ...env } }, (_err, stdout, stderr) => {
      resolve(stdout + stderr)
    })
  })
}

export async function probeQuota(agent: AgentConfig): Promise<boolean> {
  if (!agent.quotaCheckCmd) return false
  const env = agent.authConfig
    ? { [agent.authConfig.envVar]: agent.authConfig.envValue }
    : undefined
  const output = await execCmd(agent.quotaCheckCmd, env)
  return parseQuotaExhausted(output, agent.quotaErrorPattern ?? 'quota')
}

export async function getCachedOrProbeQuota(
  agent: AgentConfig,
  cache: QuotaCache
): Promise<boolean> {
  const entry = cache[agent.name]
  const ttl = agent.quotaCheckTTLHours ?? 6
  if (entry && !isCacheExpired(entry, ttl)) return entry.exhausted

  const exhausted = await probeQuota(agent)
  const now = new Date().toISOString()
  const resetAt = new Date(Date.now() + ttl * 60 * 60 * 1000).toISOString()
  cache[agent.name] = { exhausted, checkedAt: now, resetAt }
  await saveQuotaCache(cache)
  return exhausted
}
