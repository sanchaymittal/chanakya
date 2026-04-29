/**
 * LLM judge — opt-in step that grades a run's outcome.
 *
 * Inputs: the run's intent (from `run:created`), the agent-reported summary
 * (from `task_complete`), and the deterministic QualityMetrics. The model
 * returns a verdict, a 0–1 score, and short reasoning.
 *
 * Cheap reasoning model by default (`claude-haiku-4-5`); override via
 * CHANAKYA_JUDGE_MODEL. Requires ANTHROPIC_API_KEY in the environment.
 */

import Anthropic from '@anthropic-ai/sdk'
import type { ChanakayaEvent, QualityMetrics } from '../phoenix'

export interface JudgeResult {
  verdict: 'pass' | 'fail' | 'partial'
  score: number
  reasoning: string
  model: string
}

const DEFAULT_MODEL = 'claude-haiku-4-5-20251001'

const SYSTEM_PROMPT = `You are evaluating whether an autonomous coding agent successfully completed a requested task.

You will receive:
- The user's intent (what they asked for).
- The agent's summary (what the agent reports it did).
- Observed metrics (task outcome, tool calls, errors, run status, duration).

Judge whether the work plausibly satisfies the intent. Be strict about claims the agent makes that conflict with the metrics (e.g. agent says "done" but task_outcome is "failed"). Score 1.0 = clearly satisfies, 0.5 = partial / unclear, 0.0 = clearly does not. Reasoning should be one short paragraph (≤ 3 sentences).

You MUST respond with a JSON object matching the provided schema. No prose outside the JSON.`

const VERDICT_SCHEMA = {
  type: 'object' as const,
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fail', 'partial'] },
    score: { type: 'number' },
    reasoning: { type: 'string' },
  },
  required: ['verdict', 'score', 'reasoning'],
  additionalProperties: false,
}

function buildUserMessage(
  intent: string,
  summary: string,
  metrics: QualityMetrics
): string {
  return [
    `INTENT:\n${intent || '(no intent recorded)'}`,
    '',
    `AGENT SUMMARY:\n${summary || '(no summary recorded)'}`,
    '',
    `OBSERVED METRICS:`,
    `- task outcome: ${metrics.taskOutcome}`,
    `- run status: ${metrics.runStatus || '(none)'}`,
    `- tool calls: ${metrics.toolCalls}`,
    `- tool errors: ${metrics.toolErrors}`,
    `- tool error rate: ${metrics.toolErrorRate.toFixed(2)}`,
    `- duration: ${metrics.durationMs}ms`,
    `- summary length: ${metrics.summaryLength} chars`,
  ].join('\n')
}

/**
 * Run the LLM judge for a single run. Throws when ANTHROPIC_API_KEY is missing
 * (callers should surface a clear error). Other API errors propagate as-is so
 * the caller can decide whether to retry.
 */
export async function runJudge(
  _runId: string,
  events: ChanakayaEvent[],
  metrics: QualityMetrics
): Promise<JudgeResult> {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error(
      'ANTHROPIC_API_KEY is not set — required for `chanakya analysis --judge`'
    )
  }

  const intent = (events.find(e => e.type === 'run:created')?.payload?.intent as string | undefined) ?? ''
  const summary = (events.find(e => e.type === 'task_complete')?.payload?.summary as string | undefined) ?? ''

  const model = process.env.CHANAKYA_JUDGE_MODEL ?? DEFAULT_MODEL
  const client = new Anthropic()

  const response = await client.messages.create({
    model,
    max_tokens: 1024,
    system: [
      { type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } },
    ],
    tools: [
      {
        name: 'verdict',
        description: 'Report your verdict on whether the agent completed the task.',
        input_schema: VERDICT_SCHEMA as Anthropic.Tool.InputSchema,
      },
    ],
    tool_choice: { type: 'tool', name: 'verdict' },
    messages: [
      { role: 'user', content: buildUserMessage(intent, summary, metrics) },
    ],
  })

  const toolUseBlock = response.content.find(
    (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use'
  )
  if (!toolUseBlock) {
    throw new Error('Judge returned no tool_use content')
  }

  let parsed: { verdict: string; score: number; reasoning: string }
  try {
    parsed = toolUseBlock.input as { verdict: string; score: number; reasoning: string }
  } catch (err) {
    throw new Error(`Judge returned invalid tool input: ${JSON.stringify(toolUseBlock.input).slice(0, 200)}`)
  }

  const verdict = parsed.verdict
  if (verdict !== 'pass' && verdict !== 'fail' && verdict !== 'partial') {
    throw new Error(`Judge returned unexpected verdict: ${verdict}`)
  }
  const score = Math.min(1, Math.max(0, Number(parsed.score) || 0))

  return {
    verdict,
    score,
    reasoning: String(parsed.reasoning ?? ''),
    model,
  }
}
