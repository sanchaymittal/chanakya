import { describe, it, expect } from 'vitest'
import { createScrollbackEmitter } from '../../../src/tui/render/scrollback.js'

describe('ScrollbackEmitter', () => {
  function captureWrites(): { write: (s: string) => void; output: () => string } {
    const buf: string[] = []
    return {
      write: (s: string) => { buf.push(s) },
      output: () => buf.join(''),
    }
  }

  it('init sets DECSTBM scroll region [1, height-viewportHeight]', () => {
    const cap = captureWrites()
    createScrollbackEmitter({
      viewportHeight: 3,
      terminalHeight: 24,
      multiplexer: 'none',
      write: cap.write,
    })
    expect(cap.output()).toBe('\x1b[1;21r')
  })

  it('commitRow writes cursor-home + RI + text within scroll region', () => {
    const cap = captureWrites()
    const e = createScrollbackEmitter({
      viewportHeight: 3,
      terminalHeight: 24,
      multiplexer: 'none',
      write: cap.write,
    })
    const initBytes = cap.output()
    e.commitRow('hello world')
    const after = cap.output()
    const delta = after.slice(initBytes.length)
    // Save cursor + move to top of region + RI + text + restore cursor
    expect(delta).toContain('\x1b[s')      // save cursor
    expect(delta).toContain('\x1b[1;1H')   // move to scroll region top
    expect(delta).toContain('\x1bM')        // Reverse Index
    expect(delta).toContain('hello world')
    expect(delta).toContain('\x1b[u')      // restore cursor
  })

  it('resize re-emits DECSTBM with new bounds', () => {
    const cap = captureWrites()
    const e = createScrollbackEmitter({
      viewportHeight: 3,
      terminalHeight: 24,
      multiplexer: 'none',
      write: cap.write,
    })
    const initBytes = cap.output()
    e.resize(40)
    const after = cap.output().slice(initBytes.length)
    expect(after).toContain('\x1b[1;37r')
  })

  it('dispose resets DECSTBM (\\x1b[r)', () => {
    const cap = captureWrites()
    const e = createScrollbackEmitter({
      viewportHeight: 3,
      terminalHeight: 24,
      multiplexer: 'none',
      write: cap.write,
    })
    const initBytes = cap.output()
    e.dispose()
    const after = cap.output().slice(initBytes.length)
    expect(after).toContain('\x1b[r')
  })

  it('multiplexer="zellij" skips DECSTBM (fallback mode)', () => {
    const cap = captureWrites()
    const e = createScrollbackEmitter({
      viewportHeight: 3,
      terminalHeight: 24,
      multiplexer: 'zellij',
      write: cap.write,
    })
    expect(cap.output()).toBe('')
    e.commitRow('hello')
    expect(cap.output()).toBe('')
  })

  it('multiplexer="tmux" skips DECSTBM (fallback mode)', () => {
    const cap = captureWrites()
    const e = createScrollbackEmitter({
      viewportHeight: 3,
      terminalHeight: 24,
      multiplexer: 'tmux',
      write: cap.write,
    })
    expect(cap.output()).toBe('')
    e.commitRow('hello')
    expect(cap.output()).toBe('')
  })
})

describe('detectMultiplexer', () => {
  it('returns "zellij" when ZELLIJ env set', async () => {
    const { detectMultiplexer } = await import('../../../src/tui/render/scrollback.js')
    expect(detectMultiplexer({ ZELLIJ: '1' } as never)).toBe('zellij')
  })

  it('returns "tmux" when TMUX env set', async () => {
    const { detectMultiplexer } = await import('../../../src/tui/render/scrollback.js')
    expect(detectMultiplexer({ TMUX: '/tmp/tmux-1000' } as never)).toBe('tmux')
  })

  it('returns "none" when no multiplexer env set', async () => {
    const { detectMultiplexer } = await import('../../../src/tui/render/scrollback.js')
    expect(detectMultiplexer({} as never)).toBe('none')
  })
})
