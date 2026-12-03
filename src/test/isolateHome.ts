import { afterAll, vi } from 'vitest'

// Each worker must fail or initialize inside its own home if a fixture misses a store mock.
const isolated = vi.hoisted(() => {
  const fs = process.getBuiltinModule('node:fs')
  const os = process.getBuiltinModule('node:os')
  const path = process.getBuiltinModule('node:path')
  return { home: fs.mkdtempSync(path.join(os.tmpdir(), 'anas-test-home-')) }
})
vi.mock('node:os', async importOriginal => ({ ...await importOriginal<typeof import('node:os')>(), homedir: () => isolated.home }))
afterAll(async () => {
  const { rm } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  await rm(isolated.home, { recursive: true, force: true })
})
