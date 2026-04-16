import { expect, test, vi } from 'vitest';
import { usageCommand } from '../../src/cli/commands/usage';
import * as claudeAdapter from '../../src/adapters/claude-adapter';
import * as sqlite from '../../src/memory/sqlite';

vi.mock('../../src/adapters/gemini-adapter');
vi.mock('../../src/adapters/claude-adapter');
vi.mock('../../src/memory/sqlite');

// Helper to mock console.log
const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

test('--since 7d passes date to query', async () => {
    consoleLogSpy.mockClear();
    
    const mockDb = {
        prepare: vi.fn().mockReturnValue({
            all: vi.fn().mockReturnValue([])
        })
    };
    vi.mocked(sqlite.getDb).mockReturnValue(mockDb as any);
    
    const cmd = usageCommand();
    await cmd.parseAsync(['node', 'usage', '--since', '7d']);
    
    const query = vi.mocked(mockDb.prepare).mock.calls[0][0];
    expect(query).toContain('WHERE started_at >= ?');
});

test('JSON output reflects grouped structure', async () => {
    consoleLogSpy.mockClear();
    
    const mockDb = {
        prepare: vi.fn().mockReturnValue({
            all: vi.fn().mockReturnValue([{ id: '123', started_at: '2026-04-16T12:00:00Z', completed_at: '2026-04-16T13:00:00Z' }])
        })
    };
    vi.mocked(sqlite.getDb).mockReturnValue(mockDb as any);
    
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
    expect(output[0].claude[0].inputTokens).toBe(2000);
});
