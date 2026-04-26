import fs from 'fs/promises';
import path from 'path';
import os from 'os';

export interface GeminiRunTokens {
  runId: string;
  startTime: Date;
  endTime: Date;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  thoughtTokens: number;
}

export async function readGeminiRunTokens(runId: string): Promise<GeminiRunTokens | null> {
  const tmpDir = path.join(os.homedir(), ".gemini", "tmp")
  // Try the direct path first (runId is exact dir name), then fall back to prefix search
  // for the compound IDs Gemini CLI uses (e.g. "<runId>-<sessionId>").
  let chatsDir = path.join(tmpDir, runId, "chats")
  let files: string[];
  try {
    files = await fs.readdir(chatsDir);
  } catch {
    // Fall back to prefix search
    let entries: string[];
    try {
      entries = await fs.readdir(tmpDir)
    } catch {
      return null;
    }
    const match = entries.find(e => e.startsWith(runId))
    if (!match) return null
    chatsDir = path.join(tmpDir, match, "chats")
    try {
      files = await fs.readdir(chatsDir);
    } catch {
      return null;
    }
  }

  let inputTokens = 0;
  let outputTokens = 0;
  let cachedTokens = 0;
  let thoughtTokens = 0;
  let modelCounts: Record<string, number> = {};
  const MAX_DATE_MS = 8640000000000000;
  const MIN_DATE_MS = 0;
  let startTime = new Date(MAX_DATE_MS);
  let endTime = new Date(MIN_DATE_MS);

  for (const file of files) {
    if (!file.startsWith('session-') || !file.endsWith('.json')) continue;
    
    const content = await fs.readFile(path.join(chatsDir, file), 'utf-8');
    const session = JSON.parse(content);
    
    const sTime = new Date(session.startTime);
    const eTime = new Date(session.lastUpdated);
    if (sTime < startTime) startTime = sTime;
    if (eTime > endTime) endTime = eTime;
    
    for (const msg of session.messages || []) {
      if (msg.type === 'gemini') {
        inputTokens += msg.tokens?.input || 0;
        outputTokens += msg.tokens?.output || 0;
        cachedTokens += msg.tokens?.cached || 0;
        thoughtTokens += msg.tokens?.thoughts || 0;
        
        if (msg.model) {
          modelCounts[msg.model] = (modelCounts[msg.model] || 0) + 1;
        }
      }
    }
  }

  const model = Object.entries(modelCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'unknown';

  return {
    runId,
    startTime: startTime.getTime() === MAX_DATE_MS ? new Date() : startTime,
    endTime: endTime.getTime() === MIN_DATE_MS ? new Date() : endTime,
    model,
    inputTokens,
    outputTokens,
    cachedTokens,
    thoughtTokens
  };
}

export async function listAllGeminiRuns(since?: Date): Promise<GeminiRunTokens[]> {
  const tmpDir = path.join(os.homedir(), '.gemini', 'tmp');
  let runs;
  try {
    runs = await fs.readdir(tmpDir);
  } catch {
    return [];
  }

  const results: GeminiRunTokens[] = [];
  for (const runId of runs) {
    const tokens = await readGeminiRunTokens(runId);
    if (tokens && (!since || tokens.startTime.getTime() >= since.getTime())) {
      results.push(tokens);
    }
  }

  return results.sort((a, b) => b.startTime.getTime() - a.startTime.getTime());
}
