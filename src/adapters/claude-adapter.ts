import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { createReadStream } from 'fs';
import * as readline from 'readline';

export interface ClaudeSessionTokens {
  sessionId: string;
  startTime: Date;
  endTime: Date;
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  models: string[];
}

export async function listClaudeSessions(projectRoot: string, since?: Date): Promise<ClaudeSessionTokens[]>;
export async function listClaudeSessions(projectRoot: string, from: Date, to: Date): Promise<ClaudeSessionTokens[]>;
export async function listClaudeSessions(projectRoot: string, fromOrSince?: Date, to?: Date): Promise<ClaudeSessionTokens[]> {
  const projectHash = projectRoot.replace(/\//g, '-');
  const dir = path.join(os.homedir(), '.claude', 'projects', projectHash);
  
  let files;
  try {
    files = await fs.readdir(dir);
  } catch {
    return [];
  }

  const sessions: ClaudeSessionTokens[] = [];
  for (const file of files) {
    if (!file.endsWith('.jsonl')) continue;
    
    const filePath = path.join(dir, file);
    const rl = readline.createInterface({
      input: createReadStream(filePath),
      crlfDelay: Infinity
    });

    let inputTokens = 0;
    let outputTokens = 0;
    let cacheCreationTokens = 0;
    let cacheReadTokens = 0;
    let startTime = new Date(8640000000000000);
    let endTime = new Date(0);
    let hasUsage = false;
    let models = new Set<string>();
    const MAX_DATE_MS = 8640000000000000;
    const MIN_DATE_MS = 0;

    for await (const line of rl as any) {
      try {
        const obj = JSON.parse(line);
        if (obj.type === 'assistant' && obj.message?.usage) {
          hasUsage = true;
          inputTokens += obj.message.usage.input_tokens || 0;
          outputTokens += obj.message.usage.output_tokens || 0;
          cacheCreationTokens += obj.message.usage.cache_creation_input_tokens || 0;
          cacheReadTokens += obj.message.usage.cache_read_input_tokens || 0;
          
          if (obj.message.model) models.add(obj.message.model);
          
          const ts = new Date(obj.timestamp);
          if (ts < startTime) startTime = ts;
          if (ts > endTime) endTime = ts;
        }
      } catch {}
    }

    if (hasUsage) {
      const finalStartTime = startTime.getTime() === MAX_DATE_MS ? new Date() : startTime;
      const finalEndTime = endTime.getTime() === MIN_DATE_MS ? new Date() : endTime;
      
      let matches = false;
      if (to) {
        matches = finalStartTime >= fromOrSince! && finalStartTime <= to;
      } else if (fromOrSince) {
        matches = finalStartTime >= fromOrSince;
      } else {
        matches = true;
      }

      if (matches) {
        sessions.push({
          sessionId: file.replace('.jsonl', ''),
          startTime: finalStartTime,
          endTime: finalEndTime,
          inputTokens,
          outputTokens,
          cacheCreationTokens,
          cacheReadTokens,
          models: Array.from(models)
        });
      }
    }
  }

  return sessions.sort((a, b) => b.startTime.getTime() - a.startTime.getTime());
}
