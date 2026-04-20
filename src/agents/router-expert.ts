import { spawn } from 'node:child_process'
import type { EnrichedModel } from './scorers/types'
import type { Decision } from './decision-cache'

export interface ExpertConfig {
  agent: string
  model: string
  temperature: number
  timeoutMs: number
  fallbacks: { agent: string; model: string }[]
}

type Runner = (cmd: string[], input: string) => Promise<string>

const defaultRunner: Runner = (cmd, input) =>
  new Promise((resolve, reject) => {
    const p = spawn(cmd[0], cmd.slice(1), {
      env: { ...process.env, CHANAKYA_EXPERT_ROUTER: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = '', err = ''
    p.stdout.on('data', d => out += d)
    p.stderr.on('data', d => err += d)
    p.on('close', code => code === 0 ? resolve(out) : reject(new Error(`exit ${code}: ${err}`)))
    p.stdin.end(input)
  })

export async function askExpert(opts: {
  expert: ExpertConfig
  candidates: EnrichedModel[]
  task: { intent?: string; effort?: string; constraints?: unknown }
  runner?: Runner
}): Promise<Decision | null> {
  if (process.env.CHANAKYA_EXPERT_ROUTER === '1') return null
  const run = opts.runner ?? defaultRunner
  const payload = JSON.stringify({ task: opts.task, candidates: opts.candidates.slice(0, 5) })

  const attempts = [
    { agent: opts.expert.agent, model: opts.expert.model },
    ...opts.expert.fallbacks,
  ]
  for (const att of attempts) {
    try {
      const cmd = [
        'chanakya', 'run',
        '--agent', att.agent, '--model', att.model,
        '--skill', 'model-router',
        '--timeout-ms', String(opts.expert.timeoutMs),
      ]
      const stdout = await run(cmd, payload)
      const parsed = JSON.parse(stdout)
      if (!parsed || typeof parsed !== 'object') continue
      const { agent, model, reason } = parsed
      if (!agent || !model) continue
      if (!opts.candidates.some(c => c.agent === agent && c.id === model)) continue
      return { agent, model, reason: String(reason ?? ''), source: 'expert' }
    } catch { /* try next */ }
  }
  return null
}
