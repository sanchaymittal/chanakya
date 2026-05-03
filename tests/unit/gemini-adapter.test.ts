import { expect, test, vi } from 'vitest';
import { listAllGeminiRuns, readGeminiRunTokens } from '../../src/observability/usage/parsers/gemini';
import fs from 'fs/promises';
import os from 'os';

vi.mock('fs/promises');
vi.mock('os');

test('listAllGeminiRuns returns all runs sorted by startTime desc', async () => {
    vi.mocked(os.homedir).mockReturnValue('/home/user');
    vi.mocked(fs.readdir).mockImplementation(async (dir) => {
        if (dir === '/home/user/.gemini/tmp') return ['run1', 'run2'] as any;
        if (dir.endsWith('chats')) return ['session-1.json'] as any;
        return [];
    });
    
    vi.mocked(fs.readFile).mockImplementation(async (file: string) => {
        if (file.includes('run1')) return JSON.stringify({ startTime: '2026-04-13T00:00:00Z', lastUpdated: '2026-04-13T01:00:00Z', messages: [] });
        return JSON.stringify({ startTime: '2026-04-14T00:00:00Z', lastUpdated: '2026-04-14T01:00:00Z', messages: [] });
    });
    
    const runs = await listAllGeminiRuns();
    expect(runs).toHaveLength(2);
    expect(runs[0].runId).toBe('run2');
    expect(runs[1].runId).toBe('run1');
});

test('readGeminiRunTokens returns correct summed tokens', async () => {
    vi.mocked(os.homedir).mockReturnValue('/home/user');
    vi.mocked(fs.readdir).mockImplementation(async (dir) => ['session-1.json', 'session-2.json'] as any);
    
    vi.mocked(fs.readFile).mockImplementation(async (file: string) => {
        if (file.endsWith('session-1.json')) return JSON.stringify({ 
            startTime: '2026-04-13T00:00:00Z', lastUpdated: '2026-04-13T01:00:00Z',
            messages: [{ type: 'gemini', tokens: { input: 10, output: 20, cached: 5, thoughts: 1 } }] 
        });
        return JSON.stringify({ 
            startTime: '2026-04-13T00:00:00Z', lastUpdated: '2026-04-13T01:00:00Z',
            messages: [{ type: 'gemini', tokens: { input: 10, output: 20, cached: 5, thoughts: 1 } }] 
        });
    });

    const run = await readGeminiRunTokens('run1');
    expect(run?.inputTokens).toBe(20);
    expect(run?.outputTokens).toBe(40);
    expect(run?.cachedTokens).toBe(10);
    expect(run?.thoughtTokens).toBe(2);
});

test('readGeminiRunTokens returns null if chats dir missing', async () => {
    vi.mocked(fs.readdir).mockRejectedValue(new Error('ENOENT'));
    const run = await readGeminiRunTokens('run1');
    expect(run).toBeNull();
});

test('listAllGeminiRuns filters by since date', async () => {
    vi.mocked(os.homedir).mockReturnValue('/home/user');
    vi.mocked(fs.readdir).mockImplementation(async (dir) => {
        if (dir === '/home/user/.gemini/tmp') return ['run1', 'run2'] as any;
        if (dir.endsWith('chats')) return ['session-1.json'] as any;
        return [];
    });
    vi.mocked(fs.readFile).mockImplementation(async (file: string) => {
        if (file.includes('run1')) return JSON.stringify({ startTime: '2026-04-10T00:00:00Z', lastUpdated: '2026-04-10T01:00:00Z', messages: [] });
        return JSON.stringify({ startTime: '2026-04-14T00:00:00Z', lastUpdated: '2026-04-14T01:00:00Z', messages: [] });
    });
    
    const since = new Date('2026-04-12T00:00:00Z');
    const runs = await listAllGeminiRuns(since);
    expect(runs).toHaveLength(1);
    expect(runs[0].runId).toBe('run2');
});
