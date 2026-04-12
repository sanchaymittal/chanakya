import type { ToolFn } from './index'

export const taskComplete: ToolFn = async (input, ctx) => {
  const { summary } = input as { summary: string }
  ctx.session.markComplete(summary)
  return 'ok'
}
