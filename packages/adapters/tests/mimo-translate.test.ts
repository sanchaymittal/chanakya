/**
 * Unit tests for Mimo adapter.
 * Validates the supported models, permission gate configuration, and translation logic.
 */

import { describe, expect, it } from 'vitest'
import { MimoAgentAdapter } from '../src/adapters/mimo.js'
import { permissionGates, translateEvent } from '../src/adapters/opencode.js'

const SID = 'ses_1f67c52f1ffeff9dEwT5Qc9cWX'

describe('MimoAgentAdapter', () => {
  it('reports correct supported models', () => {
    const adapter = new MimoAgentAdapter()
    expect(adapter.supportedModels()).toEqual([
      'mimo/mimo-auto',
      'mimo/mimo-v2.5-pro',
      'xiaomimimo/mimo-v2-flash',
    ])
  })

  it('resolves permission gates correctly', () => {
    expect(permissionGates('bypassPermissions')).toEqual({
      edit: 'allow',
      bash: 'allow',
      webfetch: 'allow',
      external_directory: 'allow',
    })
    expect(permissionGates('default')).toEqual({
      edit: 'ask',
      bash: 'ask',
      webfetch: 'allow',
      external_directory: 'allow',
    })
    expect(permissionGates('acceptEdits')).toEqual({
      edit: 'allow',
      bash: 'ask',
      webfetch: 'allow',
      external_directory: 'allow',
    })
  })

  it('translates reasoning part to thought event', () => {
    const out = translateEvent(
      { type: 'message.part.updated', properties: { sessionID: SID, part: { type: 'reasoning', text: 'thinking' } } },
      SID,
      new Set(),
    )
    expect(out).toEqual([{ type: 'thought', text: 'thinking' }])
  })

  it('translates text part to message event', () => {
    const out = translateEvent(
      { type: 'message.part.updated', properties: { sessionID: SID, part: { type: 'text', text: 'hello' } } },
      SID,
      new Set(),
    )
    expect(out).toEqual([{ type: 'message', text: 'hello' }])
  })
})
