import { vi, describe, it, expect, beforeEach } from 'vitest';
import { usageCommand } from '../../src/cli/commands/usage.js';
import * as geminiAdapter from '../../src/adapters/gemini-adapter.js';
import * as claudeAdapter from '../../src/adapters/claude-adapter.js';

vi.mock('../../src/adapters/gemini-adapter.js');
vi.mock('../../src/adapters/claude-adapter.js');

describe('usage command', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders gemini section with correct token formatting', async () => {
    vi.mocked(geminiAdapter.listAllGeminiRuns).mockResolvedValue([{
      runId: '01234567-89ab-cdef-0123-456789abcdef',
      startTime: new Date('2026-04-14'),
      model: 'gemini-2.5-flash',
      inputTokens: 1500000,
      outputTokens: 17000,
      cachedTokens: 1400000,
      thoughtTokens: 0
    }] as any);
    vi.mocked(claudeAdapter.listClaudeSessions).mockResolvedValue([]);

    const cmd = usageCommand();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    
    await cmd.parseAsync(['node', 'usage']);
    
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('Run 01234567  2026-04-14  gemini-2.5-flash  in:1.5M  out:17.0K  cached:1.4M'));
  });

  it('renders claude section with correct token formatting', async () => {
    vi.mocked(geminiAdapter.listAllGeminiRuns).mockResolvedValue([]);
    vi.mocked(claudeAdapter.listClaudeSessions).mockResolvedValue([{
      sessionId: 'fedcba98-7654-3210-fedc-ba9876543210',
      startTime: new Date('2026-04-15'),
      inputTokens: 45000,
      outputTokens: 12000,
      cacheCreationTokens: 890000,
      cacheReadTokens: 1200000
    }] as any);

    const cmd = usageCommand();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    
    await cmd.parseAsync(['node', 'usage']);
    
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('Session fedcba98  2026-04-15  in:45.0K  out:12.0K  cache_create:890.0K  cache_read:1.2M'));
  });

  it('json outputs valid JSON with correct structure', async () => {
    vi.mocked(geminiAdapter.listAllGeminiRuns).mockResolvedValue([{ runId: 'g1' }] as any);
    vi.mocked(claudeAdapter.listClaudeSessions).mockResolvedValue([{ sessionId: 'c1' }] as any);

    const cmd = usageCommand();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    
    await cmd.parseAsync(['node', 'usage', '--json']);
    
    const output = JSON.parse(spy.mock.calls[0][0]);
    expect(output.gemini).toBeDefined();
    expect(output.claude).toBeDefined();
  });
});
