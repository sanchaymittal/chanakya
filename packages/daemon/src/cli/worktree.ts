import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

// Promisified execFile for async/await usage.
const execFileAsync = promisify(execFile)

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WorktreeCliOptions {
  /** Override stdout writer; defaults to process.stdout.write. */
  writeOut?: (s: string) => void
  /** Override stderr writer; defaults to process.stderr.write. Useful for test assertions. */
  writeErr?: (s: string) => void
  /** Override execFile implementation; injectable for tests. */
  execFileFn?: typeof execFileAsync
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Runs `git worktree add <path> <commitIsh>` to create a new worktree.
 *
 * @param path     - Absolute or relative path for the new worktree directory.
 * @param commitIsh - Branch, tag, or commit SHA to check out in the worktree.
 * @param execFn   - Async execFile implementation (injectable for tests).
 */
async function createWorktree(
  path: string,
  commitIsh: string,
  execFn: typeof execFileAsync,
): Promise<void> {
  await execFn('git', ['worktree', 'add', path, commitIsh])
}

/**
 * Runs `git worktree remove --force <path>` to remove an existing worktree.
 *
 * The `--force` flag is required when the worktree contains uncommitted changes,
 * which is the expected state for ephemeral subagent worktrees after a run.
 *
 * @param path   - Path to the worktree to remove.
 * @param execFn - Async execFile implementation (injectable for tests).
 */
async function removeWorktree(
  path: string,
  execFn: typeof execFileAsync,
): Promise<void> {
  await execFn('git', ['worktree', 'remove', '--force', path])
}

// ---------------------------------------------------------------------------
// CLI entry-point
// ---------------------------------------------------------------------------

/**
 * Entry-point for `cnk worktree <action> [args...]`.
 *
 * Supported actions:
 *   create <path> <commit-ish>  — runs `git worktree add <path> <commit-ish>`
 *   rm <path>                   — runs `git worktree remove --force <path>`
 *
 * @param argv - Positional arguments after `cnk worktree` (no flags parsed).
 * @param opts - Injectable options for testing and output control.
 * @returns Exit code: 0 on success, 1 on usage/exec error.
 */
export async function runWorktreeCli(
  argv: string[],
  opts: WorktreeCliOptions = {},
): Promise<number> {
  const writeOut = opts.writeOut ?? ((s: string) => process.stdout.write(s))
  const writeErr = opts.writeErr ?? ((s: string) => process.stderr.write(s))
  const execFn = opts.execFileFn ?? execFileAsync

  const [action, ...rest] = argv

  try {
    switch (action) {
      case 'create': {
        const [wtPath, commitIsh] = rest
        if (!wtPath || !commitIsh) {
          writeErr('usage: cnk worktree create <path> <commit-ish>\n')
          return 1
        }
        if (wtPath.startsWith('-')) {
          writeErr(`cnk worktree create: invalid path "${wtPath}" (must not start with '-')\n`)
          return 1
        }
        // Guard against git flag injection (e.g. --detach, --lock).
        if (commitIsh.startsWith('-')) {
          writeErr(`cnk worktree create: invalid commit-ish "${commitIsh}" (must not start with '-')\n`)
          return 1
        }
        await createWorktree(wtPath, commitIsh, execFn)
        writeOut(JSON.stringify({ ok: true, path: wtPath, commitIsh }) + '\n')
        return 0
      }

      case 'rm': {
        const [wtPath] = rest
        if (!wtPath) {
          writeErr('usage: cnk worktree rm <path>\n')
          return 1
        }
        if (wtPath.startsWith('-')) {
          writeErr(`cnk worktree rm: invalid path "${wtPath}" (must not start with '-')\n`)
          return 1
        }
        await removeWorktree(wtPath, execFn)
        writeOut(JSON.stringify({ ok: true, path: wtPath, removed: true }) + '\n')
        return 0
      }

      default: {
        writeErr('usage: cnk worktree (create|rm) [args...]\n')
        return 1
      }
    }
  } catch (err) {
    writeErr(
      `cnk worktree ${action || '<no-action>'} failed: ${err instanceof Error ? err.message : String(err)}\n`,
    )
    return 1
  }
}
