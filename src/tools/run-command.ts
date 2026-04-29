import { execSync } from 'child_process'
import type { ToolFn } from './index'

// run_command is unrestricted shell execution scoped to the sandbox cwd.
// No blocklist is applied — regexes covering a handful of patterns provide a
// false sense of security while missing obvious variants (extra spaces, bash -c
// wrappers, exfiltration via curl, etc.).  Real isolation requires a proper
// sandbox (firejail / bwrap / container).  The sandboxRoot cwd does NOT
// confine absolute paths or `cd ..` escapes.

export const runCommand: ToolFn = async (input, ctx) => {
  const { cmd } = input as { cmd: string }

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
