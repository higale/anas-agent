export async function readJsonBody(response: Response, maxBytes = 1024 * 1024): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('response')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new Error('response')
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new Error('response') }
}
