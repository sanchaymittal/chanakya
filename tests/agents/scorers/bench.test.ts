import { describe, it, expect } from "vitest"
import { benchScorer } from "../../../src/agents/scorers/bench"
import { EnrichedModel, SelectionCtx } from "../../../src/agents/scorers/types"

describe("benchScorer", () => {
  const mockModel = (categoryScores: Record<string, number> | null): EnrichedModel => ({
    agent: "test",
    id: "test",
    effort: "medium",
    intents: [],
    available: true,
    quotaOk: true,
    bench: categoryScores ? { categoryScores } : null
  } as EnrichedModel)

  it("returns null if model.bench is missing", () => {
    const model = mockModel(null)
    const ctx = { intentBenchCategories: ["coding"] } as SelectionCtx
    expect(benchScorer.score(model, ctx)).toBeNull()
  })

  it("returns null if categoryScores is missing", () => {
    const model = { bench: {} } as EnrichedModel
    const ctx = { intentBenchCategories: ["coding"] } as SelectionCtx
    expect(benchScorer.score(model, ctx)).toBeNull()
  })

  it("returns null if categories match none", () => {
    const model = mockModel({ reasoning: 0.8 })
    const ctx = { intentBenchCategories: ["coding"] } as SelectionCtx
    expect(benchScorer.score(model, ctx)).toBeNull()
  })

  it("returns mean of matching categories", () => {
    const model = mockModel({ coding: 0.6, reasoning: 0.8 })
    const ctx = { intentBenchCategories: ["coding", "reasoning"] } as SelectionCtx
    // (0.6 + 0.8) / 2 = 0.7
    expect(benchScorer.score(model, ctx)).toBe(0.7)
  })

  it("returns null if intentBenchCategories empty", () => {
    const model = mockModel({ coding: 0.6 })
    const ctx = { intentBenchCategories: [] } as SelectionCtx
    expect(benchScorer.score(model, ctx)).toBeNull()
  })
})
