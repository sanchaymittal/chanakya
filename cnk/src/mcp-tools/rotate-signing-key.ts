import { getRegistry } from '../event-protocol/registry.js'
import { rotateKey } from '../event-protocol/sub-store.js'
import { genSigningKey } from '../event-protocol/hmac.js'

const GRACE_MS = 5 * 60_000

export interface RotateSigningKeyInput { subId: string }
export interface RotateSigningKeyOutput { newSigningKey: string; oldKeyValidUntil: string }

export function rotateSigningKey(input: RotateSigningKeyInput): RotateSigningKeyOutput {
  const sub = getRegistry().get(input.subId)
  if (sub === undefined) throw new Error(`unknown subId: ${input.subId}`)
  const oldKey = sub.signingKey
  const newKey = genSigningKey()
  const validUntil = new Date(Date.now() + GRACE_MS).toISOString()
  sub.signingKey = newKey
  sub.signingKeyPrev = oldKey
  sub.signingKeyPrevValidUntil = validUntil
  rotateKey(input.subId, newKey, oldKey, validUntil)
  return {
    newSigningKey: newKey.toString('base64'),
    oldKeyValidUntil: validUntil,
  }
}
