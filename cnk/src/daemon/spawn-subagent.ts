import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'

export function spawnSubagent(cmd: string, args: string[], opts: SpawnOptions = {}): ChildProcess {
  return spawn(cmd, args, {
    ...opts,
    detached: true,
    stdio: opts.stdio ?? 'ignore',
  })
}
