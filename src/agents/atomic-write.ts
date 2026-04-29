import * as fs from 'fs/promises'
import * as path from 'path'

/**
 * Atomically write JSON to `filePath`.
 *
 * Writes to `<filePath>.tmp` then renames to `<filePath>`.
 * On POSIX the rename is atomic — concurrent readers always see either the
 * previous complete file or the newly-written one, never a partial write.
 * Ctrl-C between mkdir and rename leaves a harmless `.tmp` orphan; the target
 * file is never corrupted.
 */
export async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8')
  await fs.rename(tmp, filePath)
}
