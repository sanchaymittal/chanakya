import { Command } from 'commander'
import chalk from 'chalk'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

const BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain')

interface TaskMetadata {
  artifactType: string
  summary: string
  updatedAt: string
  version?: string
  requestFeedback?: boolean
}

interface BrainEntry {
  id: string
  metadata: TaskMetadata | null
  artifacts: string[]
}

function getBrainDir(): string {
  if (!fs.existsSync(BRAIN_DIR)) {
    console.error(chalk.red(`Brain directory not found: ${BRAIN_DIR}`))
    process.exit(1)
  }
  return BRAIN_DIR
}

function readEntries(): BrainEntry[] {
  const dir = getBrainDir()
  const ids = fs.readdirSync(dir).filter(d => {
    const stat = fs.statSync(path.join(dir, d))
    return stat.isDirectory()
  })

  return ids.map(id => {
    const entryDir = path.join(dir, id)
    const files = fs.readdirSync(entryDir)

    // Find artifact base names (files without .metadata.json / .resolved suffixes)
    const artifacts = [...new Set(
      files
        .filter(f => !f.includes('.metadata') && !f.includes('.resolved') && !f.endsWith('.webp') && !f.endsWith('.png') && !f.endsWith('.jpg'))
        .sort()
    )]

    // Read task metadata
    const metaPath = path.join(entryDir, 'task.md.metadata.json')
    let metadata: TaskMetadata | null = null
    if (fs.existsSync(metaPath)) {
      try {
        metadata = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
      } catch {
        // ignore parse errors
      }
    }

    return { id, metadata, artifacts }
  })
}

function resolveId(entries: BrainEntry[], idPrefix: string): BrainEntry {
  const match = entries.find(e => e.id === idPrefix || e.id.startsWith(idPrefix))
  if (!match) {
    console.error(chalk.red(`No brain entry found matching: ${idPrefix}`))
    process.exit(1)
  }
  return match
}

function parseCheckboxes(content: string): { done: number; inProgress: number; todo: number; total: number } {
  const lines = content.split('\n')
  let done = 0, inProgress = 0, todo = 0
  for (const line of lines) {
    if (/^\s*-\s*\[x\]/i.test(line)) done++
    else if (/^\s*-\s*\[\/\]/.test(line)) inProgress++
    else if (/^\s*-\s*\[ \]/.test(line)) todo++
  }
  return { done, inProgress, todo, total: done + inProgress + todo }
}

function checkboxIcon(type: 'done' | 'inProgress' | 'todo'): string {
  if (type === 'done') return chalk.green('[x]')
  if (type === 'inProgress') return chalk.yellow('[/]')
  return chalk.dim('[ ]')
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

// --- list command ---
function listBrain(): void {
  const entries = readEntries()
    .filter(e => e.metadata !== null || e.artifacts.length > 0)

  const sorted = entries.sort((a, b) => {
    const aDate = a.metadata?.updatedAt ?? ''
    const bDate = b.metadata?.updatedAt ?? ''
    return bDate.localeCompare(aDate)
  })

  if (sorted.length === 0) {
    console.log(chalk.dim('No brain entries found.'))
    return
  }

  console.log(chalk.cyan(`\nBrain entries (${sorted.length}):\n`))
  for (const e of sorted) {
    const shortId = chalk.dim(e.id.slice(0, 8))
    const date = e.metadata?.updatedAt ? chalk.dim(formatDate(e.metadata.updatedAt)) : chalk.dim('unknown')
    const summary = e.metadata?.summary
      ? e.metadata.summary.split('\n')[0].slice(0, 70)
      : chalk.dim('(no metadata)')

    // Quick status from task.md.resolved if present
    const resolvedPath = path.join(BRAIN_DIR, e.id, 'task.md.resolved')
    let statusStr = ''
    if (fs.existsSync(resolvedPath)) {
      const content = fs.readFileSync(resolvedPath, 'utf-8')
      const { done, inProgress, todo, total } = parseCheckboxes(content)
      if (total > 0) {
        if (todo === 0 && inProgress === 0) statusStr = chalk.green(' ✓')
        else if (inProgress > 0) statusStr = chalk.yellow(` ${done}/${total}`)
        else statusStr = chalk.dim(` ${done}/${total}`)
      }
    }

    console.log(`  ${shortId} ${date}  ${summary}${statusStr}`)
  }
  console.log()
}

// --- show command ---
function showBrain(idPrefix: string): void {
  const entries = readEntries()
  const entry = resolveId(entries, idPrefix)
  const entryDir = path.join(BRAIN_DIR, entry.id)

  console.log(chalk.cyan(`\nBrain entry: ${entry.id}\n`))

  if (entry.metadata) {
    console.log(`  Type:    ${chalk.dim(entry.metadata.artifactType)}`)
    console.log(`  Updated: ${formatDate(entry.metadata.updatedAt)}`)
    console.log(`  Summary: ${entry.metadata.summary.split('\n')[0]}`)
  }

  if (entry.artifacts.length === 0) {
    console.log(chalk.dim('\n  (no artifacts)'))
    return
  }

  console.log(chalk.bold('\n  Artifacts:'))
  for (const artifact of entry.artifacts) {
    const resolvedPath = path.join(entryDir, `${artifact}.resolved`)
    const rawPath = path.join(entryDir, artifact)
    const metaPath = path.join(entryDir, `${artifact}.metadata.json`)

    // Count versions
    const files = fs.readdirSync(entryDir)
    const versions = files.filter(f => f.startsWith(`${artifact}.resolved.`)).length

    let metaSummary = ''
    if (fs.existsSync(metaPath)) {
      try {
        const m = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as TaskMetadata
        metaSummary = chalk.dim(` [${m.artifactType}]`)
      } catch { /* ignore */ }
    }

    const versionStr = versions > 0 ? chalk.dim(` (${versions} versions)`) : ''
    console.log(`\n  ${chalk.bold(artifact)}${metaSummary}${versionStr}`)

    // Show content from resolved or raw
    const contentPath = fs.existsSync(resolvedPath) ? resolvedPath : rawPath
    if (fs.existsSync(contentPath)) {
      const content = fs.readFileSync(contentPath, 'utf-8')
      const lines = content.split('\n').slice(0, 20)
      for (const line of lines) {
        console.log(`    ${chalk.dim(line)}`)
      }
      if (content.split('\n').length > 20) {
        console.log(chalk.dim(`    ... (${content.split('\n').length - 20} more lines)`))
      }
    }
  }
  console.log()
}

// --- status command ---
function statusBrain(idPrefix: string): void {
  const entries = readEntries()
  const entry = resolveId(entries, idPrefix)
  const entryDir = path.join(BRAIN_DIR, entry.id)

  const resolvedPath = path.join(entryDir, 'task.md.resolved')
  const rawPath = path.join(entryDir, 'task.md')
  const contentPath = fs.existsSync(resolvedPath) ? resolvedPath : rawPath

  if (!fs.existsSync(contentPath)) {
    console.error(chalk.red(`No task.md found for entry: ${entry.id}`))
    process.exit(1)
  }

  const content = fs.readFileSync(contentPath, 'utf-8')
  const { done, inProgress, todo, total } = parseCheckboxes(content)

  console.log(chalk.cyan(`\nTask status: ${entry.id.slice(0, 8)}\n`))
  if (entry.metadata?.summary) {
    console.log(`  ${entry.metadata.summary.split('\n')[0]}\n`)
  }

  // Print checkbox lines
  const lines = content.split('\n')
  for (const line of lines) {
    if (/^\s*-\s*\[x\]/i.test(line)) {
      console.log(`  ${chalk.green(line.trim())}`)
    } else if (/^\s*-\s*\[\/\]/.test(line)) {
      console.log(`  ${chalk.yellow(line.trim())}`)
    } else if (/^\s*-\s*\[ \]/.test(line)) {
      console.log(`  ${chalk.dim(line.trim())}`)
    } else if (line.trim()) {
      console.log(`  ${line}`)
    }
  }

  console.log()
  console.log(`  ${checkboxIcon('done')} ${done}  ${checkboxIcon('inProgress')} ${inProgress}  ${checkboxIcon('todo')} ${todo}  — ${total} total`)

  if (total > 0) {
    const pct = Math.round((done / total) * 100)
    const bar = '█'.repeat(Math.round(pct / 5)) + '░'.repeat(20 - Math.round(pct / 5))
    const color = pct === 100 ? chalk.green : pct > 50 ? chalk.yellow : chalk.dim
    console.log(`  ${color(bar)} ${pct}%`)
  }
  console.log()
}

// --- export command group ---
export function brainCommand(): Command {
  const brain = new Command('brain').description('Inspect Antigravity brain/ task entries')

  brain
    .command('list')
    .description('List all brain entries with summary and status')
    .action(listBrain)

  brain
    .command('show <id>')
    .description('Show all artifacts for a brain entry (prefix match)')
    .action(showBrain)

  brain
    .command('status <id>')
    .description('Show task.md checkbox status for a brain entry (prefix match)')
    .action(statusBrain)

  return brain
}
