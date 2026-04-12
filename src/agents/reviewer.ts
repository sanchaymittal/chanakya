import type { ReasoningProvider } from '../types/provider'
import type { ReviewPacket, WorkOutput, TaskSpec } from '../types/artifacts'

const SYSTEM_PROMPT = `You are a code review agent. Given a task spec and its work output, evaluate whether the work satisfies the acceptance criteria.

Output ONLY a valid JSON object with this shape:
{
  "pass": true|false,
  "issues": ["<issue description>"],
  "suggestions": ["<improvement suggestion>"]
}

Output ONLY the JSON object, no prose.`

export async function review(
  task: TaskSpec,
  output: WorkOutput,
  provider: ReasoningProvider
): Promise<ReviewPacket> {
  const prompt = `## Task Intent
${task.intent}

## Acceptance Criteria
${task.acceptanceCriteria.join('\n')}

## Work Output
Status: ${output.status}
Summary: ${output.summary}
${output.diff ? `\n## Diff\n\`\`\`diff\n${output.diff}\n\`\`\`` : ''}

Review the work and output the JSON review packet.`

  const raw = await provider.complete(prompt, SYSTEM_PROMPT)

  const jsonMatch = raw.match(/\{[\s\S]*\}/)
  if (!jsonMatch) {
    return { pass: false, issues: [`Reviewer returned no JSON: ${raw.slice(0, 200)}`], suggestions: [] }
  }

  try {
    return JSON.parse(jsonMatch[0]) as ReviewPacket
  } catch {
    return { pass: false, issues: [`Reviewer returned invalid JSON: ${raw.slice(0, 200)}`], suggestions: [] }
  }
}
