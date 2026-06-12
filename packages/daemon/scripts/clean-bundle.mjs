// Remove the directories staged by stage-bundle.mjs so the workspace returns to
// using live symlinked sources for dev/test. Runs as `postpack`.
import { rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const daemonDir = join(here, '..')

// stage-bundle owns the entire @sanchaymittal scope under daemon-local
// node_modules (workspace hoists real deps to the root), so removing it wholesale
// is safe and also clears the now-empty scope directory.
rmSync(join(daemonDir, 'node_modules', '@sanchaymittal'), { recursive: true, force: true })

console.log('clean-bundle: removed staged @sanchaymittal bundle directory')
