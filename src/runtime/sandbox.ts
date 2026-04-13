import { execSync, execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'

const WORKTREES_BASE = path.resolve('.chanakya/worktrees')

export class Sandbox {
  constructor(
    public readonly root: string,
    public readonly branch: string = '',
    private readonly baseBranch: string = 'main'
  ) {}

  static async create(runId: string, taskId: string, baseBranch = 'main'): Promise<Sandbox> {
    const root = path.join(WORKTREES_BASE, `${runId}-${taskId}`)
    const branch = `chanakya/${runId}/${taskId}`
    fs.mkdirSync(WORKTREES_BASE, { recursive: true })
    try {
      execSync(`git worktree add "${root}" -b "${branch}" "${baseBranch}"`, { stdio: 'pipe' })
    } catch (error) {
      console.error(`Error creating git worktree for ${runId}/${taskId}:`, error)
      throw error
    }
    return new Sandbox(root, branch, baseBranch)
  }

  async diffSinceBase(): Promise<string> {
    try {
      execSync('git add -A', { cwd: this.root, stdio: 'pipe' })
      // Staged changes (task sandbox before commit)
      const staged = execSync('git diff --cached', { cwd: this.root, stdio: 'pipe' }).toString('utf8')
      if (staged) return staged
      // Committed changes (coordinator sandbox after merge)
      return execFileSync('git', ['diff', `${this.baseBranch}...HEAD`], { cwd: this.root, stdio: 'pipe' }).toString('utf8')
    } catch (error) {
      console.error(`Error getting diff for sandbox ${this.root}:`, error)
      return ''
    }
  }

  async commitAll(message: string): Promise<void> {
    try {
      execFileSync('git', ['add', '-A'], { cwd: this.root, stdio: 'pipe' })
      execFileSync('git', ['commit', '-m', message, '--allow-empty'], { cwd: this.root, stdio: 'pipe' })
    } catch (error) {
      console.error(`Error committing changes for sandbox ${this.root}:`, error)
      throw error
    }
  }

  async push(remote = 'origin'): Promise<void> {
    try {
      execFileSync('git', ['push', remote, this.branch], { cwd: this.root, stdio: 'pipe' })
    } catch (error) {
      console.error(`Error pushing changes for sandbox ${this.root} to ${remote}/${this.branch}:`, error)
      throw error
    }
  }

  async createPR(title: string, body: string): Promise<string> {
    try {
      const result = execFileSync(
        'gh', ['pr', 'create', '--title', title, '--body', body, '--head', this.branch],
        { cwd: this.root, stdio: 'pipe' }
      )
      return result.toString('utf8').trim()
    } catch (error) {
      console.error(`Error creating PR for sandbox ${this.root} on branch ${this.branch}:`, error)
      throw error
    }
  }

  async remove(): Promise<void> {
    // Derive branch name from the worktree path to delete it after removal
    const worktreesBase = path.resolve('.chanakya/worktrees')
    const rel = path.relative(worktreesBase, this.root)
    // rel is "<runId>-<taskId>"; branch is stored separately so we look it up
    let branch: string | null = null
    try {
      branch = execSync(`git worktree list --porcelain`, { stdio: 'pipe' })
        .toString('utf8')
        .split('\n\n')
        .map(block => {
          const lines = block.trim().split('\n')
          const wtLine = lines.find(l => l.startsWith('worktree '))
          const branchLine = lines.find(l => l.startsWith('branch '))
          if (wtLine && branchLine && wtLine.includes(this.root)) {
            // branch line: "branch refs/heads/chanakya/..."
            return branchLine.replace('branch refs/heads/', '')
          }
          return null
        })
        .find(b => b != null) ?? null
    } catch (error) {
      console.error(`Error listing git worktrees for sandbox ${this.root}:`, error)
      // ignore, branch will remain null
    }

    try {
      execSync(`git worktree remove --force "${this.root}"`, { stdio: 'pipe' })
    } catch (error) {
      console.error(`Error removing git worktree for ${this.root}:`, error)
      if (fs.existsSync(this.root)) {
        try {
          fs.rmSync(this.root, { recursive: true, force: true })
        } catch (rmError) {
          console.error(`Error force removing sandbox directory ${this.root}:`, rmError)
        }
      }
    }

    // Delete the branch so subsequent test runs with the same IDs can succeed
    if (branch) {
      try {
        execSync(`git branch -D "${branch}"`, { stdio: 'pipe' })
      } catch (error) {
        console.error(`Error deleting git branch ${branch} for sandbox ${this.root}:`, error)
        // branch may already be gone — ignore
      }
    }
  }
}
