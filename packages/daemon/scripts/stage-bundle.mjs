// Stage internal workspace deps as real directories so `npm pack`/`npm publish`
// can bundle them. npm does not follow workspace symlinks when resolving
// `bundledDependencies`, so before packing we materialize each bundled package
// (its built `dist` + `package.json`) into this package's local node_modules.
// `clean-bundle.mjs` (postpack) removes them again so dev/test keep using the
// live symlinked workspace sources.
import { cpSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const daemonDir = join(here, '..')
const packagesDir = join(daemonDir, '..')
const pkg = JSON.parse(readFileSync(join(daemonDir, 'package.json'), 'utf8'))
const bundled = pkg.bundledDependencies ?? []

const stageRoot = join(daemonDir, 'node_modules', '@sanchaymittal')
rmSync(stageRoot, { recursive: true, force: true })
mkdirSync(stageRoot, { recursive: true })

for (const name of bundled) {
  const short = name.split('/')[1] // e.g. cnk-adapters
  const srcName = short.replace(/^cnk-/, '') // workspace dir, e.g. adapters
  const srcDir = join(packagesDir, srcName)
  const srcDist = join(srcDir, 'dist')
  if (!existsSync(srcDist)) {
    throw new Error(`stage-bundle: ${name} is not built — run \`npm run build\` first (missing ${srcDist})`)
  }
  const dst = join(stageRoot, short)
  mkdirSync(dst, { recursive: true })
  cpSync(srcDist, join(dst, 'dist'), { recursive: true })
  copyFileSync(join(srcDir, 'package.json'), join(dst, 'package.json'))
}

console.log(`stage-bundle: staged ${bundled.length} bundled dependencies for packing`)
