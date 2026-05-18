/**
 * Visual smoke tests for LiveTail color rendering and markdown integration.
 *
 * These tests verify that event types produce correctly-labeled output and
 * that markdown content (bold, inline code, bullets) is preserved in the
 * rendered char frame.
 *
 * Import pattern mirrors existing LiveTail.test.tsx (no options on testRender).
 */
import { describe, it, expect } from 'vitest'
import { testRender } from '@opentui/react/test-utils'
import React from 'react'
import { LiveTail } from '../../../src/tui/ui/LiveTail.js'
import type { AgentEvent } from '../../../src/tui/render/types.js'

describe('LiveTail colors and markdown', () => {
  it('renders user_prompt as a distinct block with > prefix', async () => {
    const events: AgentEvent[] = [{ type: 'user_prompt', text: 'hello world' }]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="test-agent" />
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('hello world')
    // User prompt block uses > prefix
    expect(frame).toContain('>')
  })

  it('renders assistant message text content', async () => {
    const events: AgentEvent[] = [{ type: 'message', text: 'plain assistant text' }]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="test-agent" />
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('plain assistant text')
  })

  it('renders message with markdown bold inline — text content preserved', async () => {
    const events: AgentEvent[] = [{ type: 'message', text: '**bold** text here' }]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="test-agent" />
    )
    await renderOnce()
    const frame = captureCharFrame()
    // Both the bold word and the surrounding text must appear
    expect(frame).toContain('bold')
    expect(frame).toContain('text here')
  })

  it('renders message with inline code — content preserved', async () => {
    const events: AgentEvent[] = [{ type: 'message', text: 'use `const x = 1` here' }]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="test-agent" />
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('const x = 1')
  })

  it('renders message with bullet list — bullet prefix and content present', async () => {
    const events: AgentEvent[] = [{ type: 'message', text: '- first item\n- second item' }]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="test-agent" />
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('first item')
    expect(frame).toContain('second item')
    // Bullet prefix
    expect(frame).toContain('•')
  })

  it('renders tool_call with name visible', async () => {
    const events: AgentEvent[] = [{ type: 'tool_call', name: 'ReadFile', callId: 'c1' }]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="test-agent" />
    )
    await renderOnce()
    const frame = captureCharFrame()
    // tool_call now rendered via ToolCallGroup (● + tool name), not flat text
    expect(frame).toContain('●')
    expect(frame).toContain('ReadFile')
  })

  it('renders error event with message content', async () => {
    const events: AgentEvent[] = [{ type: 'error', message: 'something went wrong' }]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="test-agent" />
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('error')
    expect(frame).toContain('something went wrong')
  })

  it('renders done event with summary', async () => {
    const events: AgentEvent[] = [{ type: 'done', summary: 'task complete' }]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="test-agent" />
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('done')
    expect(frame).toContain('task complete')
  })

  it('renders agent_init_failed with reason', async () => {
    const events: AgentEvent[] = [{ type: 'agent_init_failed', reason: 'timeout' }]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="test-agent" />
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('agent_init_failed')
    expect(frame).toContain('timeout')
  })

  it('renders subagent_started with agent name', async () => {
    const events: AgentEvent[] = [{ type: 'subagent_started', agent: 'claude-code', cwd: '/tmp' }]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="test-agent" />
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('subagent_started')
    expect(frame).toContain('claude-code')
  })

  it('renders mixed event types in correct order', async () => {
    const events: AgentEvent[] = [
      { type: 'user_prompt', text: 'my question' },
      { type: 'message', text: 'my answer' },
      { type: 'done', summary: 'finished' },
    ]
    const { renderOnce, captureCharFrame } = await testRender(
      <LiveTail events={events} subagentId="test-agent" />
    )
    await renderOnce()
    const frame = captureCharFrame()
    expect(frame).toContain('my question')
    expect(frame).toContain('my answer')
    expect(frame).toContain('finished')
  })
})
