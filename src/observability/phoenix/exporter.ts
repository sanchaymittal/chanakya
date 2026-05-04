/**
 * exporter.ts
 * Wraps the OTel OTLP HTTP exporter targeting Arize Phoenix.
 *
 * Phoenix defaults:
 *   UI + OTLP HTTP: http://localhost:6006
 *   OTLP gRPC:      grpc://localhost:4317
 *
 * Override via PHOENIX_OTLP_ENDPOINT env var.
 */

import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base'
import { trace, ROOT_CONTEXT, SpanKind, SpanContext } from '@opentelemetry/api'
import type { SpanData } from './eventToSpan'
import { version as pkgVersion } from '../../../package.json'

export const DEFAULT_ENDPOINT = 'http://localhost:6006/v1/traces'

function getEndpoint(): string {
  return process.env.PHOENIX_OTLP_ENDPOINT ?? DEFAULT_ENDPOINT
}

let _provider: NodeTracerProvider | null = null

export function getProvider(): NodeTracerProvider {
  if (_provider) return _provider

  const endpoint = getEndpoint()
  const exporter = new OTLPTraceExporter({ url: endpoint })

  _provider = new NodeTracerProvider({
    resource: resourceFromAttributes({
      'service.name': 'chanakya',
      'service.version': pkgVersion,
    }),
    spanProcessors: [new SimpleSpanProcessor(exporter)],
  })

  _provider.register()
  return _provider
}

export async function flushProvider(): Promise<void> {
  if (_provider) {
    await _provider.forceFlush()
  }
}

export async function shutdownProvider(): Promise<void> {
  if (_provider) {
    await _provider.shutdown()
    _provider = null
  }
}

/**
 * Export a tree of SpanData to Phoenix via OTel SDK.
 * Walks the tree depth-first, creating real OTel spans that reference each other.
 */
export function exportSpanTree(root: SpanData): void {
  const provider = getProvider()
  const tracer = provider.getTracer('chanakya-observability', pkgVersion)

  exportSpanNode(tracer, root, undefined)
}

function exportSpanNode(
  tracer: ReturnType<NodeTracerProvider['getTracer']>,
  node: SpanData,
  parentSpanContext: SpanContext | undefined
): void {
  const startTime = new Date(node.startTime).getTime()
  const endTime = node.endTime ? new Date(node.endTime).getTime() : Date.now()

  const ctx = parentSpanContext
    ? trace.setSpanContext(ROOT_CONTEXT, parentSpanContext)
    : ROOT_CONTEXT

  const span = tracer.startSpan(
    node.name,
    {
      startTime,
      kind: SpanKind.INTERNAL,
      attributes: node.attributes,
    },
    ctx
  )

  // Add span events (state transitions)
  for (const ev of node.events) {
    span.addEvent(ev.name, ev.attributes ?? {}, new Date(ev.ts).getTime())
  }

  span.end(endTime)

  const spanCtx = span.spanContext()

  // Recurse into children
  for (const child of node.children) {
    exportSpanNode(tracer, child, spanCtx)
  }
}
