import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import fs from 'stubborn-fs'

export async function writeJsonFileAtomic(path: string, value: unknown, beforeReplace?: () => Promise<void>): Promise<void> {
  return writeTextFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`, beforeReplace)
}

export async function writeTextFileAtomic(path: string, content: string, beforeReplace?: () => Promise<void>): Promise<void> {
  const targetDir = dirname(path)
  const temp = join(targetDir, `.${basename(path)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`)
  await mkdir(targetDir, { recursive: true })
  try {
    await writeFile(temp, content, 'utf8')
    // Windows readers and file scanners can briefly deny an atomic replacement.
    // Retry that same rename within a deadline; never remove the current config.
    if (!beforeReplace) await fs.retry.rename({ timeout: 2_000, interval: 25 })(temp, path)
    else {
      const deadline = Date.now() + 2_000
      while (true) {
        // A conflict aborts immediately; a failed rename must revalidate on retry.
        await beforeReplace()
        try { await rename(temp, path); break }
        catch (reason) {
          if (!(reason instanceof Error) || !['EMFILE', 'ENFILE', 'EAGAIN', 'EBUSY', 'EACCES', 'EPERM'].includes((reason as NodeJS.ErrnoException).code ?? '')
            || Date.now() >= deadline) throw reason
          await delay(25)
        }
      }
    }
  } catch (reason) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw reason
  }
}
