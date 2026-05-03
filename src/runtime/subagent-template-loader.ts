import * as fs from 'node:fs/promises'
import * as fsSync from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'

export interface SubagentTemplate {
  name: string
  description?: string
  model?: string
  tools?: string[]   // parsed but NOT enforced in v1
  body: string       // system prompt
  sourcePath: string
}

/**
 * Hand-rolled YAML frontmatter parser.
 * Only handles: name, description, model, tools.
 * tools can be CSV "a, b, c" or YAML inline list "[a, b, c]".
 * Returns null if no frontmatter block found.
 */
function parseFrontmatter(raw: string): { meta: Record<string, unknown>; body: string } | null {
  if (!raw.startsWith('---')) return null
  const end = raw.indexOf('\n---', 3)
  if (end === -1) return null

  const fmBlock = raw.slice(3, end) // content between first --- and closing ---
  // end points to '\n---'; skip '\n---' (4 chars) + optional '\n' (1 char) = 5
  const afterClose = end + 4
  const body = raw[afterClose] === '\n' ? raw.slice(afterClose + 1) : raw.slice(afterClose)

  const meta: Record<string, unknown> = {}
  for (const line of fmBlock.split('\n')) {
    const colonIdx = line.indexOf(':')
    if (colonIdx === -1) continue
    const key = line.slice(0, colonIdx).trim()
    const value = line.slice(colonIdx + 1).trim()
    if (!key) continue

    if (key === 'tools') {
      if (value.startsWith('[') && value.endsWith(']')) {
        // YAML inline list: [a, b, c]
        meta[key] = value.slice(1, -1).split(',').map(s => s.trim()).filter(Boolean)
      } else {
        // CSV: a, b, c
        meta[key] = value.split(',').map(s => s.trim()).filter(Boolean)
      }
    } else {
      meta[key] = value
    }
  }

  return { meta, body }
}

function resolveUserHome(): string {
  // Allow override via env var for test isolation
  return process.env.CHANAKYA_USER_HOME ?? os.homedir()
}

function resolveChanakayHome(): string {
  return process.env.CHANAKYA_HOME ?? path.join(resolveUserHome(), '.chanakya')
}

async function readOverridePaths(): Promise<string[]> {
  const overridePath = path.join(resolveChanakayHome(), 'subagent-paths.json')
  try {
    const raw = await fs.readFile(overridePath, 'utf-8')
    const parsed = JSON.parse(raw) as { paths?: unknown }
    if (Array.isArray(parsed.paths)) {
      return parsed.paths.filter((p): p is string => typeof p === 'string')
    }
    return []
  } catch {
    return []
  }
}

async function tryReadTemplate(filePath: string): Promise<SubagentTemplate | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf-8')
    const parsed = parseFrontmatter(raw)

    if (!parsed) {
      return {
        name: path.basename(filePath, '.md'),
        body: raw,
        sourcePath: filePath,
      }
    }

    const { meta, body } = parsed
    return {
      name: typeof meta.name === 'string' ? meta.name : path.basename(filePath, '.md'),
      description: typeof meta.description === 'string' ? meta.description : undefined,
      model: typeof meta.model === 'string' ? meta.model : undefined,
      tools: Array.isArray(meta.tools) ? meta.tools as string[] : undefined,
      body,
      sourcePath: filePath,
    }
  } catch {
    return null
  }
}

/**
 * Load a subagent template by name.
 *
 * Search order:
 * 1. Prepend paths from ~/.chanakya/subagent-paths.json (with {name} interpolation)
 * 2. ./.claude/agents/<name>.md  (project, cwd-relative)
 * 3. ${userHome}/.claude/agents/<name>.md  (user)
 *
 * Returns null when no template found.
 */
export async function loadSubagentTemplate(name: string): Promise<SubagentTemplate | null> {
  const overridePaths = await readOverridePaths()

  const searchPaths: string[] = [
    // Override paths first (with {name} interpolation)
    ...overridePaths.map(p => p.replace(/\{name\}/g, name)),
    // Project-local (cwd-relative)
    path.resolve(process.cwd(), '.claude', 'agents', `${name}.md`),
    // User home
    path.join(resolveUserHome(), '.claude', 'agents', `${name}.md`),
  ]

  for (const searchPath of searchPaths) {
    const tpl = await tryReadTemplate(searchPath)
    if (tpl) return tpl
  }

  return null
}
