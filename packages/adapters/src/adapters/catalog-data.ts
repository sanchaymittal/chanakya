// AUTO-GENERATED model catalog data. Maintained by the `cnk catalog` command.
//
// To update: run `cnk catalog` to print the current catalog, assign the latest
// models per adapter to effort tiers, then `cnk catalog --set <json>` to
// regenerate this file. Run `npm run build` afterwards — the built-in catalog
// is compiled into dist, so the change does not take effect until rebuilt.
//
// Hand edits are allowed but may be overwritten by the next `cnk catalog --set`.
import type { AdapterName } from './index.js'
import type { AdapterModelCatalogEntry } from './catalog.js'

/**
 * Built-in model catalog for cnk dispatch-time routing.
 *
 * This is the canonical, in-code default. It can be overridden at runtime by a
 * JSON file (see {@link loadCatalogOverride}) so operators can patch model
 * drift without forking the source. Resolver functions read the *merged*
 * catalog via {@link getAdapterModelCatalog}, never this constant directly.
 *
 * Antigravity CLI is the preferred Google-backed subagent path now that Gemini
 * CLI is transitioning out of consumer support. Other adapters keep
 * deterministic defaults for callers that still pin them.
 */
export const BUILTIN_ADAPTER_MODEL_CATALOG: Record<AdapterName, AdapterModelCatalogEntry> = {
  aider: {
    defaultModel: 'configured',
    models: [
      { id: 'configured', effort: 'low' },
      { id: 'configured', effort: 'medium' },
      { id: 'gpt-5', effort: 'high', autoSelect: false },
    ],
  },
  amp: {
    defaultModel: 'configured',
    models: [
      { id: 'configured', effort: 'low' },
      { id: 'configured', effort: 'medium' },
      { id: 'configured', effort: 'high' },
    ],
  },
  antigravity: {
    defaultModel: 'auto',
    models: [
      { id: 'auto', effort: 'low' },
      { id: 'auto', effort: 'medium' },
      { id: 'auto', effort: 'high' },
      { id: 'auto', effort: 'xhigh' },
      { id: 'auto', effort: 'max' },
    ],
  },
  auggie: {
    defaultModel: 'configured',
    models: [
      { id: 'configured', effort: 'low' },
      { id: 'configured', effort: 'medium' },
      { id: 'sonnet', effort: 'high', autoSelect: false },
    ],
  },
  'claude-code': {
    defaultModel: 'claude-sonnet-4-6',
    models: [
      { id: 'claude-haiku-4-5-20251001', effort: 'low' },
      { id: 'claude-sonnet-4-6', effort: 'medium' },
      { id: 'claude-opus-4-6', effort: 'xhigh' },
    ],
  },
  codex: {
    defaultModel: 'gpt-5.5',
    models: [
      { id: 'gpt-4o', effort: 'low' },
      { id: 'gpt-4.1', effort: 'medium' },
      { id: 'gpt-5', effort: 'high' },
      { id: 'gpt-5.4', effort: 'xhigh' },
      { id: 'gpt-5.5', effort: 'max' },
      { id: 'o3', effort: 'max', autoSelect: false },
    ],
  },
  cursor: {
    defaultModel: 'auto',
    models: [
      { id: 'auto', effort: 'low' },
      { id: 'auto', effort: 'medium' },
      { id: 'gpt-5', effort: 'high', autoSelect: false },
    ],
  },
  gemini: {
    defaultModel: 'gemini-2.5-flash',
    models: [
      { id: 'gemini-2.5-flash', effort: 'low' },
      { id: 'gemini-2.5-flash', effort: 'medium' },
      { id: 'gemini-2.5-pro', effort: 'high' },
      { id: 'gemini-2.5-pro', effort: 'xhigh' },
      { id: 'gemini-3.5-flash', effort: 'low', autoSelect: false },
      { id: 'gemini-3.5-pro', effort: 'high', autoSelect: false },
    ],
  },
  goose: {
    defaultModel: 'configured',
    models: [
      { id: 'configured', effort: 'low' },
      { id: 'configured', effort: 'medium' },
      { id: 'claude-4-sonnet', effort: 'high', autoSelect: false },
    ],
  },
  mimo: {
    defaultModel: 'mimo/mimo-auto',
    models: [
      { id: 'mimo/mimo-auto', effort: 'low' },
      { id: 'mimo/mimo-auto', effort: 'medium' },
      { id: 'mimo/mimo-v2.5-pro', effort: 'high' },
      { id: 'mimo/mimo-v2.5-pro', effort: 'xhigh' },
      { id: 'mimo/mimo-v2.5-pro', effort: 'max' },
      { id: 'xiaomimimo/mimo-v2-flash', effort: 'low', autoSelect: false },
    ],
  },
  mock: {
    models: [],
  },
  opencode: {
    defaultModel: 'opencode/nemotron-3-super-free',
    models: [
      { id: 'opencode/nemotron-3-super-free', effort: 'low' },
      { id: 'opencode/deepseek-v4-flash-free', effort: 'medium', autoSelect: false },
      { id: 'opencode/minimax-m2.7', effort: 'medium', autoSelect: false },
      { id: 'opencode/gemini-3.1-pro', effort: 'high', autoSelect: false },
      { id: 'opencode/gpt-5.5', effort: 'xhigh', autoSelect: false },
      { id: 'opencode/gpt-5.4', effort: 'xhigh', autoSelect: false },
      { id: 'opencode/gpt-5.3-codex', effort: 'xhigh', autoSelect: false },
      { id: 'opencode/claude-sonnet-4-6', effort: 'high', autoSelect: false },
      { id: 'opencode/claude-opus-4-7', effort: 'max', autoSelect: false },
      { id: 'opencode/claude-haiku-4-5', effort: 'medium', autoSelect: false },
      { id: 'anthropic/claude-sonnet-4-6', effort: 'high', autoSelect: false },
      { id: 'openai/gpt-4.1', effort: 'medium', autoSelect: false },
    ],
  },
  openhands: {
    defaultModel: 'configured',
    models: [
      { id: 'configured', effort: 'low' },
      { id: 'configured', effort: 'medium' },
      { id: 'gpt-4o', effort: 'high', autoSelect: false },
      { id: 'claude-sonnet-4-5-20250929', effort: 'high', autoSelect: false },
    ],
  },
  qwen: {
    defaultModel: 'qwen3-coder-plus',
    models: [
      { id: 'qwen3-coder-plus', effort: 'low' },
      { id: 'qwen3-coder-plus', effort: 'medium' },
      { id: 'qwen3-coder-plus', effort: 'high' },
      { id: 'qwen3.6-plus', effort: 'xhigh', autoSelect: false },
    ],
  },
}
