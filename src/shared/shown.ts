/** What's asked of a page: whether it's out of sight, in the tray say, and word of when that changes. */
interface Page {
  readonly hidden: boolean
  addEventListener(kind: 'visibilitychange', listener: () => void): void
  removeEventListener(kind: 'visibilitychange', listener: () => void): void
}

/** Refreshes [page] each time [subscribe] hears of a change, while it can be seen. Out of sight the
 *  changes are only noted, however many there are, and it's refreshed once as it's shown again:
 *  [missed] then says so. Gives back what ends it. */
export function whileShown(page: Page, subscribe: (heard: () => void) => () => void, refresh: (missed: boolean) => void): () => void {
  let behind = false
  const stop = subscribe(() => {
    if (page.hidden) behind = true
    else refresh(false)
  })
  const shown = (): void => {
    if (page.hidden || !behind) return
    behind = false
    refresh(true)
  }
  page.addEventListener('visibilitychange', shown)
  return () => {
    page.removeEventListener('visibilitychange', shown)
    stop()
  }
}
