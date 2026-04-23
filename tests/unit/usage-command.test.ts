import { expect, test, vi, beforeEach } from 'vitest';
import { usageCommand } from '../../src/cli/commands/usage';
import * as claudeAdapter from '../../src/adapters/claude-adapter';
import * as geminiAdapter from '../../src/adapters/gemini-adapter';
import * as fs from 'fs/promises';

vi.mock('../../src/adapters/gemini-adapter');
vi.mock('../../src/adapters/claude-adapter');
vi.mock('fs/promises');

const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

function dirent(name: string) {
    return { name, isDirectory: () => true } as any;
}

beforeEach(() => {
    consoleLogSpy.mockClear();
    vi.mocked(geminiAdapter.readGeminiRunTokens).mockResolvedValue(null);
    vi.mocked(claudeAdapter.listClaudeSessions).mockResolvedValue([]);
});

test('--since 7d filters runs by date', async () => {
    const now = new Date();
    const old = new Date(0);

    vi.mocked(fs.readdir).mockResolvedValue([dirent('abc'), dirent('old')] as any);
    vi.mocked(fs.stat).mockImplementation(async (p: any) => {
        const isOld = String(p).endsWith('/old');
        return { mtime: isOld ? old : now } as any;
    });

    const cmd = usageCommand();
    await cmd.parseAsync(['node', 'usage', '--since', '7d', '--last', '10']);

    // Only the recent run should be processed (old run filtered by --since)
    expect(vi.mocked(geminiAdapter.readGeminiRunTokens)).toHaveBeenCalledWith('abc');
    expect(vi.mocked(geminiAdapter.readGeminiRunTokens)).not.toHaveBeenCalledWith('old');
});

test('JSON output reflects grouped structure', async () => {
    const now = new Date();

    vi.mocked(fs.readdir).mockResolvedValue([dirent('123')] as any);
    vi.mocked(fs.stat).mockResolvedValue({ mtime: now } as any);
    vi.mocked(claudeAdapter.listClaudeSessions).mockResolvedValue([{
        sessionId: '456',
        inputTokens: 2000,
        outputTokens: 1000,
        cacheCreationTokens: 500,
        cacheReadTokens: 100,
        startTime: now,
        endTime: now,
        models: ['claude-sonnet-4-6'],
    }]);

    const cmd = usageCommand();
    await cmd.parseAsync(['node', 'usage', '--json']);

    const output = JSON.parse(consoleLogSpy.mock.calls[0][0]);
    expect(output[0].runId).toBe('123');
    expect(output[0].harness[0].inputTokens).toBe(2000);
    expect(output[0].subagent).toBeNull();
    expect(typeof output[0].totalCost).toBe('number');
});
