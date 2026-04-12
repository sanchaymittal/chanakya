import fs from 'fs'
import path from 'path'
import type { ToolFn } from './index'

function isSafe(sandboxRoot: string, resolved: string): boolean {
  return resolved.startsWith(path.resolve(sandboxRoot) + path.sep) ||
    resolved === path.resolve(sandboxRoot)
}

export const readFile: ToolFn = async (input, ctx) => {
  const { path: relPath } = input as { path: string }
  const resolved = path.resolve(ctx.sandboxRoot, relPath)
  if (!isSafe(ctx.sandboxRoot, resolved)) {
    return `Error: path "${relPath}" escapes the sandbox`
  }
  try {
    const content = fs.readFileSync(resolved, 'utf8')
    return content.slice(0, 100_000)
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`
  }
}
