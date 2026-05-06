export type AliasStrategy = 'user-file' | 'exact' | 'strip-prefix' | 'strip-suffix' | 'date-strip' | 'null'

export interface AliasResolution {
  strategy: AliasStrategy
  resolvedId: string | null
}

export async function resolveAlias(
  ourId: string,
  strategy: AliasStrategy,
  userAliases: Record<string, string>,
  probe: (id: string) => Promise<boolean>
): Promise<AliasResolution> {
  // Priority order: user file → exact → strip-prefix → strip-suffix → date-strip heuristic → null
  
  // 1. user file
  if (userAliases[ourId]) {
    return { strategy: 'user-file', resolvedId: userAliases[ourId] }
  }

  // 2. exact
  if (await probe(ourId)) {
    return { strategy: 'exact', resolvedId: ourId }
  }

  // 3. strip-prefix (e.g., "wrapper-model-a" -> "model-a")
  const prefixMatch = ourId.match(/^[a-zA-Z0-9]+-(.+)$/)
  if (prefixMatch && (await probe(prefixMatch[1]))) {
    return { strategy: 'strip-prefix', resolvedId: prefixMatch[1] }
  }

  // 4. strip-suffix (e.g., "model-a-v1" -> "model-a")
  const suffixMatch = ourId.match(/^(.+)-v\d+$/)
  if (suffixMatch && (await probe(suffixMatch[1]))) {
    return { strategy: 'strip-suffix', resolvedId: suffixMatch[1] }
  }

  // 5. date-strip heuristic (e.g., "model-a-2024-01-01" -> "model-a")
  const dateMatch = ourId.match(/^(.+)-\d{4}-\d{2}-\d{2}$/)
  if (dateMatch && (await probe(dateMatch[1]))) {
    return { strategy: 'date-strip', resolvedId: dateMatch[1] }
  }

  return { strategy: 'null', resolvedId: null }
}
