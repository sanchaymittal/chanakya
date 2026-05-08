import type { Readable } from 'node:stream'

/** Yielded by ndjsonReader when a line cannot be JSON.parsed. Callers must
 * branch on `instanceof NdjsonParseError` to handle (e.g. emit JSON-RPC -32700). */
export class NdjsonParseError extends Error {
  constructor(public raw: string, cause: unknown) {
    super('ndjson parse error')
    ;(this as { cause?: unknown }).cause = cause
  }
}

export async function* ndjsonReader(src: Readable): AsyncGenerator<unknown> {
  let buf = ''
  for await (const chunk of src) {
    buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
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
