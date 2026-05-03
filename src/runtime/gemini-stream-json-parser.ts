import type { GeminiStreamJsonEvent } from './gemini-stream-json-parser.types'

export type GeminiEventListener = (event: GeminiStreamJsonEvent) => void
export type GeminiParseErrorListener = (line: string, err: Error) => void

export class GeminiStreamJsonParser {
  private _residual = ''
  private _ended = false

  constructor(
    private readonly onEvent: GeminiEventListener,
    private readonly onParseError: GeminiParseErrorListener = () => { /* noop */ }
  ) {}

  feed(chunk: Buffer | string): void {
    if (this._ended) return
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    const combined = this._residual + text
    const lines = combined.split('\n')
    this._residual = lines.pop() ?? ''
    for (const line of lines) {
      this._consumeLine(line)
    }
  }

  end(): void {
    if (this._ended) return
    this._ended = true
    if (this._residual.length > 0) {
      this._consumeLine(this._residual)
      this._residual = ''
    }
  }

  private _consumeLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch (err) {
      // Recovery for the Gemini-CLI case where an INFO/WARN line and a JSON event are
      // emitted without a newline separator (e.g. "MCP issues detected. ...{...JSON...}").
      // If a `{` appears mid-line, split on it and try parsing the JSON tail. Surface the
      // prefix as a parse-warning so operators still see the original log message.
      const braceIdx = trimmed.indexOf('{')
      if (braceIdx > 0) {
        const prefix = trimmed.slice(0, braceIdx)
        const tail = trimmed.slice(braceIdx)
        try {
          const tailParsed = JSON.parse(tail)
          this.onParseError(prefix.trim(), err as Error)
          if (tailParsed && typeof tailParsed === 'object' && typeof (tailParsed as { type?: unknown }).type === 'string') {
            this.onEvent(tailParsed as GeminiStreamJsonEvent)
          } else {
            this.onParseError(tail, new Error('event missing string `type` field'))
          }
          return
        } catch {
          // Tail also fails — fall through to original error path.
        }
      }
      this.onParseError(trimmed, err as Error)
      return
    }
    if (parsed && typeof parsed === 'object' && typeof (parsed as { type?: unknown }).type === 'string') {
      this.onEvent(parsed as GeminiStreamJsonEvent)
    } else {
      this.onParseError(trimmed, new Error('event missing string `type` field'))
    }
  }
}

export function translate(
  evt: GeminiStreamJsonEvent
): { type: string; payload: Record<string, unknown> } | null {
  switch (evt.type) {
    case 'INIT':
      // dispatch-one-task already emits `agent_started` before adapter.start with full bootstrap
      // metadata. Surfacing INIT as a second `agent_started` would duplicate the event in the
      // session log and confuse downstream consumers (chanakya status, span builders).
      // Drop it — the gemini sessionId carries no value chanakya needs.
      return null
    case 'MESSAGE':
      return {
        type: 'message',
        payload: { role: evt.role, content: evt.content },
      }
    case 'TOOL_USE':
      // Field names match the existing `session.append('tool_call', ...)` convention used by
      // mcp-server.ts and subagent-mcp-stdio.ts (`tool` for the name, `input` for the args).
      // `tool_id` is added so stream-json TOOL_RESULT can pair back to its TOOL_USE.
      return {
        type: 'tool_call',
        payload: { tool: evt.toolName, tool_id: evt.toolId, input: evt.parameters, source: 'stream-json' },
      }
    case 'TOOL_RESULT':
      // No tool name on the wire (only id) — downstream consumers join via tool_id.
      return {
        type: 'tool_result',
        payload: { tool_id: evt.toolId, status: evt.status, output: evt.output, source: 'stream-json' },
      }
    case 'ERROR':
      return {
        type: 'agent_error',
        payload: { severity: evt.severity, message: evt.message, source: 'stream-json' },
      }
    case 'RESULT': {
      if (evt.status === 'success') {
        return {
          type: 'task_complete',
          payload: { source: 'stream-json', status: 'success', stats: evt.stats },
        }
      }
      return {
        type: 'task_failed',
        payload: { reason: `gemini RESULT.status=${evt.status}`, source: 'stream-json' },
      }
    }
    default:
      return null
  }
}
