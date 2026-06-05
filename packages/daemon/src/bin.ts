#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface BunVersion {
  major: number
  minor: number
  patch: number
}

const MIN_BUN: BunVersion = { major: 1, minor: 3, patch: 0 }

export function parseBunVersion(output: string): BunVersion | null {
  const match = output.trim().match(/^(\d+)\.(\d+)\.(\d+)/)
  if (!match) return null
  return {
    major: Number.parseInt(match[1]!, 10),
    minor: Number.parseInt(match[2]!, 10),
    patch: Number.parseInt(match[3]!, 10),
  }
}

export function bunVersionSupportsDaemon(version: BunVersion): boolean {
  if (version.major !== MIN_BUN.major) return version.major > MIN_BUN.major
  if (version.minor !== MIN_BUN.minor) return version.minor > MIN_BUN.minor
  return version.patch >= MIN_BUN.patch
}

export function formatBunPrerequisiteError(found: string | null): string {
  const foundText = found ? `found Bun ${found}` : 'Bun was not found on PATH'
  return [
    `Bun >= 1.3.0 is required to run cnk; ${foundText}.`,
    'Install Bun, then retry: https://bun.sh/docs/installation',
  ].join('\n')
}

export function isMainModule(argvPath: string | undefined, modulePath: string): boolean {
  if (argvPath === undefined) return false
  const resolvedArgv = resolve(argvPath)
  const resolvedModule = resolve(modulePath)
  try {
    return realpathSync(resolvedArgv) === realpathSync(resolvedModule)
  } catch {
    return resolvedArgv === resolvedModule
  }
}

function signalExitCode(signal: NodeJS.Signals): number {
  const signalNumbers: Partial<Record<NodeJS.Signals, number>> = {
    SIGHUP: 1,
    SIGINT: 2,
    SIGTERM: 15,
  }
  return 128 + (signalNumbers[signal] ?? 1)
}

export async function runNodeBin(argv = process.argv.slice(2), env = process.env): Promise<number> {
  const bun = env.CNK_BUN_PATH ?? 'bun'
  const probe = spawnSync(bun, ['--version'], { encoding: 'utf8' })
  if (probe.error) {
    process.stderr.write(formatBunPrerequisiteError(null) + '\n')
    return 1
  }

  const versionText = String(probe.stdout ?? '').trim()
  const version = parseBunVersion(versionText)
  if (!version || !bunVersionSupportsDaemon(version)) {
    process.stderr.write(formatBunPrerequisiteError(versionText || 'unknown') + '\n')
    return 1
  }

  const cliPath = join(dirname(fileURLToPath(import.meta.url)), 'cli.js')
  const child = spawn(bun, [cliPath, ...argv], {
    stdio: 'inherit',
    env,
  })

  return await new Promise<number>((resolveExit) => {
    child.once('error', (err) => {
      process.stderr.write(`failed to launch Bun: ${err.message}\n`)
      resolveExit(1)
    })
    child.once('exit', (code, signal) => {
      if (signal) resolveExit(signalExitCode(signal))
      else resolveExit(code ?? 1)
    })
  })
}

if (isMainModule(process.argv[1], fileURLToPath(import.meta.url))) {
  void runNodeBin().then((code) => {
    process.exitCode = code
  })
}
