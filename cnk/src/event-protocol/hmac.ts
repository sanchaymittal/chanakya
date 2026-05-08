import { randomBytes } from 'node:crypto'

export function genSigningKey(): Buffer {
  return randomBytes(48)
}

export function canonicalize(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj)
  if (Array.isArray(obj)) return '[' + obj.map(canonicalize).join(',') + ']'
  const o = obj as Record<string, unknown>
  const keys = Object.keys(o).sort()
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalize(o[k])).join(',') + '}'
}

export function zeroBuf(buf: Buffer): void {
  buf.fill(0)
}
