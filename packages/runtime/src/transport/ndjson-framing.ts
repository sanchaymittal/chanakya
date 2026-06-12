import type { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'

/** Yielded by ndjsonReader when a line cannot be JSON.parsed. Callers must
 * branch on `instanceof NdjsonParseError` to handle (e.g. emit JSON-RPC -32700). */
export class NdjsonParseError extends Error {
  constructor(public raw: string, cause: unknown) {
    super('ndjson parse error')
    ;(this as { cause?: unknown }).cause = cause
  }
}

/** Maximum bytes accumulated in the read buffer before a newline must appear.
 * Prevents daemon OOM when a misbehaving client writes unbounded data without
 * line terminators. (T2-5 audit finding) */
const MAX_LINE_BYTES = 4 * 1024 * 1024

export async function* ndjsonReader(src: Readable): AsyncGenerator<unknown> {
  const decoder = new StringDecoder('utf8')
  let buf = ''
  for await (const chunk of src) {
    buf += typeof chunk === 'string' ? chunk : decoder.write(chunk)
    // Guard: if buf exceeds limit with no newline, the sender is misbehaving.
    if (buf.length > MAX_LINE_BYTES && buf.indexOf('\n') === -1) {
      yield new NdjsonParseError(buf.slice(0, 128) + '...', new Error('line too long'))
      buf = ''
      continue
    }
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      // Per-line cap: a sender can ship `huge\nhuge\n…` where the buffer-level
      // guard above never trips (each newline arrives before buf-cap is hit on
      // its own). Reject any single line exceeding MAX_LINE_BYTES here.
      if (nl > MAX_LINE_BYTES) {
        yield new NdjsonParseError(buf.slice(0, 128) + '...', new Error('line too long'))
        buf = buf.slice(nl + 1)
        continue
      }
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      if (line.trim().length === 0) continue
      try { yield JSON.parse(line) } catch (e) { yield new NdjsonParseError(line, e) }
    }
  }
  // Drop trailing unterminated buffer — incomplete frame is not a frame.
  // (Reviewer minor #16: previously yielded JSON.parse(buf) for non-empty buf.)
}

export type WriteFn = (chunk: Buffer) => void

export function ndjsonWriter(write: WriteFn): (value: unknown) => void {
  return (value: unknown): void => {
    write(Buffer.from(JSON.stringify(value) + '\n', 'utf8'))
  }
}
