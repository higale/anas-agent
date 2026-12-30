import { z } from 'zod/v3'
import { searchInstanceUrl } from '@shared/searchTools'
import { link, pick, records, searchSpec, term, text, toolInput } from './common'

const schema = toolInput.extend({
  q: term().max(2048).describe('SearXNG query. Supports instance bangs and engine-specific operators.'),
  engines: term().max(512).optional().describe('Comma-separated engine names enabled on this instance.'),
  categories: term().max(256).optional().describe('Comma-separated categories such as news,science or images.'),
  language: term().max(32).optional().describe('Instance language code, e.g. zh-CN.'),
  pageno: z.number().int().positive().optional().describe('One-based result page. Page size depends on the instance.'),
  time_range: z.enum(['day', 'month', 'year']).optional().describe('For engines that support time filters.'),
  safesearch: z.number().int().min(0).max(2).optional().describe('0 off, 1 moderate, 2 strict where supported.')
})

export const searxng = searchSpec(
  'Metasearch on the configured SearXNG instance. Select its categories or engines and page through aggregated results with engine attribution, answers and suggestions.',
  schema, { args: { q: 'Python' } },
  (options, _key, config) => {
    const url = searchInstanceUrl(config.baseUrl)!
    url.searchParams.set('format', 'json')
    for (const [name, value] of Object.entries(options)) url.searchParams.set(name, String(value))
    return {
      url: url.href,
      read(data) {
        const results = records(data.results, 100, entry => {
          const url = link(entry.url)
          const img_src = link(entry.img_src)
          if (!url && !img_src) return
          return { title: text(entry.title), url, img_src, ...pick(entry, ['engine', 'engines', 'category', 'publishedDate', 'score', 'content', 'author']) }
        })
        if (results) return { results, ...pick(data, ['answers', 'suggestions', 'corrections', 'infoboxes', 'unresponsive_engines']) }
      }
    }
  }
)
