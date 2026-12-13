import type { QuietHours } from './types'

export const DEFAULT_QUIET: QuietHours = { on: false, from: '22:00', to: '07:00', days: 'every' }

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/

/** Quiet hours made whole: a time that isn't "HH:MM" takes its first value, days it doesn't know are every day. */
export function cleanQuiet(value: unknown): QuietHours {
  const q = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof QuietHours, unknown>>
  return {
    on: q.on === true,
    from: typeof q.from === 'string' && TIME.test(q.from) ? q.from : DEFAULT_QUIET.from,
    to: typeof q.to === 'string' && TIME.test(q.to) ? q.to : DEFAULT_QUIET.to,
    days: q.days === 'weekdays' ? 'weekdays' : 'every'
  }
}

/**
 * Whether [now] is in quiet hours, by this laptop's wall clock: new mail then is still shown, only
 * without a sound or a pop-up. The phone's (`QuietHours.covers`) rule for rule: a [to] at or before
 * [from] ends the next day, the same time for both is the whole day, and a stretch belongs to the
 * day it starts on, so with weekdays Friday night runs into Saturday and Sunday night isn't kept. A
 * change of clocks in the night makes it an hour shorter or longer; a start the clocks skip begins
 * once the wall clock is past it.
 */
export function inQuietHours(quiet: QuietHours, now: number): boolean {
  if (!quiet.on) return false
  const start = TIME.exec(quiet.from)
  const end = TIME.exec(quiet.to)
  if (!start || !end) return false
  const [sh, sm] = [Number(start[1]), Number(start[2])]
  const [eh, em] = [Number(end[1]), Number(end[2])]
  const endsNextDay = eh * 60 + em <= sh * 60 + sm
  const today = new Date(now)
  for (const back of [1, 0]) {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back)
    const weekday = day.getDay()
    if (quiet.days === 'weekdays' && (weekday === 0 || weekday === 6)) continue
    const begins = new Date(day.getFullYear(), day.getMonth(), day.getDate(), sh, sm).getTime()
    const ends = new Date(day.getFullYear(), day.getMonth(), day.getDate() + (endsNextDay ? 1 : 0), eh, em).getTime()
    if (now >= begins && now < ends) return true
  }
  return false
}
