import crypto from 'node:crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { atomicWriteJson } from './atomic-write';

/**
 * Code-level cache schema version.
 * Increment ONLY for cache-key structural changes (field added/renamed/reordered,
 * encoding changes). Scorer recalibrations or cost-model bumps go through
 * bumpStateVersion() runtime counter, NOT this constant.
 * When changed, invalidates all cached decisions across the fleet.
 */
export const CACHE_SCHEMA_VERSION = 2;

export interface Decision {
  agent: string;
  model: string;
  reason: string;
  source: 'deterministic-fallback';
}

export type DecisionCache = Record<string, { at: string; decision: Decision }>;

/** Scope for state-version operations. All fields optional; omitting means global. */
export interface VersionScope {
  agent?: string;
  model?: string;
  intent?: string;
}

/** Stored state-version file shape */
interface StateVersionStore {
  global: number;
  /** ISO timestamp of last global bump */
  lastBumpedAt: string;
  /** Optional per-scope bump records (informational) */
  scopes: Array<{ scope: VersionScope; bumpedAt: string }>;
}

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
  const home = process.env.CHANAKYA_HOME || path.join(os.homedir(), '.chanakya');
  return path.join(home, 'decision-cache.json');
}

function getStateVersionPath(): string {
  const home = process.env.CHANAKYA_HOME || path.join(os.homedir(), '.chanakya');
  return path.join(home, 'decision-state.json');
}

export async function loadDecisions(): Promise<DecisionCache> {
  try {
    const data = await fs.readFile(getCachePath(), 'utf-8');
    return JSON.parse(data);
  } catch {
    return {};
  }
}

export async function saveDecisions(cache: DecisionCache): Promise<void> {
  await atomicWriteJson(getCachePath(), cache);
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

// ---------------------------------------------------------------------------
// State-version API
// ---------------------------------------------------------------------------

async function loadStateVersion(): Promise<StateVersionStore> {
  try {
    const data = await fs.readFile(getStateVersionPath(), 'utf-8');
    return JSON.parse(data);
  } catch {
    return { global: 0, lastBumpedAt: new Date(0).toISOString(), scopes: [] };
  }
}

async function saveStateVersion(store: StateVersionStore): Promise<void> {
  await atomicWriteJson(getStateVersionPath(), store);
}

/**
 * Returns the current global state-version counter.
 * The `scope` parameter is accepted for API symmetry but the counter is
 * global — per-intent precision is not possible because the cache key uses
 * structured intent categories while task failures carry natural-language
 * intent strings.
 */
export async function getStateVersion(_scope?: VersionScope): Promise<number> {
  const store = await loadStateVersion();
  return store.global;
}

/**
 * Bumps the global state-version counter.
 * `scope` is recorded for informational / telemetry purposes.
 * Returns the new version number.
 */
export async function bumpStateVersion(scope?: VersionScope): Promise<number> {
  const store = await loadStateVersion();
  store.global += 1;
  store.lastBumpedAt = new Date().toISOString();
  if (scope) {
    store.scopes.push({ scope, bumpedAt: store.lastBumpedAt });
    // Keep only the last 50 scope entries to avoid unbounded growth
    if (store.scopes.length > 50) {
      store.scopes = store.scopes.slice(-50);
    }
  }
  await saveStateVersion(store);
  return store.global;
}
