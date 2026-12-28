import { describe, expect, it } from 'vitest'
import { whileShown } from '../src/shared/shown'

/** A page that's put away and shown again, and something that changes. */
function setUp(): { put(hidden: boolean): void; change(): void; listening(): number; refreshed: boolean[]; end(): void } {
  const page = Object.assign(new EventTarget(), { hidden: false })
  const changes = new Set<() => void>()
  const refreshed: boolean[] = []
  const end = whileShown(page, (heard) => {
    changes.add(heard)
    return () => changes.delete(heard)
  }, (missed) => refreshed.push(missed))
  return {
    put: (hidden) => {
      page.hidden = hidden
      page.dispatchEvent(new Event('visibilitychange'))
    },
    change: () => changes.forEach((heard) => heard()),
    listening: () => changes.size,
    refreshed,
    end
  }
}

describe('a page that keeps up only while it can be seen', () => {
  it('refreshes with each change while it is shown', () => {
    const page = setUp()
    page.change()
    page.change()
    expect(page.refreshed).toEqual([false, false])
  })

  it('does nothing in the tray, and catches up once when it is shown again', () => {
    const page = setUp()
    page.put(true)
    for (let i = 0; i < 50; i++) page.change()
    expect(page.refreshed).toEqual([])
    page.put(false)
    expect(page.refreshed).toEqual([true])
    page.change()
    expect(page.refreshed).toEqual([true, false])
  })

  it('has nothing to catch up on when nothing changed meanwhile', () => {
    const page = setUp()
    page.put(true)
    page.put(false)
    expect(page.refreshed).toEqual([])
  })

  it('stops hearing of both once it is ended', () => {
    const page = setUp()
    page.put(true)
    page.change()
    page.end()
    page.put(false)
    expect(page.listening()).toBe(0)
    expect(page.refreshed).toEqual([])
  })
})
