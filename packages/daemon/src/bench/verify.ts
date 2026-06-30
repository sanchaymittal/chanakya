import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

export function runVerify(args: {
  taskDir: string
  cwd: string
  timeoutMs: number
}): { solved: boolean; exitCode: number | null; timedOut: boolean } {
  const result = spawnSync('bash', [join(args.taskDir, 'verify.sh')], {
    cwd: args.cwd,
    env: {
      ...process.env,
      CNK_BENCH_WORKSPACE: args.cwd,
    },
    timeout: args.timeoutMs,
    stdio: 'ignore',
  })
  const timedOut = (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
  const exitCode = result.status
  return {
    solved: exitCode === 0,
    exitCode,
    timedOut,
  }
}
