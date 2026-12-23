import { describe, expect, it } from 'vitest'
import { saysAttached } from '@shared/attached'
// The phone's tests hold the same samples, byte for byte (xrnmail-android
// `domain/src/test/resources/missing-file-cases.json`): change both. Every message is made up.
import cases from './missing-file-cases.json'

describe('words that say a file is attached', () => {
  it.each(cases)('$attached: "$subject" / "$text"', ({ subject, text, attached }) => {
    expect(saysAttached(subject, text)).toBe(attached)
  })

  it('are looked for quickly, whatever is pasted', () => {
    const started = performance.now()
    for (const text of ['attached to '.repeat(20_000), 'no '.repeat(50_000), '-'.repeat(200_000), 'on '.repeat(50_000), "you attached n't ".repeat(20_000), '\n'.repeat(200_000), 'on a\n'.repeat(40_000), ' '.repeat(200_000)]) {
      saysAttached('', text)
    }
    expect(performance.now() - started).toBeLessThan(2_000)
  })
})
