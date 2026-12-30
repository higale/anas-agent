import { z } from 'zod/v3'
import { bearer, link, pick, records, row, searchSpec, term, text, toolInput } from './common'

const schema = toolInput.extend({
  discover: z.enum(['domains', 'sub-domains']).optional().describe('Instead of searching, list domains or get tags and parameter definitions for domain.'),
  domain: z.array(term().max(100)).min(1).max(10).optional().describe('For sub-domains only, e.g. ["code","finance"].'),
  query: term().max(8192).optional().describe('Required for searches. A single query. Dates in general queries are not hard filters.'),
  max_results: z.number().int().min(1).max(10).optional().describe('Search result count, default 5.'),
  tag: term().regex(/^[\w-]+\.[\w-]+$/).optional().describe('Full discovered tag such as code.doc. Omit for automatic routing.'),
  params: z.record(term().max(100), z.union([z.string().max(4096), z.boolean(), z.number()])).optional()
    .describe('Only parameters documented by the selected tag. Check required fields and conditions.'),
  zone: z.enum(['cn', 'intl']).optional().describe('Regional routing for China or international results.'),
  language: term().max(32).optional().describe('Preferred language, e.g. zh-CN or en.'),
  format: z.enum(['json', 'markdown']).optional().describe('Choose Markdown for formatted content.')
}).superRefine(({ summary: _summary, discover, domain, ...search }, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message })
  if (discover && Object.values(search).some(value => value !== undefined)) issue('Discover capabilities separately from searching.')
  if ((discover === 'sub-domains') !== !!domain) issue('Provide domain only and always for sub-domains discovery.')
  if (!discover && !search.query) issue('Provide query for searches.')
  if (search.params && !search.tag) issue('params requires a discovered tag.')
})

export const anysearch = searchSpec(
  'Use AnySearch for automatic web routing or specialized sources. For vertical searches first discover domains, then sub-domains for the desired domain, then search with the returned tag and params. Each call makes one request.',
  schema, { args: { query: 'Python', max_results: 1 } },
  ({ discover, domain, max_results = 5, ...options }, key) => {
    const headers = bearer(key)
    if (discover) {
      const url = new URL('https://api.anysearch.com/v1/' + discover)
      for (const name of domain ?? []) url.searchParams.append('domain', name)
      return {
        url: url.href, headers,
        read(data) {
          if (data.code !== 0) return
          const domains = records(row(data.data).domains, 200, entry => {
            if (!text(entry.domain)) return
            const result = pick(entry, ['domain', 'description', 'sub_domain_count'])
            if (discover === 'sub-domains') {
              const tags = records(entry.sub_domains, 200, tag => text(tag.sub_domain) ? pick(tag, ['sub_domain', 'description', 'params']) : undefined)
              if (!tags) return
              result.sub_domains = tags
            }
            return result
          })
          if (domains) return { domains }
        }
      }
    }
    return {
      url: 'https://api.anysearch.com/v1/search', headers, body: { ...options, max_results },
      read(data) {
        if (data.code !== 0) return
        const results = records(row(data.data).results, max_results, entry => {
          const url = link(entry.url)
          if (!url && !(options.tag && (text(entry.content) || text(entry.snippet)))) return
          return { url, ...pick(entry, ['title', 'snippet', 'content', 'published_at', 'read_id', 'metadata']) }
        })
        if (results) return { results }
      }
    }
  }
)
