import { expect, test, vi } from 'vitest';
import { usageCommand } from '../../src/cli/commands/usage';
import * as geminiAdapter from '../../src/adapters/gemini-adapter';
import * as claudeAdapter from '../../src/adapters/claude-adapter';

vi.mock('../../src/adapters/gemini-adapter');
vi.mock('../../src/adapters/claude-adapter');

// Helper to mock console.log
const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

test('--since 7d passes date ~7 days ago', async () => {
    consoleLogSpy.mockClear();
    vi.mocked(geminiAdapter.listAllGeminiRuns).mockResolvedValue([]);
    vi.mocked(claudeAdapter.listClaudeSessions).mockResolvedValue([]);
    
    const cmd = usageCommand();
    await cmd.parseAsync(['node', 'usage', '--since', '7d']);
    
    const geminiArgs = vi.mocked(geminiAdapter.listAllGeminiRuns).mock.calls[0][0];
    const claudeArgs = vi.mocked(claudeAdapter.listClaudeSessions).mock.calls[0][1];
    
    const expectedTime = Date.now() - 7 * 24 * 60 * 60 * 1000;
    expect(geminiArgs?.getTime()).toBeGreaterThan(expectedTime - 1000);
    expect(geminiArgs?.getTime()).toBeLessThan(expectedTime + 1000);
    expect(claudeArgs?.getTime()).toBeGreaterThan(expectedTime - 1000);
    expect(claudeArgs?.getTime()).toBeLessThan(expectedTime + 1000);
});

test('empty data shows zero totals', async () => {
    consoleLogSpy.mockClear();
    vi.mocked(geminiAdapter.listAllGeminiRuns).mockResolvedValue([]);
    vi.mocked(claudeAdapter.listClaudeSessions).mockResolvedValue([]);
    
    const cmd = usageCommand();
    await cmd.parseAsync(['node', 'usage', '--json']);
    
    const output = JSON.parse(consoleLogSpy.mock.calls[0][0]);
    expect(output.gemini.totalInput).toBe(0);
    expect(output.gemini.totalOutput).toBe(0);
    expect(output.claude.totalInput).toBe(0);
    expect(output.claude.totalOutput).toBe(0);
});

test('JSON output contains all required fields', async () => {
    consoleLogSpy.mockClear();
    vi.mocked(geminiAdapter.listAllGeminiRuns).mockResolvedValue([{
        runId: '123',
        inputTokens: 1000,
        outputTokens: 500,
        cachedTokens: 100,
        startTime: new Date(),
        endTime: new Date(),
        model: 'gemini-1.5-pro',
        thoughtTokens: 0
    }]);
    vi.mocked(claudeAdapter.listClaudeSessions).mockResolvedValue([{
        sessionId: '456',
        inputTokens: 2000,
        outputTokens: 1000,
        cacheCreationTokens: 500,
        cacheReadTokens: 100,
        startTime: new Date(),
        endTime: new Date()
    }]);
    
    const cmd = usageCommand();
    await cmd.parseAsync(['node', 'usage', '--json']);
    
    const output = JSON.parse(consoleLogSpy.mock.calls[0][0]);
    expect(output.gemini.totalInput).toBe(1000);
    expect(output.gemini.totalOutput).toBe(500);
    expect(output.gemini.totalCached).toBe(100);
    expect(output.gemini.estCostUSD).toBeGreaterThan(0);
    
    expect(output.claude.totalInput).toBe(2000);
    expect(output.claude.totalOutput).toBe(1000);
    expect(output.claude.totalCacheCreation).toBe(500);
    expect(output.claude.totalCacheRead).toBe(100);
    expect(output.claude.estCostUSD).toBeGreaterThan(0);
});
