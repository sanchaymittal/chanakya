import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    // opentui-react renderer tests are slow under parallel file execution; the
    // default 5s timeout produces concurrency-driven false failures
    // (see reference_opentui_react_test_utils_recipe_2026_05_12 memory).
    testTimeout: 15_000,
  },
})
