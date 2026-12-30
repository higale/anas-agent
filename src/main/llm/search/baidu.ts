import { z } from 'zod/v3'
import { bearer, isoDay, link, pick, records, row, searchSpec, term, toolInput } from './common'

const maxima = { web: 50, image: 30, video: 10, aladdin: 5 }
const pageBound = () => z.union([isoDay(), z.enum(['now/d', 'now-1w/d', 'now-2w/d', 'now-1M/d', 'now-3M/d', 'now-6M/d', 'now-1y/d'])])
const schema = toolInput.extend({
  query: term().max(72).refine(value =>
    Array.from(value).reduce((n, c) => n + (/\p{Script=Han}/u.test(c) ? 2 : 1), 0) <= 72,
  'Use at most 72 characters, counting each Chinese character twice.').describe('Chinese keywords, up to 72 characters counting each Han character twice.'),
  edition: z.enum(['standard', 'turbo', 'pro']).optional().describe('Default standard. Turbo and pro have different pricing.'),
  resource_type_filter: z.array(z.object({
    type: z.enum(['web', 'image', 'video', 'aladdin']), top_k: z.number().int().min(0).max(50)
  }).strict()).min(1).max(4).optional().describe('Default 5 web. Max web 50, image 30, video 10 (standard only), aladdin 5. Aladdin cards ignore site and time filters.'),
  search_filter: z.object({
    match: z.object({
      site: z.array(term().max(253)).min(1).max(100).optional().describe('Restrict to hostnames. Does not filter images.'),
      vertical: z.object({
        category: z.enum(['code', 'finance']),
        resource_tags: z.object({ include: z.enum(['qa', 'github']) }).strict().optional()
      }).strict().optional().describe('Turbo/pro beta. For code, select qa or github, or omit resource_tags to search both.'),
      image: z.object({
        size: z.number().int().min(4).max(7).optional().describe('4 small through 7 extra large.'),
        ratio: z.number().int().min(1).max(5).optional().describe('1 tall through 3 square to 5 wide.'),
        format: z.number().int().min(2).max(6).optional().describe('2 BMP, 3 JPG, 4 PNG, 5 JPEG, 6 GIF.'),
        simi_threshold: z.number().min(0).max(1).optional().describe('Lower removes more similar images.')
      }).strict().optional()
    }).strict().optional(),
    range: z.object({
      geo: z.object({ city: z.array(term().max(64)).length(1) }).strict().optional().describe('One Chinese city, e.g. 北京.'),
      page_time: z.object({ gt: pageBound().optional(), gte: pageBound().optional(), lt: pageBound().optional(), lte: pageBound().optional() })
        .strict().optional().describe('Web publication range. Give one lower and one upper bound, e.g. gte now-1w/d and lt now/d.')
    }).strict().optional()
  }).strict().optional().describe('Filter sites, image properties, code or finance vertical, city or web publication dates.'),
  block_websites: z.array(term().max(253)).min(1).max(100).optional().describe('Exclude these sites and their subdomains.'),
  search_recency_filter: z.enum(['week', 'month', 'semiyear', 'year']).optional().describe('Filter web publication dates.'),
  query_policy: z.object({
    enable_rewrite: z.boolean().optional(), query_plan_type: z.literal('deep').optional()
  }).strict().optional().describe('Rewrite long queries or use multi-step planning (deep requires pro).'),
  config_id: term().max(256).optional().describe('Existing Baidu query intervention strategy ID, if supplied by the user.'),
  sort: z.object({ preference: z.enum(['relevance', 'freshness', 'authority', 'quality']) }).strict().optional()
    .describe('Ranking boost on turbo/pro outside the code vertical.'),
  chunks_per_doc: z.number().int().min(1).max(3).optional().describe('Snippet passages on turbo/pro.'),
  compliance_scene: z.enum(['domestic', 'abroad', 'auto']).optional().describe('Turbo only. Foreign content may cost more.'),
  safe_search: z.boolean().optional().describe('Use stricter content filtering.')
}).superRefine(({ edition = 'standard', resource_type_filter, search_filter, query_policy, sort, chunks_per_doc, compliance_scene }, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message })
  const vertical = search_filter?.match?.vertical
  const types = new Set(resource_type_filter?.map(item => item.type))
  if (resource_type_filter && types.size !== resource_type_filter.length) issue('List each resource type once.')
  if (resource_type_filter && !resource_type_filter.some(item => item.top_k > 0)) issue('Request at least one result.')
  for (const { type, top_k } of resource_type_filter ?? []) {
    if (top_k > maxima[type]) issue('Maximum top_k for ' + type + ' is ' + maxima[type] + '.')
  }
  if (edition !== 'standard' && types.has('video')) issue('Video requires standard.')
  if (search_filter?.match?.image && !resource_type_filter?.some(item => item.type === 'image' && item.top_k > 0)) issue('Image filters require image results.')
  if (edition === 'standard' && (vertical || sort || chunks_per_doc)) issue('vertical, sort and chunks_per_doc require turbo or pro.')
  if (edition !== 'pro' && query_policy?.query_plan_type) issue('Deep query planning requires pro.')
  if (edition !== 'turbo' && compliance_scene) issue('compliance_scene requires turbo.')
  if (vertical?.resource_tags && vertical.category !== 'code') issue('resource_tags requires code.')
  if (vertical?.category === 'code' && sort) issue('Code search does not support sort.')
  const range = search_filter?.range?.page_time
  if (range && (!!range.gt === !!range.gte || !!range.lt === !!range.lte)) issue('Specify one lower and one upper page_time bound.')
  const start = range?.gte ?? range?.gt
  const end = range?.lte ?? range?.lt
  if (start && end && !start.startsWith('now') && !end.startsWith('now') && start > end) issue('Publication dates are reversed.')
})

export const baidu = searchSpec(
  'Search Chinese sources with Baidu AI Search. Combine pages, images, videos and Aladdin cards with city, site and time filters. Supports code and finance verticals.',
  schema, { args: { query: 'Python', resource_type_filter: [{ type: 'web', top_k: 1 }] }, list: 'references' },
  ({ query, edition = 'standard', resource_type_filter = [{ type: 'web', top_k: 5 }], ...filters }, key) => ({
    url: 'https://qianfan.baidubce.com/v2/ai_search/web_search', headers: bearer(key),
    timeoutMs: filters.query_policy?.query_plan_type === 'deep' ? 60_000 : undefined,
    body: { messages: [{ role: 'user', content: query }], search_source: 'baidu_search_v2', edition, resource_type_filter, ...filters },
    read(data) {
      if (data.code && data.code !== '0') return
      const references = records(data.references, resource_type_filter.reduce((total, item) => total + item.top_k, 0), entry => {
        const url = link(entry.url)
        if (!url && !link(row(entry.image).url) && !link(row(entry.video).url) && !entry.aladdin) return
        return { url, ...pick(entry, ['title', 'website', 'type', 'date', 'image', 'video', 'aladdin', 'rerank_score', 'authority_score', 'web_extensions',
          entry.snippet ? 'snippet' : 'content']) }
      })
      if (references) return { references }
    }
  })
)
