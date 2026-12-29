import { describe, expect, it } from 'vitest'
import { steady, steadyRows } from '../src/shared/steady'
import type { ThreadRow } from '../src/shared/types'

const copy = <T>(value: T): T => structuredClone(value)

describe('what is read again and says the same', () => {
  it('is the very thing it was', () => {
    const before = { theme: 'dark', times: ['08:00', '17:00'], sound: null, summary: { senders: ['news@example.com'], day: 1 } }
    expect(steady(before, copy(before))).toBe(before)
  })

  it('keeps the parts that did not change when one did', () => {
    const before = { accounts: [{ email: 'a@example.com', unread: 1 }, { email: 'b@example.com', unread: 2 }] }
    const now = copy(before)
    now.accounts[1]!.unread = 3
    const kept = steady(before, now)
    expect(kept).toEqual(now)
    expect(kept).not.toBe(before)
    expect(kept.accounts[0]).toBe(before.accounts[0])
    expect(kept.accounts[1]).not.toBe(before.accounts[1])
  })

  it('never says the same of what is not', () => {
    const different: [unknown, unknown][] = [
      [[1, 2], [1]], [[1], [1, 2]], [[], {}], [{}, []], [{ a: 1 }, {}], [{}, { a: 1 }], [{ a: undefined }, { b: undefined }],
      [null, {}], [{}, null], [undefined, null], ['1', 1], [0, -0], [{ a: [] }, { a: null }], [[undefined], [null]]
    ]
    for (const [before, now] of different) {
      const kept = steady(before, now)
      expect(kept).toStrictEqual(now)
      expect(Object.is(kept, before)).toBe(false)
    }
  })

  it('leaves anything but plain data alone', () => {
    const before = new Uint8Array([1])
    const now = new Uint8Array([2])
    expect(steady(before, now)).toBe(now)
  })
})

describe('the list read again', () => {
  const row = (thread: string, more: Partial<ThreadRow> = {}): ThreadRow => ({
    account: 'a@example.com', thread, subject: `Thread ${thread}`, unread: 0, people: [{ name: 'Mai', address: 'mai@example.com' }], ...more
  } as ThreadRow)
  const before = [row('1'), row('2'), row('3')]

  it('is the same list when nothing in it changed', () => {
    expect(steadyRows(before, copy(before))).toBe(before)
  })

  it('has the same rows under a new one, and only the changed one is another', () => {
    const now = [row('4'), row('1'), row('2', { unread: 1 }), row('3')]
    const kept = steadyRows(before, copy(now))
    expect(kept).toEqual(now)
    expect(kept.map((r) => before.includes(r))).toEqual([false, true, false, true])
  })

  it('is another list when a row went, or two changed places', () => {
    expect(steadyRows(before, copy([before[0]!, before[1]!]))).toEqual([before[0], before[1]])
    expect(steadyRows(before, copy([before[1]!, before[0]!, before[2]!]))).toEqual([before[1], before[0], before[2]])
    expect(steadyRows(before, [])).toEqual([])
  })

  it('is taken as it is when there was none', () => {
    const now = [row('1')]
    expect(steadyRows(null, now)).toBe(now)
    expect(steadyRows([], now)).toBe(now)
  })
})
