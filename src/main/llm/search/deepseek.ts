import { isIP } from 'node:net'
import { z } from 'zod/v3'
import { bearer, pick, records, row, searchSpec, term, text, toolInput } from './common'

const pageResponseBytes = 8 * 1024 * 1024
const imageBytes = 32 * 1024 * 1024
const query = () => term().refine(value => value.length <= 20_000 && Array.from(value).length <= 10_000,
  'Use at most 10000 Unicode characters.')

function webUrl(value: string) {
  if (!/^https?:\/\/[^/\\?#]/i.test(value) || /[\s\p{Cc}\\]/u.test(value) || !URL.canParse(value)) return false
  const url = new URL(value)
  return Boolean(url.hostname && !url.username && !url.password)
}
const address = () => term().max(8192).refine(webUrl, 'Supply an HTTP(S) URL without credentials.')
const coordinate = () => z.number().min(0).max(1).optional()
const image = z.object({
  url: address().optional().describe('Public image URL. Supply either url or base64.'),
  base64: z.string().refine(value => value.length % 4 === 0 && value.length <= Math.ceil(imageBytes / 3) * 4
    && /^[A-Za-z0-9+/]+={0,2}$/.test(value) && Buffer.byteLength(value, 'base64') <= imageBytes,
    'Use standard Base64 for an image of at most 32 MiB.').optional().describe('Raw standard Base64, no data: prefix. Prefer a URL.'),
  region: z.object({
    x_min: coordinate(), y_min: coordinate(), x_max: coordinate(), y_max: coordinate()
  }).strict().optional().describe('Optional crop in relative coordinates from 0 to 1. Defaults to the whole image.')
}).strict().superRefine(({ url, base64, region }, ctx) => {
  if ((url === undefined) === (base64 === undefined)) {
    ctx.addIssue({ code: 'custom', message: 'Supply exactly one of image.url and image.base64.' })
  }
  if (region && ((region.x_min ?? 0) >= (region.x_max ?? 1) || (region.y_min ?? 0) >= (region.y_max ?? 1))) {
    ctx.addIssue({ code: 'custom', message: 'Each crop maximum must exceed its minimum.' })
  }
})

const schema = toolInput.extend({
  type: z.enum(['text', 'text_to_image', 'image_to_image']).optional().describe('Default text. Use text_to_image to find images by keywords.'),
  query: query().optional().describe('Required except for image_to_image. Up to 10000 characters. Text searches support site:, -site:, OR, -word, "exact phrase", lang:zh,en, after: and before:YYYY-MM-DD.'),
  image: image.optional().describe('Required only for image_to_image. Optionally add a query to narrow the matches.'),
  count: z.number().int().min(1).max(50).optional().describe('Results to return. Default 10.'),
  ori_question: query().nullable().optional().describe('Optional original user question to clarify a rewritten query, up to 10000 characters.'),
  localization: z.string().trim().refine(value => !value || isIP(value) !== 0, 'Use an IP address.').optional()
    .describe('Optional IP address for local ranking. Omit unless provided for this purpose.'),
  need_content: z.boolean().optional().describe('Include page text or interleaved image and text blocks. Default false. Prefer summaries and use a low count for full pages.')
}).superRefine(({ type, query, image }, ctx) => {
  if (type !== 'image_to_image' && !query) ctx.addIssue({ code: 'custom', message: 'Provide query for text or text_to_image.' })
  if (type === 'image_to_image' && !image) ctx.addIssue({ code: 'custom', message: 'Provide image for image_to_image.' })
  if (type !== 'image_to_image' && image) ctx.addIssue({ code: 'custom', message: 'Only image_to_image accepts image.' })
})

export const deepseekSearch = searchSpec(
  'Search public web pages or find images with DeepSeek. Results include source URLs, summaries, publication dates, rerank_score and authority. Image links expire after seven days.',
  schema, { args: { query: 'Python', count: 1 } },
  (args, key) => ({
    url: 'https://api.deepseek.com/v1/tools/search', headers: bearer(key), body: args,
    timeoutMs: 30_000, maxResponseBytes: args.need_content ? pageResponseBytes : undefined,
    read(data) {
      const type = args.type ?? 'text'
      if (data.type !== type) return
      const results = records(data.results, args.count ?? 10, entry => {
        const url = text(entry.url)
        if (!webUrl(url)) return
        const result = { url, ...pick(entry, ['title', 'snippet', 'summary', 'site_name', 'site_icon', 'date', 'authority', 'rerank_score']) }
        if (type === 'text') return args.need_content && typeof entry.content === 'string' && entry.content
          ? { ...result, content: entry.content } : result
        const image = pick(row(entry.image), ['originurl', 'image_alt', 'url', 'thumbnail_url'])
        return { ...result, image, ...(args.need_content && Array.isArray(entry.content) ? { content: entry.content } : {}) }
      })
      if (results) return { type, results }
    }
  })
)
