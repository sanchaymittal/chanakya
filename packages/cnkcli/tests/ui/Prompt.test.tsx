import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { render } from 'ink-testing-library'
import { Prompt } from '../../src/ui/Prompt.js'

// ink5 mounts useInput's `readable` listener inside a useEffect (setRawMode → addListener),
// so the very first stdin.write after render races and is dropped. Wait one tick first.
const tick = () => new Promise((r) => setTimeout(r, 20))

describe('Prompt', () => {
  it('renders prompt prefix and active-agent label', () => {
    const { lastFrame } = render(<Prompt activeAgent="codex" onSubmit={() => {}} history={[]} />)
    expect(lastFrame()).toMatch(/>/)
    expect(lastFrame()).toMatch(/active=codex/)
  })

  it('submits on Enter and clears buffer', async () => {
    const onSubmit = vi.fn()
    const { stdin } = render(<Prompt activeAgent="codex" onSubmit={onSubmit} history={[]} />)
    await tick()
    stdin.write('hello')
    stdin.write('\r')
    await tick()
    expect(onSubmit).toHaveBeenCalledWith('hello')
  })

  it('cycles history on Up/Down', async () => {
    const onSubmit = vi.fn()
    const { stdin, lastFrame } = render(
      <Prompt activeAgent="codex" onSubmit={onSubmit} history={['first', 'second', 'third']} />,
    )
    await tick()
    stdin.write('\x1b[A')   // Up arrow
    await tick()
    expect(lastFrame()).toMatch(/third/)
    stdin.write('\x1b[A')
    await tick()
    expect(lastFrame()).toMatch(/second/)
  })

  it('disabled prop prevents typing and submit', async () => {
    const onSubmit = vi.fn()
    const { stdin } = render(
      <Prompt activeAgent="codex" onSubmit={onSubmit} history={[]} disabled={true} />,
    )
    await tick()
    stdin.write('hello')
    stdin.write('\r')
    await tick()
    expect(onSubmit).not.toHaveBeenCalled()
  })

})
