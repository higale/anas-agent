import { bmpImageDimensions } from '@shared/imageDimensions'
import { app, nativeImage, protocol } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, open, readFile, rm, rmdir, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { imageDimensionsFromData, imageDimensionsFromStream } from 'image-dimensions'
import { maxImageSourceBytes, maxImagePixels, maxImageDimension } from '@shared/imageLimits'
import { getAppConfigSnapshot, getAppSettings, writeAvatarChoice } from './config/appConfig'
import { getAgentAttachmentsDir, getBundledDataDir, getDataDir, getTempDir } from './config/dataDir'
import { assertStorageDirectory } from './projectStorageEntries'
import { runtimeLog } from './runtimeLogger'
import { validateAvatarPng, validateAvatarSvg } from './avatarImage'
import { requireIconChoice } from '@shared/iconChoice'
import type { IconChoice } from '@shared/iconAppearance'
import { armCurrentAgentToolEffect } from './agent/toolEffectScope'
import type { AppAvatar, AttachmentPreview, AttachmentPreviewOptions, AttachmentTextOverflowMode, FileIconImage, FileIconSize, SelectedAttachment, SelectedAttachmentKind } from '@shared/types'

const textAttachmentProbeBytes = 8192
const imagePreviewSize = 240
const maxThumbnailBytes = 4 * 1024 * 1024
const imagePreviewTimeoutMs = 5_000
const maxConcurrentImagePreviews = 3
const maxQueuedImagePreviews = 64
const maxAvatarImageBytes = 50 * 1024 * 1024
const fileIconSizes = new Set<FileIconSize>(['small', 'normal', 'large'])

export const attachmentExtensions = ['txt', 'md', 'markdown', 'json', 'jsonl', 'csv', 'tsv', 'log', 'xml', 'yaml', 'yml', 'toml', 'ini', 'js', 'ts', 'tsx', 'jsx', 'py', 'ps1', 'css', 'html', 'pdf', 'docx', 'pptx', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']

interface TextAttachmentLimit {
  maxChars: number
  overflow: AttachmentTextOverflowMode
}

interface ValidatedImage {
  bytes: number
  height: number
  mimeType: string
  width: number
}

interface PreviewQueueItem<T> {
  key: string
  run: () => Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
}

const imageMimeTypes = new Map([
  ['bmp', 'image/bmp'],
  ['gif', 'image/gif'],
  ['jpeg', 'image/jpeg'],
  ['png', 'image/png'],
  ['webp', 'image/webp']
])
const previewQueue: PreviewQueueItem<AttachmentPreview | null>[] = []
const previewRequests = new Map<string, Promise<AttachmentPreview | null>>()
let activePreviewCount = 0
let avatarMutationQueue = Promise.resolve()
const avatarChangeListeners = new Set<(avatar: AppAvatar) => void>()



function withTimeout<T>(promise: Promise<T>, milliseconds: number, label: string): Promise<T> {
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error(`${label} exceeded ${milliseconds} ms.`)), milliseconds)
    promise.then(resolvePromise, rejectPromise).finally(() => clearTimeout(timer))
  })
}

interface ImageDimensions {
  height: number
  type: 'bmp' | 'gif' | 'jpeg' | 'png' | 'webp'
  width: number
}

function isSupportedStreamImage(header: Uint8Array): boolean {
  const signature = Buffer.from(header)
  return signature.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
    signature.subarray(0, 6).toString('ascii') === 'GIF87a' ||
    signature.subarray(0, 6).toString('ascii') === 'GIF89a' ||
    (signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff) ||
    (signature.subarray(0, 4).toString('ascii') === 'RIFF' && signature.subarray(8, 12).toString('ascii') === 'WEBP')
}

async function readImageDimensions(filePath: string): Promise<ImageDimensions | undefined> {
  const handle = await open(filePath, 'r')
  const header = Buffer.alloc(26)
  try {
    const { bytesRead } = await handle.read(header, 0, header.length, 0)
    const boundedHeader = header.subarray(0, bytesRead)
    const bmp = bmpImageDimensions(boundedHeader)
    if (bmp) return bmp
    if (!isSupportedStreamImage(boundedHeader)) return undefined
  } finally {
    await handle.close()
  }

  const abortController = new AbortController()
  const stream = createReadStream(filePath, { signal: abortController.signal })
  try {
    const dimensions = await withTimeout(
      imageDimensionsFromStream(stream as unknown as ReadableStream<Uint8Array>),
      imagePreviewTimeoutMs,
      'Image metadata read'
    )
    if (!dimensions || !['gif', 'jpeg', 'png', 'webp'].includes(dimensions.type)) return undefined
    return dimensions as ImageDimensions
  } finally {
    abortController.abort()
    stream.destroy()
  }
}

async function validateImage(filePath: string, maxBytes: number | null = maxImageSourceBytes): Promise<ValidatedImage> {
  const info = await stat(filePath)
  if (!info.isFile()) throw new Error('Image preview target is not a file.')
  if (info.size <= 0) throw new Error('Image preview target is empty.')
  if (maxBytes !== null && info.size > maxBytes) {
    throw new Error(`Image preview source exceeds ${Math.round(maxBytes / 1024 / 1024)} MB.`)
  }
  const dimensions = await readImageDimensions(filePath)
  if (!dimensions) throw new Error('Image preview type is not supported.')
  const width = dimensions.width
  const height = dimensions.height
  const mimeType = dimensions.type ? imageMimeTypes.get(dimensions.type) : undefined
  if (!mimeType) throw new Error('Image preview type is not supported.')
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error('Image preview dimensions are invalid.')
  }
  if (width > maxImageDimension || height > maxImageDimension || width * height > maxImagePixels) {
    throw new Error(`Image preview exceeds the ${maxImagePixels.toLocaleString('en-US')} pixel budget.`)
  }
  return { bytes: info.size, height, mimeType, width }
}

function pumpPreviewQueue(): void {
  while (activePreviewCount < maxConcurrentImagePreviews && previewQueue.length > 0) {
    const item = previewQueue.shift()
    if (!item) return
    activePreviewCount += 1
    const work = item.run()
    void withTimeout(work, imagePreviewTimeoutMs, 'Image preview processing').then(item.resolve, item.reject)
    void work.catch(() => undefined).finally(() => {
      activePreviewCount -= 1
      previewRequests.delete(item.key)
      pumpPreviewQueue()
    })
  }
}

function schedulePreview(
  key: string,
  run: () => Promise<AttachmentPreview | null>
): Promise<AttachmentPreview | null> {
  const existing = previewRequests.get(key)
  if (existing) return existing
  if (previewQueue.length >= maxQueuedImagePreviews) {
    return Promise.reject(new Error('Image preview queue is full.'))
  }
  const request = new Promise<AttachmentPreview | null>((resolveRequest, rejectRequest) => {
    previewQueue.push({ key, run, resolve: resolveRequest, reject: rejectRequest })
    pumpPreviewQueue()
  })
  previewRequests.set(key, request)
  return request
}

export function attachmentMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase()
  const mimeTypes: Record<string, string> = {
    '.bmp': 'image/bmp',
    '.css': 'text/css',
    '.csv': 'text/csv',
    '.gif': 'image/gif',
    '.htm': 'text/html',
    '.html': 'text/html',
    '.ini': 'text/plain',
    '.jpeg': 'image/jpeg',
    '.jpg': 'image/jpeg',
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.jsonl': 'application/jsonl',
    '.jsx': 'text/javascript',
    '.log': 'text/plain',
    '.md': 'text/markdown',
    '.markdown': 'text/markdown',
    '.pdf': 'application/pdf',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.png': 'image/png',
    '.ps1': 'text/plain',
    '.py': 'text/x-python',
    '.svg': 'image/svg+xml',
    '.toml': 'application/toml',
    '.ts': 'text/typescript',
    '.tsx': 'text/typescript',
    '.tsv': 'text/tab-separated-values',
    '.txt': 'text/plain',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.webp': 'image/webp',
    '.xml': 'application/xml',
    '.yaml': 'application/yaml',
    '.yml': 'application/yaml'
  }
  return mimeTypes[ext] ?? 'application/octet-stream'
}

function attachmentKind(mimeType: string): SelectedAttachmentKind {
  if (mimeType.startsWith('image/')) return [...imageMimeTypes.values()].includes(mimeType) ? 'image' : 'binary'
  if (mimeType.startsWith('text/') || ['application/json', 'application/jsonl', 'application/toml', 'application/xml', 'application/yaml'].includes(mimeType)) return 'text'
  return 'binary'
}

function bufferLooksLikeText(buffer: Buffer): boolean {
  if (buffer.length === 0) return true
  if (
    buffer.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ||
    buffer.subarray(0, 2).equals(Buffer.from([0xff, 0xfe])) ||
    buffer.subarray(0, 2).equals(Buffer.from([0xfe, 0xff]))
  ) return true
  if (buffer.includes(0)) return false
  const sample = buffer.subarray(0, textAttachmentProbeBytes)
  if (sample.some((byte) => byte > 127)) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(sample)
    } catch {
      return false
    }
  }
  let suspicious = 0
  for (const byte of sample) {
    if (byte === 9 || byte === 10 || byte === 13 || byte === 27) continue
    if (byte >= 32) continue
    suspicious += 1
  }
  return suspicious / sample.length <= 0.02
}

async function fileLooksLikeText(filePath: string): Promise<boolean> {
  const handle = await open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(textAttachmentProbeBytes)
    const result = await handle.read(buffer, 0, textAttachmentProbeBytes, 0)
    return bufferLooksLikeText(buffer.subarray(0, result.bytesRead))
  } finally {
    await handle.close()
  }
}

async function detectAttachmentMimeType(filePath: string): Promise<string> {
  const mimeType = attachmentMimeType(filePath)
  // SVG source is a text attachment, not a supported raster image.
  if (mimeType !== 'application/octet-stream' && mimeType !== 'image/svg+xml') return mimeType
  return await fileLooksLikeText(filePath) ? 'text/plain' : mimeType
}

async function getTextAttachmentLimit(): Promise<TextAttachmentLimit> {
  const { settings } = await getAppConfigSnapshot()
  return {
    maxChars: settings.attachmentTextMaxChars,
    overflow: settings.attachmentTextOverflow
  }
}

function formatCharacterCount(value: number): string {
  return value.toLocaleString('en-US')
}

function limitAttachmentText(text: string, limit: TextAttachmentLimit): Pick<SelectedAttachment, 'text' | 'truncated' | 'skippedReason'> {
  if (text.length <= limit.maxChars) return { text, truncated: false }
  if (limit.overflow === 'error') {
    return {
      skippedReason: `Extracted text is longer than ${formatCharacterCount(limit.maxChars)} characters.`
    }
  }
  return {
    text: text.slice(0, limit.maxChars),
    truncated: true
  }
}

async function readAttachmentText(filePath: string, limit: TextAttachmentLimit) {
  const file = await open(filePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    if (!(await file.stat()).isFile()) throw new Error('Text attachment target is not a file.')
    const decoder = new StringDecoder('utf8')
    const buffer = Buffer.alloc(Math.min(64 * 1024, limit.maxChars + 1))
    const chunks: string[] = []
    let characters = 0
    // One extra UTF-16 code unit distinguishes an exact fit from overflow.
    // Decode incrementally so BOMs and characters split across reads are preserved.
    while (characters <= limit.maxChars) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, limit.maxChars + 1 - characters), null)
      const text = bytesRead ? decoder.write(buffer.subarray(0, bytesRead)) : decoder.end()
      chunks.push(text)
      characters += text.length
      if (!bytesRead) break
    }
    return limitAttachmentText(chunks.join(''), limit)
  } finally { await file.close() }
}

async function readSelectedAttachment(filePath: string, getTextLimit: () => Promise<TextAttachmentLimit>): Promise<SelectedAttachment> {
  const info = await stat(filePath)
  if (!info.isFile()) {
    return {
      path: filePath,
      name: basename(filePath),
      sourcePath: resolve(filePath),
      size: info.size,
      kind: 'binary',
      mimeType: 'application/octet-stream',
      contextPolicy: 'one_turn',
      ...(!info.isDirectory() ? { skippedReason: 'Only files and directories can be selected.' } : {})
    }
  }
  const mimeType = await detectAttachmentMimeType(filePath)
  const kind = attachmentKind(mimeType)
  if (kind === 'image') {
    let validated: ValidatedImage
    try {
      validated = await validateImage(filePath)
    } catch (reason) {
      return {
        path: filePath,
        name: basename(filePath),
        sourcePath: resolve(filePath),
        size: info.size,
        kind,
        mimeType,
        contextPolicy: 'one_turn',
        skippedReason: reason instanceof Error ? reason.message : 'Image validation failed.'
      }
    }
    const buffer = await readFile(filePath)
    if (buffer.length > maxImageSourceBytes) {
      return {
        path: filePath,
        name: basename(filePath),
        sourcePath: resolve(filePath),
        size: buffer.length,
        kind,
        mimeType: validated.mimeType,
        contextPolicy: 'one_turn',
        skippedReason: 'Image changed while the bounded attachment was being read.'
      }
    }
    return {
      path: filePath,
      name: basename(filePath),
      sourcePath: resolve(filePath),
      size: buffer.length,
      kind,
      mimeType: validated.mimeType,
      contextPolicy: 'one_turn',
      dataUri: `data:${validated.mimeType};base64,${buffer.toString('base64')}`
    }
  }
  if (kind !== 'text') {
    runtimeLog('debug', 'attachment', 'Attachment selected for path-only use.', {
      file: filePath,
      mimeType
    })
    return {
      path: filePath,
      name: basename(filePath),
      sourcePath: resolve(filePath),
      size: info.size,
      kind,
      mimeType,
      contextPolicy: 'one_turn'
    }
  }

  const limitedText = await readAttachmentText(filePath, await getTextLimit())
  return {
    path: filePath,
    name: basename(filePath),
    sourcePath: resolve(filePath),
    size: info.size,
    kind,
    mimeType,
    contextPolicy: 'one_turn',
    ...limitedText
  }
}

export async function readSelectedAttachments(filePaths: string[]): Promise<SelectedAttachment[]> {
  const uniquePaths = Array.from(new Set(filePaths.filter((filePath) => filePath.length > 0)))
  let textLimit: Promise<TextAttachmentLimit> | undefined
  const getTextLimit = () => textLimit ??= getTextAttachmentLimit()
  return Promise.all(uniquePaths.map(async (filePath): Promise<SelectedAttachment> => {
    try {
      return await readSelectedAttachment(filePath, getTextLimit)
    } catch (reason) {
      return { path: filePath, name: basename(filePath), sourcePath: resolve(filePath), size: 0, kind: 'binary',
        mimeType: 'application/octet-stream', contextPolicy: 'one_turn',
        skippedReason: reason instanceof Error ? reason.message : 'Failed to read attachment.' }
    }
  }))
}

function temporaryAttachmentLocation(filePath: string): { ownerId: string; directory: string; draftDirectory: string } | undefined {
  const temporaryRoot = resolve(getTempDir(), 'conversations')
  const rel = relative(temporaryRoot, resolve(filePath))
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined
  const [ownerId, kind, draftId, index, ...fileName] = rel.split(sep)
  if (kind !== 'message_edit' || !ownerId || !draftId || !/^\d+$/.test(index ?? '') || fileName.length !== 1) return undefined
  const draftDirectory = join(temporaryRoot, ownerId, kind, draftId)
  return { ownerId, draftDirectory, directory: join(draftDirectory, index) }
}

/** Keep an edited attachment as a conversation-owned file, without carrying its content. */
export async function retainTemporaryAttachment(filePath: string, projectId: string): Promise<string> {
  const location = temporaryAttachmentLocation(filePath)
  if (!location) throw new Error('Invalid temporary attachment.')
  const dataDir = getDataDir()
  assertStorageDirectory(dataDir, location.directory)
  if (!(await lstat(filePath)).isFile()) throw new Error('Invalid temporary attachment.')
  const root = join(getAgentAttachmentsDir(location.ownerId, dataDir, projectId), '_paths')
  assertStorageDirectory(dataDir, root)
  // Do not recreate a conversation that was deleted while its draft was open.
  await mkdir(root).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error })
  const directory = join(root, randomUUID())
  assertStorageDirectory(dataDir, root)
  await mkdir(directory)
  try {
    const path = join(directory, basename(filePath))
    await copyFile(filePath, path)
    return path
  } catch (error) {
    assertStorageDirectory(dataDir, root)
    await rm(directory, { recursive: true, force: true })
    throw error
  }
}

export async function releaseTemporaryAttachments(filePaths: string[]): Promise<void> {
  const dataDir = getDataDir()
  const directories = new Set<string>()
  const drafts = new Set<string>()
  for (const filePath of filePaths) {
    const location = temporaryAttachmentLocation(filePath)
    if (!location) continue
    directories.add(location.directory)
    drafts.add(location.draftDirectory)
  }
  await Promise.all([...directories].map(async directory => {
    assertStorageDirectory(dataDir, directory)
    await rm(directory, { recursive: true, force: true })
  }))
  await Promise.all([...drafts].map(async directory => {
    assertStorageDirectory(dataDir, directory)
    await rmdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code ?? '')) throw error
    })
  }))
}

const attachmentPreviewScheme = 'anas-image'

export function registerAttachmentPreviewScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: attachmentPreviewScheme,
    privileges: { standard: true, secure: true, stream: true } }])
}

export function registerAttachmentPreviewProtocol(): void {
  protocol.handle(attachmentPreviewScheme, async (request) => {
    const url = new URL(request.url)
    const path = url.searchParams.get('path')
    if (url.hostname !== 'local' || !path || !isAbsolute(path) || request.method !== 'GET') {
      return new Response(null, { status: 400 })
    }
    try {
      const image = await validateImage(path, null)
      // Node can open long Windows archive paths that Chromium's file loader rejects.
      const file = await open(path, 'r')
      const stream = file.createReadStream({ signal: request.signal })
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        headers: { 'Content-Type': image.mimeType, 'Content-Length': String(image.bytes), 'Cache-Control': 'no-store' }
      })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}

async function createAttachmentPreview(filePath: string, options: AttachmentPreviewOptions): Promise<AttachmentPreview | null> {
  const extensionMimeType = attachmentMimeType(filePath)
  if (!extensionMimeType.startsWith('image/') || extensionMimeType === 'image/svg+xml') return null
  const image = await validateImage(filePath, null)
  if (options.mode === 'original') return {
    path: filePath,
    mimeType: image.mimeType,
    src: `${attachmentPreviewScheme}://local/?path=${encodeURIComponent(filePath)}`
  }
  const size = options.size ?? imagePreviewSize
  const previewSize = Math.min(Math.max(Math.round(size), imagePreviewSize), 1600)
  const thumbnail = await nativeImage.createThumbnailFromPath(filePath, {
    width: previewSize,
    height: previewSize
  })
  if (thumbnail.isEmpty()) throw new Error('Image thumbnail could not be decoded.')
  const dimensions = thumbnail.getSize()
  if (dimensions.width <= 0 || dimensions.height <= 0 || dimensions.width * dimensions.height > previewSize * previewSize) {
    throw new Error('Image thumbnail dimensions exceed the requested preview budget.')
  }
  const png = thumbnail.toPNG()
  if (png.length > maxThumbnailBytes) {
    throw new Error(`Image thumbnail exceeds ${Math.round(maxThumbnailBytes / 1024 / 1024)} MB.`)
  }
  return {
    path: filePath,
    mimeType: 'image/png',
    src: `data:image/png;base64,${png.toString('base64')}`
  }
}

export function readAttachmentPreview(filePath: string, options: AttachmentPreviewOptions = {}): Promise<AttachmentPreview | null> {
  const normalizedPath = resolve(filePath)
  const mode = options.mode === 'original' ? 'original' : 'thumbnail'
  const size = mode === 'thumbnail' && Number.isFinite(options.size)
    ? Math.min(Math.max(Math.round(options.size as number), imagePreviewSize), 1600)
    : imagePreviewSize
  const normalizedOptions: AttachmentPreviewOptions = { mode, size }
  return schedulePreview(`${normalizedPath}\0${mode}\0${size}`, () => createAttachmentPreview(normalizedPath, normalizedOptions))
}

export async function readFileIcon(filePath: string, size: FileIconSize = 'normal'): Promise<FileIconImage | null> {
  const info = await stat(filePath)
  if (!info.isFile()) return null
  const icon = await app.getFileIcon(filePath, {
    size: fileIconSizes.has(size) ? size : 'normal'
  })
  if (icon.isEmpty()) return null
  return {
    path: filePath,
    dataUri: icon.toDataURL()
  }
}

export async function readAvatarImage(): Promise<AppAvatar> {
  const custom = (await getAppSettings()).profile.assistant.iconChoice
  if (custom) return { icon: custom, source: 'custom' }
  const png = await readFile(join(getBundledDataDir(), 'config', 'assets', 'avatar.png'))
  return { icon: { type: 'image', data: `data:image/png;base64,${png.toString('base64')}` }, source: 'default' }
}

function runAvatarMutation<T>(action: () => Promise<T>): Promise<T> {
  const result = avatarMutationQueue.then(action, action)
  avatarMutationQueue = result.then(() => undefined, () => undefined)
  return result
}

export function onAvatarChanged(listener: (avatar: AppAvatar) => void): () => void {
  avatarChangeListeners.add(listener)
  return () => { avatarChangeListeners.delete(listener) }
}

async function commitAvatar(icon: IconChoice | undefined): Promise<AppAvatar> {
  return runAvatarMutation(async () => {
    await writeAvatarChoice(icon)
    const avatar = await readAvatarImage()
    for (const listener of avatarChangeListeners) {
      try { listener(avatar) } catch (error) { runtimeLog('warn', 'avatar', 'Avatar observer failed after commit.', { error }) }
    }
    return avatar
  })
}

export async function setAvatarSelection(value: unknown): Promise<AppAvatar> {
  const icon = requireIconChoice(value)
  return commitAvatar(icon)
}

async function loadIconImageSource(sourcePath: unknown) {
  if (typeof sourcePath !== 'string' || !sourcePath.trim() || !isAbsolute(sourcePath)) throw new Error('Image source path must be absolute.')
  const path = resolve(sourcePath)
  const info = await stat(path)
  if (!info.isFile() || !info.size || info.size > maxAvatarImageBytes) throw new Error('Image source is invalid or too large.')
  const extension = extname(path).toLowerCase()
  if (!['.svg','.png','.jpg','.jpeg','.webp','.gif','.bmp'].includes(extension)) throw new Error('Unsupported image format.')
  const bytes = await readFile(path)
  if (!bytes.length || bytes.length > maxAvatarImageBytes) throw new Error('Image source is invalid or too large.')
  if (extension === '.svg') {
    if (bytes.length > 1024 * 1024) throw new Error('SVG exceeds 1 MB.')
    return { path, bytes, vector: true, mimeType: 'image/svg+xml' }
  }
  const dimensions = bmpImageDimensions(bytes) ?? imageDimensionsFromData(bytes)
  if (!dimensions || !imageMimeTypes.has(dimensions.type)) throw new Error('Unsupported image format.')
  if (dimensions.width <= 0 || dimensions.height <= 0 || dimensions.width > maxImageDimension || dimensions.height > maxImageDimension || dimensions.width * dimensions.height > maxImagePixels) {
    throw new Error(`Image exceeds the ${maxImagePixels.toLocaleString('en-US')} pixel budget.`)
  }
  return { path, bytes, vector: false, mimeType: imageMimeTypes.get(dimensions.type)! }
}

export async function readIconImageSource(sourcePath: unknown): Promise<import('@shared/iconImageEdit').IconImageSourceFile> {
  const { path, bytes, vector, mimeType } = await loadIconImageSource(sourcePath)
  return { path, data: `data:${mimeType};base64,${bytes.toString('base64')}`, vector }
}

export async function setAvatarImageFromSource(sourcePath: unknown): Promise<AppAvatar> {
  const { path, bytes, vector } = await loadIconImageSource(sourcePath)
  let data: string
  if (vector) {
    data = `data:image/svg+xml;base64,${validateAvatarSvg(bytes).toString('base64')}`
  } else {
    const image = nativeImage.createFromBuffer(bytes)
    if (image.isEmpty()) throw new Error('Avatar image could not be decoded.')
    const { width, height } = image.getSize()
    if (!width || !height) throw new Error('Avatar image dimensions are invalid.')
    const side = Math.min(1024, Math.max(width, height))
    const scale = side / Math.max(width, height)
    const decodedBytes = (scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' }) : image).toPNG()
    const { createCanvas, loadImage } = await import('@napi-rs/canvas')
    const decoded = await loadImage(decodedBytes)
    const canvas = createCanvas(side, side)
    canvas.getContext('2d').drawImage(decoded, (side-decoded.width)/2, (side-decoded.height)/2, decoded.width, decoded.height)
    data = `data:image/png;base64,${validateAvatarPng(canvas.toBuffer('image/png')).toString('base64')}`
  }
  const fingerprint = createHash('sha256').update(data).digest('hex')
  armCurrentAgentToolEffect({ kind: 'avatar_update', target: { path, fingerprint }, recoveryMode: 'idempotent', idempotencyFingerprint: fingerprint })
  return commitAvatar({ type: 'image', data })
}

export function clearAvatarImage(): Promise<AppAvatar> { return commitAvatar(undefined) }
