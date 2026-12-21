import { expect, it } from 'vitest'
import { addModelSample, turnStats, type TurnTotals } from '../../runtime/turnStats'
import { readTurnTotals, storeTurnTotals } from './turnStats'

it('aggregates a long turn without retaining rounds or revisiting past responses', () => {
  let totals: TurnTotals | undefined
  const usage = { inputTokens: 4000, outputTokens: 101, totalTokens: 4101, inputTokenDetails: { cacheReadTokens: 3000 } }
  for (let round = 0; round < 10_000; round++) {
    totals = addModelSample('run', totals, { durationMs: 1000, firstTokenMs: 200, outputMs: 800, usage })
  }
  expect(turnStats(readTurnTotals(storeTurnTotals(totals!)))).toMatchObject({ modelCalls: 10_000, toolCalls: 0, modelMs: 10_000_000,
    averageFirstTokenMs: 200, tokensPerSecond: 125, usage: { totalTokens: 41_010_000,
      inputTokenDetails: { cacheReadTokens: 30_000_000 } } })
})

it('retains weighted speed, missing measurements and zero cache counters across round trips', () => {
  const first = addModelSample('run', undefined, { durationMs: 1500, firstTokenMs: 500, outputMs: 1000,
    usage: { inputTokens: 100, outputTokens: 101, totalTokens: 201, inputTokenDetails: { cacheReadTokens: 0 } } })
  const saved = readTurnTotals(storeTurnTotals(first))
  expect(turnStats(saved)).toMatchObject({ modelCalls: 1, toolCalls: 0, tokensPerSecond: 100, usage: { inputTokenDetails: { cacheReadTokens: 0 } } })
  const next = addModelSample('run', saved, { durationMs: 3300, firstTokenMs: 300, outputMs: 3000,
    usage: { inputTokens: 900, outputTokens: 101, totalTokens: 1001, inputTokenDetails: { cacheReadTokens: 120 } } })
  expect(turnStats(next)).toMatchObject({ modelCalls: 2, modelMs: 4800,
    averageFirstTokenMs: 400, tokensPerSecond: 50, usageCalls: 2,
    usage: { inputTokens: 1000, outputTokens: 202, totalTokens: 1202, inputTokenDetails: { cacheReadTokens: 120 } } })
  const partial = readTurnTotals(storeTurnTotals(addModelSample('run', next, { durationMs: 200 })))
  expect(turnStats(partial)).toMatchObject({ modelCalls: 3, usageCalls: 2, averageFirstTokenMs: 400, tokensPerSecond: 50 })
  const unknown = addModelSample('run', partial, { durationMs: 200, usage: { inputTokens: 300, outputTokens: 5, totalTokens: 305 } })
  expect(readTurnTotals(storeTurnTotals(unknown)).usage?.inputTokenDetails?.cacheReadTokens).toBeUndefined()
  expect(turnStats(addModelSample('new', unknown, { durationMs: 50 }))).toMatchObject({ modelCalls: 1, usage: undefined })
})

it('keeps the last usable total and speed if a new sample would overflow a required count', () => {
  const first = addModelSample('run', undefined, { durationMs: 300, firstTokenMs: 100, outputMs: 200,
    usage: { inputTokens: 50, outputTokens: 11, totalTokens: 61 } })
  const next = addModelSample('run', first, { durationMs: 1000, firstTokenMs: 300, outputMs: 700,
    usage: { inputTokens: Number.MAX_SAFE_INTEGER - 2, outputTokens: 2, totalTokens: Number.MAX_SAFE_INTEGER } })
  expect(turnStats(readTurnTotals(storeTurnTotals(next)))).toMatchObject({ modelCalls: 2, usageCalls: 1, modelMs: 1300,
    averageFirstTokenMs: 200, tokensPerSecond: 50, usage: first.usage })
})

it('drops only an overflowing detail counter across a save and restore', () => {
  const sample = { durationMs: 500, usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12,
    inputTokenDetails: { cacheCreationTokens: 1, cacheReadTokens: Number.MAX_SAFE_INTEGER } } }
  const first = addModelSample('run', undefined, sample)
  const next = readTurnTotals(storeTurnTotals(addModelSample('run', first, sample)))
  expect(next).toMatchObject({ usageCalls: 2, usage: { totalTokens: 24,
    inputTokenDetails: { cacheCreationTokens: 2, cacheReadTokens: undefined } } })
})

it('rejects invalid stored counts and incomplete timing denominators', () => {
  const stored = storeTurnTotals(addModelSample('run', undefined, { durationMs: 1 }))
  for (const fields of [{ model_calls: -1 }, { first_count: 2 }, { usage_calls: 1 }, { output_ms: 1 }, { tool_ms: NaN }]) {
    expect(() => readTurnTotals({ ...stored, ...fields })).toThrow()
  }
})
