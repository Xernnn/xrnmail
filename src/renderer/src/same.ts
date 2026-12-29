import { useRef, useState } from 'react'
import { steady } from '@shared/steady'

/** [now], or what it was at the last drawing while the two say the same. */
export function useSteady<T>(now: T): T {
  const kept = useRef(now)
  kept.current = steady(kept.current, now)
  return kept.current
}

/** The same functions at every drawing, each doing what the newest one given does. */
export function useSame<T extends { [name in keyof T]: (...args: never[]) => unknown }>(now: T): T {
  const newest = useRef(now)
  newest.current = now
  const [same] = useState(() => Object.fromEntries((Object.keys(now) as (keyof T)[]).map((name) => [name, (...args: never[]) => newest.current[name](...args)])) as T)
  return same
}
