import { ulid } from 'ulid'
import { isAbsolute } from 'node:path'
import { genSigningKey, getSubStore, parse, validateTarget, type NotifyTarget } from '@sanchaymittal/cnk-event'
export { validateTarget }

export interface SubscribeInput {
  filter: string
  target: NotifyTarget
  mode?: 'structured' | 'binary'
  signed?: boolean
  oneShot?: boolean
  expiresAt?: string
  consumerLabel?: string
}

export interface SubscribeOutput {
  subId: string
  signingKey: string
  createdAt: string
}

export async function subscribe(input: SubscribeInput): Promise<SubscribeOutput> {
  const target = validateTarget(input.target)
  if (input.expiresAt !== undefined && !Number.isFinite(Date.parse(input.expiresAt))) {
    throw new Error('expiresAt must be a valid RFC3339 timestamp')
  }
  const mode = input.mode ?? 'structured'
  const signed = input.signed ?? false
  if (mode === 'binary' && signed) {
    throw new Error('mode=binary with signed=true is forbidden in v1 (spec §2.7)')
  }
  parse(input.filter)  // throws on parse error — AST is re-parsed lazily in matchSubs
  const subId = `sub_${ulid()}`
  const signingKey = genSigningKey()
  const createdAt = new Date().toISOString()
  await getSubStore().create({
    sub_id: subId,
    filter: input.filter,
    target_json: target,
    mode,
    signed,
    one_shot: input.oneShot ?? false,
    signing_key: signingKey,
    expires_at: input.expiresAt ?? null,
    consumer_label: input.consumerLabel,
  })
  return {
    subId,
    signingKey: signingKey.toString('base64'),
    createdAt,
  }
}
