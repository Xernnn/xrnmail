import { afterEach, describe, expect, it, vi } from 'vitest'
import { written } from '../src/shared/moments'

afterEach(() => vi.restoreAllMocks())

const WAYS: Intl.DateTimeFormatOptions[] = [
  { hour: '2-digit', minute: '2-digit', hour12: false }, { hour: 'numeric', minute: '2-digit', hour12: true },
  { day: 'numeric', month: 'short', year: undefined }, { day: 'numeric', month: 'short', year: 'numeric' }, { weekday: 'short' }, { month: 'long', year: 'numeric' },
  { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZoneName: 'short' }
]

describe('a moment written', () => {
  it('reads as the date itself would write it, every way the app writes one', () => {
    for (const at of [Date.UTC(2026, 0, 1), Date.UTC(2026, 6, 14, 3, 5, 9), Date.UTC(2024, 1, 29, 23, 59, 59), 0]) {
      for (const way of WAYS) expect(written(at, way), JSON.stringify(way)).toBe(new Date(at).toLocaleString([], way))
    }
  })

  it('says so of a moment that is none, and does not throw', () => {
    for (const at of [NaN, 9e15, Infinity]) expect(written(at, WAYS[0]!)).toBe(new Date(at).toLocaleString([], WAYS[0]))
  })

  it('makes one formatter for a whole list, and another a minute on, wherever the laptop is by then', () => {
    const made = vi.spyOn(Intl, 'DateTimeFormat')
    const now = Date.UTC(2027, 3, 1)
    for (let i = 0; i < 200; i++) written(now - i * 3_600_000, WAYS[2]!, now + i)
    expect(made).toHaveBeenCalledTimes(1)
    written(now, WAYS[2]!, now + 61_000)
    expect(made).toHaveBeenCalledTimes(2)
  })
})
