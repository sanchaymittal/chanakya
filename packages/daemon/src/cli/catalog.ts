import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  applyCatalogPatch,
  BUILTIN_ADAPTER_MODEL_CATALOG,
  serializeCatalogModule,
  validateCatalog,
  validateCatalogPatch,
  type AdapterModelCatalogEntry,
  type AdapterName,
  type CatalogPatch,
} from '@sanchaymittal/cnk-adapters'

const USAGE = `usage: cnk catalog                 print the current built-in catalog as JSON
       cnk catalog --set <json>    patch-merge models/efforts and rewrite catalog-data.ts
       cnk catalog --set -         read the patch JSON from stdin
       [--out <path>]              target file (default: <cwd>/packages/adapters/src/adapters/catalog-data.ts)

Run \`cnk catalog\` to see the shape, assign the latest models per adapter to
effort tiers, then \`cnk catalog --set <json>\`. The patch only needs the
adapters you are changing. Run \`npm run build\` afterwards for it to take effect.

Patch example (fix one adapter):
  cnk catalog --set '{"opencode":{"defaultModel":"opencode/nemotron-3-ultra-free",
    "models":[{"id":"opencode/nemotron-3-ultra-free","effort":"low"}]}}'`

export interface CatalogCliOptions {
  writeOut?: (s: string) => void
  writeErr?: (s: string) => void
  readStdin?: () => Promise<string>
  builtin?: Record<AdapterName, AdapterModelCatalogEntry>
  defaultOutPath?: string
}

function defaultReadStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (c) => { buf += c })
    process.stdin.on('end', () => resolve(buf))
    process.stdin.on('error', reject)
  })
}

export async function runCatalogCli(argv: string[], opts: CatalogCliOptions = {}): Promise<number> {
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  const writeErr = opts.writeErr ?? ((s) => process.stderr.write(s))
  const readStdin = opts.readStdin ?? defaultReadStdin
  const builtin = opts.builtin ?? BUILTIN_ADAPTER_MODEL_CATALOG

  if (argv.includes('--help') || argv.includes('-h')) {
    writeOut(USAGE + '\n')
    return 0
  }

  const setIdx = argv.indexOf('--set')
  const outIdx = argv.indexOf('--out')
  const outPath = outIdx >= 0 && argv[outIdx + 1]
    ? argv[outIdx + 1]!
    : (opts.defaultOutPath ?? join(process.cwd(), 'packages/adapters/src/adapters/catalog-data.ts'))

  // SHOW mode — no --set: print the current catalog as the JSON the agent edits.
  if (setIdx < 0) {
    writeOut(JSON.stringify(builtin, null, 2) + '\n')
    return 0
  }

  // WRITE mode — read the patch from the flag value or stdin.
  const inline = argv[setIdx + 1]
  let raw: string
  if (inline === undefined || inline === '-' || inline.startsWith('--')) {
    raw = (await readStdin()).trim()
    if (raw.length === 0) {
      writeErr('cnk catalog --set: no patch JSON on stdin\n')
      return 2
    }
  } else {
    raw = inline
  }

  let patch: unknown
  try {
    patch = JSON.parse(raw)
  } catch (err) {
    writeErr(`cnk catalog --set: invalid JSON — ${(err as Error).message}\n`)
    return 2
  }

  const shape = validateCatalogPatch(patch)
  if (!shape.ok) {
    writeErr('cnk catalog --set: invalid patch\n' + shape.errors.map((e) => `  - ${e}`).join('\n') + '\n')
    return 2
  }

  const merged = applyCatalogPatch(builtin, patch as CatalogPatch)
  const invariant = validateCatalog(merged)
  if (!invariant.ok) {
    writeErr('cnk catalog --set: result is not loadable\n' + invariant.errors.map((e) => `  - ${e}`).join('\n') + '\n')
    return 2
  }

  const source = serializeCatalogModule(merged)
  try {
    writeFileSync(outPath, source)
  } catch (err) {
    writeErr(`cnk catalog --set: could not write ${outPath} — ${(err as Error).message}\n` +
      'Run from the repo root, or pass --out <path>.\n')
    return 2
  }

  const changed = Object.keys(patch as CatalogPatch)
  writeOut(`wrote ${outPath}\nupdated adapters: ${changed.join(', ') || '(none)'}\nrun \`npm run build\` for the change to take effect.\n`)
  return 0
}
