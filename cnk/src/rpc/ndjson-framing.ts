import type { Readable } from 'node:stream'

export async function* ndjsonReader(src: Readable): AsyncGenerator<unknown> {
  let buf = ''
  for await (const chunk of src) {
    buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      if (line.trim().length === 0) continue
      yield JSON.parse(line)
    }
  }
  if (buf.trim().length > 0) yield JSON.parse(buf)
}

export type WriteFn = (chunk: Buffer) => void

export function ndjsonWriter(write: WriteFn): (value: unknown) => void {
  return (value: unknown): void => {
    write(Buffer.from(JSON.stringify(value) + '\n', 'utf8'))
  }
}
