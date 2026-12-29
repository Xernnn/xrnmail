import type { ThreadRow } from './types'

const plain = (value: object): boolean => Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype

/** What's just been read, but with each part that says what it did [before] being that same part, so
 *  whatever is drawn from it can tell by looking that it needn't be drawn again. Read whole and the
 *  same throughout, it's [before] itself. For plain data, as the main process sends it. */
export function steady<T>(before: T, now: T): T {
  if (Object.is(before, now)) return before
  if (typeof before !== 'object' || typeof now !== 'object' || before === null || now === null) return now
  if (Array.isArray(before) !== Array.isArray(now) || !plain(before) || !plain(now)) return now
  const old = before as Record<string, unknown>
  const fresh = now as Record<string, unknown>
  const keys = Object.keys(fresh)
  let same = keys.length === Object.keys(old).length
  const kept: Record<string, unknown> | unknown[] = Array.isArray(now) ? [] : {}
  for (const key of keys) {
    const part = steady(old[key], fresh[key])
    ;(kept as Record<string, unknown>)[key] = part
    if (!Object.is(part, old[key]) || !(key in old)) same = false
  }
  return same ? before : kept as T
}

const keyOf = (row: ThreadRow): string => `${row.account}/${row.thread}`

/** The same for the list: a thread is held against itself, wherever it has moved to. */
export function steadyRows(before: ThreadRow[] | null, now: ThreadRow[]): ThreadRow[] {
  if (!before || before.length === 0) return now
  const old = new Map(before.map((row) => [keyOf(row), row]))
  const rows = now.map((row) => steady(old.get(keyOf(row)) ?? row, row))
  return rows.length === before.length && rows.every((row, i) => row === before[i]) ? before : rows
}
