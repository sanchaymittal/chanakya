import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hashContext, putDecision, getFreshDecision, type Decision } from '../../src/agents/decision-cache';

describe('decision-cache', () => {
  let home: string;
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'chanakya-test-'));
    process.env.CHANAKYA_HOME = home;
  });
  afterEach(async () => {
    delete process.env.CHANAKYA_HOME;
    await fs.rm(home, { recursive: true, force: true });
  });

  it('generates stable hash for context', () => {
    const ctx1 = { intent: 'coding', effort: 'medium' };
    const ctx2 = { effort: 'medium', intent: 'coding' };
    expect(hashContext(ctx1)).toBe(hashContext(ctx2));
  });

  it('caches and retrieves decision inside TTL', async () => {
    const key = 'test-key';
    const d: Decision = { agent: 'a', model: 'm', reason: 'r', source: 'deterministic-fallback' };
    await putDecision(key, d);
    const retrieved = await getFreshDecision(key, 1);
    expect(retrieved).toEqual(d);
  });

  it('returns null after TTL', async () => {
    const key = 'test-key';
    const d: Decision = { agent: 'a', model: 'm', reason: 'r', source: 'deterministic-fallback' };
    await putDecision(key, d);
    
    // Manually modify file date to be old
    const cachePath = path.join(home, 'decision-cache.json');
    const content = JSON.parse(await fs.readFile(cachePath, 'utf-8'));
    content[key].at = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(); // 25h ago
    await fs.writeFile(cachePath, JSON.stringify(content));

    const retrieved = await getFreshDecision(key, 24);
    expect(retrieved).toBeNull();
  });
});
