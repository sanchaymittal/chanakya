import { describe, expect, it } from 'vitest'
import { adapterPrereq } from '../../scripts/lib/cnk-exec.mjs'

describe('bench cnk-exec adapterPrereq', () => {
  it('allows the synthetic mock adapter for hermetic benchmark smoke runs', () => {
    expect(adapterPrereq('mock')).toEqual({ ok: true, note: 'synthetic mock adapter' })
  })

  it('keeps unknown adapters as preflight failures', () => {
    expect(adapterPrereq('not-a-real-adapter')).toEqual({ ok: false, note: 'unknown adapter' })
  })
})
