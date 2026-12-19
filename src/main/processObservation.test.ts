import { createRequire } from 'node:module'
import { expect, it, vi } from 'vitest'
import { inspectProcess } from './processObservation'

it.runIf(process.platform === 'win32')('distinguishes exit during image lookup from a failed inspection of a live process', () => {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi').default
  const close = vi.fn()
  const kernel: Record<string, unknown> = {
    OpenProcess: (_access: number, _inherit: number, pid: number) => ({ pid, exited: false }),
    WaitForSingleObject: (handle: { exited: boolean }) => handle.exited ? 0 : 258,
    GetProcessTimes: () => 1,
    QueryFullProcessImageNameW: (handle: { pid: number; exited: boolean }) => {
      handle.exited = handle.pid === 101
      return 0
    },
    CloseHandle: close
  }
  const load = vi.spyOn(koffi, 'load').mockReturnValue({
    func: (_convention: string, name: string) => kernel[name] ?? vi.fn()
  } as unknown as ReturnType<typeof koffi.load>)
  try {
    expect(inspectProcess(101)).toBeUndefined()
    expect(() => inspectProcess(102)).toThrow('Cannot read process 102 executable')
    expect(close).toHaveBeenCalledTimes(2)
  } finally { load.mockRestore() }
})
