import { execFileSync } from 'node:child_process'

/**
 * Compute the PR URL prefix for the current repository.
 * Returns a string like `https://github.com/<owner>/<repo>/pull/` so we only
 * accept PR URLs that belong to THIS repo — not arbitrary github.com URLs that
 * appear in read file outputs / test fixtures.
 *
 * Accepts both HTTPS and SSH remote URLs:
 *   https://github.com/owner/repo.git
 *   git@github.com:owner/repo.git
 *
 * Returns null when the remote cannot be determined (e.g. bare test dirs).
 */
export function currentRepoUrlPrefix(repoRoot: string): string | null {
  try {
    const remote = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: repoRoot,
      encoding: 'utf8',
    }).trim()
    const m = remote.match(/github\.com[:/]+([^/]+)\/([^/.]+)/)
    if (!m) return null
    return `https://github.com/${m[1]}/${m[2]}/pull/`
  } catch {
    return null
  }
}
