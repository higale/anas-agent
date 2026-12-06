import { imageDimensionsFromData } from 'image-dimensions'
import { open, stat } from 'node:fs/promises'
import { defineTool, type ToolDefinition, type ToolResult } from '../../runtime/toolDefinition'
import { z } from 'zod/v3'
import { resolveWorkspacePath } from '../workspacePath'
import { currentToolExecution } from '../agent/toolExecutionContext'
import { toolSummarySchema } from './toolSummary'

type ImageToolContent = { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string }

const maxImageBytes = 1024 * 1024 * 1024
const maxBatchBytes = maxImageBytes
const maxImages = 10
const mimeTypes = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' } as const

async function readImage(path: string, remainingBytes: number, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const source = await stat(path)
  if (!source.isFile()) throw new Error('path is not a regular file')
  if (source.size === 0 || source.size > maxImageBytes) throw new Error('image must be between 1 byte and 1 GiB')
  if (source.size > remainingBytes) throw new Error('batch image data exceeds 1 GiB; request fewer images')
  const file = await open(path, 'r')
  let bytes: Buffer
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size === 0 || info.size > maxImageBytes) throw new Error('image must be a regular file between 1 byte and 1 GiB')
    if (info.size > remainingBytes) throw new Error('batch image data exceeds 1 GiB; request fewer images')
    const buffer = Buffer.alloc(info.size + 1)
    let offset = 0
    while (offset < buffer.length) {
      signal?.throwIfAborted()
      const read = await file.read(buffer, offset, Math.min(64 * 1024, buffer.length - offset), offset)
      if (!read.bytesRead) break
      offset += read.bytesRead
    }
    const after = await file.stat()
    if (offset !== info.size || after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw new Error('image changed while being read; retry')
    bytes = buffer.subarray(0, offset)
  } finally { await file.close() }
  signal?.throwIfAborted()
  const dimensions = imageDimensionsFromData(bytes)
  if (!dimensions || !(dimensions.type in mimeTypes)) throw new Error('supported image formats: PNG, JPEG and WebP')
  return { bytes, mimeType: mimeTypes[dimensions.type as keyof typeof mimeTypes] }
}

export function imageToolDefinitions(options: { primaryFolder: string; signal?: AbortSignal }): ToolDefinition[] {
  const read = async (paths: string[], labelImages: boolean): Promise<ToolResult> => {
    const signal = currentToolExecution()?.signal ?? options.signal
    const content: ImageToolContent[] = []
    let total = 0
    let failed = false
    for (const requestedPath of paths) {
      signal?.throwIfAborted()
      let path = requestedPath
      try {
        path = resolveWorkspacePath(requestedPath, options.primaryFolder)
        const { bytes, mimeType } = await readImage(path, maxBatchBytes - total, signal)
        const data = bytes.toString('base64')
        total += bytes.length
        if (labelImages) content.push({ type: 'text', text: path })
        content.push({ type: 'image', mimeType, data })
      } catch (error) {
        signal?.throwIfAborted()
        failed = true
        content.push({ type: 'text', text: `${path}: ${error instanceof Error ? error.message : String(error)}` })
      }
    }
    return { content, status: failed ? 'error' : 'success' }
  }
  const path = z.string().trim().min(1).describe('Local image path, absolute or relative to the primary/default folder.')
  const usage = 'Use only for local images whose content is not already included in the current context, or when the user explicitly requests rereading the file. Inspect attached images directly without calling this tool. Use paths supplied by the user or obtained from tool results; never guess a local path from an attachment filename.'
  const limits = 'Supports PNG, JPEG and WebP. Requires a vision-capable model. Local file budget: 1 GiB per image before base64 encoding. The current model\'s configured image input limits are checked when preparing its request. Returns the original image as image content without resizing or re-encoding.'
  return [
    defineTool({ name: 'view_image', description: `View one local image. ${usage} ${limits}`,
      inputSchema: z.object({ summary: toolSummarySchema, path }).strict(), execute: input => read([input.path], false) }),
    defineTool({ name: 'view_multiple_images', description: `View up to 10 local images in input order. ${usage} Each image is preceded by its path; failed files return individual errors without discarding successful images. Local batch budget: 1 GiB total output image data before base64 encoding. ${limits}`,
      inputSchema: z.object({ summary: toolSummarySchema, paths: z.array(path).min(1).max(maxImages) }).strict(), execute: input => read(input.paths, true) })
  ]
}
