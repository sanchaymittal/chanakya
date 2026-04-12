import fs from 'fs'
import path from 'path'
import type { ToolFn } from './index'

function isSafe(sandboxRoot: string, resolved: string): boolean {
  return resolved.startsWith(path.resolve(sandboxRoot) + path.sep) ||
    resolved === path.resolve(sandboxRoot)
}

export const writeFile: ToolFn = async (input, ctx) => {
  const { path: relPath, content } = input as { path: string; content: string }
  const resolved = path.resolve(ctx.sandboxRoot, relPath)
  if (!isSafe(ctx.sandboxRoot, resolved)) {
    return `Error: path "${relPath}" escapes the sandbox`
  }
  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    fs.writeFileSync(resolved, content, 'utf8')
    return 'ok'
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`
  }
}
