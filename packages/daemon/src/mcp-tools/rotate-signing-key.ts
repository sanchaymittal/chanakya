import { getSubStore } from '../event-protocol/registry.js'
import { genSigningKey } from '../event-protocol/hmac.js'

const GRACE_MS = 5 * 60_000

export interface RotateSigningKeyInput { subId: string }
export interface RotateSigningKeyOutput { newSigningKey: string; oldKeyValidUntil: string }

export async function rotateSigningKey(input: RotateSigningKeyInput): Promise<RotateSigningKeyOutput> {
  const subStore = getSubStore()
  const sub = subStore.get(input.subId)
  if (sub === undefined) throw new Error(`unknown subId: ${input.subId}`)
  const newKey = genSigningKey()
  const validUntil = new Date(Date.now() + GRACE_MS).toISOString()
  await subStore.rotateKey(input.subId, newKey, validUntil)
  return {
    newSigningKey: newKey.toString('base64'),
    oldKeyValidUntil: validUntil,
  }
}
