import { describe, expect, it } from 'vitest'
import { signInCode } from '@main/codes'
// The phone's tests hold the same samples, byte for byte (xrnmail-android
// `domain/src/test/resources/sign-in-code-cases.json`): change both. Every message is made up.
import cases from './sign-in-code-cases.json'

describe('the sign-in code in a message', () => {
  it.each(cases)('$code in "$subject" / "$text"', ({ subject, text, code }) => {
    expect(signInCode(subject, text)).toBe(code)
  })

  it('is looked for quickly, whatever a stranger sends', () => {
    const started = performance.now()
    for (const text of ['code '.repeat(4000), '1'.repeat(20_000), '123 '.repeat(5000), 'verification code '.repeat(2000), 'to sign in enter '.repeat(2000), 'a@'.repeat(10_000), '*'.repeat(20_000)]) {
      expect(signInCode('', text)).toBeNull()
    }
    expect(performance.now() - started).toBeLessThan(2_000)
  })
})
