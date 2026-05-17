import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto'
import { ulid } from 'ulid'
import type { CEEnvelope, SigBundle } from './types.js'

export function genSigningKey(): Buffer {
  return randomBytes(48)
}

export function canonicalize(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj)
  if (Array.isArray(obj)) {
    return '[' + obj.map(v => v === undefined ? 'null' : canonicalize(v)).join(',') + ']'
  }
  const o = obj as Record<string, unknown>
  const keys = Object.keys(o).filter(k => o[k] !== undefined).sort()
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalize(o[k])).join(',') + '}'
}

export function zeroBuf(buf: Buffer): void {
  buf.fill(0)
}

const TIMESTAMP_SKEW_MS = 5 * 60_000

export async function signEnvelope(signingKey: Buffer, envelope: CEEnvelope): Promise<SigBundle> {
  const nonce = ulid()
  const timestamp = new Date().toISOString()
  const body = canonicalize(envelope)
  const mac = createHmac('sha256', signingKey)
  mac.update(timestamp)
  mac.update('\n')
  mac.update(nonce)
  mac.update('\n')
  mac.update(body)
  return {
    signature: `sha256=${mac.digest('hex')}`,
    nonce,
    timestamp,
  }
}

export type VerifyResult = { ok: true } | { ok: false; reason: string }

export function verifyEnvelope(
  signingKeys: Buffer[],
  signatureHeader: string,
  nonce: string,
  timestamp: string,
  envelope: CEEnvelope,
): VerifyResult {
  const tsMs = Date.parse(timestamp)
  if (!Number.isFinite(tsMs)) return { ok: false, reason: 'bad_timestamp_format' }
  if (Math.abs(Date.now() - tsMs) > TIMESTAMP_SKEW_MS) return { ok: false, reason: 'timestamp_outside_window' }
  if (!signatureHeader.startsWith('sha256=')) return { ok: false, reason: 'bad_signature_format' }
  const expectedHex = signatureHeader.slice(7)
  if (expectedHex.length === 0) return { ok: false, reason: 'bad_signature_format' }
  const expectedBuf = Buffer.from(expectedHex, 'hex')
  const body = canonicalize(envelope)
  for (const key of signingKeys) {
    const mac = createHmac('sha256', key)
    mac.update(timestamp)
    mac.update('\n')
    mac.update(nonce)
    mac.update('\n')
    mac.update(body)
    const computed = mac.digest()
    if (computed.length === expectedBuf.length && timingSafeEqual(computed, expectedBuf)) {
      return { ok: true }
    }
  }
  return { ok: false, reason: 'bad_signature' }
}
