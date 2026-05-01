import { describe, it, expect } from 'vitest'
import { execSync } from 'node:child_process'

describe('CI guard — no agent/model id literals in source', () => {
  it('finds zero matches in src/agents and src/bench', () => {
    const cmd = 'rg -n "(claude-|gemini-|gpt-|antigravity-|opencode-|codex-|cursor-)" src/agents/ src/bench/ --glob "!src/agents/catalog.ts" --glob "!src/agents/registry.ts" --glob "!src/agents/defaults.ts" | rg -v "CI-allow-literal" || true'
    const out = execSync(cmd).toString().trim()
    expect(out).toBe('')
  })
})
