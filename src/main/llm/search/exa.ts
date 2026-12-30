import { z } from 'zod/v3'
import { countryCode, links, pick, searchSpec, term, toolInput } from './common'

const excerpt = () => z.union([z.boolean(), z.object({ maxCharacters: z.number().int().positive() }).strict()])
const domains = () => z.array(term().max(2048)).min(1).max(1200)
const schema = toolInput.extend({
  query: term().max(8192).describe('Describe the pages to find, e.g. peer-reviewed papers on a specific question.'),
  objective: term().max(4096).optional().describe('Specify the goal, preferred sources, exclusions and facts to extract.'),
  type: z.enum(['auto', 'lite', 'deep-lite', 'deep']).optional()
    .describe('Default auto. Lite searches the cached index. Deep modes run multi-step research and may cost more.'),
  additionalQueries: z.array(term().max(8192)).min(1).max(10).optional().describe('Alternative queries for deep and deep-lite only.'),
  numResults: z.number().int().min(1).max(100).optional().describe('Default 5. Maximum may vary by mode.'),
  includeDomains: domains().optional().describe('Restrict to hostnames, paths or wildcards like *.example.org instead of site: syntax.'),
  excludeDomains: domains().optional().describe('Exclude hostnames, paths or wildcard subdomains.'),
  startPublishedDate: z.string().datetime({ offset: true }).optional().describe('Published after this ISO 8601 timestamp.'),
  endPublishedDate: z.string().datetime({ offset: true }).optional().describe('Published before this ISO 8601 timestamp.'),
  userLocation: countryCode().optional().describe('Two-letter ISO country for localized ranking.'),
  moderation: z.boolean().optional().describe('Filter unsafe content.'),
  outputSchema: z.union([
    z.object({ type: z.literal('text'), description: term().max(2048).optional() }).strict(),
    z.object({
      type: z.literal('object'),
      properties: z.record(z.object({
        type: z.enum(['string', 'number', 'integer', 'boolean']), description: term().max(1024).optional()
      }).strict()).refine(fields => Object.keys(fields).length >= 1 && Object.keys(fields).length <= 10, 'Specify 1 to 10 fields.')
    }).strict()
  ]).optional().describe('Synthesize a cited answer as text or up to 10 named scalar fields. Unavailable with lite.'),
  contents: z.object({
    highlights: excerpt().optional().describe('Extract query-relevant passages.'),
    text: excerpt().optional().describe('Fetch page text. Use maxCharacters to keep results compact.'),
    summary: z.union([z.boolean(), z.object({ query: term().max(4096) }).strict()]).optional().describe('Generate per-page summaries at extra cost, optionally focused on a question.'),
    maxAgeHours: z.number().int().min(-1).optional().describe('Maximum cache age. 0 for live, -1 for cached only.')
  }).strict().optional().describe('Defaults to highlights. Lite accepts highlights and text only.')
}).superRefine(({ type, additionalQueries, contents, startPublishedDate, endPublishedDate, outputSchema }, ctx) => {
  if (additionalQueries && type !== 'deep' && type !== 'deep-lite') ctx.addIssue({ code: 'custom', message: 'additionalQueries requires deep or deep-lite.' })
  if (type === 'lite' && (outputSchema || contents?.summary !== undefined || contents?.maxAgeHours !== undefined)) {
    ctx.addIssue({ code: 'custom', message: 'Lite accepts highlights and text only. Omit outputSchema.' })
  }
  if (startPublishedDate && endPublishedDate && Date.parse(startPublishedDate) > Date.parse(endPublishedDate)) {
    ctx.addIssue({ code: 'custom', message: 'Publication dates are reversed.' })
  }
})

export const exa = searchSpec(
  'Find pages by meaning with Exa. Describe a research objective, target domain paths, and request highlights, text or focused summaries. Deep modes can explore query variants.',
  schema, { args: { query: 'Python', numResults: 1 } },
  ({ type = 'auto', numResults = 5, contents = { highlights: true }, ...options }, key) => ({
    url: 'https://api.exa.ai/search', headers: { 'x-api-key': key }, body: { ...options, type, numResults, contents },
    timeoutMs: type === 'deep' || type === 'deep-lite' || contents.summary ? 60_000 : undefined,
    read(data) {
      const results = links(data.results, numResults, ['author', 'publishedDate', 'highlights', 'text', 'summary', 'score'])
      if (results) return { ...pick(data, ['output']), results }
    }
  })
)
