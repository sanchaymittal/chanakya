import { open } from 'node:fs/promises'
import type { CEEnvelope, SigBundle } from '../types.js'
import type { NotifyTarget } from '@sanchaymittal/cnk-adapters'

export async function fileDriver(
  target: Extract<NotifyTarget, { kind: 'file' }>,
  env: CEEnvelope,
  sig: SigBundle | undefined,
): Promise<void> {
  const payload = sig
    ? JSON.stringify({ signature: sig.signature, nonce: sig.nonce, timestamp: sig.timestamp, event: env })
    : JSON.stringify(env)
  const fd = await open(target.path, 'a')
  try {
    await fd.write(payload + '\n')
  } finally {
    await fd.close()
  }
}
