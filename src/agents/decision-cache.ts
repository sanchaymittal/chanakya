import crypto from 'node:crypto';

export interface Decision {
  agent: string;
  model: string;
  reason: string;
  source: 'expert' | 'deterministic-fallback';
}

export type DecisionCache = Record<string, { at: string; decision: Decision }>;

export function hashContext(obj: unknown): string {
  const canonical = JSON.stringify(obj, (key, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
    }
    return value;
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function getCachePath(): string {
  const home = process.env.CHANAKYA_HOME || require('node:path').join(require('node:os').homedir(), '.chanakya');
  return require('node:path').join(home, 'decision-cache.json');
}

export async function loadDecisions(): Promise<DecisionCache> {
  try {
    const data = await require('node:fs/promises').readFile(getCachePath(), 'utf-8');
    return JSON.parse(data);
  } catch {
    return {};
  }
}

export async function saveDecisions(cache: DecisionCache): Promise<void> {
  const p = getCachePath();
  await require('node:fs/promises').mkdir(require('node:path').dirname(p), { recursive: true });
  await require('node:fs/promises').writeFile(p, JSON.stringify(cache, null, 2));
}

export async function putDecision(key: string, decision: Decision): Promise<void> {
  const cache = await loadDecisions();
  cache[key] = { at: new Date().toISOString(), decision };
  await saveDecisions(cache);
}

export async function getFreshDecision(key: string, ttlHours: number): Promise<Decision | null> {
  const cache = await loadDecisions();
  const entry = cache[key];
  if (!entry) return null;
  const age = (Date.now() - new Date(entry.at).getTime()) / (1000 * 60 * 60);
  if (age > ttlHours) return null;
  return entry.decision;
}
