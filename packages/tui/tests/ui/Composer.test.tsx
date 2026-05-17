/**
 * opentui-react test-utils API (verified against .d.ts in packages/tui/node_modules):
 *
 *   import { testRender } from '@opentui/react/test-utils'
 *   const { renderer, renderOnce, captureCharFrame, mockInput, mockMouse, captureSpans, resize }
 *     = await testRender(<Component />, { width: N, height: N })
 *   await renderOnce()
 *   const frame = captureCharFrame()   // plain-text char grid
 *
 * mockInput API (from @opentui/core/testing/mock-keys.d.ts):
 *   mockInput.typeText(text, delayMs?)        // async - types each char as separate stdin data events
 *   mockInput.pressEnter(modifiers?)          // sync - modifiers: { meta?, ctrl?, shift? }
 *   mockInput.pressArrow(direction, mods?)    // sync - direction: 'up'|'down'|'left'|'right'
 *   mockInput.pressKey(key, modifiers?)       // sync
 *   mockInput.pressBackspace(modifiers?)      // sync
 *   mockInput.pressEscape(modifiers?)         // sync
 *   mockInput.pressTab(modifiers?)            // sync
 *   mockInput.pressKeys(keys[], delayMs?)     // async
 *   mockInput.pressCtrlC()                    // sync
 *   mockInput.pasteBracketedText(text)        // async
 *
 * KeyEvent shape (from @opentui/core/lib/KeyHandler.d.ts, implements ParsedKey):
 *   { name: string, ctrl: boolean, meta: boolean, shift: boolean,
 *     option: boolean, sequence: string, number: boolean, raw: string,
 *     eventType: 'press'|'repeat'|'release', source: 'raw'|'kitty', ... }
 *
 * IMPORTANT - act() + renderOnce() ordering:
 *   The stdin→stdinParser→keypress→useKeyboard→setState chain is SYNCHRONOUS.
 *   React Concurrent schedules the state commit in a microtask AFTER setState.
 *
 *   Correct pattern:
 *     // 1. Fire keys inside act() so React flushes commits after the async cb
 *     await act(async () => {
 *       await mockInput.typeText('hello')  // setState enqueued
 *       // pressKeys is async so its resolved Promise provides one microtask
 *       // boundary; combined with act()'s post-callback flush this is enough
 *       await mockInput.pressKeys(['\r'])  // use pressKeys not pressEnter (async vs sync)
 *     })
 *     // 2. renderOnce() AFTER act() paints the committed state into the frame
 *     await renderOnce()
 *     captureCharFrame()  // now reflects the committed state
 *
 *   DO NOT put renderOnce() inside act() before the keys drain — the renderer
 *   loop runs before React has committed, so the frame is stale.
 *
 *   Key escape sequences for pressKeys():
 *     '\r'         = Enter / Return
 *     '\x1B[A'     = Arrow Up
 *     '\x1B[B'     = Arrow Down
 *     '\x1B\r'     = Alt+Enter (ESC + CR)
 *
 * Note: testRender's second arg (TestRendererOptions) is required.
 */

import { describe, it, expect, vi } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import { act } from 'react'
import React from 'react'
import { Composer } from '../../src/ui/Composer.js'

describe('Composer (opentui)', () => {
  it('renders prompt indicator and active-agent label', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Composer
        activeAgent="claude-code"
        history={[]}
        onSubmit={() => {}}
        disabled={false}
      />,
      { width: 120, height: 5 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('claude-code')
    expect(frame).toContain('>')
  })

  it('renders active model beside adapter label', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Composer
        activeAgent="gemini"
        activeModel="gemini-2.5-flash"
        history={[]}
        onSubmit={() => {}}
        disabled={false}
      />,
      { width: 120, height: 5 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('@gemini/gemini-2.5-flash')
  })

  it('appends keypresses to buffer + fires onSubmit on Enter', async () => {
    const onSubmit = vi.fn()
    const { captureCharFrame, renderOnce, mockInput } = await testRender(
      <Composer
        activeAgent="claude-code"
        history={[]}
        onSubmit={onSubmit}
        disabled={false}
      />,
      { width: 120, height: 5 },
    )
    await renderOnce()

    // 1. Fire typeText inside act() so React commits the buffer updates
    await act(async () => {
      await mockInput.typeText('hello world')
    })
    // 2. renderOnce() AFTER act() paints the committed React state
    await renderOnce()

    const frameBefore = captureCharFrame()
    expect(frameBefore).toContain('hello world')

    // 3. Fire Enter (async pressKeys gives microtask boundary) inside act()
    await act(async () => {
      await mockInput.pressKeys(['\r'])
    })
    // 4. renderOnce() AFTER act() so committed clear-state is painted
    await renderOnce()

    expect(onSubmit).toHaveBeenCalledOnce()
    expect(onSubmit).toHaveBeenCalledWith('hello world')

    // buffer should be cleared after submit
    const frameAfter = captureCharFrame()
    expect(frameAfter).not.toContain('hello world')
  })

  it('does NOT fire onSubmit when disabled', async () => {
    const onSubmit = vi.fn()
    const { renderOnce, mockInput } = await testRender(
      <Composer
        activeAgent="claude-code"
        history={[]}
        onSubmit={onSubmit}
        disabled={true}
      />,
      { width: 120, height: 5 },
    )
    await renderOnce()

    await act(async () => {
      await mockInput.typeText('hello')
      await mockInput.pressKeys(['\r'])
    })
    await renderOnce()

    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('cycles history with ArrowUp / ArrowDown', async () => {
    const history = ['first', 'second', 'third']
    const { captureCharFrame, renderOnce, mockInput } = await testRender(
      <Composer
        activeAgent={null}
        history={history}
        onSubmit={() => {}}
        disabled={false}
      />,
      { width: 120, height: 5 },
    )
    await renderOnce()

    // First Up → should show last entry 'third'
    await act(async () => {
      await mockInput.pressKeys(['\x1B[A'])
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('third')

    // Second Up → should show 'second'
    await act(async () => {
      await mockInput.pressKeys(['\x1B[A'])
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('second')

    // Down → should return to 'third'
    await act(async () => {
      await mockInput.pressKeys(['\x1B[B'])
    })
    await renderOnce()
    expect(captureCharFrame()).toContain('third')
  })

  it('Alt+Enter inserts newline rather than submitting', async () => {
    const onSubmit = vi.fn()
    const { captureCharFrame, renderOnce, mockInput } = await testRender(
      <Composer
        activeAgent={null}
        history={[]}
        onSubmit={onSubmit}
        disabled={false}
      />,
      { width: 120, height: 10 },
    )
    await renderOnce()

    // Alt+Enter = ESC + CR (\x1B\r) — fires inside act() so React commits
    await act(async () => {
      await mockInput.typeText('line one')
      await mockInput.pressKeys(['\x1B\r'])
      await mockInput.typeText('line two')
    })
    await renderOnce()

    expect(onSubmit).not.toHaveBeenCalled()

    const frame = captureCharFrame()
    expect(frame).toContain('line one')
    expect(frame).toContain('line two')
  })

  it('shows cursor "█" at end of buffer', async () => {
    const { captureCharFrame, renderOnce, mockInput } = await testRender(
      <Composer
        activeAgent="claude-code"
        history={[]}
        onSubmit={() => {}}
        disabled={false}
      />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('█') // empty buffer still shows cursor

    await act(async () => {
      await mockInput.typeText('hi')
    })
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('hi█') // cursor follows the text
  })

  it('drops █ cursor when disabled', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Composer
        activeAgent="claude-code"
        history={[]}
        onSubmit={() => {}}
        disabled={true}
      />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('claude-code')
    expect(frame).toContain('>')
    expect(frame).not.toContain('█')
  })

  it('keeps █ cursor when enabled', async () => {
    const { captureCharFrame, renderOnce } = await testRender(
      <Composer
        activeAgent="claude-code"
        history={[]}
        onSubmit={() => {}}
        disabled={false}
      />,
      { width: 120, height: 3 },
    )
    await renderOnce()
    expect(captureCharFrame()).toContain('█')
  })

  it('shows slash suggestions as soon as / is entered', async () => {
    const { captureCharFrame, renderOnce, mockInput } = await testRender(
      <Composer
        activeAgent="claude-code"
        history={[]}
        onSubmit={() => {}}
        disabled={false}
      />,
      { width: 120, height: 10 },
    )
    await renderOnce()

    await act(async () => {
      await mockInput.typeText('/')
    })
    await renderOnce()

    const frame = captureCharFrame()
    expect(frame).toContain('● /adapter')
    expect(frame).toContain('/adapter')
    expect(frame).toContain('/model')
    expect(frame).toContain('/history')
  })

  it('narrows slash suggestions by prefix', async () => {
    const { captureCharFrame, renderOnce, mockInput } = await testRender(
      <Composer
        activeAgent="claude-code"
        history={[]}
        onSubmit={() => {}}
        disabled={false}
      />,
      { width: 120, height: 10 },
    )
    await renderOnce()

    await act(async () => {
      await mockInput.typeText('/mo')
    })
    await renderOnce()

    const frame = captureCharFrame()
    expect(frame).toContain('/model')
    expect(frame).not.toContain('/adapter')
    expect(frame).not.toContain('/history')
  })

  it('Tab autocompletes the selected slash command without submitting', async () => {
    const onSubmit = vi.fn()
    const { captureCharFrame, renderOnce, mockInput } = await testRender(
      <Composer
        activeAgent="claude-code"
        history={[]}
        onSubmit={onSubmit}
        disabled={false}
      />,
      { width: 120, height: 10 },
    )
    await renderOnce()

    await act(async () => {
      await mockInput.typeText('/mo')
      await mockInput.pressTab()
    })
    await renderOnce()

    expect(onSubmit).not.toHaveBeenCalled()
    expect(captureCharFrame()).toContain('/model')
  })

  it('Enter executes the selected slash command', async () => {
    const onSubmit = vi.fn()
    const { renderOnce, mockInput } = await testRender(
      <Composer
        activeAgent="claude-code"
        history={[]}
        onSubmit={onSubmit}
        disabled={false}
      />,
      { width: 120, height: 10 },
    )
    await renderOnce()

    await act(async () => {
      await mockInput.typeText('/mo')
      await mockInput.pressKeys(['\r'])
    })
    await renderOnce()

    expect(onSubmit).toHaveBeenCalledOnce()
    expect(onSubmit).toHaveBeenCalledWith('/model')
  })

  it('Backspace from bare / closes suggestions', async () => {
    const { captureCharFrame, renderOnce, mockInput } = await testRender(
      <Composer
        activeAgent="claude-code"
        history={[]}
        onSubmit={() => {}}
        disabled={false}
      />,
      { width: 120, height: 10 },
    )
    await renderOnce()

    await act(async () => {
      await mockInput.typeText('/')
      await mockInput.pressBackspace()
    })
    await renderOnce()

    const frame = captureCharFrame()
    expect(frame).not.toContain('/adapter')
    expect(frame).not.toContain('/model')
  })
})
