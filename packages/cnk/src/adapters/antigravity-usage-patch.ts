/**
 * Antigravity usage patch — idempotent property-patch on _raw.callRawInference.
 *
 * AG's GetModelResponse RPC returns only {response} with no usage/tokens/usageMetadata
 * fields. This module wraps callRawInference (the actual LLM call inside agent.js)
 * to accumulate character counts per dispatch context, which the adapter then
 * converts to estimated token counts at emission time.
 *
 * See the cost-parity spec §4.2/§4.3 for design rationale.
 */

const INSTALLED = Symbol.for('cnk.antigravity.usage-patch')

export interface Accumulator {
  inputChars: number
  outputChars: number
  turns: number
}

// Per-dispatch accumulator keyed by the ctx object the adapter creates per start() call.
// WeakMap: GCs entries when ctx is dropped even if detachAccumulator is not called.
const accs = new WeakMap<object, Accumulator>()

type RawMod = {
  callRawInference: (
    ctx: object,
    messages: unknown[],
    modelEnum: number,
    tools: unknown,
  ) => Promise<{ content?: unknown; toolCalls?: unknown[] }>
  [key: symbol]: boolean
}

/**
 * Install the counting wrapper on rawMod.callRawInference.
 * Idempotent per process — guarded by Symbol.for('cnk.antigravity.usage-patch').
 * Early-returns if typeof rawMod.callRawInference !== 'function'.
 */
export function installUsagePatch(rawMod: RawMod): void {
  if (typeof rawMod.callRawInference !== 'function') return
  if (rawMod[INSTALLED]) return

  const original = rawMod.callRawInference

  rawMod.callRawInference = async function patchedCallRawInference(
    this: unknown,
    ctx: object,
    messages: unknown[],
    modelEnum: number,
    tools: unknown,
  ) {
    const acc = accs.get(ctx)

    if (acc) {
      acc.turns++
      // Count all message content + tool_calls history chars (system + user +
      // prior assistant content + assistant tool_calls + tool observations).
      for (const m of messages) {
        const msg = m as { content?: unknown; toolCalls?: unknown; tool_calls?: unknown }
        const content = msg.content
        if (typeof content === 'string') {
          acc.inputChars += content.length
        } else if (content != null) {
          // Multimodal blocks / structured content — JSON-encode for char count.
          acc.inputChars += JSON.stringify(content).length
        }
        // AG agent.js pushes tool_calls (snake_case) into assistant message
        // history (agent.js:62). Earlier-turn tool calls re-enter as input on
        // subsequent turns; count both case spellings defensively.
        const tc = msg.toolCalls ?? msg.tool_calls
        if (tc != null) {
          acc.inputChars += JSON.stringify(tc).length
        }
      }
      // Count tool definitions sent with this request
      if (tools != null) {
        acc.inputChars += JSON.stringify(tools).length
      }
    }

    // Use .call(this, ...) so future AG callers using .call/.apply preserve
    // their intended `this` context instead of being silently overridden.
    const result = await original.call(this, ctx, messages, modelEnum, tools)

    if (acc) {
      if (typeof result.content === 'string') {
        acc.outputChars += result.content.length
      } else if (result.content != null) {
        acc.outputChars += JSON.stringify(result.content).length
      }
      if (Array.isArray(result.toolCalls) && result.toolCalls.length > 0) {
        acc.outputChars += JSON.stringify(result.toolCalls).length
      }
    }

    return result
  }

  rawMod[INSTALLED] = true
}

/**
 * Register a fresh accumulator for the given ctx object.
 * Must be called before runAgent starts (so the first callRawInference finds it).
 */
export function attachAccumulator(ctx: object): Accumulator {
  const acc: Accumulator = { inputChars: 0, outputChars: 0, turns: 0 }
  accs.set(ctx, acc)
  return acc
}

/**
 * Return a readonly snapshot of the accumulator for the given ctx.
 * Returns undefined if no accumulator is attached (init-fail path).
 */
export function readAccumulator(ctx: object): Readonly<Accumulator> | undefined {
  return accs.get(ctx)
}

/**
 * Remove the accumulator entry. Belt-and-suspenders cleanup — WeakMap GCs
 * entries when ctx is dropped, but explicit detach avoids any lingering ref.
 */
export function detachAccumulator(ctx: object): void {
  accs.delete(ctx)
}
