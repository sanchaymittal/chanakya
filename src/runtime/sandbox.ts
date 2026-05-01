import { execFileSync } from 'child_process'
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
      execFileSync('git', ['worktree', 'add', root, '-b', branch, baseBranch], { stdio: 'pipe' })
    } catch (error) {
      console.error(`Error creating git worktree for ${runId}/${taskId}:`, error)
      throw error
    }
    return new Sandbox(root, branch, baseBranch)
  }

  async diffSinceBase(): Promise<string> {
    try {
      execFileSync('git', ['add', '-A'], { cwd: this.root, stdio: 'pipe' })
      // Staged changes (task sandbox before commit)
      const staged = execFileSync('git', ['diff', '--cached'], { cwd: this.root, stdio: 'pipe' }).toString('utf8')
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

  /**
   * M.27 — Push branch only if every file changed since baseBranch is in the allowlist.
   * Throws before pushing if any out-of-scope file is detected.
   * Empty allowlist → any changed file triggers a throw.
   * TODO M.27.1: wire harness to extract "Files in scope" from brief and pass here.
   */
  async pushWithAllowlist(branch: string, allowlist: string[]): Promise<string> {
    const diffOutput = execFileSync(
      'git', ['diff', '--name-only', `${this.baseBranch}..HEAD`],
      { cwd: this.root, encoding: 'utf8', stdio: 'pipe' }
    ).trim()
    const changedFiles = diffOutput ? diffOutput.split('\n').filter(Boolean) : []
    const oos = changedFiles.filter(
      f => !allowlist.some(allow => f === allow || f.startsWith(allow + '/'))
    )
    if (oos.length > 0) {
      throw new Error(`pushWithAllowlist: out-of-scope files: ${oos.join(', ')}`)
    }
    execFileSync('git', ['push', 'origin', branch], { cwd: this.root, stdio: 'pipe' })
    return branch
  }

  /**
   * Create a GitHub PR. The `branch` parameter defaults to the sandbox's own branch.
   * Pass an explicit branch when the worker checked out a feature branch (M.13).
   */
  async createPR(title: string, body: string, branch?: string): Promise<string> {
    const headBranch = branch ?? this.branch
    try {
      const result = execFileSync(
        'gh', ['pr', 'create', '--title', title, '--body', body, '--head', headBranch],
        { cwd: this.root, stdio: 'pipe' }
      )
      return result.toString('utf8').trim()
    } catch (error) {
      console.error(`Error creating PR for sandbox ${this.root} on branch ${headBranch}:`, error)
      throw error
    }
  }

  /**
   * M.14 — Commit only allowlisted paths. Throws if any dirty file falls outside the allowlist.
   * Use this from implicit-complete salvage paths to prevent committing out-of-scope files.
   *
   * When `paths` is empty the allowlist is empty → any dirty file triggers a throw.
   * In that case the caller should emit task_failed instead of committing.
   */
  commitAllowlisted(paths: string[], message: string): void {
    const status = execFileSync(
      'git', ['status', '--porcelain'],
      { cwd: this.root, encoding: 'utf8', stdio: 'pipe' }
    )
    const dirty = status.split('\n').filter(Boolean).map(l => l.slice(3).trim())
    const oos = dirty.filter(p => !paths.some(allow => p === allow || p.startsWith(allow + '/')))
    if (oos.length > 0) {
      throw new Error(`commitAllowlisted: out-of-scope dirty files: ${oos.join(', ')}`)
    }
    if (dirty.length === 0) {
      // Nothing to commit — this is fine, no-op.
      return
    }
    execFileSync('git', ['add', ...paths], { cwd: this.root, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', message], { cwd: this.root, stdio: 'pipe' })
  }

  /**
   * Returns true if the sandbox branch has commits beyond the base branch.
   * Used by the salvage/implicit-complete path to detect when an agent pushed
   * real work without calling task_complete().
   */
  hasCommitsBeyondBase(): boolean {
    try {
      const out = execFileSync(
        'git', ['rev-list', '--count', `${this.baseBranch}..HEAD`],
        { cwd: this.root, stdio: 'pipe' }
      ).toString('utf8').trim()
      return parseInt(out, 10) > 0
    } catch {
      return false
    }
  }

  /**
   * M.22 — Returns the current branch name in the sandbox worktree.
   * Returns null if the git command fails (e.g. detached HEAD or no repo).
   */
  currentBranch(): string | null {
    try {
      const branch = execFileSync('git', ['branch', '--show-current'], {
        cwd: this.root,
        encoding: 'utf8',
        stdio: 'pipe',
      }).trim()
      return branch || null
    } catch {
      return null
    }
  }

  /**
   * Returns true if the sandbox has uncommitted changes (tracked or untracked).
   * Used by the salvage path to detect dirty worktrees before discarding them.
   */
  hasUncommittedChanges(): boolean {
    try {
      const status = execFileSync('git', ['status', '--porcelain'], { cwd: this.root, stdio: 'pipe' }).toString('utf8').trim()
      return status.length > 0
    } catch {
      return false
    }
  }

  /**
   * Returns the remote URL for a given branch if it is tracking a remote, or null if not pushed.
   * Used by the salvage path to detect when a branch is already pushed upstream.
   */
  remoteBranchUrl(remote = 'origin'): string | null {
    try {
      execFileSync('git', ['ls-remote', '--exit-code', remote, this.branch], { cwd: this.root, stdio: 'pipe' })
      return this.branch
    } catch {
      return null
    }
  }

  async remove(): Promise<void> {
    try {
      execFileSync('git', ['worktree', 'remove', '--force', this.root], { stdio: 'pipe' })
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

    // Always prune stale worktree registrations from .git/worktrees/
    try {
      execFileSync('git', ['worktree', 'prune'], { stdio: 'pipe' })
    } catch (error) {
      console.error(`Error pruning git worktrees:`, error)
    }

    // Always delete the branch ref using the stored branch name (tolerate failure)
    if (this.branch) {
      try {
        execFileSync('git', ['branch', '-D', this.branch], { stdio: 'pipe' })
      } catch (error) {
        console.error(`Error deleting git branch ${this.branch} for sandbox ${this.root}:`, error)
        // branch may already be gone — ignore
      }
    }
  }
}
