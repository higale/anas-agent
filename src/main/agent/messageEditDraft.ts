import { randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readFile, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { guardCleanupDirectory } from '../cleanupDirectoryGuard'
import { assertStorageDirectory } from '../projectStorageEntries'
import type { AgentAttachmentArtifact, AgentMessageEditResult, AgentThreadSnapshot } from '../../shared/agentTypes'

/** Copy attachments before truncating their archived history; failed edits
 * discard only the new draft, preserving the original conversation. */
export async function prepareMessageEditDraft(artifacts: AgentAttachmentArtifact[], dataDir: string, temporaryRoot: string,
  truncate: () => Promise<AgentThreadSnapshot>): Promise<AgentMessageEditResult> {
  if (artifacts.length === 0) {
    return {
      snapshot: await truncate(),
      attachments: []
    }
  }

  const draftRoot = join(
    temporaryRoot,
    'message_edit',
    randomUUID()
  )
  assertStorageDirectory(dataDir, draftRoot)
  await mkdir(draftRoot, { recursive: true })
  const verifyDraft = await guardCleanupDirectory(draftRoot)
  try {
    const paths: string[] = []
    for (const [index, artifact] of artifacts.entries()) {
      if (!artifact.available) {
        throw new Error(`Attachment "${artifact.name}" is no longer available.`)
      }
      assertStorageDirectory(dataDir, dirname(artifact.path))
      if (!(await lstat(artifact.path)).isFile()) throw new Error(`Attachment "${artifact.name}" is not a regular file.`)
      const destinationDirectory = join(
        draftRoot,
        String(index).padStart(4, '0')
      )
      await verifyDraft()
      await mkdir(destinationDirectory)
      const destination = join(destinationDirectory, basename(artifact.name))
      assertStorageDirectory(dataDir, destinationDirectory)
      await copyFile(artifact.path, destination)
      paths.push(destination)
    }
    const attachments = await Promise.all(artifacts.map(async (artifact, index) => ({
      path: paths[index],
      name: artifact.name,
      ...(artifact.sourcePath === undefined ? {} : { sourcePath: artifact.sourcePath }),
      size: artifact.size,
      kind: artifact.kind,
      mimeType: artifact.mimeType,
      contextPolicy: artifact.contextPolicy,
      truncated: artifact.textTruncated,
      temporary: true,
      ...(artifact.kind === 'image'
        ? {
            dataUri: `data:${artifact.mimeType};base64,${
              (await readFile(paths[index])).toString('base64')
            }`
          }
        : {})
    })))
    await verifyDraft()
    const snapshot = await truncate()
    return { snapshot, attachments }
  } catch (reason) {
    await verifyDraft()
    assertStorageDirectory(dataDir, draftRoot)
    await rm(draftRoot, { recursive: true, force: true }).catch(() => undefined)
    throw reason
  }
}
