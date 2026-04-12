import { execSync } from 'child_process'
import fs from 'fs'
import path from 'path'

const WORKTREES_BASE = path.resolve('.chanakya/worktrees')

export class Sandbox {
  constructor(public readonly root: string) {}

  static async create(runId: string, taskId: string, baseBranch = 'main'): Promise<Sandbox> {
    const root = path.join(WORKTREES_BASE, `${runId}-${taskId}`)
    const branch = `chanakya/${runId}/${taskId}`
    fs.mkdirSync(WORKTREES_BASE, { recursive: true })
    execSync(`git worktree add "${root}" -b "${branch}" "${baseBranch}"`, { stdio: 'pipe' })
    return new Sandbox(root)
  }

  async diffSinceBase(): Promise<string> {
    try {
      execSync('git add -A', { cwd: this.root, stdio: 'pipe' })
      return execSync('git diff --cached', { cwd: this.root, stdio: 'pipe' }).toString('utf8')
    } catch {
      return ''
    }
  }

  async commitAll(message: string): Promise<void> {
    execSync('git add -A', { cwd: this.root, stdio: 'pipe' })
    execSync(`git commit -m "${message}" --allow-empty`, { cwd: this.root, stdio: 'pipe' })
  }

  async remove(): Promise<void> {
    try {
      execSync(`git worktree remove --force "${this.root}"`, { stdio: 'pipe' })
    } catch {
      if (fs.existsSync(this.root)) {
        fs.rmSync(this.root, { recursive: true, force: true })
      }
    }
  }
}
