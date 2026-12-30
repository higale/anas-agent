import { z } from 'zod/v3'
import { isoDay, links, pick, records, row, searchSpec, term, toolInput, type Row } from './common'

const schema = toolInput.extend({
  q: term().max(600).refine(value => value.split(/\s+/u).length <= 75, 'Use at most 75 words.')
    .describe('Up to 75 words. Supports operators such as site:, filetype: and exact phrases.'),
  country: z.string().regex(/^([a-z]{2}|all)$/i).toUpperCase().optional().describe('Country code or ALL for worldwide.'),
  search_lang: term().max(12).optional().describe('Result language, e.g. en or zh-hans.'),
  ui_lang: term().max(12).optional().describe('Interface locale, e.g. en-US.'),
  count: z.number().int().min(1).max(20).optional().describe('Web page size, default 5.'),
  offset: z.number().int().min(0).max(9).optional().describe('Zero-based page number, not a result index.'),
  result_filter: z.array(z.enum(['web', 'news', 'videos', 'discussions', 'faq', 'locations', 'infobox'])).min(1).max(7).optional()
    .describe('Requested result sections. Default web. Availability depends on the plan.'),
  location: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).strict().optional()
    .describe('Coordinates for Brave local results. Supply only when relevant.'),
  units: z.enum(['metric', 'imperial']).optional().describe('Measurement units for localized results.'),
  freshness: term().refine(value => {
    if (['pd', 'pw', 'pm', 'py'].includes(value)) return true
    const [from, to, ...extra] = value.split('to')
    return !extra.length && isoDay().safeParse(from).success && isoDay().safeParse(to).success && from <= to
  }, 'Use pd, pw, pm, py or YYYY-MM-DDtoYYYY-MM-DD.').optional().describe('Past day/week/month/year (pd/pw/pm/py) or YYYY-MM-DDtoYYYY-MM-DD.'),
  safesearch: z.enum(['off', 'moderate', 'strict']).optional(),
  spellcheck: z.boolean().optional().describe('Disable to keep unusual spellings and code identifiers.'),
  extra_snippets: z.boolean().optional().describe('Up to five additional excerpts per result on supported plans.'),
  goggles: term().max(4096).optional().describe('Brave Goggle URL or rules for custom ranking.'),
  operators: z.boolean().optional().describe('Interpret search operators.'),
  operators_fallback: z.boolean().optional().describe('Allow relaxed operator matching.')
})

export const brave = searchSpec(
  'Query Brave’s independent index using search operators, Goggles ranking, precise freshness and pagination. Can return news, videos, discussions, FAQs and additional excerpts.',
  schema, { args: { q: 'Python', count: 1 }, list: 'web' },
  ({ q, count = 5, result_filter = ['web'], location, ...options }, key) => {
    const params = new URLSearchParams({ q, count: String(count), text_decorations: 'false', result_filter: result_filter.join(',') })
    for (const [name, value] of Object.entries(options)) params.set(name, String(value))
    return {
      url: 'https://api.search.brave.com/res/v1/web/search?' + params,
      headers: { 'X-Subscription-Token': key,
        ...(location && { 'x-loc-lat': String(location.latitude), 'x-loc-long': String(location.longitude) }) },
      read(data) {
        const result: Row = pick(row(data.query), ['altered', 'more_results_available'])
        for (const group of result_filter) {
          if (data.type === 'search' && data[group] == null) {
            result[group] = []
            continue
          }
          const items = row(data[group]).results
          const entries = group === 'infobox'
            ? records(items, 20, entry => entry.title ? pick(entry, ['title', 'url', 'description', 'long_desc', 'attributes', 'profiles']) : undefined)
            : links(items, group === 'web' ? count : 50,
              ['description', 'page_age', 'age', 'language', 'extra_snippets', 'video', 'question', 'answer', 'forum_name',
                'postal_address', 'opening_hours', 'coordinates', 'rating', 'distance', 'price_range', 'contact'])
          if (!entries) return
          result[group] = entries
        }
        return result
      }
    }
  }
)
