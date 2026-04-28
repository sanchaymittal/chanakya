/**
 * Phoenix OTel observability adapter for chanakya.
 * Exports events as OpenInference-compliant OTel spans to Arize Phoenix.
 */
export { buildRunSpan, computeQualityMetrics } from './eventToSpan'
export type { ChanakayaEvent, SpanData, TokenCounts, QualityMetrics } from './eventToSpan'
export { exportSpanTree, flushProvider, shutdownProvider, DEFAULT_ENDPOINT } from './exporter'
export { startTailer } from './tailer'
export type { TailerOptions } from './tailer'
