import path from 'node:path'

export interface SkillManifestEntry {
  name: string
  path?: string
  note?: string
  contentHash?: string
}

const MAX_NAME_BYTES = 128
const MAX_NOTE_BYTES = 256
const MAX_HASH_BYTES = 128
const MAX_PATH_BYTES = 1024

function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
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
      const absolutePath = validateTextField(record.path, 'path', MAX_PATH_BYTES, index)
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
