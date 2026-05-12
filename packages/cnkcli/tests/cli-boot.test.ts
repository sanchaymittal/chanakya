import { describe, it, expect } from 'vitest'
import { createCliRenderer } from '@opentui/core'
import { createRoot } from '@opentui/react'
import React from 'react'

describe('cnkcli boot — opentui smoke', () => {
  it('createCliRenderer + createRoot mount a trivial <text> root without throwing', async () => {
    const renderer = await createCliRenderer({ exitOnCtrlC: false, useMouse: false })
    expect(renderer).toBeDefined()
    const root = createRoot(renderer)
    expect(typeof root.render).toBe('function')
    root.render(React.createElement('text', null, 'hello'))
    // Tear down so the test process can exit cleanly.
    renderer.destroy?.()
  })
})
