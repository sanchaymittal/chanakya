import fs from 'node:fs'
import { chmod, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

export const PRIVATE_DIR_MODE = 0o700
export const PRIVATE_FILE_MODE = 0o600

export function ensurePrivateDirSync(path: string): void {
  fs.mkdirSync(path, { recursive: true, mode: PRIVATE_DIR_MODE })
  try { fs.chmodSync(path, PRIVATE_DIR_MODE) } catch { /* best effort */ }
}

export async function ensurePrivateDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: PRIVATE_DIR_MODE })
  await chmod(path, PRIVATE_DIR_MODE).catch(() => {})
}

export function chmodPrivateFileSync(path: string): void {
  try { fs.chmodSync(path, PRIVATE_FILE_MODE) } catch { /* best effort */ }
}

export async function chmodPrivateFile(path: string): Promise<void> {
  await chmod(path, PRIVATE_FILE_MODE).catch(() => {})
}

export function appendPrivateFileSync(path: string, data: string | Uint8Array): void {
  ensurePrivateDirSync(dirname(path))
  fs.appendFileSync(path, data, { mode: PRIVATE_FILE_MODE })
  chmodPrivateFileSync(path)
}

export function writePrivateFileSync(path: string, data: string | Uint8Array): void {
  ensurePrivateDirSync(dirname(path))
  fs.writeFileSync(path, data, { mode: PRIVATE_FILE_MODE })
  chmodPrivateFileSync(path)
}
