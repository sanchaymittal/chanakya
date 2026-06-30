export type BillingSignals = {
  hasSubscriptionAuth: boolean
  hasApiKey: boolean
}

export type BillingMode = 'subscription' | 'api' | 'unknown'

export function deriveBilling(args: {
  adapter: string
  signals: BillingSignals
}): BillingMode {
  if (args.adapter === 'antigravity') return 'subscription'
  if (args.signals.hasSubscriptionAuth) return 'subscription'
  if (args.signals.hasApiKey) return 'api'
  return 'unknown'
}
