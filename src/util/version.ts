/**
 * getVersion()
 * Lazy-imports package.json and returns the chanakya version string.
 * Single source of truth for version across CLI and observability.
 */

let _version: string | null = null

export function getVersion(): string {
  if (_version !== null) return _version

  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { version } = require('../../package.json') as { version: string }
  _version = version
  return _version
}
