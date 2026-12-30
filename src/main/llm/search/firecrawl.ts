import { z } from 'zod/v3'
import { bearer, countryCode, isoDay, link, pick, records, row, searchSpec, term, text, textPrefix, toolInput, type Row } from './common'

const hostnames = () => z.array(term().max(253).regex(/^[^\s/:?#*]+$/)).min(1).max(100)
const schema = toolInput.extend({
  query: term().max(500).describe('Keywords or search operators such as site:, filetype: and quoted phrases.'),
  sources: z.array(z.enum(['web', 'news', 'images', 'papers', 'alexandria'])).min(1).max(5).optional()
    .describe('Combine sources in one call. Default web. Papers returns research records. Alexandria requires API key and catalog access.'),
  limit: z.number().int().min(1).max(100).optional().describe('Results per source, default 5.'),
  categories: z.array(z.enum(['developer', 'gov', 'research', 'pdf'])).min(1).max(2).optional()
    .describe('Filter web pages. Use developer or gov alone. Research and pdf may be combined.'),
  includeDomains: hostnames().optional().describe('Only these hostnames, without protocol or path.'),
  excludeDomains: hostnames().optional().describe('Block hostnames, including subdomains of included domains.'),
  date: z.object({ from: isoDay().optional(), to: isoDay().optional() }).strict().optional()
    .describe('Publication range for web, news and papers. Give from, to or both as YYYY-MM-DD. Omit tbs.'),
  tbs: term().max(120).optional().describe('Use qdr:h/d/w/m/y for recency, e.g. qdr:w, or sbd:1 to sort by date.'),
  country: countryCode().optional().describe('ISO country, e.g. US. Pair with location for local results.'),
  location: term().max(150).optional().describe('City, region and country, e.g. Paris,France.'),
  safe: z.boolean().optional().describe('Apply SafeSearch.'),
  highlights: z.union([z.boolean(), z.object({ maxCharacters: z.number().int().min(100).max(20000) }).strict()]).optional()
    .describe('Relevant excerpts or false for ordinary descriptions.'),
  scrapeOptions: z.object({
    formats: z.array(z.enum(['markdown', 'links'])).min(1).max(2),
    onlyMainContent: z.boolean().optional(),
    maxAge: z.number().int().nonnegative().optional().describe('Cache age in milliseconds. Zero requests live pages.')
  }).strict().optional().describe('Also scrape matching pages. Uses more credits and time. Keep limit low.'),
  lane: z.enum(['instant', 'ultra']).optional().describe('Default instant. Ultra adds paid structured sources at extra cost.'),
  domainTools: z.boolean().optional().describe('Include catalog tools related to web results. Requires an API key.'),
  toolDetail: z.enum(['compact', 'summary', 'full']).optional().describe('Amount of catalog metadata to retrieve.')
}).superRefine(({ sources, categories, date, tbs, includeDomains, excludeDomains }, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message })
  if (sources && new Set(sources).size !== sources.length) issue('List each source once.')
  if (categories?.length === 2 && !(categories.includes('research') && categories.includes('pdf'))) issue('Only research and pdf can be combined.')
  if (date && (tbs || !(date.from || date.to) || (date.from && date.to && date.from > date.to))) issue('Use one ordered date range or tbs.')
  const blocked = new Set(excludeDomains?.map(domain => domain.toLowerCase()))
  if (includeDomains?.some(domain => blocked.has(domain.toLowerCase()))) issue('Do not include and exclude the same hostname.')
})

export const firecrawl = searchSpec(
  'Use Firecrawl to search web pages, news, images and academic papers together. Can scrape results into Markdown or return outbound links and discover related tools.',
  schema, { args: { query: 'Python', limit: 1 }, list: 'web' },
  ({ sources = ['web'], limit = 5, ...options }, key) => ({
    url: 'https://api.firecrawl.dev/v2/search', headers: bearer(key), body: { ...options, sources, limit },
    timeoutMs: options.scrapeOptions ? 60_000 : undefined,
    read(data) {
      if (data.success !== true) return
      const groups = row(data.data)
      const result: Row = {}
      for (const source of sources) {
        const name = source === 'alexandria' ? 'tools' : source
        if (groups[name] === undefined) continue
        const entries = records(groups[name], limit, entry => {
          if (name === 'papers') return text(entry.title) || text(entry.paperId)
            ? pick(entry, ['paperId', 'primaryId', 'title', 'ids', 'authors', 'abstract', 'createdDate', 'updateDate', 'score']) : undefined
          if (name === 'tools') return text(entry.provider) ? toolRecord(entry) : undefined
          const url = link(entry.url)
          const imageUrl = link(entry.imageUrl)
          if (!url && !(name === 'images' && imageUrl)) return
          return { title: textPrefix(text(entry.title), 400), url, imageUrl,
            ...pick(entry, ['category', 'date', 'snippet', 'highlights', 'imageWidth', 'imageHeight', 'links', 'markdown']),
            description: textPrefix(text(entry.description), 1500) || undefined }
        })
        if (!entries) return
        result[name] = entries
      }
      if (options.domainTools && !result.tools) result.tools = records(groups.tools, 100, toolRecord)
      if (options.lane === 'ultra') result.additionalResults = records(groups.additionalResults, 100, item =>
        pick(item, ['type', 'data', 'attachedToUrl', 'url', 'title', 'summary', 'attribution', 'asOf']))
      if (Object.values(result).some(Array.isArray)) return result
    }
  })
)

function toolRecord(entry: Row) {
  return pick(entry, ['provider', 'capability', 'description', 'name', 'id', 'options', 'response', 'creditsCost', 'perRecord'])
}
