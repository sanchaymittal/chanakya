import { EnrichedModel, SelectionCtx, ParamScorer } from "./types"

export const benchScorer: ParamScorer = {
  name: "benchScorer",
  weight: 1.0, // Weight TBD by context if needed, but per plan "mean of ... scores"
  score(model: EnrichedModel, ctx: SelectionCtx): number | null {
    if (!model.bench || !ctx.intentBenchCategories || ctx.intentBenchCategories.length === 0) {
      return null
    }

    const categoryScores = model.bench.categoryScores
    if (!categoryScores) {
      return null
    }

    let sum = 0
    let count = 0

    for (const cat of ctx.intentBenchCategories) {
      if (typeof categoryScores[cat] === 'number') {
        sum += categoryScores[cat]
        count++
      }
    }

    if (count === 0) {
      return null
    }

    return sum / count
  }
}
