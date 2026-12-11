import { defaultCapabilities, } from '@shared/agentCapabilities'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@shared/types'
import { resolveWorkspaceContentPath } from './workspaceContentPath'

const settings = vi.hoisted(() => ({ projectDefaultDirectory: '' }))
vi.mock('./config/appConfig', () => ({ getAppSettings: async () => settings }))

const roots: string[] = []

function workspaceProject(sourceFolder: string): Project {
  return {
 capabilities: structuredClone(defaultCapabilities), codingMode: false, prompt: '',
    id: 'workspace-project',

    name: 'Workspace',
    pinned: false,
    collapsed: false,
    sourceFolders: [sourceFolder],
    createdAt: '2026-08-26T00:00:00.000Z',
    updatedAt: '2026-08-26T00:00:00.000Z'
  }
}

async function temporaryDirectory(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix))
  roots.push(path)
  return path
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('workspace Markdown file and image paths', () => {
  it('resolves nested file links only in their selected project', async () => {
    const root = await temporaryDirectory('anas-markdown-files-')
    const other = await temporaryDirectory('anas-markdown-other-')
    const path = join('generated', 'kitten-20261210', 'report # 100% literal%20.txt')
    for (const folder of [root, other]) {
      await mkdir(join(folder, 'generated', 'kitten-20261210'), { recursive: true })
      await writeFile(join(folder, path), 'file')
    }
    await expect(resolveWorkspaceContentPath(path, workspaceProject(root))).resolves.toBe(await realpath(join(root, path)))
    await expect(resolveWorkspaceContentPath(path, workspaceProject(other))).resolves.toBe(await realpath(join(other, path)))
    await expect(resolveWorkspaceContentPath(join(root, path))).resolves.toBe(join(root, path))
  })
  it('resolves an empty project folder selection from the configured default', async () => {
    const root = await temporaryDirectory('anas-default-markdown-')
    settings.projectDefaultDirectory = root
    const imagePath = join(root, 'avatar.png')
    await writeFile(imagePath, 'image')
    const project = { ...workspaceProject(root), sourceFolders: [] }
    await expect(resolveWorkspaceContentPath('avatar.png', project)).resolves.toBe(await realpath(imagePath))
    expect(project.sourceFolders).toEqual([])
  })
  it('resolves relative images from the primary project folder', async () => {
    const root = await temporaryDirectory('anas-markdown-image-')
    const imagePath = join(root, 'images', 'avatar.png')
    await mkdir(join(root, 'images'))
    await writeFile(imagePath, 'image')

    await expect(resolveWorkspaceContentPath('images/avatar.png', workspaceProject(root)))
      .resolves.toBe(await realpath(imagePath))
  })

  it('does not resolve relative images without a workspace project', async () => {
    await expect(resolveWorkspaceContentPath('avatar.png')).resolves.toBeUndefined()
  })

  it('rejects relative paths that escape the primary project folder', async () => {
    const parent = await temporaryDirectory('anas-markdown-parent-')
    const root = join(parent, 'workspace')
    await mkdir(root)
    await writeFile(join(parent, 'outside.png'), 'outside')

    await expect(resolveWorkspaceContentPath('../outside.png', workspaceProject(root)))
      .rejects.toThrow('must stay inside the primary project folder')
  })

  it.skipIf(process.platform === 'win32')('rejects a workspace symlink whose target is outside', async () => {
    const root = await temporaryDirectory('anas-markdown-link-root-')
    const outside = await temporaryDirectory('anas-markdown-link-outside-')
    const target = join(outside, 'outside.png')
    await writeFile(target, 'outside')
    await symlink(target, join(root, 'linked.png'))

    await expect(resolveWorkspaceContentPath('linked.png', workspaceProject(root)))
      .rejects.toThrow('must stay inside the primary project folder')
  })
})
