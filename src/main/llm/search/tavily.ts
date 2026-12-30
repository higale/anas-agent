import { z } from 'zod/v3'
import { bearer, isoDay, links, pick, searchSpec, term, toolInput } from './common'

const schema = toolInput.extend({
  query: term().max(1500).describe('Focused search query. Put exact phrases in double quotes.'),
  topic: z.enum(['general', 'news', 'finance']).optional().describe('Mainstream reporting, financial data or the general web.'),
  search_depth: z.enum(['basic', 'advanced', 'fast', 'ultra-fast']).optional()
    .describe('Default basic. Advanced increases precision and costs 2 credits. Ultra-fast returns a single summary per URL.'),
  chunks_per_source: z.number().int().min(1).max(3).optional().describe('Passages per page except in ultra-fast mode.'),
  max_results: z.number().int().min(0).max(20).optional().describe('Default 5. Set 0 for answer or images only.'),
  time_range: z.enum(['day', 'week', 'month', 'year']).optional().describe('Relative publication window.'),
  start_date: isoDay().optional().describe('Published after YYYY-MM-DD.'),
  end_date: isoDay().optional().describe('Published before YYYY-MM-DD.'),
  include_published_date: z.boolean().optional().describe('Request publication dates outside news.'),
  filter_by_published_date: z.boolean().optional().describe('Strict date filtering, including dropping undated results.'),
  max_age_hours: z.number().int().min(-1).max(720).optional().describe('Cache age for changing pages. 0 forces live retrieval, -1 cache only.'),
  include_domains: z.array(term().max(253)).min(1).max(300).optional(),
  include_domains_mode: z.enum(['restrict', 'prefer']).optional().describe('Restrict to included domains or just rank them higher.'),
  exclude_domains: z.array(term().max(253)).min(1).max(150).optional(),
  country: term().max(64).toLowerCase().optional().describe('English country name, e.g. china. Only for general.'),
  language: term().max(32).optional().describe('Boost matching languages, e.g. zh-cn.'),
  filter_by_language: z.boolean().optional().describe('Require the specified language.'),
  exact_match: z.boolean().optional().describe('Require quoted phrases.'),
  safe_search: z.boolean().optional(),
  include_answer: z.union([z.boolean(), z.enum(['basic', 'advanced'])]).optional().describe('Also return a generated answer.'),
  include_raw_content: z.union([z.boolean(), z.enum(['markdown', 'text'])]).optional().describe('Include page content. Use a low max_results.'),
  include_images: z.boolean().optional().describe('Include image matches.'),
  include_image_descriptions: z.boolean().optional().describe('Describe images when include_images is true.'),
  auto_parameters: z.boolean().optional().describe('Let Tavily infer unset options. It may select the more expensive advanced depth.')
}).superRefine((input, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message })
  if (input.country && input.topic && input.topic !== 'general') issue('country requires general.')
  if (input.include_domains_mode && !input.include_domains) issue('include_domains_mode requires include_domains.')
  if (input.include_image_descriptions && !input.include_images) issue('Image descriptions require include_images.')
  if (input.filter_by_language && !input.language) issue('filter_by_language requires language.')
  if (input.chunks_per_source && input.search_depth === 'ultra-fast') issue('ultra-fast does not support chunks_per_source.')
  if (input.start_date && input.end_date && input.start_date > input.end_date) issue('Publication dates are reversed.')
})

export const tavily = searchSpec(
  'Use Tavily for general, news or financial research. Control relevance versus speed, cache freshness, strict language and date filtering. Can return passages, an answer, images and page text.',
  schema, { args: { query: 'Python', max_results: 1 } },
  ({ max_results = 5, ...options }, key) => ({
    url: 'https://api.tavily.com/search', headers: bearer(key) ?? { 'X-Tavily-Access-Mode': 'keyless' },
    body: { ...options, max_results },
    read(data) {
      const results = links(data.results, max_results, ['content', 'score', 'published_date', 'raw_content', 'images'])
      if (results) return { ...pick(data, ['answer']), results, ...pick(data, ['images', 'auto_parameters']) }
    }
  })
)
