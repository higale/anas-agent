import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as attachmentStore from './agentAttachmentStore'
import { NativeConversationDatabase } from './nativeConversationDatabase'
import { SqliteMemoryStore } from '../../test/legacyMemoryFixture'
import { FileEditStore } from '../fileEditStore'
import { NativeAgentRuntime } from './nativeAgentRuntime'
import { runtimeLog } from '../runtimeLogger'

vi.mock('../runtimeLogger', () => ({ runtimeLog: vi.fn() }))

const roots: string[] = [], globals: Database.Database[] = []
function openDatabase(file: string, attachmentRoot: string, onFileChanges?: (runId: string) => void) {
  const global = new Database(':memory:'); globals.push(global)
  return NativeConversationDatabase.open(file, { attachmentRoot, onFileChanges,
    memoryStore: new SqliteMemoryStore(global), fileEditStore: new FileEditStore(join(attachmentRoot, '..', 'file_edits')) })
}
afterEach(async () => {
  vi.restoreAllMocks()
  for (const global of globals.splice(0)) global.close()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function editableConversation(onFileChanges?: (runId: string) => void) {
  const root = await mkdtemp(join(tmpdir(), 'anas-history-cleanup-'))
  roots.push(root)
  const attachmentRoot = join(root, 'attachments')
  const temporaryRoot = join(root, 'temporary')
  const databasePath = join(root, 'conversation.sqlite')
  const database = openDatabase(databasePath, attachmentRoot, onFileChanges)
  const source = join(root, 'original.txt')
  await writeFile(source, 'original attachment')
  const thread = database.createThread({ title: 'Editable conversation' })
  const runId = 'editable-run'
  const messageId = `${runId}:input`
  const archived = await attachmentStore.archiveAgentAttachments([{
    path: source, name: 'original.txt', size: 19, mimeType: 'text/plain',
    kind: 'text', contextPolicy: 'conversation'
  }], { threadId: thread.id, runId, messageId }, attachmentRoot)
  database.runs.createRun({ threadId: thread.id, runId, operation: 'agent', attachments: archived,
    message: { id: messageId, value: { id: messageId, kind: 'user', content: 'Keep my draft', context: { runId } } } })
  await database.runs.enter('input', { threadId: thread.id, runId })
  database.runs.store.finish({ threadId: thread.id, runId, expectedRevisionId: database.runs.store.load(thread.id)!.revisionId }, 'completed')
  return { database, databasePath, attachmentRoot, temporaryRoot, thread, runId, messageId, artifact: archived[0].artifact }
}

function runtimeFor(database: NativeConversationDatabase, temporaryRoot: string): NativeAgentRuntime {
  return new NativeAgentRuntime(database, temporaryRoot, { push: () => {} })
}

it.each([false, true])('returns an intact edit draft after cleanup failure and retries on reopen (display failure: %s)', async displayFails => {
  const onFileChanges = vi.fn(() => { if (displayFails) throw new Error('display unavailable') })
  const fixture = await editableConversation(onFileChanges)
  let database = fixture.database
  let runtime = runtimeFor(database, fixture.temporaryRoot)
  try {
    await runtime.waitForStartupCleanup()
    const cleanup = vi.spyOn(attachmentStore, 'deleteArchivedAgentAttachments')
      .mockRejectedValueOnce(Object.assign(new Error('attachment busy'), { code: 'EPERM' }))
    onFileChanges.mockClear()
    const draft = await runtime.prepareMessageEdit({ threadId: fixture.thread.id, messageId: fixture.messageId }, fixture.temporaryRoot)
    expect(draft.snapshot.messages).toEqual([])
    expect(onFileChanges).toHaveBeenCalledWith(fixture.runId)
    if (displayFails) expect(runtimeLog).toHaveBeenCalledWith('warn', 'agent', expect.stringContaining('committed history'),
      { runId: fixture.runId, error: 'display unavailable' })
    expect(database.messages.activities.getRun(fixture.runId)).toBeNull()
    expect(await readFile(draft.attachments[0].path, 'utf8')).toBe('original attachment')
    expect(database.resourceCleanup.listAttachmentFileCleanup()).toEqual([{ id: fixture.artifact.id, path: fixture.artifact.path }])
    expect(await readFile(fixture.artifact.path, 'utf8')).toBe('original attachment')
    await runtime.shutdown()
    database.close()

    cleanup.mockRestore()
    database = openDatabase(fixture.databasePath, fixture.attachmentRoot)
    runtime = runtimeFor(database, fixture.temporaryRoot)
    await runtime.waitForStartupCleanup()
    expect(database.resourceCleanup.listAttachmentFileCleanup()).toEqual([])
    await expect(stat(fixture.artifact.path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(draft.attachments[0].path, 'utf8')).toBe('original attachment')
  } finally {
    await runtime.shutdown()
    database.close()
  }
})

it.each(['archive', 'thread'])('retains pending cleanup when an attachment %s directory is linked and retries after reopening', async kind => {
  const f = await editableConversation()
  const source = kind === 'archive' ? f.attachmentRoot : join(f.attachmentRoot, f.thread.id)
  const outside = join(f.temporaryRoot, '..', 'moved')
  const moved = join(outside, f.artifact.path.slice(source.length))
  let database = f.database, runtime = runtimeFor(database, f.temporaryRoot)
  try {
    await runtime.waitForStartupCleanup()
    await rename(source, outside)
    await symlink(outside, source, process.platform === 'win32' ? 'junction' : 'dir')
    await runtime.truncateMessages({ threadId: f.thread.id, messageId: f.messageId })
    expect(await readFile(moved, 'utf8')).toBe('original attachment')
    expect(database.resourceCleanup.listAttachmentFileCleanup()).toHaveLength(1)
    await runtime.shutdown()
    database.close()
    await unlink(source)
    await rename(outside, source)
    database = openDatabase(f.databasePath, f.attachmentRoot)
    runtime = runtimeFor(database, f.temporaryRoot)
    await runtime.waitForStartupCleanup()
    expect(database.resourceCleanup.listAttachmentFileCleanup()).toEqual([])
    await expect(stat(f.artifact.path)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await runtime.shutdown()
    database.close()
  }
})

it.each(['archive', 'draft'])('rejects an edit through a linked %s before truncating history', async kind => {
  const f = await editableConversation(), runtime = runtimeFor(f.database, f.temporaryRoot)
  const source = kind === 'archive' ? f.attachmentRoot : f.temporaryRoot
  const outside = join(f.temporaryRoot, '..', 'moved')
  try {
    await runtime.waitForStartupCleanup()
    if (kind === 'archive') await rename(source, outside)
    else await mkdir(outside)
    await symlink(outside, source, process.platform === 'win32' ? 'junction' : 'dir')
    const input = { threadId: f.thread.id, messageId: f.messageId }
    await expect(runtime.prepareMessageEdit(input, f.temporaryRoot)).rejects.toThrow()
    expect(f.database.messages.activities.getRun(f.runId)).not.toBeNull()
    if (kind === 'draft') expect(await readdir(outside)).toEqual([])
    await unlink(source)
    if (kind === 'archive') await rename(outside, source)
    const edited = await runtime.prepareMessageEdit(input, f.temporaryRoot)
    expect(await readFile(edited.attachments[0].path, 'utf8')).toBe('original attachment')
  } finally {
    await runtime.shutdown()
    f.database.close()
  }
})

it('does not write or read queue or history attachments through a replaced thread directory', async () => {
  const f = await editableConversation(), runtime = runtimeFor(f.database, f.temporaryRoot)
  const directory = join(f.attachmentRoot, f.thread.id), outside = join(f.temporaryRoot, '..', 'moved')
  const link = async () => {
    await rename(directory, outside)
    await symlink(outside, directory, process.platform === 'win32' ? 'junction' : 'dir')
  }
  const restore = async () => {
    await unlink(directory)
    await rename(outside, directory)
  }
  const input = { id: randomUUID(), threadId: f.thread.id, text: 'Queue', attachments: [{
    path: join(f.temporaryRoot, '..', 'original.txt'), name: 'original.txt', size: 19, mimeType: 'text/plain',
    kind: 'text' as const, contextPolicy: 'conversation' as const
  }] }
  try {
    await runtime.waitForStartupCleanup()
    await link()
    const before = await readdir(outside)
    await expect(runtime.enqueueQueuedInput(input)).rejects.toThrow()
    expect(await readdir(outside)).toEqual(before)
    expect(runtime.listQueuedInputs()).toEqual([])
    await restore()
    const queued = await runtime.enqueueQueuedInput(input)
    expect(await readFile(queued.attachments[0].path, 'utf8')).toBe('original attachment')
    await link()
    expect(runtime.listQueuedInputs()[0].attachments[0]).toMatchObject({ path: '', skippedReason: expect.any(String) })
    expect(f.database.resources.listAttachmentsForThread(f.thread.id)[0]).toMatchObject({ path: '', available: false })
    await restore()
    expect(runtime.listQueuedInputs()).toEqual([queued])
    expect(f.database.resources.listAttachmentsForThread(f.thread.id)[0].available).toBe(true)
  } finally {
    await runtime.shutdown()
    f.database.close()
  }
})

it('rolls history and attachment references back if durable cleanup enqueue fails', async () => {
  const onFileChanges = vi.fn()
  const fixture = await editableConversation(onFileChanges)
  const { database } = fixture, runtime = runtimeFor(database, fixture.temporaryRoot)
  try {
    await runtime.waitForStartupCleanup()
    const raw = (database as unknown as { database: Database.Database }).database
    raw.exec(`CREATE TRIGGER reject_cleanup BEFORE INSERT ON agent_attachment_file_cleanup_outbox
      BEGIN SELECT RAISE(ABORT, 'cleanup unavailable'); END`)
    onFileChanges.mockClear()
    await expect(runtime.prepareMessageEdit({ threadId: fixture.thread.id, messageId: fixture.messageId }, fixture.temporaryRoot)).rejects.toThrow('cleanup unavailable')
    expect(onFileChanges).not.toHaveBeenCalled()
    expect(database.messages.window(fixture.thread.id).messages.map((message) => message.id)).toEqual([fixture.messageId])
    expect(database.messages.activities.getRun(fixture.runId)?.status).toBe('completed')
    expect(database.resources.listAttachmentsForThread(fixture.thread.id).map((attachment) => attachment.id)).toEqual([fixture.artifact.id])
    expect(database.resourceCleanup.listAttachmentFileCleanup()).toEqual([])
    expect(await readFile(fixture.artifact.path, 'utf8')).toBe('original attachment')
  } finally { await runtime.shutdown(); database.close() }
})

it('rejects cleanup entries that would remove an attachment still used by the conversation', async () => {
  const fixture = await editableConversation()
  const { database } = fixture
  try {
    const raw = (database as unknown as { database: Database.Database }).database
    raw.prepare(`INSERT INTO agent_attachment_file_cleanup_outbox(attachment_id, thread_id, storage_path)
      SELECT id, thread_id, storage_path FROM agent_attachments WHERE id = ?`).run(fixture.artifact.id)
    expect(() => database.resourceCleanup.listAttachmentFileCleanup()).toThrow('cannot be scheduled for cleanup')
    expect(await readFile(fixture.artifact.path, 'utf8')).toBe('original attachment')
  } finally { database.close() }
})
