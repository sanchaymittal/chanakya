import { join } from 'node:path'
import type { NotifyTarget } from '../../src/event-protocol/types.js'

export function makeNotifyForTest(tmpdir: string, suffix = ''): NotifyTarget[] {
  return [{ kind: 'file', path: join(tmpdir, `cnk-test${suffix}.json`) }]
}
