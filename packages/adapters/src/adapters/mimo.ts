/**
 * Mimo adapter — wraps MiMo-Code in-process by spawning a local mimo server and
 * communicating with it using the OpenCode client with custom headers.
 *
 * Since MiMo-Code is a fork of OpenCode, we share the same API endpoints and
 * event protocol. The main differences are the binary name, configuration
 * directory (.mimocode vs .opencode), env vars (MIMOCODE_ prefix), and the
 * headers required to route requests.
 */

import type { AgentAdapter, AgentAdapterStartArgs, AgentEvent } from '../adapter.js'
import {
  permissionGates,
  translateEvent,
  buildSessionUsageFromAssistantMessage,
  classifyOpencodeError,
  classifyOpencodeTypedError,
} from './opencode.js'
import launch from 'cross-spawn'
import * as path from 'node:path'
import * as os from 'node:os'
import { type ChildProcess, spawnSync } from 'node:child_process'

export interface MimoAdapterOptions {
  permissionMode?: 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions'
}

const DEFAULT_SUPPORTED_MODELS = [
  'mimo/mimo-auto',
  'mimo/mimo-v2.5-pro',
  'xiaomimimo/mimo-v2-flash',
] as const

/**
 * Force stop a child process, handling platform quirks.
 */
function stop(proc: ChildProcess) {
  if (proc.exitCode !== null || proc.signalCode !== null) return
  if (process.platform === 'win32' && proc.pid) {
    const out = spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true })
    if (!out.error && out.status === 0) return
  }
  proc.kill()
}

/**
 * Bind process cleanup to an AbortSignal.
 */
function bindAbort(proc: ChildProcess, signal?: AbortSignal, onAbort?: () => void) {
  if (!signal) return () => {}
  const abort = () => {
    clear()
    stop(proc)
    onAbort?.()
  }
  const clear = () => {
    signal.removeEventListener('abort', abort)
    proc.off('exit', clear)
    proc.off('error', clear)
  }
  signal.addEventListener('abort', abort, { once: true })
  proc.on('exit', clear)
  proc.on('error', clear)
  if (signal.aborted) abort()
  return clear
}

interface MimoServerOptions {
  hostname?: string
  port?: number
  signal?: AbortSignal
  timeout?: number
  config?: any
}

/**
 * Boot a local mimo server on a free port.
 */
async function createMimoServer(options?: MimoServerOptions) {
  const opts = Object.assign(
    {
      hostname: '127.0.0.1',
      // Port 0 lets the OS pick a free ephemeral port on each boot, preventing
      // bind failures when multiple mimo dispatches run concurrently. The actual
      // bound URL is parsed from stdout (regex on "listening on <url>").
      port: 0,
      timeout: 5000,
    },
    options ?? {},
  )

  const args = ['serve', `--hostname=${opts.hostname}`, `--port=${opts.port}`]
  if (opts.config?.logLevel) args.push(`--log-level=${opts.config.logLevel}`)

  const binaryPath = process.env.MIMOCODE_BIN_PATH || 'mimo'

  const proc = launch(binaryPath, args, {
    env: {
      ...process.env,
      MIMOCODE_CONFIG_CONTENT: JSON.stringify(opts.config ?? {}),
      OPENCODE_CONFIG_CONTENT: JSON.stringify(opts.config ?? {}),
      MIMOCODE_HOME: process.env.MIMOCODE_HOME || path.join(os.homedir(), '.mimocode'),
    },
  })
  let clear = () => {}

  const url = await new Promise<string>((resolve, reject) => {
    const id = setTimeout(() => {
      clear()
      stop(proc)
      reject(new Error(`Timeout waiting for mimo server to start after ${opts.timeout}ms`))
    }, opts.timeout)
    let output = ''
    let resolved = false
    proc.stdout?.on('data', (chunk: Buffer | string) => {
      if (resolved) return
      output += chunk.toString()
      const lines = output.split('\n')
      for (const line of lines) {
        if (line.startsWith('mimocode server listening') || line.startsWith('opencode server listening')) {
          const match = line.match(/on\s+(https?:\/\/[^\s]+)/)
          if (!match) {
            clear()
            stop(proc)
            clearTimeout(id)
            reject(new Error(`Failed to parse mimo server url from output: ${line}`))
            return
          }
          clearTimeout(id)
          resolved = true
          resolve(match[1]!)
          return
        }
      }
    })
    proc.stderr?.on('data', (chunk: Buffer | string) => {
      output += chunk.toString()
    })
    proc.on('exit', (code: number | null) => {
      clearTimeout(id)
      let msg = `MiMo server exited with code ${code}`
      if (output.trim()) {
        msg += `\nServer output: ${output}`
      }
      reject(new Error(msg))
    })
    proc.on('error', (error: Error) => {
      clearTimeout(id)
      reject(error)
    })
    clear = bindAbort(proc, opts.signal, () => {
      clearTimeout(id)
      reject(opts.signal?.reason)
    })
  })

  return {
    url,
    close() {
      clear()
      stop(proc)
    },
  }
}

export class MimoAgentAdapter implements AgentAdapter {
  readonly name = 'mimo' as const

  private _abort: AbortController | null = null
  private _client: any | null = null
  private _sessionId: string | null = null

  constructor(private readonly _options: MimoAdapterOptions = {}) {}

  supportedModels(): readonly string[] {
    return DEFAULT_SUPPORTED_MODELS
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    const ac = new AbortController()
    this._abort = ac
    this._client = null
    this._sessionId = null
    const sessionStartMs = Date.now()

    const _abortHandler = () => ac.abort()
    if (args.signal?.aborted) {
      ac.abort()
    } else {
      args.signal?.addEventListener('abort', _abortHandler, { once: true })
    }

    yield { type: 'agent_init_started' }

    let sdk: typeof import('@opencode-ai/sdk')
    try {
      sdk = await import('@opencode-ai/sdk')
    } catch (err: any) {
      yield {
        type: 'agent_init_failed',
        reason: `Failed to load @opencode-ai/sdk: ${err instanceof Error ? err.message : String(err)}`,
      }
      return
    }

    let yieldedTerminal = false
    const seenCallIds = new Set<string>()
    const emittedTextByPartId = new Map<string, string>()
    let lastAssistant: any | null = null
    const textByPartId = new Map<string, string>()
    const partOrderByMessageId = new Map<string, string[]>()
    let lastAssistantMessageId: string | null = null
    let server: { url: string; close(): void } | null = null

    try {
      server = await createMimoServer({
        signal: ac.signal,
        config: {
          permission: permissionGates(this._options.permissionMode),
        },
      })

      const client: any = sdk.createOpencodeClient({
        baseUrl: server.url,
        directory: args.cwd,
        headers: {
          'x-mimocode-directory': encodeURIComponent(args.cwd),
        },
      } as any)
      this._client = client

      const sessionResult = await client.session.create({})
      const sid: string | undefined = sessionResult?.data?.id ?? sessionResult?.id
      if (!sid) throw new Error('session.create() did not return a session id')
      this._sessionId = sid

      const { stream: eventStream } = await client.event.subscribe()
      const it: AsyncIterator<any> = (eventStream as AsyncIterable<any>)[Symbol.asyncIterator]()
      const firstEvtPromise = it.next()
      // Captured to suppress unhandled-rejection warning; actual error surfaces at the await site.
      firstEvtPromise.catch(() => {})

      const modelStr = args.model ?? 'mimo/mimo-auto'
      const slashIdx = modelStr.indexOf('/')
      if (slashIdx < 0) {
        throw new Error(`Invalid model id "${modelStr}" — expected <provider>/<model>`)
      }
      const providerID = modelStr.slice(0, slashIdx)
      const modelID = modelStr.slice(slashIdx + 1)

      await client.session.promptAsync({
        path: { id: sid },
        body: {
          model: { providerID, modelID },
          agent: 'build',
          parts: [{ type: 'text', text: args.intent }],
        },
      })

      yield { type: 'agent_init_ok' }

      let cur: IteratorResult<any>
      try {
        cur = await firstEvtPromise
      } catch (err) {
        yieldedTerminal = true
        yield {
          type: 'error',
          kind: 'unknown',
          message: err instanceof Error ? err.message : String(err),
          retryable: true,
        }
        return
      }

      while (!cur.done) {
        if (ac.signal.aborted) {
          if (!yieldedTerminal) {
            yieldedTerminal = true
            if (lastAssistant !== null) {
              const usageEvt = buildSessionUsageFromAssistantMessage(lastAssistant, sessionStartMs)
              if (usageEvt !== null) yield usageEvt
            }
            yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
          }
          break
        }

        if (cur.value?.properties?.sessionID === sid) {
          if (
            cur.value.type === 'message.updated' &&
            cur.value.properties.info?.role === 'assistant'
          ) {
            lastAssistant = cur.value.properties.info
            lastAssistantMessageId = cur.value.properties.info.id ?? null
          }

          if (
            cur.value.type === 'message.part.updated' &&
            cur.value.properties.part?.type === 'text'
          ) {
            const p = cur.value.properties.part
            textByPartId.set(p.id, String(p.text ?? ''))
            if (!partOrderByMessageId.has(p.messageID)) {
              partOrderByMessageId.set(p.messageID, [])
            }
            const order = partOrderByMessageId.get(p.messageID)!
            if (!order.includes(p.id)) order.push(p.id)
          }
        }

        const outEvents = translateEvent(cur.value, sid, seenCallIds, emittedTextByPartId)
        for (const out of outEvents) {
          if (out.type === 'done' && ac.signal.aborted) {
            yieldedTerminal = true
            if (lastAssistant !== null) {
              const usageEvt = buildSessionUsageFromAssistantMessage(lastAssistant, sessionStartMs)
              if (usageEvt !== null) yield usageEvt
            }
            yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
            break
          }

          if (out.type === 'done' && !ac.signal.aborted) {
            if (lastAssistant !== null) {
              const usageEvt = buildSessionUsageFromAssistantMessage(lastAssistant, sessionStartMs)
              if (usageEvt !== null) {
                yield usageEvt
              }
            }

            const pids = lastAssistantMessageId
              ? (partOrderByMessageId.get(lastAssistantMessageId) ?? [])
              : []
            const summary = pids.map(pid => textByPartId.get(pid) ?? '').join('').trim()

            yieldedTerminal = true
            yield { type: 'done', summary }
            break
          }

          if (out.type === 'error' && lastAssistant !== null) {
            const usageEvt = buildSessionUsageFromAssistantMessage(lastAssistant, sessionStartMs)
            if (usageEvt !== null) yield usageEvt
          }
          yieldedTerminal ||= out.type === 'done' || out.type === 'error'
          yield out
          if (yieldedTerminal) break
        }
        if (yieldedTerminal) break

        try {
          cur = await it.next()
        } catch (err) {
          if (!yieldedTerminal) {
            yieldedTerminal = true
            if (lastAssistant !== null) {
              const usageEvt = buildSessionUsageFromAssistantMessage(lastAssistant, sessionStartMs)
              if (usageEvt !== null) yield usageEvt
            }
            yield ac.signal.aborted
              ? { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
              : classifyOpencodeError(err)
          }
          break
        }
      }

      if (!yieldedTerminal && cur.done) {
        yieldedTerminal = true
        yield {
          type: 'error',
          kind: 'unknown',
          message: 'mimo SSE stream ended without a terminal event',
          retryable: true,
        }
      }
    } catch (err: unknown) {
      if (!yieldedTerminal) {
        const msg = err instanceof Error ? err.message : String(err)
        if (ac.signal.aborted) {
          if (lastAssistant !== null) {
            const usageEvt = buildSessionUsageFromAssistantMessage(lastAssistant, sessionStartMs)
            if (usageEvt !== null) yield usageEvt
          }
          yield { type: 'error', kind: 'unknown', message: 'cancelled', retryable: false }
        } else if (this._sessionId === null) {
          yield { type: 'agent_init_failed', reason: msg }
        } else {
          const typedNames = [
            'ProviderAuthError', 'MessageOutputLengthError', 'MessageAbortedError',
            'ApiError', 'APIError', 'UnknownError',
          ]
          const errAny = err as any
          if (errAny?.name && typedNames.includes(errAny.name)) {
            yield classifyOpencodeTypedError(errAny)
          } else {
            yield { type: 'error', kind: 'unknown', message: msg, retryable: false }
          }
        }
      }
    } finally {
      args.signal?.removeEventListener('abort', _abortHandler)
      if (server) {
        try { server.close() } catch { /* ignore double-close */ }
        server = null
      }
      this._client = null
      this._sessionId = null
    }
  }

  async cancel(): Promise<void> {
    if (this._client && this._sessionId) {
      await (this._client as any)
        .session.abort({ path: { id: this._sessionId } })
        .catch((err: unknown) => console.error('[mimo] session.abort failed:', err))
    }
    this._abort?.abort()
  }
}
