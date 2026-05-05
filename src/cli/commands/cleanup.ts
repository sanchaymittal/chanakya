import fs from 'fs'
import path from 'path'
import { execSync } from 'child_process'
import chalk from 'chalk'

interface CleanupOptions {
  ageHours: number
  killZombies: boolean
  dryRun: boolean
}

const WORKTREES_BASE = path.resolve('.chanakya/worktrees')

export async function cleanupCommand(opts: CleanupOptions): Promise<void> {
  console.log(chalk.cyan('Starting chanakya cleanup...'))
  if (opts.dryRun) {
    console.log(chalk.yellow('Running in dry-run mode. No changes will be made.'))
  }

  await cleanupWorktrees(opts)

  if (opts.killZombies) {
    await killZombies(opts)
  }

  console.log(chalk.green('\nCleanup complete.'))
}

async function cleanupWorktrees(opts: CleanupOptions): Promise<void> {
  console.log(chalk.blue('\nChecking for stale worktrees...'))

  if (!fs.existsSync(WORKTREES_BASE)) {
    console.log(chalk.dim('No worktrees directory found.'))
    return
  }

  const now = Date.now()
  const maxAgeMs = opts.ageHours * 60 * 60 * 1000
  const entries = fs.readdirSync(WORKTREES_BASE)

  let removedCount = 0
  for (const entry of entries) {
    const fullPath = path.join(WORKTREES_BASE, entry)
    const stats = fs.statSync(fullPath)

    if (!stats.isDirectory()) continue

    // Use birthtimeMs (creation time). Fall back to mtimeMs if birthtime is unsupported (0 or missing).
    const creationTime = (stats.birthtimeMs && stats.birthtimeMs > 0) ? stats.birthtimeMs : stats.mtimeMs
    const ageMs = now - creationTime

    if (ageMs > maxAgeMs) {
      if (opts.dryRun) {
        console.log(chalk.yellow(`[dry-run] Would remove stale worktree: ${entry} (age: ${Math.round(ageMs / 3600000)}h)`))
      } else {
        try {
          console.log(chalk.dim(`Removing stale worktree: ${entry}...`))
          // Using git worktree remove is safer as it cleans up .git/worktrees too
          execSync(`git worktree remove --force "${fullPath}"`, { stdio: 'pipe' })
          removedCount++
        } catch (error) {
          console.error(chalk.red(`Failed to remove worktree ${entry}:`), (error as Error).message)
          // Fallback to manual removal if git command fails (e.g. not a valid worktree anymore)
          try {
            // Defense in depth: explicit dry-run check in fallback
            if (!opts.dryRun) {
              fs.rmSync(fullPath, { recursive: true, force: true })
              removedCount++
            }
          } catch (rmError) {
             console.error(chalk.red(`Manual removal also failed for ${entry}:`), (rmError as Error).message)
          }
        }
      }
    }
  }

  if (!opts.dryRun && removedCount > 0) {
    console.log(chalk.dim('Pruning git worktree registrations...'))
    try {
      execSync('git worktree prune', { stdio: 'pipe' })
    } catch (e) {
      console.error(chalk.red('git worktree prune failed:'), (e as Error).message)
    }
  }

  console.log(chalk.dim(`Cleaned up ${removedCount} worktrees.`))
}

async function killZombies(opts: CleanupOptions): Promise<void> {
  console.log(chalk.blue('\nChecking for zombie processes...'))

  try {
    // Looking for processes with PPID 1 that match common chanakya sub-processes
    // Anchored patterns to avoid over-matching systems tools or other gemini instances
    const stdout = execSync('ps -eo ppid,pid,args', { encoding: 'utf8' })
    const lines = stdout.split('\n').slice(1)

    const zombies = lines.filter(line => {
      const parts = line.trim().split(/\s+/)
      if (parts.length < 3) return false
      const ppid = parts[0]
      const args = parts.slice(2).join(' ')

      if (ppid !== '1') return false

      // Specific signatures to avoid false positives
      const isOpencodeServe = args.includes('opencode serve') && args.includes('port=NaN')
      const isAgRun = args.includes('ag run') && args.includes('.chanakya/worktrees/')
      const isGemini = args.includes('gemini') && /\.chanakya\/(worktrees|runs)\//.test(args)

      return isOpencodeServe || isAgRun || isGemini
    })

    if (zombies.length === 0) {
      console.log(chalk.dim('No zombie processes found.'))
      return
    }

    for (const zombie of zombies) {
      const parts = zombie.trim().split(/\s+/)
      const pid = parts[1]
      const args = parts.slice(2).join(' ')

      if (opts.dryRun) {
        console.log(chalk.yellow(`[dry-run] Would kill zombie process ${pid}: ${args}`))
      } else {
        try {
          console.log(chalk.dim(`Killing zombie process ${pid}...`))
          process.kill(parseInt(pid, 10), 'SIGKILL')
        } catch (error) {
          console.error(chalk.red(`Failed to kill process ${pid}:`), (error as Error).message)
        }
      }
    }

    console.log(chalk.dim(`Processed ${zombies.length} potential zombies.`))
  } catch (error) {
    console.error(chalk.red('Error detecting zombies:'), (error as Error).message)
  }
}
