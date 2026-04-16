import { expect, test, vi } from 'vitest';
import { listAllGeminiRuns } from '../../src/adapters/gemini-adapter';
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
