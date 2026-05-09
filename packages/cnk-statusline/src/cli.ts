#!/usr/bin/env node
import { listLiveSubagents, defaultIsAlive } from './pids.js'
import { firstLineCwd } from './cwd-filter.js'
import { tailEvents, lastEventTs, classifyPhase } from './phase.js'
import { renderLine } from './render.js'
import type { RenderRow } from './types.js'

interface RunArgs {
  stdinJson: unknown
  isAlive: (pid: number) => boolean
  now: () => number
}

function extractCwd(input: unknown): string | null {
  if (typeof input !== 'object' || input === null) return null
  const obj = input as Record<string, unknown>
  const ws = obj.workspace
  if (typeof ws === 'object' && ws !== null && 'current_dir' in ws) {
    const v = (ws as { current_dir?: unknown }).current_dir
    if (typeof v === 'string') return v
  }
  if (typeof obj.cwd === 'string') return obj.cwd
  return null
}

export async function runStatusline(args: RunArgs): Promise<string> {
  const orchCwd = extractCwd(args.stdinJson)
  if (orchCwd === null) return ''

  const live = listLiveSubagents(args.isAlive)
  if (live.length === 0) return ''

  const rows: RenderRow[] = []
  for (const r of live) {
    const cwd = firstLineCwd(r.subagentId)
    if (cwd !== orchCwd) continue
    const events = tailEvents(r.subagentId)
    const phase = classifyPhase(events)
    const ts = lastEventTs(r.subagentId)
    const ageMs = ts !== null ? args.now() - Date.parse(ts) : 0
    rows.push({
      adapter: r.adapter,
      wallSec: Math.max(0, Math.floor((args.now() - r.startedAt) / 1000)),
      ageSec: Math.max(0, Math.floor(ageMs / 1000)),
      phase,
    })
  }

  if (rows.length === 0) return ''

  rows.sort((a, b) => b.wallSec - a.wallSec)

  const color = process.env.NO_COLOR === undefined
  return renderLine(rows, { maxCols: 80, color })
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function main(): Promise<void> {
  let stdinJson: unknown = null
  try {
    const raw = await readStdin()
    stdinJson = raw.trim().length > 0 ? JSON.parse(raw) : null
  } catch {
    process.stdout.write('')
    return
  }
  try {
    const out = await runStatusline({
      stdinJson,
      isAlive: defaultIsAlive,
      now: () => Date.now(),
    })
    if (out.length > 0) process.stdout.write(out + '\n')
  } catch (e) {
    process.stdout.write('⏺ cnk?\n')
    process.stderr.write(`cnk-statusline: ${(e as Error)?.message ?? 'error'}\n`)
  }
}

import { fileURLToPath, pathToFileURL } from 'node:url'

const isDirectInvocation = (() => {
  try {
    return import.meta.url === pathToFileURL(fileURLToPath(import.meta.url)).href &&
      process.argv[1] !== undefined &&
      pathToFileURL(process.argv[1]).href === import.meta.url
  } catch {
    return false
  }
})()

if (isDirectInvocation) {
  void main()
}
