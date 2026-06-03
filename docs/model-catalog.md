# CNK Model Catalog

This file documents the catalog in
`packages/adapters/src/adapters/catalog.ts`. Keep that TypeScript catalog as
the source of truth for default models, effort routing, and manually
addressable models. `packages/adapters/tests/model-catalog.test.ts` verifies
that this table stays synced with the renderer.

Regenerate the table with:

```bash
bun -e "import { formatAdapterModelCatalogMarkdown } from './packages/adapters/src/adapters/catalog.ts'; console.log(formatAdapterModelCatalogMarkdown())"
```

## Adapter Models

| Adapter | Default | `low` | `medium` | `high` | `xhigh` | `max` | Manual-only models |
|---|---|---|---|---|---|---|---|
| `aider` | `configured` | `configured` | `configured` | `configured` | `configured` | `configured` | `gpt-5` |
| `amp` | `configured` | `configured` | `configured` | `configured` | `configured` | `configured` | - |
| `antigravity` | `antigravity-gemini-3.5-flash-medium` | `antigravity-gemini-3.5-flash-low` | `antigravity-gemini-3.5-flash-medium` | `antigravity-gemini-3.5-flash-high` | `antigravity-gemini-3.5-flash-high` | `antigravity-gemini-3.5-flash-high` | `antigravity-gemini-3-flash`, `antigravity-gemini-3.1-pro-low`, `antigravity-gemini-3.1-pro-high`, `antigravity-gpt-oss-120b`, `antigravity-claude-sonnet-4-6`, `antigravity-claude-opus-4-6-thinking` |
| `auggie` | `configured` | `configured` | `configured` | `configured` | `configured` | `configured` | `sonnet` |
| `claude-code` | `claude-sonnet-4-6` | `claude-haiku-4-5-20251001` | `claude-sonnet-4-6` | `claude-opus-4-6` | `claude-opus-4-6` | `claude-opus-4-6` | - |
| `codex` | `gpt-5.5` | `gpt-4o` | `gpt-4.1` | `gpt-5` | `gpt-5.4` | `gpt-5.5` | `o3` |
| `cursor` | `auto` | `auto` | `auto` | `auto` | `auto` | `auto` | `gpt-5` |
| `gemini` | `gemini-2.5-flash` | `gemini-2.5-flash` | `gemini-2.5-flash` | `gemini-2.5-pro` | `gemini-2.5-pro` | `gemini-2.5-pro` | `gemini-3.5-flash`, `gemini-3.5-pro` |
| `goose` | `configured` | `configured` | `configured` | `configured` | `configured` | `configured` | `claude-4-sonnet` |
| `mock` | - | - | - | - | - | - | - |
| `opencode` | `opencode/nemotron-3-super-free` | `opencode/nemotron-3-super-free` | `opencode/nemotron-3-super-free` | `opencode/nemotron-3-super-free` | `opencode/nemotron-3-super-free` | `opencode/nemotron-3-super-free` | `opencode/deepseek-v4-flash-free`, `opencode/minimax-m2.7`, `opencode/gemini-3.1-pro`, `opencode/gpt-5.5`, `opencode/gpt-5.4`, `opencode/gpt-5.3-codex`, `opencode/claude-sonnet-4-6`, `opencode/claude-opus-4-7`, `opencode/claude-haiku-4-5`, `anthropic/claude-sonnet-4-6`, `openai/gpt-4.1` |
| `openhands` | `configured` | `configured` | `configured` | `configured` | `configured` | `configured` | `gpt-4o`, `claude-sonnet-4-5-20250929` |
| `qwen` | `qwen3-coder-plus` | `qwen3-coder-plus` | `qwen3-coder-plus` | `qwen3-coder-plus` | `qwen3-coder-plus` | `qwen3-coder-plus` | `qwen3.6-plus` |
