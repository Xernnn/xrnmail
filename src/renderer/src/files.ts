import { useEffect, useState } from 'react'

/** How far along the files of a message are, from 0 to 1; null until any of it has come. Files kept
 *  on the laptop never say, as they're there at once. */
export function useFetching(message: number, on: boolean): number | null {
  const [share, setShare] = useState<number | null>(null)
  useEffect(() => {
    setShare(null)
    if (!on) return undefined
    // It never goes back: two fetches of one message could otherwise take turns.
    return window.mail.onFetching((id, got, size) => {
      if (id === message && size > 0 && got > 0) setShare((now) => Math.max(now ?? 0, Math.min(1, got / size)))
    })
  }, [message, on])
  return share
}

export const percent = (share: number): number => Math.min(99, Math.floor(share * 100))
