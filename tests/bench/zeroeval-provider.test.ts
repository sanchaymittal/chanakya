import { describe, it, expect, vi } from 'vitest';
import { ZeroevalProvider } from '../../src/bench/zeroeval-provider';

describe('ZeroevalProvider', () => {
  it('should initialize correctly', () => {
    const provider = new ZeroevalProvider({
      name: 'zeroeval',
      baseUrl: 'https://api.zeroeval.com',
      apiKey: 'test-key',
    });
    expect(provider.name).toBe('zeroeval');
  });

  it('should list categories', async () => {
    const provider = new ZeroevalProvider({
      name: 'zeroeval',
      baseUrl: 'https://api.zeroeval.com',
      apiKey: 'test-key',
    });
    const categories = await provider.listCategories();
    expect(categories).toContain('coding');
  });

  it('should implement fetchBenches', async () => {
    const provider = new ZeroevalProvider({
      name: 'zeroeval',
      baseUrl: 'https://api.zeroeval.com',
      apiKey: 'test-key',
    });
    const benches = await provider.fetchBenches(['test-model']);
    expect(Array.isArray(benches)).toBe(true);
  });
});
