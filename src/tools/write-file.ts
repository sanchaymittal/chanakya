import fs from 'fs'
import path from 'path'
import type { ToolFn } from './index'

function safeResolve(sandboxRoot: string, relPath: string): string | null {
  const sandboxReal = fs.realpathSync(path.resolve(sandboxRoot))
  const resolved = path.resolve(sandboxRoot, relPath)
  // For writes: check the parent directory (which must exist)
  const parent = path.dirname(resolved)
  let realParent: string
  try {
    realParent = fs.realpathSync(parent)
  } catch {
    realParent = parent  // parent doesn't exist yet — check resolved path
  }
  const realResolved = path.join(realParent, path.basename(resolved))
  if (!realResolved.startsWith(sandboxReal + path.sep) && realResolved !== sandboxReal) {
    return null
  }
  return resolved
}

export const writeFile: ToolFn = async (input, ctx) => {
  const { path: relPath, content } = input as { path: string; content: string }
  const resolved = safeResolve(ctx.sandboxRoot, relPath)
  if (!resolved) {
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
