import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createResourceConfigWriter } from './resourceConfigWriter'

let directory: string
let path: string
function writer() {
  return createResourceConfigWriter<{ entries: string[] }>({
    file: async () => path,
    parse: raw => {
      const value = raw as { entries?: unknown }
      if (!Array.isArray(value.entries) || value.entries.some(item => typeof item !== 'string')) throw new Error('Invalid entries')
      return { entries: [...value.entries] }
    },
    serialize: value => ({ entries: [...value.entries] }),
    conflict: 'Resource configuration changed'
  })
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'anas-resource-writer-'))
  path = join(directory, 'settings.json')
  await writeFile(path, JSON.stringify({ entries: [], unrelated: false }))
})
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

describe('resource config writes', () => {
  it('restores exact bytes and the operation snapshot after a failed package removal', async () => {
    const config = writer(), before = await readFile(path, 'utf8')
    await config.run(async draft => {
      draft.entries.push('temporary')
      const prepared = config.prepare(draft)
      await config.publish(prepared)
      await config.restore(prepared)
      expect(await readFile(path, 'utf8')).toBe(before)
      expect((await config.read()).entries).toEqual([])
      await config.run(async restored => { restored.entries.push('retry'); await config.commit(restored) })
    })
    expect((await config.read()).entries).toEqual(['retry'])
  })

  it('refuses rollback after an external edit or a later local commit', async () => {
    const config = writer()
    await config.run(async () => {
      const prepared = config.prepare({ entries: ['removed'] })
      await config.publish(prepared)
      await writeFile(path, JSON.stringify({ entries: ['external'] }))
      await expect(config.restore(prepared)).rejects.toThrow('configuration changed')
    })
    await config.run(async () => {
      const prepared = config.prepare({ entries: ['removed'] })
      await config.publish(prepared)
      await config.commit({ entries: ['later'] })
      await expect(config.restore(prepared)).rejects.toThrow('configuration changed')
    })
    expect((await config.read()).entries).toEqual(['later'])
  })

  it('shares a current snapshot with nested discovery and commits both changes', async () => {
    const config = writer()
    await config.run(async draft => {
      await config.run(async nested => {
        expect(nested).toBe(draft)
        nested.entries.push('discovered')
        await config.commit(nested)
      })
      draft.entries.push('selected')
      await config.commit(draft)
    })
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ entries: ['discovered', 'selected'], unrelated: false })
  })

  it('serializes concurrent saves without losing discoveries', async () => {
    const config = writer()
    await Promise.all(['a', 'b', 'c'].map(entry => config.run(async draft => {
      draft.entries.push(entry)
      await config.commit(draft)
    })))
    expect((await config.read()).entries).toEqual(['a', 'b', 'c'])
  })

  it('preserves an external edit and rejects a stale save', async () => {
    const config = writer()
    await expect(config.run(async draft => {
      draft.entries.push('local')
      await writeFile(path, JSON.stringify({ entries: ['external'], unrelated: true }))
      await config.commit(draft)
    })).rejects.toThrow('configuration changed')
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ entries: ['external'], unrelated: true })
    expect((await config.read()).entries).toEqual(['external'])
  })

  it('does not persist a cancelled draft or invalid values, and accepts the next operation', async () => {
    const config = writer(), before = await readFile(path, 'utf8')
    await config.run(async draft => { draft.entries.push('cancelled') })
    expect(await readFile(path, 'utf8')).toBe(before)
    await expect(config.run(async () => { await config.commit({ entries: [42 as unknown as string] }) })).rejects.toThrow('Invalid')
    expect(await readFile(path, 'utf8')).toBe(before)
    await config.run(async draft => { draft.entries.push('saved'); await config.commit(draft) })
    expect((await config.read()).entries).toEqual(['saved'])
    await expect(config.commit({ entries: [] })).rejects.toThrow('active configuration operation')
  })
})
