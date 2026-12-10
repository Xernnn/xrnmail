import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Presence, type PresenceDeps } from '../src/main/presence'

/** A laptop no one is at, and a phone in use 30 seconds ago, unless the test says otherwise. */
function presence(over: Partial<PresenceDeps> = {}) {
  const deps = {
    on: vi.fn(() => true),
    inUse: vi.fn((): boolean | null => false),
    say: vi.fn(async () => undefined),
    phone: vi.fn(async (): Promise<number | null> => 30_000),
    now: () => Date.now(), // the fake clock's
    ...over
  }
  return { deps, presence: new Presence(deps) }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('whether new mail is quiet here', () => {
  it('is, with the phone in use in the last minute and a half and no one at the laptop', async () => {
    expect(await presence().presence.quiet()).toBe(true)
    expect(await presence({ phone: async () => 90_000 }).presence.quiet()).toBe(true)
  })

  it("isn't, once the phone was put down, or has never been heard of", async () => {
    expect(await presence({ phone: async () => 90_001 }).presence.quiet()).toBe(false)
    expect(await presence({ phone: async () => 120_000 }).presence.quiet()).toBe(false)
    expect(await presence({ phone: async () => null }).presence.quiet()).toBe(false)
  })

  // Both quiet, nobody would hear of it.
  it("isn't, with the laptop in use as well, or when it can't tell, and nothing is asked", () => {
    for (const here of [true, null]) {
      const { deps, presence: one } = presence({ inUse: () => here })
      expect(one.quiet()).toBe(false)
      expect(deps.phone).not.toHaveBeenCalled()
    }
  })

  it("isn't, when the question fails", async () => {
    expect(await presence({ phone: async () => { throw new Error('no answer') } }).presence.quiet()).toBe(false)
  })

  it("isn't, when there's no answer in two seconds, whatever the answer turns out to be", async () => {
    let answer: (ago: number) => void = () => undefined
    const asked = presence({ phone: () => new Promise((resolve) => (answer = resolve)) }).presence.quiet()
    let quiet: boolean | undefined
    void Promise.resolve(asked).then((yes) => (quiet = yes))
    await vi.advanceTimersByTimeAsync(1_999)
    expect(quiet).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(quiet).toBe(false)
    answer(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(quiet).toBe(false)
  })

  it("isn't, with the switch off, and nothing is asked", () => {
    const { deps, presence: one } = presence({ on: () => false })
    expect(one.quiet()).toBe(false)
    expect(deps.phone).not.toHaveBeenCalled()
  })
})

describe('saying the laptop is in use', () => {
  it('is done at once and then each minute, while it is, and within seconds of coming back to it', async () => {
    let here: boolean | null = true
    const { deps, presence: one } = presence({ inUse: () => here })
    one.start()
    expect(deps.say).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(deps.say).toHaveBeenCalledTimes(6)
    here = false
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    here = null
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(deps.say).toHaveBeenCalledTimes(6)
    here = true
    await vi.advanceTimersByTimeAsync(10_000)
    expect(deps.say).toHaveBeenCalledTimes(7)
    one.stop()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(deps.say).toHaveBeenCalledTimes(7)
  })

  it("isn't done with the switch off, and a failure is nothing to stop for", async () => {
    let on = false
    const { deps, presence: one } = presence({ on: () => on, inUse: () => true, say: vi.fn(async () => { throw new Error('no answer') }) })
    one.start()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(deps.say).not.toHaveBeenCalled()
    on = true
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(deps.say).toHaveBeenCalledTimes(2)
    one.stop()
  })
})
