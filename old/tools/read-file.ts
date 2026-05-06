import fs from 'fs'
import path from 'path'
import type { ToolFn } from './index'

function safeResolve(sandboxRoot: string, relPath: string): string | null {
  const sandboxReal = fs.realpathSync(path.resolve(sandboxRoot))
  const resolved = path.resolve(sandboxRoot, relPath)
  // For existing paths, resolve symlinks
  let realResolved: string
  try {
    realResolved = fs.realpathSync(resolved)
  } catch {
    // File doesn't exist — check resolved path (no symlink to follow)
    realResolved = resolved
  }
  if (!realResolved.startsWith(sandboxReal + path.sep) && realResolved !== sandboxReal) {
    return null  // escapes sandbox
  }
  return resolved  // return original resolved (not symlink target, for use in readFileSync)
}

export const readFile: ToolFn = async (input, ctx) => {
  const { path: relPath } = input as { path: string }
  const resolved = safeResolve(ctx.sandboxRoot, relPath)
  if (!resolved) {
    return `Error: path "${relPath}" escapes the sandbox`
  }
  try {
    const content = fs.readFileSync(resolved, 'utf8')
    return content.slice(0, 100_000)
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`
  }
}
