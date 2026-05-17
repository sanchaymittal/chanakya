import path from 'node:path'

export interface SkillManifestEntry {
  name: string
  path?: string
  note?: string
  contentHash?: string
}

export const SKILL_PRELUDE_BYTE_CAP = 1024
const MAX_NAME_BYTES = 128
const MAX_NOTE_BYTES = 256
const MAX_HASH_BYTES = 128

function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

function truncateToBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (byteLength(text) <= maxBytes) return text
  let out = ''
  let used = 0
  for (const ch of text) {
    const n = byteLength(ch)
    if (used + n > maxBytes) break
    out += ch
    used += n
  }
  return out
}

function validateTextField(value: unknown, field: string, maxBytes: number, index: number): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`skillManifest[${index}].${field} must be a non-empty string`)
  }
  if (byteLength(value) > maxBytes) {
    throw new Error(`skillManifest[${index}].${field} exceeds maximum length of ${maxBytes} bytes`)
  }
  return value
}

function formatSkillLine(entry: SkillManifestEntry, maxBytes: number): string | null {
  let line = `- ${truncateToBytes(entry.name, Math.max(0, maxBytes - 2))}`
  if (byteLength(line) > maxBytes) return null

  const append = (token: string, allowTruncate = false): boolean => {
    const candidate = `${line} ${token}`
    if (byteLength(candidate) <= maxBytes) {
      line = candidate
      return true
    }
    if (!allowTruncate) return false
    const room = maxBytes - byteLength(line) - 1
    const truncated = truncateToBytes(token, room)
    if (truncated.length === 0) return false
    const truncatedCandidate = `${line} ${truncated}`
    if (byteLength(truncatedCandidate) > maxBytes) return false
    line = truncatedCandidate
    return true
  }

  if (entry.path !== undefined) append(`@${entry.path}`, true)
  if (entry.contentHash !== undefined) append(`#${entry.contentHash}`, true)
  if (entry.note !== undefined) append(`// ${entry.note}`, true)
  return line
}

export function normalizeSkillManifest(value: unknown): SkillManifestEntry[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    throw new Error('skillManifest must be an array')
  }

  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`skillManifest[${index}] must be an object`)
    }
    const record = item as Record<string, unknown>
    for (const key of Object.keys(record)) {
      if (!['name', 'path', 'note', 'contentHash'].includes(key)) {
        throw new Error(`skillManifest[${index}] contains unknown field: ${key}`)
      }
    }
    const entry: SkillManifestEntry = {
      name: validateTextField(record.name, 'name', MAX_NAME_BYTES, index),
    }
    if (record.path !== undefined) {
      const absolutePath = validateTextField(record.path, 'path', SKILL_PRELUDE_BYTE_CAP, index)
      if (!path.isAbsolute(absolutePath) || absolutePath.includes('..')) {
        throw new Error(`skillManifest[${index}].path must be an absolute local path without ".."`)
      }
      entry.path = absolutePath
    }
    if (record.note !== undefined) {
      entry.note = validateTextField(record.note, 'note', MAX_NOTE_BYTES, index)
    }
    if (record.contentHash !== undefined) {
      entry.contentHash = validateTextField(record.contentHash, 'contentHash', MAX_HASH_BYTES, index)
    }
    return entry
  })
}

export function parseSkillManifestJson(value: string): SkillManifestEntry[] {
  return normalizeSkillManifest(JSON.parse(value) as unknown)
}

export function buildSkillPrelude(
  skillManifest: readonly SkillManifestEntry[] | undefined,
  maxBytes = SKILL_PRELUDE_BYTE_CAP,
): string {
  if (skillManifest === undefined || skillManifest.length === 0 || maxBytes <= 0) return ''

  const header = 'cnk skill manifest:'
  const lines: string[] = []
  let bytesUsed = 0

  const addLine = (line: string): boolean => {
    const lineBytes = byteLength(line)
    const nextBytes = lines.length === 0 ? lineBytes : bytesUsed + 1 + lineBytes
    if (nextBytes > maxBytes) return false
    lines.push(line)
    bytesUsed = nextBytes
    return true
  }

  if (!addLine(header)) return truncateToBytes(header, maxBytes)

  for (const entry of skillManifest) {
    const remaining = maxBytes - bytesUsed - 1
    if (remaining <= 0) break
    const line = formatSkillLine(entry, remaining)
    if (line === null) continue
    if (!addLine(line)) break
  }

  return lines.join('\n')
}

export function applySkillPrelude(
  intent: string,
  skillManifest: readonly SkillManifestEntry[] | undefined,
  maxBytes = SKILL_PRELUDE_BYTE_CAP,
): string {
  const prelude = buildSkillPrelude(skillManifest, maxBytes)
  if (prelude.length === 0) return intent
  const prefix = `${prelude}\n\n`
  return intent.startsWith(prefix) ? intent : `${prefix}${intent}`
}
