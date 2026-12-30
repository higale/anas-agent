import { z } from 'zod/v3'
import { bearer, countryCode, isoDay, links, searchSpec, term, toolInput } from './common'

const query = () => term().max(8192).refine(value => Buffer.byteLength(value) <= 8192, 'Limit each query to 8192 UTF-8 bytes.')
const date = () => z.string().regex(/^\d{2}\/\d{2}\/\d{4}$/).refine(value => {
  const [month, day, year] = value.split('/')
  return isoDay().safeParse([year, month, day].join('-')).success
}, 'Use a valid MM/DD/YYYY date.')

const schema = toolInput.extend({
  query: z.union([query(), z.array(query()).min(1).max(5)]).describe('One query or up to five complementary queries, each up to 8192 UTF-8 bytes.'),
  search_type: z.enum(['web', 'fast', 'people']).optional().describe('Default web, fast for latency, people for profiles.'),
  max_results: z.number().int().min(1).max(50).optional().describe('Combined limit across queries. Default 5, max 20 for web/fast or 50 for people.'),
  max_tokens_per_page: z.number().int().min(1).max(1000000).optional().describe('Control snippet length in tokens per source.'),
  search_domain_filter: z.array(term().max(253)).min(1).max(200).optional().describe('Domains or URL paths without protocol. Prefix with - to exclude.'),
  search_language_filter: z.array(z.string().regex(/^[a-z]{2}$/i).toLowerCase()).min(1).max(20).optional().describe('ISO two-letter languages.'),
  country: countryCode().optional(),
  latitude: z.number().min(-90).max(90).optional().describe('Local results. Supply both coordinates.'),
  longitude: z.number().min(-180).max(180).optional(),
  search_recency_filter: z.enum(['hour', 'day', 'week', 'month', 'year']).optional().describe('Alternative to absolute publication dates.'),
  search_after_date_filter: date().optional().describe('Published after MM/DD/YYYY.'),
  search_before_date_filter: date().optional().describe('Published before MM/DD/YYYY.'),
  last_updated_after_filter: date().optional().describe('Updated after MM/DD/YYYY.'),
  last_updated_before_filter: date().optional().describe('Updated before MM/DD/YYYY.'),
  snapshot_as_of: z.string().datetime({ offset: true }).optional().describe('Search as of an RFC 3339 time within the last 365 days. Omit other dates, recency and people.')
}).superRefine((input, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message })
  const published = input.search_after_date_filter || input.search_before_date_filter
  const updated = input.last_updated_after_filter || input.last_updated_before_filter
  if (input.search_type !== 'people' && (input.max_results ?? 5) > 20) issue('Only people accepts more than 20 results.')
  if ((input.latitude === undefined) !== (input.longitude === undefined)) issue('Provide both latitude and longitude.')
  if (published && input.search_recency_filter) issue('Choose recency or absolute publication dates.')
  if (input.snapshot_as_of && (published || updated || input.search_recency_filter || input.search_type === 'people')) {
    issue('Snapshots cannot be combined with time filters or people.')
  }
  for (const [after, before] of [[input.search_after_date_filter, input.search_before_date_filter],
    [input.last_updated_after_filter, input.last_updated_before_filter]]) {
    if (after && before && Date.parse(after) > Date.parse(before)) issue('Date bounds are reversed.')
  }
})

export const perplexity = searchSpec(
  'Run up to five queries together with Perplexity Search for one ranked source list. Filter publication and update dates independently, search historical snapshots or find people.',
  schema, { args: { query: 'Python', max_results: 1 } },
  ({ max_results = 5, ...options }, key) => ({
    url: 'https://api.perplexity.ai/search', headers: bearer(key), body: { ...options, max_results },
    read(data) {
      const results = links(data.results, max_results, ['snippet', 'date', 'last_updated'])
      if (results) return { results }
    }
  })
)
