import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DraftFiles } from '@main/draft-files'
import { MemorySecrets } from '@main/secrets'
import { SmtpSender } from '@main/sender'
import { MailService } from '@main/service'
import { heldAsNew, namesSender } from '@main/screener'
import { ImapSource, ImapWatcher } from '@main/source'
import { Store } from '@main/store'
import { ImapWriter } from '@main/writer'
import type { Settings } from '@shared/types'
import { FakeGmail, rawMail } from './fake-gmail'
import { FakeSmtp } from './fake-smtp'
import { secondVersionProfile } from './old-profile'

const eventually = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 15_000, interval: 15 })
const at = (hour: number, minute = 0): number => new Date(2026, 10, 6, hour, minute).getTime()
const ME = 'me@example.com'

describe('who is new', () => {
  const settings = (over: Partial<Settings> = {}): Settings => ({
    newSenders: true, accepted: [], blocked: [], muted: [], batch: { vip: [] }, summary: { senders: [] }, ...over
  } as unknown as Settings)
  const mail = { from: 'Ann@Shop.Example', arrived: 2000, inbox: true }
  const held = (s: Settings, m = mail, known = false): boolean => heldAsNew(m, 1000, ['me@example.com'], s, () => known)

  it('holds a stranger, and only while New senders is on', () => {
    expect(held(settings())).toBe(true)
    expect(held(settings({ newSenders: false }))).toBe(false)
  })

  it('holds nothing from before the account was first read here, nor outside the inbox', () => {
    expect(held(settings(), { ...mail, arrived: 1000 })).toBe(false)
    expect(held(settings(), { ...mail, inbox: false })).toBe(false)
  })

  it('never holds your own mail, a blocked sender, or mail with no sender', () => {
    expect(held(settings(), { ...mail, from: 'Me@Example.com' })).toBe(false)
    expect(held(settings({ blocked: ['@shop.example'] }))).toBe(false) // blocked wins: to Trash, not here
    expect(held(settings(), { ...mail, from: 'undisclosed' })).toBe(false)
  })

  it('lets in a sender the settings name, by address or @domain', () => {
    expect(held(settings({ accepted: ['ann@shop.example'] }))).toBe(false)
    expect(held(settings({ accepted: ['@shop.example'] }))).toBe(false)
    expect(held(settings({ muted: ['ann@shop.example'] }))).toBe(false)
    expect(held(settings({ batch: { vip: ['@shop.example'] } } as Partial<Settings>))).toBe(false)
    expect(held(settings({ summary: { senders: ['ann@shop.example'] } } as Partial<Settings>))).toBe(false)
    expect(namesSender(settings({ accepted: ['@other.example'] }), 'ann@shop.example')).toBe(false)
  })

  it('asks what the account knows only when the rest leaves it open', () => {
    const known = vi.fn(() => true)
    expect(heldAsNew(mail, 1000, [], settings(), known)).toBe(false)
    expect(known).toHaveBeenCalledOnce()
    heldAsNew(mail, 1000, [], settings({ accepted: ['ann@shop.example'] }), known)
    expect(known).toHaveBeenCalledOnce()
  })
})

describe('known senders in an older file', () => {
  // Turned on the day the laptop updates, New senders must not hold everyone the account already knew.
  it('are read from the mail already there, outside Trash and Spam', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xrnmail-known-'))
    const path = join(dir, 'mail.sqlite')
    try {
      secondVersionProfile(path, { account: ME, uidValidity: '5', modseq: '1', holdFrom: 50, messages: [{ uid: 7, subject: 'Hi' }] })
      const store = new Store(path)
      expect(store.knowsSender(ME, 'ADA@example.com')).toBe(true)
      expect(store.knowsSender(ME, 'cy@shop.example')).toBe(false)
      expect(store.knowsSender('other@example.com', 'ada@example.com')).toBe(false)
      store.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('New senders on the laptop', () => {
  let gmail: FakeGmail
  let smtp: FakeSmtp
  let folder: string
  let store: Store
  let clock: number
  let landed: Mock<(count: number) => void>
  let service: MailService

  beforeEach(async () => {
    gmail = new FakeGmail()
    const port = await gmail.listen()
    smtp = new FakeSmtp(gmail.secret)
    await smtp.listen()
    folder = mkdtempSync(join(tmpdir(), 'xrnmail-test-'))
    store = new Store(':memory:')
    clock = at(9)
    landed = vi.fn()
    service = new MailService({
      store, secrets: new MemorySecrets(), changed: vi.fn(), landed, summarized: vi.fn(),
      post: vi.fn(async () => ({ ok: true })) as unknown as typeof fetch,
      addresses: async () => ['203.0.113.7'],
      now: () => clock,
      files: new DraftFiles(folder),
      openSource: (account, login) => new ImapSource({ host: '127.0.0.1', port, security: 'none', user: account.user, ...login }),
      openWriter: (account, login) => new ImapWriter({ host: '127.0.0.1', port, security: 'none', user: account.user, ...login }),
      openWatcher: (account, login) => new ImapWatcher({ host: '127.0.0.1', port, security: 'none', user: account.user, ...login }),
      openSender: (account, login) => new SmtpSender({ host: '127.0.0.1', port: smtp.port, security: 'none', user: account.user, ...login })
    })
    gmail.add(rawMail({ subject: 'Old friend', from: 'Ada <ada@example.com>' }), { arrived: new Date(at(8)) })
    gmail.add(rawMail({ subject: 'To Bo', from: ME, to: 'Bo <bo@example.org>' }), { labels: ['\\Sent'], flags: ['\\Seen'], arrived: new Date(at(8, 30)) })
    await service.addAccount({ email: ME, secret: gmail.secret, provider: 'gmail' })
    await eventually(() => expect(service.accounts()[0]).toMatchObject({ syncing: false }))
    expect(service.accounts()[0]?.syncedAt).not.toBeNull()
    service.saveBatch({ ...service.settings().batch, live: true })
    service.saveProfile({ newSenders: true })
  })

  afterEach(async () => {
    await eventually(() => expect(service.accounts().every((a) => !a.syncing)).toBe(true))
    store.close()
    await gmail.stop()
    await smtp.stop()
    rmSync(folder, { recursive: true, force: true })
  })

  const arrive = async (subject: string, from: string, minute: number): Promise<void> => {
    gmail.add(rawMail({ subject, from }), { arrived: new Date(at(10, minute)) })
    clock = at(10, minute + 1)
    await service.syncAll()
  }
  const inbox = (): string[] => service.list({ kind: 'inbox' }).map((r) => r.subject)
  const waiting = (): string[] => service.list({ kind: 'newSenders' }).map((r) => r.subject)

  it('keeps a stranger out of the inbox, the counts and the notices, and search still finds it', async () => {
    await arrive('Hello there', 'Cy <cy@shop.example>', 0)
    expect(inbox()).toEqual(['Old friend'])
    expect(waiting()).toEqual(['Hello there'])
    expect(service.overview()).toMatchObject({ newSenders: 1 })
    expect(service.accounts()[0]?.unread).toBe(1) // Old friend's, not the stranger's
    expect(landed).not.toHaveBeenCalled()
    expect(service.list({ kind: 'search', text: 'Hello there' }).map((r) => r.subject)).toEqual(['Hello there'])
    expect(service.list({ kind: 'all' }).map((r) => r.subject)).toContain('Hello there')
  })

  it('lists each stranger once, the newest first, by their newest message', async () => {
    await arrive('First', 'Cy <cy@shop.example>', 0)
    await arrive('Pitch', 'Pat <pat@junk.example>', 2)
    await arrive('Second', 'Cy at the shop <CY@shop.example>', 4)
    expect(service.newSenders().map((s) => [s.name, s.address, s.subject, s.count])).toEqual([
      ['Cy at the shop', 'cy@shop.example', 'Second', 2],
      ['Pat', 'pat@junk.example', 'Pitch', 1]
    ])
  })

  it('lets in someone the account knows: who mailed it, and who it wrote to', async () => {
    await arrive('Again', 'Ada <ada@example.com>', 0)
    await arrive('Reply', 'Bo <bo@example.org>', 2)
    expect(waiting()).toEqual([])
    expect(inbox()).toEqual(['Reply', 'Again', 'Old friend'])
  })

  it('Accept brings what waits into the inbox, and what comes later goes straight there', async () => {
    await arrive('First', 'Cy <cy@shop.example>', 0)
    service.editSenders('accepted', ['cy@shop.example'], true)
    expect(inbox()).toContain('First')
    expect(waiting()).toEqual([])
    await arrive('Second', 'Cy <cy@shop.example>', 2)
    expect(inbox()).toContain('Second')
    expect(service.settings().accepted).toEqual(['cy@shop.example'])
  })

  it('a blocked sender stays out of the inbox: blocked wins', async () => {
    await arrive('Pitch', 'Pat <pat@junk.example>', 0)
    service.block('pat@junk.example')
    expect(inbox()).not.toContain('Pitch')
  })

  it('switched off, everything waiting comes into the inbox, and nothing new is held', async () => {
    await arrive('Hello there', 'Cy <cy@shop.example>', 0)
    service.saveProfile({ newSenders: false })
    expect(inbox()).toContain('Hello there')
    expect(service.overview()).toMatchObject({ newSenders: 0 })
    await arrive('Next', 'Dee <dee@other.example>', 2)
    expect(inbox()).toContain('Next')
  })
})
