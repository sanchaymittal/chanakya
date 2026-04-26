import fs from 'fs'
import { execSync } from 'child_process'

const log = (msg: string) => {
  if (process.env.DEBUG?.includes('chanakya')) {
    console.debug(`[chanakya:preflight] ${msg}`)
  }
}

export async function preflight(): Promise<void> {
  // Check 1: Git repo
  try {
    const gitDir = execSync('git rev-parse --git-dir', {
      stdio: 'pipe',
      encoding: 'utf-8'
    }).trim()
    log(`Git repo found: ${gitDir}`)
  } catch (err) {
    console.error('Error: chanakya must run inside a git repository.')
    console.error("Run `git init` first.")
    process.exit(2)
  }

  // Check 2: .chanakya/db/ writable
  try {
    fs.mkdirSync('.chanakya/db', { recursive: true })
    fs.accessSync('.chanakya/db', fs.constants.W_OK)
    log('.chanakya/db/ directory is writable')
  } catch (err) {
    console.error('Error: cannot write to .chanakya/db/. Check permissions.')
    process.exit(3)
  }

  // Check 3: At least one agent CLI installed
  const agents = ['gemini', 'claude', 'ag', 'opencode']
  const foundAgents: string[] = []

  for (const agent of agents) {
    try {
      execSync(`which ${agent}`, { stdio: 'pipe' })
      foundAgents.push(agent)
      log(`Agent CLI found: ${agent}`)
    } catch (err) {
      // Agent not found, continue checking others
      log(`Agent CLI not found: ${agent}`)
    }
  }

  if (foundAgents.length === 0) {
    console.error('Error: no agent CLI found. Install at least one:')
    console.error('  npm install -g @anthropic-ai/claude')
    console.error('  npm install -g @google/gemini-cli')
    console.error('  npm install -g @sanchaymittal/antigravity-cli')
    console.error('  brew install opencode')
    process.exit(4)
  }

  log(`Found ${foundAgents.length} agent CLI(s): ${foundAgents.join(', ')}`)
}
