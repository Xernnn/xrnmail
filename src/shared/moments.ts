/** How long a formatter is kept: any drawing is over by then, and a laptop that has gone to another
 *  time zone is followed. */
const KEPT_MS = 60_000

const kept = new Map<string, Intl.DateTimeFormat>()
let since = 0

/** A moment written as `toLocaleString([], options)` writes it, for options that name its parts. That
 *  makes a new formatter every time, which takes longer than everything else in drawing a row of the
 *  list; this makes one for each way of writing. */
export function written(at: number, options: Intl.DateTimeFormatOptions, now = Date.now()): string {
  if (Math.abs(now - since) > KEPT_MS) {
    kept.clear()
    since = now
  }
  const moment = new Date(at)
  if (Number.isNaN(moment.getTime())) return String(moment) // a formatter would throw
  const key = JSON.stringify(options)
  let format = kept.get(key)
  if (!format) {
    format = new Intl.DateTimeFormat([], options)
    kept.set(key, format)
  }
  return format.format(moment)
}
