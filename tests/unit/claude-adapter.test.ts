import { expect, test, vi } from 'vitest';
import { listClaudeSessions } from '../../src/observability/usage/parsers/claude';
import fs from 'fs/promises';
import * as readline from 'readline';
import { EventEmitter } from 'events';
import * as os from 'os';

vi.mock('fs/promises');
vi.mock('fs', () => ({ createReadStream: vi.fn() }));
vi.mock('readline', async () => {
    const actual = await vi.importActual('readline');
    return {
        ...actual,
        createInterface: vi.fn()
    };
});
vi.mock('os', async () => {
    const actual = await vi.importActual('os');
    return {
        ...actual,
        homedir: () => '/home/user'
    };
});

test('listClaudeSessions returns correct summed tokens and models', async () => {
    vi.mocked(fs.readdir).mockResolvedValue(['s1.jsonl'] as any);
    
    const lines = [
        JSON.stringify({ type: 'user', timestamp: '2026-04-15T11:00:00Z' }),
        JSON.stringify({ type: 'assistant', timestamp: '2026-04-15T12:00:00Z', message: { model: 'm1', usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 1, cache_read_input_tokens: 2 } } }),
        JSON.stringify({ type: 'assistant', timestamp: '2026-04-15T13:00:00Z', message: { model: 'm2', usage: { input_tokens: 5, output_tokens: 5, cache_creation_input_tokens: 3, cache_read_input_tokens: 4 } } })
    ];
    
    const rl = new EventEmitter() as any;
    rl[Symbol.asyncIterator] = async function* () {
        for (const line of lines) yield line;
    };
    
    vi.mocked(readline.createInterface).mockReturnValue(rl);
    
    const sessions = await listClaudeSessions('/my/project');
    expect(sessions).toHaveLength(1);
    expect(sessions[0].inputTokens).toBe(15);
    expect(sessions[0].outputTokens).toBe(25);
    expect(sessions[0].cacheCreationTokens).toBe(4);
    expect(sessions[0].cacheReadTokens).toBe(6);
    expect(sessions[0].models).toEqual(['m1', 'm2']);
});

test('listClaudeSessions returns empty array if project dir missing', async () => {
    vi.mocked(fs.readdir).mockRejectedValue(new Error('ENOENT'));
    const sessions = await listClaudeSessions('/missing/project');
    expect(sessions).toHaveLength(0);
});

test('listClaudeSessions filters by time window', async () => {
    vi.mocked(fs.readdir).mockResolvedValue(['s1.jsonl', 's2.jsonl'] as any);
    
    const rl1 = new EventEmitter() as any;
    rl1[Symbol.asyncIterator] = async function* () { yield JSON.stringify({ type: 'assistant', timestamp: '2026-04-10T00:00:00Z', message: { usage: { input_tokens: 1 } } }); };
    
    const rl2 = new EventEmitter() as any;
    rl2[Symbol.asyncIterator] = async function* () { yield JSON.stringify({ type: 'assistant', timestamp: '2026-04-14T00:00:00Z', message: { usage: { input_tokens: 1 } } }); };
    
    vi.mocked(readline.createInterface).mockReturnValueOnce(rl1).mockReturnValueOnce(rl2);
    
    const from = new Date('2026-04-12T00:00:00Z');
    const to = new Date('2026-04-15T00:00:00Z');
    const sessions = await listClaudeSessions('/my/project', from, to);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].startTime.toISOString()).toBe('2026-04-14T00:00:00.000Z');
});

test('listClaudeSessions sorts by startTime descending', async () => {
    vi.mocked(fs.readdir).mockResolvedValue(['s1.jsonl', 's2.jsonl'] as any);
    
    const rl1 = new EventEmitter() as any;
    rl1[Symbol.asyncIterator] = async function* () { yield JSON.stringify({ type: 'assistant', timestamp: '2026-04-10T00:00:00Z', message: { usage: { input_tokens: 1 } } }); };
    
    const rl2 = new EventEmitter() as any;
    rl2[Symbol.asyncIterator] = async function* () { yield JSON.stringify({ type: 'assistant', timestamp: '2026-04-14T00:00:00Z', message: { usage: { input_tokens: 1 } } }); };
    
    vi.mocked(readline.createInterface).mockReturnValueOnce(rl1).mockReturnValueOnce(rl2);
    
    const sessions = await listClaudeSessions('/my/project');
    expect(sessions).toHaveLength(2);
    expect(sessions[0].startTime.toISOString()).toBe('2026-04-14T00:00:00.000Z');
    expect(sessions[1].startTime.toISOString()).toBe('2026-04-10T00:00:00.000Z');
});
