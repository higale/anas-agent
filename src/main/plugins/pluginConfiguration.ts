import { lstat } from 'node:fs/promises'
import { writeJsonFileAtomic } from '../atomicJson'
import { createResourceConfigWriter } from '../resourceConfigWriter'
import { parsePluginConfiguration, serializePluginConfiguration, type PluginConfiguration } from './pluginRegistration'

const writers = new Map<string, ReturnType<typeof createResourceConfigWriter<PluginConfiguration>>>()

/** Global and expert registrations share one checked write queue. Package files never contain these keys. */
export function pluginConfiguration(dataDirectory: string, file: () => Promise<string>, expertKey?: string) {
  let writer = writers.get(dataDirectory)
  if (!writer) {
    writer = createResourceConfigWriter<PluginConfiguration>({
      file: async () => {
        const path = await file()
        try {
          const info = await lstat(path)
          if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('Invalid or oversized plugin configuration.')
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          await writeJsonFileAtomic(path, { version: 0, plugins: [], order: [] }, async () => {
            try { await lstat(path) } catch (error) {
              if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
              throw error
            }
            throw new Error('Plugin configuration changed; refresh before saving.')
          })
        }
        return path
      }, parse: parsePluginConfiguration, serialize: serializePluginConfiguration,
      conflict: 'Plugin configuration changed; refresh before saving.'
    })
    writers.set(dataDirectory, writer)
  }
  const shared = writer
  if (!expertKey) return shared
  const scope = (root: PluginConfiguration) => (root.expertScopes ??= {})[expertKey] ??= { version: 0, plugins: [], order: [] }
  return {
    run: <T>(operation: (value: PluginConfiguration) => Promise<T>) => shared.run(root => operation(scope(root))),
    read: () => shared.run(async root => scope(root)),
    commit: (value: PluginConfiguration) => shared.run(async root => {
      (root.expertScopes ??= {})[expertKey] = value
      await shared.commit(root)
    })
  }
}
