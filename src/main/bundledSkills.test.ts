import { readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateBundledDirectories } from './bundledDirectories'
import { validateBundledSkill } from './skillsStore'

describe('bundled Skills', () => {
  it('ships valid system and example Skill directories', async () => {
    const systemRoot = resolve('data/skills')
    const exampleRoot = resolve('data/examples/skills')

    await expect(validateBundledDirectories(systemRoot, validateBundledSkill)).resolves.toBeUndefined()
    await expect(validateBundledDirectories(exampleRoot, validateBundledSkill)).resolves.toBeUndefined()
    expect((await readdir(systemRoot)).sort()).toEqual([
      'config',
      'skill-manager',
      'tool-manager'
    ])
  })
})
