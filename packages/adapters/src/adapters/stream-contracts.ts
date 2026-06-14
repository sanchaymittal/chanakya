import type { AdapterStreamContract } from '../adapter.js'
import type { AdapterName } from './index.js'

export const ADAPTER_STREAM_CONTRACTS: Record<AdapterName, AdapterStreamContract> = {
  aider: {
    version: 1,
    transport: 'cli-text',
    eventFidelity: {
      message: 'synthetic',
      thought: 'unsupported',
      toolCall: 'unsupported',
      toolResult: 'unsupported',
      usage: 'synthetic',
      terminal: 'synthetic',
    },
    usage: {
      scope: 'session',
      source: 'cnk synthetic timing; Aider text mode does not expose token usage',
      terminalOrder: 'before-terminal',
    },
    knownLimitations: [
      'Aider does not expose a documented structured stream for tool and token events.',
      'The adapter disables Aider-managed commits so the parent harness owns version control.',
    ],
  },
  amp: {
    version: 1,
    transport: 'cli-text',
    eventFidelity: {
      message: 'synthetic',
      thought: 'unsupported',
      toolCall: 'unsupported',
      toolResult: 'unsupported',
      usage: 'synthetic',
      terminal: 'synthetic',
    },
    usage: {
      scope: 'session',
      source: 'cnk synthetic timing; Amp execute mode writes the final message to stdout',
      terminalOrder: 'before-terminal',
    },
    knownLimitations: [
      'The adapter uses Amp execute mode with --dangerously-allow-all for unattended subagent work.',
      'Amp concrete model selection is controlled by Amp settings/modes; cnk exposes this as configured.',
    ],
  },
  'claude-code': {
    version: 1,
    transport: 'sdk',
    eventFidelity: {
      message: 'native',
      thought: 'unsupported',
      toolCall: 'native',
      toolResult: 'native',
      usage: 'native',
      terminal: 'native',
    },
    usage: {
      scope: 'session',
      source: 'SDK result.usage/modelUsage',
      terminalOrder: 'before-terminal',
    },
    knownLimitations: [
      'No dedicated reasoning/thought stream is exposed by the Claude Code SDK translation path.',
      'Prompt/autoload overhead depends on SDK agent shape and provider-side runtime.',
    ],
  },
  codex: {
    version: 1,
    transport: 'sdk',
    eventFidelity: {
      message: 'native',
      thought: 'native',
      toolCall: 'synthetic',
      toolResult: 'synthetic',
      usage: 'native',
      terminal: 'synthetic',
    },
    usage: {
      scope: 'session',
      source: 'SDK turn.completed usage aggregated by cnk',
      terminalOrder: 'before-terminal',
    },
    knownLimitations: [
      'Some tool_call/tool_result pairs are synthesized from completed Codex items instead of streaming lifecycle events.',
      'Cost is not exposed by the Codex SDK.',
    ],
  },
  cursor: {
    version: 1,
    transport: 'cli-jsonl',
    eventFidelity: {
      message: 'native',
      thought: 'unsupported',
      toolCall: 'native',
      toolResult: 'native',
      usage: 'synthetic',
      terminal: 'native',
    },
    usage: {
      scope: 'session',
      source: 'Cursor Agent result timing; token counts are not exposed in stream-json',
      terminalOrder: 'before-terminal',
    },
    knownLimitations: [
      'Token counts and cost are not exposed by Cursor Agent stream-json, so usage token fields are zero.',
      'The adapter runs Cursor Agent with --force for unattended subagent execution.',
    ],
  },
  gemini: {
    version: 1,
    transport: 'cli-jsonl',
    eventFidelity: {
      message: 'native',
      thought: 'estimated',
      toolCall: 'native',
      toolResult: 'native',
      usage: 'native',
      terminal: 'native',
    },
    usage: {
      scope: 'session',
      source: 'Gemini CLI result.stats plus harvested ~/.gemini/tmp reasoning tokens',
      terminalOrder: 'before-terminal',
    },
    knownLimitations: [
      'Parser is coupled to Gemini CLI stream-json lowercase type strings and snake_case keys.',
      'Reasoning tokens are harvested from Gemini session files after the run, not streamed as first-class events.',
      'CLI startup and provider autoload overhead can exceed direct in-process SDK adapters.',
    ],
  },
  goose: {
    version: 1,
    transport: 'cli-text',
    eventFidelity: {
      message: 'synthetic',
      thought: 'unsupported',
      toolCall: 'unsupported',
      toolResult: 'unsupported',
      usage: 'synthetic',
      terminal: 'synthetic',
    },
    usage: {
      scope: 'session',
      source: 'cnk synthetic timing; Goose text mode is used for initial adapter support',
      terminalOrder: 'before-terminal',
    },
    knownLimitations: [
      'The adapter uses goose run --no-session so Goose-owned session state is not retained across cnk dispatches.',
      'Structured Goose stream-json events are not yet translated into cnk tool and usage events.',
    ],
  },
  opencode: {
    version: 1,
    transport: 'sdk',
    eventFidelity: {
      message: 'native',
      thought: 'native',
      toolCall: 'native',
      toolResult: 'native',
      usage: 'native',
      terminal: 'native',
    },
    usage: {
      scope: 'session',
      source: 'OpenCode SDK session/message usage aggregated by cnk',
      terminalOrder: 'before-terminal',
    },
    knownLimitations: [
      'message.updated is intentionally dropped; text currently comes from message.part.updated events.',
      'A local opencode server is started per run and must close on every terminal path.',
    ],
  },
  openhands: {
    version: 1,
    transport: 'cli-text',
    eventFidelity: {
      message: 'synthetic',
      thought: 'unsupported',
      toolCall: 'unsupported',
      toolResult: 'unsupported',
      usage: 'synthetic',
      terminal: 'synthetic',
    },
    usage: {
      scope: 'session',
      source: 'cnk synthetic timing; OpenHands headless text output is used for initial adapter support',
      terminalOrder: 'before-terminal',
    },
    knownLimitations: [
      'OpenHands headless mode always runs with approval disabled; callers must choose safe working directories.',
      'OpenHands JSONL action/observation events are not yet translated into cnk tool events.',
    ],
  },
  qwen: {
    version: 1,
    transport: 'cli-jsonl',
    eventFidelity: {
      message: 'native',
      thought: 'unsupported',
      toolCall: 'unsupported',
      toolResult: 'unsupported',
      usage: 'native',
      terminal: 'native',
    },
    usage: {
      scope: 'session',
      source: 'Qwen Code stream-json result.stats',
      terminalOrder: 'before-terminal',
    },
    knownLimitations: [
      'Tool call and tool result events are not yet mapped from Qwen Code stream-json output.',
      'Unattended mode uses Qwen Code --yolo; callers must choose safe working directories.',
    ],
  },
  antigravity: {
    version: 1,
    transport: 'cli-text',
    eventFidelity: {
      message: 'synthetic',
      thought: 'unsupported',
      toolCall: 'unsupported',
      toolResult: 'unsupported',
      usage: 'synthetic',
      terminal: 'synthetic',
    },
    usage: {
      scope: 'session',
      source: 'cnk synthetic timing; Antigravity CLI print mode writes the final assistant response to stdout',
      terminalOrder: 'before-terminal',
    },
    knownLimitations: [
      'The official agy CLI currently exposes print-mode text output, not structured JSONL events.',
      'Tool calls, tool results, and provider token usage are not visible to cnk in print mode.',
    ],
  },
  auggie: {
    version: 1,
    transport: 'cli-text',
    eventFidelity: {
      message: 'synthetic',
      thought: 'unsupported',
      toolCall: 'unsupported',
      toolResult: 'unsupported',
      usage: 'synthetic',
      terminal: 'synthetic',
    },
    usage: {
      scope: 'session',
      source: 'cnk synthetic timing; Auggie quiet print mode writes the final assistant message to stdout',
      terminalOrder: 'before-terminal',
    },
    knownLimitations: [
      'The adapter uses Auggie print mode without saving Auggie session history.',
      'Token and credit usage are not parsed from Auggie output in the initial text-mode adapter.',
    ],
  },
  mock: {
    version: 1,
    transport: 'synthetic',
    eventFidelity: {
      message: 'synthetic',
      thought: 'synthetic',
      toolCall: 'synthetic',
      toolResult: 'synthetic',
      usage: 'synthetic',
      terminal: 'synthetic',
    },
    usage: {
      scope: 'session',
      source: 'fixed test fixture',
      terminalOrder: 'before-terminal',
    },
    knownLimitations: [
      'Synthetic test adapter; does not represent provider runtime behavior.',
    ],
  },
  mimo: {
    version: 1,
    transport: 'sdk',
    eventFidelity: {
      message: 'native',
      thought: 'native',
      toolCall: 'native',
      toolResult: 'native',
      usage: 'native',
      terminal: 'native',
    },
    usage: {
      scope: 'session',
      source: 'MiMo-Code SDK session/message usage aggregated by cnk',
      terminalOrder: 'before-terminal',
    },
    knownLimitations: [
      'message.updated is intentionally dropped; text currently comes from message.part.updated events.',
      'A local mimo server is started per run and must close on every terminal path.',
    ],
  },
}

export function streamContractFor(adapter: AdapterName): AdapterStreamContract {
  return ADAPTER_STREAM_CONTRACTS[adapter]
}
