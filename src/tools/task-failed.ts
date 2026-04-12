import type { ToolFn } from './index'

export const taskFailed: ToolFn = async (input, ctx) => {
  const { reason } = input as { reason: string }
  ctx.session.markFailed(reason)
  return JSON.stringify({ ok: true })
}
