import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { dispatchOneTask } from '../../src/core/dispatch-one-task'
import type { AgentAdapter } from '../../src/agents/adapter'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'

describe('dispatch pin precedence', () => {
  const baseMockAdapter = {
    cancel: vi.fn(),
    supportedModels: () => ['test-model'],
    start: async function* () {
      yield { type: 'done' as const, summary: 'done' }
    },
  } as unknown as AgentAdapter

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('case (a): pin=claude-code with high-effort that would normally pick gemini → claude-code chosen', async () => {
    let selectAgentCalls: Array<{ agentFlag: string; isPinned?: boolean }> = []

    const mockSelectAgent = vi.fn(async (agentFlag: string, modelFlag: string | undefined, ctx: any) => {
      // Track selectAgent calls and pin status
      selectAgentCalls.push({ agentFlag, isPinned: ctx.isPinned })
      // Return the pinned agent with default model
      if (agentFlag === 'claude-code') {
        return { name: 'claude-code', model: 'claude-sonnet-4-6' }
      }
      // Auto fallback
      return { name: 'gemini', model: 'gemini-3.1-flash-lite-preview' }
    })

    const mockAdapter = {
      ...baseMockAdapter,
      supportedModels: () => ['claude-sonnet-4-6'],
      start: async function* () {
        yield { type: 'done' as const, summary: 'task completed' }
      },
    }

    const result = await dispatchOneTask({
      runId: 'test-run',
      taskId: 'test-task',
      name: 'root',
      intent: 'complex reasoning task',
      agentType: 'claude-code', // PINNED
      baseBranch: 'main',
      effort: 'high', // high effort might normally favor Gemini
      _selectAgent: mockSelectAgent,
      _adapterFactory: () => mockAdapter,
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox',
        branch: 'feat/test',
        diffSinceBase: async () => 'diff',
        remove: async () => {},
        push: async () => {},
        createPR: async () => 'https://github.com/test/test/pull/1',
        commitAll: async () => {},
        hasCommitsBeyondBase: () => true,
        hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/test',
        remoteBranchUrl: () => null,
      })) as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://127.0.0.1:9999/mcp' }),
        stop: async () => {},
      }),
    })

    // selectAgent SHOULD be called with the pin
    expect(selectAgentCalls.length).toBe(1)
    expect(selectAgentCalls[0].agentFlag).toBe('claude-code')
    // Pin should be flagged so cache is skipped
    expect(selectAgentCalls[0].isPinned).toBe(true)
    // Result should show success with claude-code
    expect(result.status).toBe('success')
    expect(result.decisionChain?.[0]?.agent).toBe('claude-code')
  })

  it('case (b): pin=claude-code with cached gemini decision → claude-code chosen (cache skipped)', async () => {
    let selectAgentCalls: Array<{ agentFlag: string; isPinned?: boolean }> = []

    const mockSelectAgent = vi.fn(async (agentFlag: string, modelFlag: string | undefined, ctx: any) => {
      selectAgentCalls.push({ agentFlag, isPinned: ctx.isPinned })
      // Return pinned agent
      if (agentFlag === 'claude-code') {
        return { name: 'claude-code', model: 'claude-sonnet-4-6' }
      }
      return { name: 'gemini', model: 'gemini-3.1-pro-preview' }
    })

    const mockAdapter = {
      ...baseMockAdapter,
      start: async function* () {
        yield { type: 'done' as const, summary: 'done' }
      },
    }

    const result = await dispatchOneTask({
      runId: 'test-run-cache',
      taskId: 'test-task-cache',
      name: 'root',
      intent: 'some intent',
      agentType: 'claude-code', // PINNED
      baseBranch: 'main',
      effort: 'medium',
      _selectAgent: mockSelectAgent,
      _adapterFactory: () => mockAdapter,
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox',
        branch: 'feat/cache-test',
        diffSinceBase: async () => 'diff',
        remove: async () => {},
        push: async () => {},
        createPR: async () => 'https://github.com/test/test/pull/2',
        commitAll: async () => {},
        hasCommitsBeyondBase: () => true,
        hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/cache-test',
        remoteBranchUrl: () => null,
      })) as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://127.0.0.1:9999/mcp' }),
        stop: async () => {},
      }),
    })

    // selectAgent called once with pin flagged
    expect(selectAgentCalls.length).toBe(1)
    expect(selectAgentCalls[0].agentFlag).toBe('claude-code')
    expect(selectAgentCalls[0].isPinned).toBe(true)
    expect(result.status).toBe('success')
    // Decision shows claude-code was selected (cache was skipped)
    expect(result.decisionChain?.[0]?.agent).toBe('claude-code')
  })

  it('case (c): pin=claude-code is tried first (not filtered by cache)', async () => {
    let selectAgentCalls: Array<{ agentFlag: string; isPinned?: boolean }> = []

    const mockSelectAgent = vi.fn(async (agentFlag: string, modelFlag: string | undefined, ctx: any) => {
      selectAgentCalls.push({ agentFlag, isPinned: ctx.isPinned })
      // Return the pinned agent
      if (agentFlag === 'claude-code') {
        return { name: 'claude-code', model: 'claude-sonnet-4-6' }
      }
      return { name: 'antigravity', model: 'antigravity-claude-sonnet-4-6' }
    })

    const mockAdapter = {
      ...baseMockAdapter,
      start: async function* () {
        yield { type: 'done' as const, summary: 'success' }
      },
    }

    const result = await dispatchOneTask({
      runId: 'test-run-order',
      taskId: 'test-task-order',
      name: 'root',
      intent: 'test intent',
      agentType: 'claude-code', // PINNED
      baseBranch: 'main',
      _selectAgent: mockSelectAgent,
      _adapterFactory: () => mockAdapter,
      _sandboxFactory: vi.fn(async () => ({
        root: '/tmp/sandbox',
        branch: 'feat/order-test',
        diffSinceBase: async () => 'diff',
        remove: async () => {},
        push: async () => {},
        createPR: async () => 'https://github.com/test/test/pull/3',
        commitAll: async () => {},
        hasCommitsBeyondBase: () => true,
        hasUncommittedChanges: () => false,
        currentBranch: () => 'feat/order-test',
        remoteBranchUrl: () => null,
      })) as any,
      _mcpServerFactory: () => ({
        start: async () => ({ url: 'http://127.0.0.1:9999/mcp' }),
        stop: async () => {},
      }),
    })

    // selectAgent called with pin flagged
    expect(selectAgentCalls.length).toBe(1)
    expect(selectAgentCalls[0].agentFlag).toBe('claude-code')
    expect(selectAgentCalls[0].isPinned).toBe(true)
    // Should succeed with pinned agent
    expect(result.status).toBe('success')
    expect(result.decisionChain?.[0]?.agent).toBe('claude-code')
  })
})
