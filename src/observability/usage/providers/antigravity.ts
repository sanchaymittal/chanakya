// Antigravity provider stub — codeburn does not have this provider.
// Antigravity emits structured events via binary protobuf; tokens are not yet parseable.
// See memory: project_chanakya_token_usage.md

import type { Provider, SessionSource, SessionParser } from './types'

let warned = false

export const antigravity: Provider = {
  name: 'antigravity',
  displayName: 'Antigravity',

  modelDisplayName(model: string): string {
    return model || 'ag-unknown'
  },

  toolDisplayName(rawTool: string): string {
    return rawTool
  },

  async discoverSessions(_discoveryRoot?: string): Promise<SessionSource[]> {
    if (!warned) {
      warned = true
      process.stderr.write(
        'chanakya usage: antigravity tokens not yet tracked (binary protobuf — per project_chanakya_token_usage.md)\n'
      )
    }
    return []
  },

  createSessionParser(_source: SessionSource, _seenKeys: Set<string>): SessionParser {
    return {
      async *parse() {
        // no-op — antigravity sessions not discoverable
      },
    }
  },
}
