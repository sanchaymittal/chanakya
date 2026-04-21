import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    testTimeout: 90000,
    hookTimeout: 30000,
    env: {
      CHANAKYA_DB_PATH: ':memory:',
    },
    exclude: [
      '**/node_modules/**',
      '**/.worktrees/**',
      '**/.chanakya/**',
      '**/.claude/**',
      '**/dist/**',
      '**/spawn-claude.test.ts',
      '**/spawn-via-stdio.test.ts',
    ],
  },
})
