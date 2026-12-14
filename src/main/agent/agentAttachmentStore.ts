import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  AgentAttachmentArtifact,
  AgentAttachmentInput
} from '@shared/agentTypes'
import { withApplicationDataMutation } from '../applicationDataSnapshot'
import { assertStorageDirectory } from '../projectStorageEntries'

export interface ArchivedAgentAttachment {
  artifact: AgentAttachmentArtifact
  storagePath: string
}

export interface AttachmentStorage {
  readonly dataDir: string
  readonly attachmentRoot: string
}

/** A missing copy keeps its managed path. Never expose a redirected copy to
 * the renderer or use its contents when assembling model input. */
export function archivedAttachmentLocation({ dataDir, attachmentRoot }: AttachmentStorage, storagePath: string) {
  const path = resolve(attachmentRoot, storagePath)
  if (path.startsWith(`${attachmentRoot}${sep}`)) {
    try {
      assertStorageDirectory(dataDir, dirname(path))
      const file = lstatSync(path, { throwIfNoEntry: false })
      if (!file || file.isFile()) return { path, available: !!file }
    } catch {
      // An inaccessible attachment must not prevent opening the conversation.
    }
  }
  return { path: '', available: false }
}

function normalizedStoragePath(root: string, path: string): string {
  const rel = relative(resolve(root), resolve(path))
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new Error('Attachment storage path escaped the managed attachment directory.')
  }
  return rel.split(sep).join('/')
}

function attachmentThreadDirectory(root: string, threadId: string): string {
  const directory = resolve(root, threadId)
  if (!threadId || basename(directory) !== threadId || dirname(directory) !== resolve(root)) {
    throw new Error(`Thread ${threadId} has an invalid managed attachment path.`)
  }
  return directory
}

function storedFileName(sourcePath: string): string {
  const extension = extname(sourcePath)
  return /^\.[a-zA-Z0-9]{1,16}$/.test(extension)
    ? `content${extension.toLowerCase()}`
    : 'content'
}

async function archiveOne(
  input: AgentAttachmentInput,
  context: { threadId: string; runId: string; messageId: string },
  root: string, dataDir: string
): Promise<ArchivedAgentAttachment> {
  const sourcePath = resolve(input.path)
  const sourceInfo = await stat(sourcePath)
  if (!sourceInfo.isFile()) throw new Error(`Attachment "${input.name}" is not a file.`)
  const id = randomUUID()
  const threadRoot = attachmentThreadDirectory(root, context.threadId)
  const temporaryDirectory = join(threadRoot, `.tmp-${id}`)
  const artifactDirectory = join(threadRoot, id)
  const fileName = storedFileName(sourcePath)
  const temporaryPath = join(temporaryDirectory, fileName)
  const finalPath = join(artifactDirectory, fileName)
  assertStorageDirectory(dataDir, threadRoot)
  await mkdir(threadRoot, { recursive: true })
  assertStorageDirectory(dataDir, threadRoot)
  await mkdir(temporaryDirectory)
  try {
    await copyFile(sourcePath, temporaryPath)
    assertStorageDirectory(dataDir, temporaryDirectory)
    await rename(temporaryDirectory, artifactDirectory)
  } catch (reason) {
    assertStorageDirectory(dataDir, threadRoot)
    await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined)
    throw reason
  }
  const createdAt = new Date().toISOString()
  return {
    artifact: {
      id,
      threadId: context.threadId,
      messageId: context.messageId,
      runId: context.runId,
      name: input.name,
      ...(input.sourcePath === undefined ? {} : { sourcePath: input.sourcePath }),
      mimeType: input.mimeType,
      size: sourceInfo.size,
      kind: input.kind,
      path: finalPath,
      available: true,
      textTruncated: Boolean(input.textTruncated),
      contextPolicy: input.contextPolicy,
      createdAt
    },
    storagePath: normalizedStoragePath(root, finalPath)
  }
}

export async function archiveAgentAttachments(
  inputs: AgentAttachmentInput[],
  context: { threadId: string; runId: string; messageId: string },
  root: string, dataDir = dirname(root)
): Promise<ArchivedAgentAttachment[]> {
  if (inputs.length === 0) return []
  const archived: ArchivedAgentAttachment[] = []
  try {
    for (const input of inputs) {
      archived.push(await archiveOne(input, context, root, dataDir))
    }
    return archived
  } catch (reason) {
    await deleteArchivedAgentAttachments(
      archived.map((item) => item.artifact),
      root, dataDir
    )
    throw reason
  }
}

export async function deleteArchivedAgentAttachments(
  attachments: Array<Pick<AgentAttachmentArtifact, 'id' | 'path'>>,
  root: string, dataDir = dirname(root)
): Promise<void> {
  return withApplicationDataMutation(async () => {
    const managedRoot = resolve(root)
    await Promise.all(attachments.map(async (attachment) => {
      if (!attachment.path) return
      const artifactDirectory = resolve(attachment.path, '..')
      if (
        !artifactDirectory.startsWith(`${managedRoot}${sep}`)
        || artifactDirectory.split(/[\\/]/).at(-1) !== attachment.id
      ) {
        throw new Error(`Attachment ${attachment.id} has an invalid managed path.`)
      }
      assertStorageDirectory(dataDir, artifactDirectory)
      await rm(artifactDirectory, { recursive: true, force: true })
    }))
  })
}

export async function deleteArchivedAgentThreadAttachments(
  threadId: string,
  root: string, dataDir = dirname(root)
): Promise<void> {
  return withApplicationDataMutation(async () => {
    const threadRoot = attachmentThreadDirectory(root, threadId)
    assertStorageDirectory(dataDir, threadRoot)
    await rm(threadRoot, { recursive: true, force: true })
  })
}

export function validatedAttachmentInputs(
  value: unknown,
  label: 'Direction' | 'Queued input'
): AgentAttachmentInput[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`${label} attachments must be an array.`)
  return value.map((candidate, index) => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      throw new Error(`${label} attachment ${index + 1} is invalid.`)
    }
    const attachment = candidate as Partial<AgentAttachmentInput>
    if (typeof attachment.path !== 'string' || !attachment.path.trim() || !isAbsolute(attachment.path)) {
      throw new Error(`${label} attachment ${index + 1} requires an absolute file path.`)
    }
    if (typeof attachment.name !== 'string' || !attachment.name.trim()) {
      throw new Error(`${label} attachment ${index + 1} requires a name.`)
    }
    if (typeof attachment.mimeType !== 'string' || !attachment.mimeType.trim()) {
      throw new Error(`${label} attachment ${index + 1} requires a MIME type.`)
    }
    const size = attachment.size
    if (attachment.sourcePath !== undefined && (typeof attachment.sourcePath !== 'string' || !attachment.sourcePath.trim())) {
      throw new Error(`${label} attachment ${index + 1} has an invalid source path.`)
    }
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
      throw new Error(`${label} attachment ${index + 1} has an invalid size.`)
    }
    const kind = attachment.kind
    if (kind !== 'image' && kind !== 'text' && kind !== 'binary') {
      throw new Error(`${label} attachment ${index + 1} has an invalid kind.`)
    }
    const contextPolicy = attachment.contextPolicy
    if (contextPolicy !== 'one_turn' && contextPolicy !== 'conversation') {
      throw new Error(`${label} attachment ${index + 1} has an invalid context policy.`)
    }
    if (
      attachment.textTruncated !== undefined
      && typeof attachment.textTruncated !== 'boolean'
    ) {
      throw new Error(`${label} attachment ${index + 1} has an invalid truncation state.`)
    }
    return {
      path: attachment.path,
      name: attachment.name,
      ...(attachment.sourcePath === undefined ? {} : { sourcePath: attachment.sourcePath }),
      mimeType: attachment.mimeType,
      size,
      kind,
      ...(attachment.textTruncated === undefined
        ? {}
        : { textTruncated: attachment.textTruncated }),
      contextPolicy
    }
  })
}
