export interface ParsedSlash {
  name: string
  args: string[]
}

export function parseSlash(input: string): ParsedSlash | null {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/') || trimmed.length < 2) return null
  const body = trimmed.slice(1)
  const tokens: string[] = []
  let i = 0
  while (i < body.length) {
    while (i < body.length && body[i] === ' ') i++
    if (i >= body.length) break
    if (body[i] === '"') {
      i++
      const start = i
      while (i < body.length && body[i] !== '"') i++
      tokens.push(body.slice(start, i))
      if (i < body.length) i++
    } else {
      const start = i
      while (i < body.length && body[i] !== ' ') i++
      tokens.push(body.slice(start, i))
    }
  }
  if (tokens.length === 0) return null
  return { name: tokens[0], args: tokens.slice(1) }
}
