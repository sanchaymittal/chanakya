import type { MemEvent } from '../../memory/mempalace'

export interface StreamFormatterOpts {
  agentName: string
  intent: string
  model?: string
  collapseThreshold?: number
  noGlyphs?: boolean
}

function detectNoGlyphs(): boolean {
  if (process.stdout.isTTY === false) return true
  const lang = process.env.LANG ?? process.env.LC_ALL ?? ''
  return !lang.toLowerCase().includes('utf-8') && !lang.toLowerCase().includes('utf8')
}

function truncateIntent(s: string): string {
  if (s.length <= 80) return s
  return s.slice(0, 80) + '…'
}

function truncateArgs(input: unknown): string {
  let s: string
  try {
    s = JSON.stringify(input) ?? ''
  } catch {
    // Circular refs / non-serializable from buggy agents must not crash the watcher
    s = '[unserializable]'
  }
  if (s.length <= 60) return s
  return s.slice(0, 60) + '…'
}

export class SpawnAgentStreamFormatter {
  private agentName: string
  private intent: string
  private model: string | undefined
  private collapseThreshold: number
  private noGlyphs: boolean

  private headerPrinted = false
  private startedTs: string | undefined
  private visibleToolCount = 0
  private hiddenToolCount = 0

  constructor(opts: StreamFormatterOpts) {
    this.agentName = opts.agentName
    this.intent = opts.intent
    this.model = opts.model
    this.collapseThreshold = opts.collapseThreshold ?? 5
    this.noGlyphs = opts.noGlyphs ?? detectNoGlyphs()
  }

  /** Returns lines to print. Caller writes to stdout. Returns '' when nothing to show. */
  ingest(event: MemEvent): string {
    switch (event.type) {
      case 'agent_started': {
        const p = (event.payload ?? {}) as Record<string, unknown>
        if (typeof p.model === 'string') {
          this.model = p.model
        }
        this.startedTs = event.ts
        return this._renderHeader()
      }

      case 'tool_call': {
        let prefix = ''
        if (!this.headerPrinted) {
          prefix = this._renderHeader() + '\n'
        }
        if (this.visibleToolCount >= this.collapseThreshold) {
          this.hiddenToolCount++
          return ''
        }
        this.visibleToolCount++
        const p = (event.payload ?? {}) as Record<string, unknown>
        const toolName = String(p.tool ?? '?')
        const argsStr = truncateArgs(p.input)
        const glyph = this.noGlyphs ? '--' : '⎿'
        const kindGlyph = this._kindGlyph(typeof p.toolKind === 'string' ? p.toolKind : undefined)
        const indent = '  '
        const runningIndent = '     '
        return `${prefix}${indent}${glyph}  ${kindGlyph}${toolName}(${argsStr})\n${runningIndent}Running…`
      }

      case 'tool_result': {
        // v1: no line rewrite
        return ''
      }

      case 'task_complete': {
        const elapsed = this._elapsed(event.ts)
        return `(success in ${elapsed}s)`
      }

      case 'task_failed': {
        const p = (event.payload ?? {}) as Record<string, unknown>
        const reason = String(p.reason ?? 'unknown')
        const truncated = reason.length > 80 ? reason.slice(0, 80) + '…' : reason
        return `(failed: ${truncated})`
      }

      default:
        return ''
    }
  }

  /** Emits the collapse summary. Call after final task_complete is ingested. */
  finalize(): string {
    if (this.hiddenToolCount === 0) return ''
    return `… +${this.hiddenToolCount} tool uses (ctrl+o to expand)`
  }

  private _kindGlyph(kind: string | undefined): string {
    if (this.noGlyphs || !kind) return ''
    switch (kind) {
      case 'bash': return '⚡ '
      case 'file_change': return '✎ '
      case 'mcp': return '⚙ '
      case 'web_search': return '⌕ '
      case 'reasoning': return '◌ '
      default: return ''
    }
  }

  private _renderHeader(): string {
    this.headerPrinted = true
    const modelStr = this.model ?? '...'
    const truncated = truncateIntent(this.intent)
    const glyph = this.noGlyphs ? '>' : '⏺'
    return `${glyph} ${this.agentName}(${truncated}) ${modelStr}`
  }

  private _elapsed(ts: string): string {
    if (!this.startedTs) return '?'
    const ms = Date.parse(ts) - Date.parse(this.startedTs)
    return (ms / 1000).toFixed(1)
  }
}
