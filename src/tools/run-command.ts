import { execSync } from 'child_process'
import type { ToolFn } from './index'

const BLOCKED = [/rm\s+-rf\s+\//, /:\(\)\{.*\}/, /mkfs/, /dd\s+if=/, />\s*\/dev\/sd/]

export const runCommand: ToolFn = async (input, ctx) => {
  const { cmd } = input as { cmd: string }

  for (const pattern of BLOCKED) {
    if (pattern.test(cmd)) {
      return `Error: command blocked by safety filter: ${cmd}`
    }
  }

  try {
    const output = execSync(cmd, {
      cwd: ctx.sandboxRoot,
      stdio: 'pipe',
      timeout: 30_000,
    })
    return output.toString('utf8').slice(0, 20_000)
  } catch (err: unknown) {
    const e = err as { stdout?: Buffer; stderr?: Buffer; message?: string }
    const out = e.stdout?.toString('utf8') ?? ''
    const errOut = e.stderr?.toString('utf8') ?? e.message ?? String(err)
    return `Exit non-zero:\nstdout: ${out}\nstderr: ${errOut}`.slice(0, 20_000)
  }
}
