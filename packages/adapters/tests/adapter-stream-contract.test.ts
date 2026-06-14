import { describe, expect, it } from 'vitest'
import {
  ADAPTER_STREAM_CONTRACTS,
  SUPPORTED_ADAPTERS,
  streamContractFor,
} from '../src/adapters/index.js'

describe('adapter stream contracts', () => {
  it('covers every supported adapter', () => {
    expect(Object.keys(ADAPTER_STREAM_CONTRACTS).sort()).toEqual([...SUPPORTED_ADAPTERS].sort())
  })

  it('documents terminal usage ordering and known limitations', () => {
    for (const adapter of SUPPORTED_ADAPTERS) {
      const contract = streamContractFor(adapter)
      expect(contract.version).toBe(1)
      expect(contract.usage.scope).not.toBe('turn')
      expect(contract.usage.terminalOrder).toBe('before-terminal')
      expect(contract.knownLimitations.length).toBeGreaterThan(0)
    }
  })

  it('makes adapter fidelity differences explicit', () => {
    expect(streamContractFor('gemini').transport).toBe('cli-jsonl')
    expect(streamContractFor('gemini').eventFidelity.thought).toBe('estimated')
    expect(streamContractFor('antigravity').transport).toBe('cli-text')
    expect(streamContractFor('antigravity').eventFidelity.usage).toBe('synthetic')
    expect(streamContractFor('claude-code').eventFidelity.thought).toBe('unsupported')
    expect(streamContractFor('codex').eventFidelity.toolCall).toBe('synthetic')
  })
})
