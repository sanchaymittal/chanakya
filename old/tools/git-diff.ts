import { execSync } from 'child_process'
import type { ToolFn } from './index'

export const gitDiff: ToolFn = async (_input, ctx) => {
  try {
    execSync('git add -A', { cwd: ctx.sandboxRoot, stdio: 'pipe' })
    const diff = execSync('git diff --cached', { cwd: ctx.sandboxRoot, stdio: 'pipe' })
    return diff.toString('utf8')
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`
  }
}
