import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'

export interface BunDetachedSpawnOptions extends SpawnOptions {
  spawnFn?: typeof spawn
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
