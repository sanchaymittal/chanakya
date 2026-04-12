import type { ReasoningProvider } from '../types/provider'
import type { LearningPacket } from '../types/artifacts'
import { summarize } from '../memory/mempalace'

const SYSTEM_PROMPT = `You are a memory curator agent. Given a run's event log, summarize what was learned.

Output ONLY a valid JSON object with this shape:
{
  "summary": "<one paragraph summary>",
  "mistakes": ["<mistake made>"],
  "optimizations": ["<optimization found>"],
  "patterns": ["<reusable pattern discovered>"]
}

Output ONLY the JSON object, no prose.`

export async function curate(runId: string, intent: string, provider: ReasoningProvider): Promise<LearningPacket> {
  const events = summarize(runId, 50)

  const prompt = `## Original Intent
${intent}

## Run Events
${events.map(e => `[${e.ts}] ${e.type}: ${JSON.stringify(e.payload)}`).join('\n')}

Summarize learnings from this run as a JSON learning packet.`

  const raw = await provider.complete(prompt, SYSTEM_PROMPT)

  const jsonMatch = raw.match(/\{[\s\S]*\}/)
  if (!jsonMatch) {
    return { summary: `Run completed: ${intent}`, mistakes: [], optimizations: [], patterns: [] }
  }

  try {
    return JSON.parse(jsonMatch[0]) as LearningPacket
  } catch {
    return { summary: `Run completed: ${intent}`, mistakes: [], optimizations: [], patterns: [] }
  }
}
