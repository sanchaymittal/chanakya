import { execSync } from 'child_process'
import fs from 'fs'
import path from 'path'

const WORKTREES_BASE = path.resolve('.chanakya/worktrees')

export function worktreePath(runId: string, taskId: string): string {
  return path.join(WORKTREES_BASE, `${runId}-${taskId}`)
}

export function create(runId: string, taskId: string, baseBranch = 'main'): string {
  const wtPath = worktreePath(runId, taskId)
  const branch = `chanakya/${runId}/${taskId}`

  fs.mkdirSync(WORKTREES_BASE, { recursive: true })

  execSync(
    `git worktree add "${wtPath}" -b "${branch}" "${baseBranch}"`,
    { stdio: 'pipe' }
  )

  return wtPath
}

export function remove(wtPath: string): void {
  try {
    execSync(`git worktree remove --force "${wtPath}"`, { stdio: 'pipe' })
  } catch {
    // Best-effort cleanup — path may already be gone
    if (fs.existsSync(wtPath)) {
      fs.rmSync(wtPath, { recursive: true, force: true })
    }
  }
}

export function listWorktrees(): string[] {
  if (!fs.existsSync(WORKTREES_BASE)) return []
  return fs.readdirSync(WORKTREES_BASE)
    .map((f: string) => path.join(WORKTREES_BASE, f))
    .filter((p: string) => fs.statSync(p).isDirectory())
}
