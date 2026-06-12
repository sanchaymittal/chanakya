import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

export function resolveCnkCliEntrypoint(): string {
  const override = process.env.CNK_CLI_PATH
  if (override && override.length > 0) return override
  // Resolve the daemon CLI by package name so it works in both the workspace
  // (node_modules/@sanchaymittal/cnk -> packages/daemon symlink) and a single
  // bundled install (node_modules/@sanchaymittal/cnk). The relative climb below
  // only holds in the workspace layout where the daemon dir is named `daemon`.
  try {
    return createRequire(import.meta.url).resolve('@sanchaymittal/cnk/dist/cli.js')
  } catch {
    return fileURLToPath(new URL('../../../daemon/dist/cli.js', import.meta.url))
  }
}
