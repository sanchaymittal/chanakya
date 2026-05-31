import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { dirname, delimiter, join } from 'node:path'

export interface BunDetachedSpawnOptions extends SpawnOptions {
  spawnFn?: typeof spawn
}

function addPathEntry(entries: string[], seen: Set<string>, entry: string | undefined): void {
  const value = entry?.trim()
  if (!value || seen.has(value)) return
  seen.add(value)
  entries.push(value)
}

export function buildDaemonSpawnEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv }
  delete env.CNK_EXTRA_PATH

  const entries: string[] = []
  const seen = new Set<string>()
  for (const entry of (baseEnv.PATH ?? '').split(delimiter)) addPathEntry(entries, seen, entry)
  for (const entry of (baseEnv.CNK_EXTRA_PATH ?? '').split(delimiter)) addPathEntry(entries, seen, entry)

  const home = baseEnv.HOME
  addPathEntry(entries, seen, home ? join(home, '.bun', 'bin') : undefined)
  addPathEntry(entries, seen, home ? join(home, '.local', 'bin') : undefined)
  addPathEntry(entries, seen, dirname(process.execPath))
  addPathEntry(entries, seen, baseEnv.npm_config_prefix ? join(baseEnv.npm_config_prefix, 'bin') : undefined)
  addPathEntry(entries, seen, baseEnv.NPM_CONFIG_PREFIX ? join(baseEnv.NPM_CONFIG_PREFIX, 'bin') : undefined)
  addPathEntry(entries, seen, '/opt/homebrew/bin')
  addPathEntry(entries, seen, '/opt/homebrew/sbin')
  addPathEntry(entries, seen, '/usr/local/bin')
  addPathEntry(entries, seen, '/usr/local/sbin')
  addPathEntry(entries, seen, '/usr/bin')
  addPathEntry(entries, seen, '/bin')

  env.PATH = entries.join(delimiter)
  return env
}

export function resolveBunExecutable(): string {
  return process.versions.bun ? process.execPath : 'bun'
}

export function spawnBunDetached(args: string[], opts: BunDetachedSpawnOptions = {}): ChildProcess {
  const { spawnFn = spawn, ...spawnOpts } = opts
  const child = spawnFn(resolveBunExecutable(), args, {
    ...spawnOpts,
    detached: true,
    stdio: spawnOpts.stdio ?? 'ignore',
  })
  if (typeof child.unref === 'function') child.unref()
  return child
}
