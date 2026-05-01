import * as fs from 'fs/promises'
import * as path from 'path'
import { randomBytes } from 'node:crypto'

/**
 * Atomically write JSON to `filePath`.
 *
 * Writes to a unique `<filePath>.<pid>.<random>.tmp` then renames to `<filePath>`.
 * The unique tmp suffix prevents concurrent writers from colliding on the same
 * intermediate filename.
 * On POSIX the rename is atomic — concurrent readers always see either the
 * previous complete file or the newly-written one, never a partial write.
 * Ctrl-C between mkdir and rename leaves a harmless `.tmp` orphan; the target
 * file is never corrupted.
 */
export async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8')
    await fs.rename(tmp, filePath)
  } finally {
    await fs.unlink(tmp).catch(() => {})
  }
}
