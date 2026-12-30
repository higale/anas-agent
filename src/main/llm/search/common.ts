import { z } from 'zod/v3'
import type { SearchToolConfig } from '@shared/searchTools'
import { toolSummarySchema } from '../toolSummary'

export type Row = Record<string, unknown>

interface SearchRequest {
  url: string
  headers?: Record<string, string>
  body?: Row
  timeoutMs?: number
  maxResponseBytes?: number
  read: (data: Row) => Row | undefined
}

export const toolInput = z.object({ summary: toolSummarySchema }).strict()
export const term = () => z.string().trim().min(1)
export const countryCode = () => z.string().regex(/^[a-z]{2}$/i).toUpperCase()
export const isoDay = () => z.string().date()
export const bearer = (key: string) => key ? { Authorization: 'Bearer ' + key } : undefined

export function searchSpec<S extends z.ZodType<Row>>(
  description: string,
  inputSchema: S,
  probe: { args: z.input<S>, list?: string },
  request: (input: z.output<S>, key: string, config: SearchToolConfig) => SearchRequest
) {
  return {
    description, inputSchema, probe,
    request(args: Row, key: string, config: SearchToolConfig) {
      const parsed = inputSchema.parse(args)
      // summary belongs to the activity UI, even for providers with a summary option under contents.
      delete parsed.summary
      return request(parsed, key, config)
    }
  }
}

export function row(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

export function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function link(value: unknown) {
  const url = text(value)
  return url.length <= 4096 && /^https?:\/\//i.test(url) && URL.canParse(url) ? url : undefined
}

export function pick(entry: Row, names: string[]): Row {
  return Object.fromEntries(names.filter(name => entry[name] != null && entry[name] !== '').map(name => [name, entry[name]]))
}

// An empty list is a valid search. A nonempty list with no usable records is not.
export function records(items: unknown, limit: number, read: (entry: Row) => Row | undefined) {
  if (!Array.isArray(items)) return
  const results: Row[] = []
  for (const item of items) {
    if (results.length >= limit) break
    const entry = read(row(item))
    if (entry) results.push(entry)
  }
  if (results.length || !items.length || !limit) return results
}

export function links(items: unknown, limit: number, fields: string[]) {
  return records(items, limit, entry => {
    const url = link(entry.url)
    if (url) return { title: textPrefix(text(entry.title), 400), url, ...pick(entry, fields) }
  })
}

const outputLimit = 64_000
const jsonSize = (value: unknown) => JSON.stringify(value).length

export function textPrefix(value: string, end: number) {
  return value.slice(0, (value.codePointAt(end - 1) ?? 0) > 0xffff ? end - 1 : end)
}

// Account for the quotes and escapes in the JSON the model will receive.
function fitText(value: string, budget: number) {
  let low = 0, high = Math.min(value.length, budget - 2)
  while (low < high) {
    const end = Math.ceil((low + high) / 2)
    if (jsonSize(textPrefix(value, end)) <= budget) low = end
    else high = end - 1
  }
  return textPrefix(value, low)
}

// Preserve the prefix of an ordered list. An image or link must stay intact.
function fitSegments(items: unknown[], budget: number) {
  const result: unknown[] = []
  let remaining = budget - 2
  for (const item of items) {
    const size = jsonSize(item)
    if (size > remaining) {
      const block = row(item)
      if (block.type === 'text' && typeof block.text === 'string') {
        const text = fitText(block.text, remaining - jsonSize({ ...block, text: '' }) + 2)
        if (text) result.push({ ...block, text })
      } else if (typeof item === 'string' && !/^https?:\/\//i.test(item)) {
        const text = fitText(item, remaining)
        if (text) result.push(text)
      }
      break
    }
    result.push(item)
    remaining -= size + 1
  }
  return result
}

// Reserve complete sources first. A long URL near the end of the list must
// not lose its space to the body of an earlier document.
function fitResults(items: unknown[], budget: number) {
  if (!items.every(item => item && typeof item === 'object' && !Array.isArray(item))) {
    return fitSegments(items, budget)
  }
  const entries = []
  let space = budget - 2
  for (const item of items) {
    const record = row(item)
    const source = pick(record, ['url', 'imageUrl', 'img_src', 'attachedToUrl'])
    for (const key of ['image', 'video']) {
      const media = row(record[key])
      const links = pick(media, ['url', 'originurl', 'thumbnail_url'])
      if (Object.keys(links).length) source[key] = links
    }
    const required = jsonSize(source)
    const cost = required + (entries.length ? 1 : 0)
    if (cost > space) break
    space -= cost
    entries.push({ record, source, required, extra: jsonSize(record) - required })
  }

  // Short results need no clipping. Split what remains among the longer ones.
  let count = entries.length
  for (const size of entries.map(entry => entry.extra).sort((a, b) => a - b)) {
    if (size * count > space) break
    space -= size
    count--
  }
  if (!count) return entries.map(entry => entry.record)
  const share = Math.floor(space / count)
  const result: unknown[] = []
  for (const { record, source, required, extra } of entries) {
    const entry = extra <= share ? record : fitFields(record, required + share, source)
    if (extra > share && !Object.keys(entry).length) break
    result.push(entry)
  }
  return result
}

function fitFields(data: Row, budget: number, fixed: Row, root = false): Row {
  // Media links are already reserved. Only their optional metadata competes
  // with the other fields for space.
  const fields = Object.entries(data).filter(([name, value]) => value !== undefined && value !== fixed[name])
    .map(([name, value]) => ({ name, value, size: jsonSize(value), reserved: Object.hasOwn(fixed, name) ? jsonSize(fixed[name]) : 0 }))
    .sort((a, b) => (a.size - a.reserved) - (b.size - b.reserved))
  const output: Row = Object.assign(Object.create(null), fixed)
  let remaining = budget - jsonSize(fixed)
  let comma = Object.keys(fixed).length ? 1 : 0
  for (const [i, { name, value, size, reserved }] of fields.entries()) {
    const cost = reserved ? 0 : jsonSize(name) + 1 + comma
    const available = remaining - cost
    const limit = reserved + Math.floor(available / (fields.length - i))
    if (limit < 2) break
    let part = value
    if (size > limit) {
      if (Array.isArray(value)) part = root ? fitResults(value, limit) : fitSegments(value, limit)
      else if (typeof value === 'string' && name !== 'site_icon') part = fitText(value, limit)
      else if ((root || reserved) && value && typeof value === 'object') part = fitFields(row(value), limit, row(fixed[name]))
      else if (size > available) continue
    }
    output[name] = part
    comma = 1
    remaining -= cost + jsonSize(part) - reserved
  }
  return output
}

export function boundedOutput(data: Row): Row {
  if (jsonSize({ ok: true, ...data }) <= outputLimit) return data
  return fitFields(data, outputLimit - '"ok":true,'.length, { truncated: true }, true)
}
