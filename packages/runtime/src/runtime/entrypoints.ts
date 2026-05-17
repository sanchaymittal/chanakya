import { fileURLToPath } from 'node:url'

export function resolveCnkCliEntrypoint(): string {
  const override = process.env.CNK_CLI_PATH
  if (override && override.length > 0) return override
  return fileURLToPath(new URL('../../../daemon/dist/cli.js', import.meta.url))
}
