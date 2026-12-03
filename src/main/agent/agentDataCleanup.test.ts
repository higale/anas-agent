import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { previewConfig, defaultWorkspaceProject } from '../../test/agentConfigurationFixture'
import { AgentStorage } from './agentStorage'
import { cleanupAgentData } from './agentDataCleanup'

const paths = vi.hoisted(() => ({ root: '' }))
vi.mock('../config/dataDir', async original => ({ ...await original<typeof import('../config/dataDir')>(), getDataDir: () => paths.root }))
vi.mock('../config/appConfig', () => ({ getAppConfigSnapshot: async () => previewConfig() }))
vi.mock('../projectStore', () => ({ listProjects: async () => [defaultWorkspaceProject()], getProject: async () => defaultWorkspaceProject() }))
vi.mock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))
afterEach(async () => { if (paths.root) await rm(paths.root, { recursive: true, force: true }); paths.root = '' })

it('cleans conversations and memory together while preserving pinned conversations', async () => {
  paths.root = await mkdtemp(join(tmpdir(), 'anas-idle-cleanup-'))
  const initial = AgentStorage.openNative(paths.root)
  const removed = initial.createThread(), pinned = initial.createThread()
  initial.updateThread(pinned.id, { pinned: true })
  const memory = initial.preferences.read({ kind: 'global' })
  await initial.preferences.save({ kind: 'global' }, memory.hash, 'Remember this')
  initial.close()
  const result = await cleanupAgentData({ agent_unpinned_threads: true, memories: true })
  expect(result.threads?.deletedThreadIds).toEqual([removed.id])
  expect(result.items).toEqual([
    { target: 'agent_unpinned_threads', ok: true, skipped: false }, { target: 'memories', ok: true }
  ])
  const reopened = AgentStorage.openNative(paths.root)
  try {
    expect(reopened.listThreads().map(thread => thread.id)).toEqual([pinned.id])
    expect(reopened.preferences.read({ kind: 'global' }).content).toBe('')
  } finally { reopened.close() }
})
