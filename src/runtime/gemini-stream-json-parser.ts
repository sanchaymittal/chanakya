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
