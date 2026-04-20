import { execFile } from 'child_process'
import * as fs from 'fs/promises'
import * as path from 'path'
import * as os from 'os'
import { AGENT_CATALOG } from './catalog'
import type { AgentName, ModelEntry } from './catalog'

// Hand-rolled promisify — we do NOT use util.promisify here because
// `vi.mock('child_process')` returns a bare vi.fn() without the
// `util.promisify.custom` symbol, which breaks tests. Explicit callback
// wrapping works identically to `execFileP(cmd, args)` and mocks cleanly.
function execFileP(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, (err, stdout, stderr) => {
      if (err) reject(err)
      else resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

/** 24h. Stale cache is served if a fresh fetch fails (graceful-degrade). */
export const MODELS_CACHE_TTL_MS = 24 * 60 * 60 * 1000

interface CacheFile {
  fetchedAt: string
  models: ModelEntry[]
}

function chanakyaHome(): string {
  return process.env.CHANAKYA_HOME ?? path.join(os.homedir(), '.chanakya')
}

function cacheDir(): string {
  return path.join(chanakyaHome(), 'cache')
}

export function cachePath(name: string): string {
  return path.join(cacheDir(), `${name}-models.json`)
}

async function readCache(name: string): Promise<CacheFile | null> {
  try {
    const raw = await fs.readFile(cachePath(name), 'utf-8')
    return JSON.parse(raw) as CacheFile
  } catch (err: any) {
    if (err?.code === 'ENOENT') return null
    throw err
  }
}

async function writeCache(name: string, models: ModelEntry[]): Promise<void> {
  await fs.mkdir(cacheDir(), { recursive: true })
  const payload: CacheFile = {
    fetchedAt: new Date().toISOString(),
    models,
  }
  await fs.writeFile(cachePath(name), JSON.stringify(payload, null, 2), 'utf-8')
}

function parseModelLines(stdout: string): ModelEntry[] {
  const out: ModelEntry[] = []
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    // filter noise: skip lines not beginning with an alnum/word character
    if (!/^\w/.test(line)) continue
    out.push({ id: line, description: '' })
  }
  return out
}

async function fetchModelsForEntry(cli: string, listCmd: string): Promise<ModelEntry[]> {
  // Parse args from listModels string (split on whitespace). First token may
  // equal the CLI name itself; drop it in that case so execFile only gets args.
  const tokens = listCmd.split(/\s+/).filter(Boolean)
  const args = tokens[0] === cli ? tokens.slice(1) : tokens
  const { stdout } = await execFileP(cli, args)
  return parseModelLines(stdout)
}

/**
 * Return models for an agent. Preference order:
 *   1. Fresh cache within TTL → return cached
 *   2. Fetch via CLI → write cache, return fresh
 *   3. Fetch failure + stale cache on disk → return stale (graceful-degrade)
 *   4. Fetch failure + no cache → return []
 */
export async function getModelsForAgent(name: AgentName): Promise<ModelEntry[]> {
  const entry = AGENT_CATALOG.find((e) => e.name === name)
  if (!entry) return []

  const cached = await readCache(name)
  if (cached) {
    const age = Date.now() - Date.parse(cached.fetchedAt)
    if (age < MODELS_CACHE_TTL_MS) return cached.models
  }

  try {
    const fresh = await fetchModelsForEntry(entry.cli, entry.listModels)
    await writeCache(name, fresh)
    return fresh
  } catch {
    // graceful-degrade: stale cache wins over nothing
    if (cached) return cached.models
    return []
  }
}

/** Wipe the cache file for an agent and re-fetch fresh. */
export async function refreshModels(name: AgentName): Promise<ModelEntry[]> {
  try {
    await fs.unlink(cachePath(name))
  } catch (err: any) {
    if (err?.code !== 'ENOENT') throw err
  }
  return getModelsForAgent(name)
}
