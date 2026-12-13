import { describe, expect, it } from 'vitest'
import { profile } from '@main/checks'
import { withBccSelf, type OutgoingMail } from '@main/compose'
import { domainBlock, domainOf } from '@shared/block-domain'
import { accountName, cleanNickname, cleanNicknames, folderKey, folderNicknameOf, nicknameOf, withNickname } from '@shared/nicknames'
import { cleanQuiet, DEFAULT_QUIET, inQuietHours } from '@shared/quiet'

const ME = 'alex@example.com'

describe('nicknames', () => {
  const named = { accountNicknames: { [ME]: 'Uni' }, folderNicknames: { [folderKey(ME, 'Work/Bills')]: 'Bills', [folderKey(ME, '\\All')]: 'Everything' } }

  it('name an account and its folders, and the real name shows without one', () => {
    expect(accountName(named, 'Alex@Example.com')).toBe('Uni')
    expect(accountName(named, 'sam@example.com')).toBe('sam@example.com')
    expect(folderNicknameOf(named, 'ALEX@example.com', 'Work/Bills')).toBe('Bills')
    expect(folderNicknameOf(named, ME, '\\All')).toBe('Everything') // the phone's key for All Mail
    expect(folderNicknameOf(named, ME, 'Work')).toBeUndefined()
  })

  it('are kept short and tidy, and a blank one takes the nickname away', () => {
    expect(cleanNickname('  My   uni  ')).toBe('My uni')
    expect([...cleanNickname('x'.repeat(60))].length).toBe(40)
    expect(withNickname({ [ME]: 'Uni' }, ME, '   ')).toEqual({})
    expect(withNickname({}, ME, 'Work')).toEqual({ [ME]: 'Work' })
  })

  it('from the page or the phone, only strings are kept, and a key like __proto__ is only a key', () => {
    const odd = JSON.parse('{"__proto__": "x", "A@Example.com": "Uni", "b@example.com": 3, "c@example.com": "  "}') as unknown
    const clean = cleanNicknames(odd, true)
    expect(Object.keys(clean).sort()).toEqual(['__proto__', 'a@example.com'])
    expect(Object.getPrototypeOf(clean)).toBe(Object.prototype)
    expect(nicknameOf({ accountNicknames: clean, folderNicknames: {} }, 'toString')).toBeUndefined()
    expect(cleanNicknames([1], false)).toEqual({})
  })

  it('reach the settings through the page as anything else does', () => {
    expect(profile({ accountNicknames: { 'A@Example.com': 'Uni' }, folderNicknames: { [folderKey(ME, 'Bills')]: 'Paid' }, bccSelf: true, newSenders: 'yes' }))
      .toEqual({ accountNicknames: { 'a@example.com': 'Uni' }, folderNicknames: { [folderKey(ME, 'Bills')]: 'Paid' }, bccSelf: true, newSenders: false })
  })
})

describe('Always Bcc myself', () => {
  const mail = (over: Partial<OutgoingMail> = {}): OutgoingMail =>
    ({ from: { name: 'Alex', address: ME }, to: [{ name: '', address: 'sam@example.com' }], cc: [], bcc: [], ...over } as OutgoingMail)

  it('adds the sender to Bcc', () => {
    expect(withBccSelf(mail()).bcc).toEqual([{ name: '', address: ME }])
  })

  it('adds nothing when the sender is already a recipient, in whatever case', () => {
    expect(withBccSelf(mail({ cc: [{ name: '', address: 'ALEX@example.com' }] })).bcc).toEqual([])
    expect(withBccSelf(mail({ bcc: [{ name: '', address: ME }] })).bcc).toEqual([{ name: '', address: ME }])
  })
})

describe('Block @domain', () => {
  it('reads the domain of an address', () => {
    expect(domainOf('Ann@Shop.Example')).toBe('@shop.example')
    expect(domainOf('nobody')).toBeNull()
    expect(domainOf('a@localhost')).toBeNull()
  })

  it('is offered for a sender, and Unblock where the domain is blocked', () => {
    expect(domainBlock('ann@shop.example', [ME], [], false)).toEqual({ domain: '@shop.example', blocked: false })
    expect(domainBlock('ann@shop.example', [ME], ['@Shop.Example'], false)).toEqual({ domain: '@shop.example', blocked: true })
  })

  it('never for your own domain, and only Unblock in Trash or Spam', () => {
    expect(domainBlock('sam@example.com', [ME], [], false)).toBeNull()
    expect(domainBlock(ME, [ME], [], false)).toBeNull()
    expect(domainBlock('ann@shop.example', [ME], [], true)).toBeNull()
    expect(domainBlock('ann@shop.example', [ME], ['@shop.example'], true)).toEqual({ domain: '@shop.example', blocked: true })
  })
})

describe('quiet hours', () => {
  // Friday 6 November 2026, by the wall clock.
  const at = (day: number, hour: number, minute = 0): number => new Date(2026, 10, day, hour, minute).getTime()
  const night = { on: true, from: '22:00', to: '07:00', days: 'every' as const }

  it('are off until switched on', () => {
    expect(inQuietHours({ ...night, on: false }, at(6, 23))).toBe(false)
  })

  it('run across midnight, from the start up to the end', () => {
    expect(inQuietHours(night, at(6, 21, 59))).toBe(false)
    expect(inQuietHours(night, at(6, 22))).toBe(true)
    expect(inQuietHours(night, at(7, 6, 59))).toBe(true)
    expect(inQuietHours(night, at(7, 7))).toBe(false)
  })

  it('within a day, and the same time for both is the whole day', () => {
    const lunch = { ...night, from: '12:00', to: '13:00' }
    expect(inQuietHours(lunch, at(6, 12, 30))).toBe(true)
    expect(inQuietHours(lunch, at(6, 13))).toBe(false)
    expect(inQuietHours({ ...night, from: '09:00', to: '09:00' }, at(6, 3))).toBe(true)
  })

  it('on weekdays, a night belongs to the day it starts on', () => {
    const weekdays = { ...night, days: 'weekdays' as const }
    expect(inQuietHours(weekdays, at(7, 6))).toBe(true) // Friday night, into Saturday
    expect(inQuietHours(weekdays, at(7, 23))).toBe(false) // Saturday night
    expect(inQuietHours(weekdays, at(9, 6))).toBe(false) // Sunday night, into Monday
    expect(inQuietHours(weekdays, at(9, 23))).toBe(true) // Monday night
  })

  it('from anywhere, are cleaned to the default where they make no sense', () => {
    expect(cleanQuiet(null)).toEqual(DEFAULT_QUIET)
    expect(cleanQuiet({ on: true, from: '25:00', to: '7:00', days: 'sometimes' })).toEqual({ ...DEFAULT_QUIET, on: true })
    expect(cleanQuiet({ on: true, from: '23:30', to: '06:15', days: 'weekdays' })).toEqual({ on: true, from: '23:30', to: '06:15', days: 'weekdays' })
  })
})
