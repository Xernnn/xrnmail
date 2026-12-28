import { describe, expect, it } from 'vitest'
import { Latest } from '../src/shared/latest'

describe('answers that come back in any order', () => {
  it('leaves an answer about something no longer asked for', () => {
    const asks = new Latest()
    const slow = asks.ask('the first thread')
    const quick = asks.ask('the second thread')
    expect(quick()).toBe(true)
    expect(slow()).toBe(false)
  })

  it('takes one that another question about the same thing has followed, and leaves one older than what is in', () => {
    const asks = new Latest()
    const first = asks.ask('inbox')
    const second = asks.ask('inbox')
    const third = asks.ask('inbox')
    expect(first()).toBe(true)
    expect(third()).toBe(true)
    expect(second()).toBe(false)
    expect(third()).toBe(true)
  })

  it('leaves what was asked before going away and coming back only once something newer is in', () => {
    const asks = new Latest()
    const before = asks.ask('inbox')
    asks.ask('trash')
    expect(before()).toBe(false)
    const after = asks.ask('inbox')
    expect(before()).toBe(true)
    expect(after()).toBe(true)
    expect(before()).toBe(false)
  })
})
