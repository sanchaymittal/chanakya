import { BenchProvider, BenchRecord } from '../bench/types';
import { loadBenchCache, saveBenchCache } from '../bench/cache';

export async function getBenches(provider: BenchProvider, aliases: string[], ttlHours: number): Promise<Record<string, BenchRecord>> {
  const cache = await loadBenchCache();
  const now = Date.now();
  const missing: string[] = [];

  for (const alias of aliases) {
    const cached = cache[alias];
    if (!cached || (now - new Date(cached.fetchedAt).getTime()) > ttlHours * 3600_000) {
      missing.push(alias);
    }
  }

  if (missing.length > 0) {
    const fresh = await provider.fetchBenches(missing);
    for (const record of fresh) {
      cache[record.alias] = record;
    }
    await saveBenchCache(cache);
  }

  return cache;
}
