# Fix B.8 — atomicWriteJson race on shared tmp filename (CRITICAL)

## Problem

`src/agents/atomic-write.ts` writes to `<path>.tmp` then `fs.renameSync` to the final path. The tmp filename is shared across all writers — concurrent calls collide:

1. Process A writes content to `decision-cache.json.tmp`
2. Process B writes content to `decision-cache.json.tmp` (overwrites A's tmp)
3. Process A `rename(tmp, final)` succeeds — moves the tmp file
4. Process B `rename(tmp, final)` fails with `ENOENT: no such file or directory, rename '<path>.tmp' -> '<path>'`

**Discovered live** during parallel-dispatch probe of B.5 + B.7 on 2026-05-01: B.5 died with `task:failed` reason

```
ENOENT: no such file or directory, rename '/Users/sanchaymittal/.chanakya/decision-cache.json.tmp' -> '/Users/sanchaymittal/.chanakya/decision-cache.json'
```

while B.7 survived. This now blocks all parallel `chanakya run` dispatches because both processes hit the decision-cache + quota-cache + models-cache atomic-write paths simultaneously during selection.

## Fix

1. In `src/agents/atomic-write.ts`, give every call a unique tmp suffix so concurrent writers cannot collide:

   ```ts
   import { randomBytes } from 'node:crypto'
   // inside atomicWriteJson(path, value)
   const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
   await fs.promises.writeFile(tmp, JSON.stringify(value, null, 2))
   await fs.promises.rename(tmp, path)
   ```

   Use whichever sync/async style matches the existing module. Keep the public function signature unchanged.

2. Ensure that, on a write failure (writeFile or rename), the tmp file is removed if it exists — `fs.promises.unlink(tmp).catch(() => {})` in a `finally`. Otherwise cache dirs accumulate stray `.tmp` files.

3. Add a vitest test in `tests/agents/atomic-write.test.ts` (extend, don't replace) named "concurrent writers" that:
   - Spawns 10 parallel `atomicWriteJson(samePath, payload)` calls.
   - Awaits all and asserts none threw.
   - Asserts the final file content matches one of the inputs (last-writer-wins is fine; the goal is no ENOENT).
   - Asserts no stray `.tmp` files remain in the directory after.

4. Repeat the same test logic in `tests/agents/atomic-write-integration.test.ts` (or a new integration test) using `decision-cache.ts`'s `putDecision` to confirm the fix flows through the actual call site that broke.

## Constraints

- Files in scope: `src/agents/atomic-write.ts`, `tests/agents/atomic-write.test.ts`, `tests/agents/atomic-write-integration.test.ts`.
- Do not change the public API of `atomicWriteJson`. Callers (`decision-cache.ts`, `quota.ts`, `models-cache.ts`) must work unchanged.
- Run `npm run build && npm test`.

## Git steps

1. `git checkout -b fix/p39-b8-atomic-write-race`
2. Implement + tests
3. `git add` only in-scope files
4. `git commit -m "fix(p39/b8): unique-suffix tmp file for concurrent atomicWriteJson"`
5. `git push -u origin fix/p39-b8-atomic-write-race`
6. `gh pr create --title "fix(p39/b8): atomic-write tmp-name race blocks parallel dispatch" --body "<symptom + fix>"`
7. Call `task_complete` with the PR URL
