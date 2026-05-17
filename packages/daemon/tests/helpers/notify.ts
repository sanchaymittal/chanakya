import { join } from 'node:path'
import type { NotifyTarget } from '@sanchaymittal/cnk-event'

export function makeNotifyForTest(tmpdir: string, suffix = ''): NotifyTarget[] {
  return [{ kind: 'file', path: join(tmpdir, `cnk-test${suffix}.json`) }]
}
