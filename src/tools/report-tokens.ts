import { insertTokenUsage } from '../memory/sqlite'
import type { ToolFn } from './index'

export function makeReportTokens(runId: string): ToolFn {
  return async (input) => {
    const { input_tokens, output_tokens, cached_tokens = 0 } = input as {
      input_tokens: number
      output_tokens: number
      cached_tokens?: number
    }
    insertTokenUsage(runId, null, 'harness', { input_tokens, output_tokens, cached_tokens })
    return JSON.stringify({ ok: true })
  }
}
