import { expect, test, vi } from 'vitest';
import { usageCommand } from '../../src/cli/commands/usage';
import * as claudeAdapter from '../../src/adapters/claude-adapter';
import * as geminiAdapter from '../../src/adapters/gemini-adapter';
import * as sqlite from '../../src/memory/sqlite';

vi.mock('../../src/adapters/gemini-adapter');
vi.mock('../../src/adapters/claude-adapter');
vi.mock('../../src/memory/sqlite');

// Helper to mock console.log
const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

test('--since 7d filters runs by date', async () => {
    consoleLogSpy.mockClear();

    const now = new Date()
    const recentRun = { id: 'abc', state: 'completed', intent: 'test', created_at: now.toISOString(), updated_at: now.toISOString() }
    const oldRun = { id: 'old', state: 'completed', intent: 'test', created_at: new Date(0).toISOString(), updated_at: new Date(0).toISOString() }
    vi.mocked(sqlite.listRuns).mockReturnValue([recentRun, oldRun] as any);
    vi.mocked(geminiAdapter.readGeminiRunTokens).mockResolvedValue(null);
    vi.mocked(claudeAdapter.listClaudeSessions).mockResolvedValue([]);

    const cmd = usageCommand();
    await cmd.parseAsync(['node', 'usage', '--since', '7d']);

    // Only the recent run should be processed
    expect(vi.mocked(geminiAdapter.readGeminiRunTokens)).toHaveBeenCalledWith('abc');
    expect(vi.mocked(geminiAdapter.readGeminiRunTokens)).not.toHaveBeenCalledWith('old');
});

test('JSON output reflects grouped structure', async () => {
    consoleLogSpy.mockClear();

    const run = { id: '123', state: 'completed', intent: 'test', created_at: '2026-04-16T12:00:00Z', updated_at: '2026-04-16T13:00:00Z' }
    vi.mocked(sqlite.listRuns).mockReturnValue([run] as any);
    vi.mocked(geminiAdapter.readGeminiRunTokens).mockResolvedValue(null);
    vi.mocked(claudeAdapter.listClaudeSessions).mockResolvedValue([{
        sessionId: '456',
        inputTokens: 2000,
        outputTokens: 1000,
        cacheCreationTokens: 500,
        cacheReadTokens: 100,
        startTime: new Date(),
        endTime: new Date(),
        models: ['claude-sonnet-4-6']
    }]);

    const cmd = usageCommand();
    await cmd.parseAsync(['node', 'usage', '--json']);

    const output = JSON.parse(consoleLogSpy.mock.calls[0][0]);
    expect(output[0].runId).toBe('123');
    expect(output[0].harness[0].inputTokens).toBe(2000);
    expect(output[0].subagent).toBeNull();
    expect(typeof output[0].totalCost).toBe('number');
});
