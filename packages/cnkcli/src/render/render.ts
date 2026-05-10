import { humanizeSeconds } from './time.js'
import type { Phase, RenderOpts, RenderRow } from './types.js'

const PHASE_EMOJI: Record<Phase, string> = {
  init: '⏳',
  tool: '⚙',
  thinking: '💭',
}

const ADAPTER_MAX = 16
const SILENT_THRESHOLD_SEC = 5

const ANSI_DIM = '[2m'
const ANSI_RESET = '[0m'
const ANSI_RE = /\[[0-9;]*m/g

function dim(s: string, color: boolean): string {
  return color ? `${ANSI_DIM}${s}${ANSI_RESET}` : s
}

function rowText(row: RenderRow): string {
  const adapter =
    row.adapter.length > ADAPTER_MAX ? row.adapter.slice(0, ADAPTER_MAX) : row.adapter
  const wall = humanizeSeconds(row.wallSec)
  const emoji = PHASE_EMOJI[row.phase]
  const silent =
    row.ageSec > SILENT_THRESHOLD_SEC ? ` (silent ${humanizeSeconds(row.ageSec)})` : ''
  return `${adapter} ${wall} ${emoji}${silent}`
}

function visibleLength(s: string): number {
  return s.replace(ANSI_RE, '').length
}

export function renderLine(rows: RenderRow[], opts: RenderOpts): string {
  if (rows.length === 0) return ''
  const count = rows.length
  const head = dim(`⏺ ${count} cnk`, opts.color)
  const sep = ' · '

  let line = head
  let included = 0
  for (const row of rows) {
    const text = rowText(row)
    const candidate = `${line}${sep}${text}`
    const moreTrailer =
      included + 1 < rows.length ? ` · +${rows.length - included - 1} more` : ''
    if (visibleLength(candidate + moreTrailer) > opts.maxCols && included > 0) break
    line = candidate
    included++
  }

  if (included < rows.length) {
    line = `${line} · +${rows.length - included} more`
  }

  if (visibleLength(line) > opts.maxCols) {
    const stripped = line.replace(ANSI_RE, '')
    line = stripped.slice(0, opts.maxCols - 1) + '…'
  }

  return line
}
