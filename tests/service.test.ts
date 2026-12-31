import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DraftFiles } from '@main/draft-files'
import { fileKey, KeptFiles } from '@main/kept-files'
import { MemorySecrets } from '@main/secrets'
import { SmtpSender } from '@main/sender'
import { parseUnsubscribe } from '@main/parse'
import { cleanBatch, describeFailure, MailService, SEND_FAILED, UNDO_MS, WATCH_SETTLE_MS, type ServiceDeps } from '@main/service'
import { allInboxesUnread, DRAFT_CHANGED, type Draft } from '@shared/types'
import { ImapSource, ImapWatcher, type ImapTimeouts } from '@main/source'
import { Store, type MailWithFiles } from '@main/store'
import { ImapWriter } from '@main/writer'
import { gmailThreadUrl, isSafeExternalUrl, isSafeHubUrl } from '@main/safe-url'
import { FakeGmail, rawMail } from './fake-gmail'
import { FakeSmtp } from './fake-smtp'
import { png } from './files'

/** A busy laptop can take a while; only a wrong answer should fail a test. */
const eventually = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 15_000, interval: 15 })

const at = (hour: number, minute = 0, day = 6): number => new Date(2026, 10, day, hour, minute).getTime()
const ME = 'me@example.com'

let gmail: FakeGmail
let smtp: FakeSmtp
let port: number
let folder: string
let store: Store
let secrets: MemorySecrets
let clock: number
let changed: Mock<() => void>
let landed: Mock<(count: number, preview?: { from: string; subject: string; account: string; thread: string }, back?: boolean) => void>
let summarized: Mock<(count: number, senders: string[], late?: boolean) => void>
let post: Mock<(url: string, init: { body: string; redirect: string }) => Promise<{ ok: boolean }>>
let service: MailService
/** How long the IMAP connections wait before giving up, when a test needs it short. */
let timeouts: Partial<ImapTimeouts> | undefined

const make = (over: Partial<ServiceDeps> = {}): MailService =>
  new MailService({
    ...over,
    store, secrets, changed, landed, summarized,
    post: post as unknown as typeof fetch,
    // No test asks real DNS: every name is a public address unless a test says otherwise.
    addresses: over.addresses ?? (async () => ['203.0.113.7']),
    now: () => clock,
    files: new DraftFiles(folder),
    openSource: over.openSource ?? ((account, login) => new ImapSource({ host: '127.0.0.1', port, security: 'none', user: account.user, ...login, timeouts })),
    openWriter: (account, login) => new ImapWriter({ host: '127.0.0.1', port, security: 'none', user: account.user, ...login, timeouts }),
    openWatcher: over.openWatcher ?? ((account, login) => new ImapWatcher({ host: '127.0.0.1', port, security: 'none', user: account.user, ...login })),
    openSender: (account, login) => new SmtpSender({ host: '127.0.0.1', port: smtp.port, security: 'none', user: account.user, ...login })
  })

const GMAIL = 'gmail'

/** Adds the account and waits for its first sync. */
async function signedIn(): Promise<void> {
  await service.addAccount({ email: ME, secret: gmail.secret, provider: GMAIL })
  await eventually(() => expect(service.accounts()[0]?.syncedAt).not.toBeNull())
  await eventually(() => expect(service.accounts()[0]?.syncing).toBe(false))
}

beforeEach(async () => {
  gmail = new FakeGmail()
  port = await gmail.listen()
  smtp = new FakeSmtp(gmail.secret)
  await smtp.listen()
  // As Gmail does: what's sent turns up in Sent by itself.
  smtp.delivered = (raw) => void gmail.add(raw, { labels: ['\\Sent'], flags: ['\\Seen'], arrived: new Date(clock) })
  folder = mkdtempSync(join(tmpdir(), 'xrnmail-test-'))
  store = new Store(':memory:')
  secrets = new MemorySecrets()
  clock = at(10)
  timeouts = undefined
  changed = vi.fn()
  landed = vi.fn()
  summarized = vi.fn()
  post = vi.fn(async (_url: string, _init: { body: string; redirect: string }) => ({ ok: true }))
  service = make()
})

afterEach(async () => {
  await eventually(() => expect(service.accounts().every((a) => !a.syncing)).toBe(true))
  await new Promise((resolve) => setTimeout(resolve, 20))
  store.close()
  await gmail.stop()
  await smtp.stop()
  rmSync(folder, { recursive: true, force: true })
})

describe('accounts', () => {
  it('signs in before keeping anything', async () => {
    await expect(service.addAccount({ email: ME, secret: 'wrong', provider: GMAIL })).rejects.toThrow('Gmail refused this password.')
    expect(service.accounts()).toEqual([])
    expect(secrets.get(`account:${ME}`)).toBeNull()
  })

  // A changed Google password (which revokes every app password) left one way back: removing the
  // account and adding it again, which threw away its drafts and its name, aliases and colour.
  it('signs in again with a new password in place of the old, keeping its drafts and settings', async () => {
    await signedIn()
    service.saveProfile({ identities: { [ME]: { name: 'Alex Kim', signature: '', aliases: ['ak@example.com'], color: '#2f6fb2', notify: false } } })
    const draft = await service.startDraft({ kind: 'new' })
    service.saveDraft(draft.id, { account: ME, from: '', to: 'ada@example.com', cc: '', bcc: '', subject: 'Plans', html: 'Friday?', text: 'Friday?', quote: null })
    gmail.secret = 'efghefghefghefgh' // changed on Google's side
    smtp.secret = gmail.secret
    await service.syncAll()
    expect(service.accounts()[0]?.error).toBe('Gmail refused this password.')

    await expect(service.signInAgain(ME, 'still wrong')).rejects.toThrow('Gmail refused this password.')
    expect(secrets.get(`account:${ME}`)).toBe('abcdabcdabcdabcd')
    await service.signInAgain(ME, 'efgh efgh efgh efgh') // as Google shows it, in groups
    expect(secrets.get(`account:${ME}`)).toBe('efghefghefghefgh')
    await eventually(() => expect(service.accounts()[0]).toMatchObject({ error: null, syncing: false }))
    expect(service.drafts().map((d) => d.subject)).toEqual(['Plans'])
    expect(service.settings().identities[ME]).toMatchObject({ name: 'Alex Kim', aliases: ['ak@example.com'], color: '#2f6fb2', notify: false })
    await expect(service.signInAgain('someone@example.com', 'x')).rejects.toThrow('That account is gone.')
  })

  it('keeps a good account and syncs it', async () => {
    gmail.add(rawMail({ subject: 'Hi' }), { arrived: new Date(at(9)) })
    await signedIn()
    expect(service.list({ kind: 'inbox' }).map((r) => r.subject)).toEqual(['Hi'])
  })

  it('never offers the password back', async () => {
    await signedIn()
    expect(JSON.stringify([service.accounts(), service.settings(), service.overview()])).not.toContain(gmail.secret)
  })

  it('rejects junk and duplicates', async () => {
    await expect(service.addAccount({ email: 'nope', secret: 'x', provider: GMAIL })).rejects.toThrow("isn't an email")
    await expect(service.addAccount({ email: ME, secret: '  ', provider: GMAIL })).rejects.toThrow('password')
    await signedIn()
    await expect(service.addAccount({ email: 'ME@example.com', secret: gmail.secret, provider: GMAIL })).rejects.toThrow('already here')
  })

  it('removing one forgets its mail and password', async () => {
    gmail.add(rawMail({ subject: 'Hi' }), { arrived: new Date(at(9)) })
    await signedIn()
    service.removeAccount(ME)
    expect(service.accounts()).toEqual([])
    expect(service.list({ kind: 'inbox' })).toEqual([])
    expect(secrets.get(`account:${ME}`)).toBeNull()
  })

  it('removing one in the middle of its first sync leaves none of its mail behind', async () => {
    for (let i = 0; i < 120; i++) gmail.add(rawMail({ subject: `Old ${i}` }), { arrived: new Date(at(8)) })
    let removed = false
    changed.mockImplementation(() => {
      if (removed || !service.accounts()[0]?.progress) return
      removed = true // the first of three batches is in
      setImmediate(() => service.removeAccount(ME))
    })
    await service.addAccount({ email: ME, secret: gmail.secret, provider: GMAIL })
    await eventually(() => expect(removed).toBe(true))
    await eventually(() => expect(gmail.connections).toBe(0)) // the pass has ended
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(service.list({ kind: 'inbox' })).toEqual([])
    expect(store.uids(ME, '@all').size).toBe(0)
    expect([store.holdFrom(ME), store.boxState(ME, '@all')]).toEqual([null, null])
  })

  it('says what went wrong without showing what a server said', () => {
    expect(describeFailure({ authenticationFailed: true })).toContain('refused')
    expect(describeFailure(new Error('<b>server text</b>'))).toBe("Couldn't reach the mail server.")
    expect(describeFailure(new Error('<b>server text</b>'), 'Gmail')).toBe("Couldn't reach Gmail.")
  })

  it('reports a dropped connection and recovers on the next pass', async () => {
    await signedIn()
    gmail.dropNextConnection = true
    await service.syncAll()
    expect(service.accounts()[0]?.error).toBe("Couldn't reach Gmail.")
    await service.syncAll()
    expect(service.accounts()[0]?.error).toBeNull()
  })

  it('a password lost from the keyring is said, not retried', async () => {
    await signedIn()
    secrets.remove(`account:${ME}`)
    await service.syncAll()
    expect(service.accounts()[0]?.error).toContain('Add this account again')
  })
})

describe('a day of batches', () => {
  beforeEach(signedIn)

  const arrive = async (subject: string, hour: number, minute = 0, from?: string): Promise<void> => {
    gmail.add(rawMail({ subject, from }), { arrived: new Date(at(hour, minute)) })
    clock = at(hour, minute + 1)
    await service.syncAll()
  }

  it('holds until the slot, then lands and tells', async () => {
    await arrive('News', 10, 30)
    expect(service.overview()).toMatchObject({ held: 1, nextBatch: at(13) })
    expect(service.list({ kind: 'inbox' })).toEqual([])
    clock = at(12, 59)
    await service.tick()
    expect(landed).not.toHaveBeenCalled()
    clock = at(13, 0, 6) + 20_000
    await service.tick()
    expect(landed).toHaveBeenCalledWith(1)
    expect(service.list({ kind: 'inbox' }).map((r) => r.subject)).toEqual(['News'])
    await service.tick()
    expect(landed).toHaveBeenCalledTimes(1)
  })

  // Read on the phone while it waited, it was still counted here as new when its batch came.
  it('tells only of what is still unread when it lands, and of nothing when none is', async () => {
    await arrive('News', 10, 30)
    await arrive('Offers', 10, 40)
    gmail.change(gmail.mails.at(-1)?.uid ?? 0, ['\\Inbox'], ['\\Seen'])
    clock = at(12)
    await service.syncAll()
    clock = at(13, 0, 6) + 20_000
    await service.tick()
    expect(landed.mock.calls).toEqual([[1]])
    await arrive('Read', 14, 30)
    gmail.change(gmail.mails.at(-1)?.uid ?? 0, ['\\Inbox'], ['\\Seen'])
    clock = at(16)
    await service.tick()
    await service.syncAll()
    clock = at(17, 0, 6) + 20_000
    await service.tick()
    expect(landed).toHaveBeenCalledTimes(1)
    expect(service.list({ kind: 'inbox' })).toHaveLength(3)
  })

  // Waking told of the batch at once, from what the laptop knew before it slept: mail read on the
  // phone hours ago. The pass a moment later then gave a notice of its own.
  it('what landed while the laptop slept is told of once, with what the next pass finds', async () => {
    await arrive('News', 10, 30)
    await arrive('Offers', 10, 40)
    gmail.change(gmail.mails.at(-1)?.uid ?? 0, ['\\Inbox'], ['\\Seen']) // on the phone, at 13:00
    gmail.add(rawMail({ subject: 'While asleep' }), { arrived: new Date(at(11)) })
    clock = at(15)
    await service.tick()
    expect(landed).not.toHaveBeenCalled()
    gmail.dropNextConnection = true
    await service.syncAll() // the network isn't back yet
    expect(landed).not.toHaveBeenCalled()
    await service.syncAll()
    expect(landed.mock.calls).toEqual([[2, undefined]])
    await later(60_000)
    await service.syncAll()
    expect(landed).toHaveBeenCalledTimes(1)
  })

  it('one still unread is told of all the same, also when the pass came before the tick', async () => {
    await arrive('News', 10, 30)
    clock = at(15)
    await service.syncAll()
    await service.tick()
    expect(landed.mock.calls).toEqual([[1]])
  })

  it('mail that arrived while the laptop was off is simply there', async () => {
    gmail.add(rawMail({ subject: 'Overnight' }), { arrived: new Date(at(10, 30)) })
    clock = at(8, 0, 7)
    await service.syncAll()
    expect(service.overview().held).toBe(0)
    expect(service.list({ kind: 'inbox' })).toHaveLength(1)
  })

  it('a VIP comes straight through', async () => {
    service.saveBatch({ ...service.settings().batch, vip: ['ada@example.com'] })
    await arrive('Urgent', 10, 30, 'Ada <ada@example.com>')
    expect(service.overview().held).toBe(0)
    expect(service.list({ kind: 'inbox' })).toHaveLength(1)
  })

  const CODE = 'Your verification code is 482913. It expires in 10 minutes.'
  const arriveCode = async (hour: number, minute: number, from = 'Example <no-reply@accounts.example>', text = CODE): Promise<void> => {
    gmail.add(rawMail({ subject: 'Your verification code', from, text }), { arrived: new Date(at(hour, minute)) })
    clock = at(hour, minute + 1)
    await service.tick()
    await service.syncAll()
  }

  it('a sign-in code comes at once, told of with the code, while the rest waits', async () => {
    await arrive('News', 10, 20)
    await arriveCode(10, 30)
    expect(service.overview().held).toBe(1)
    expect(service.list({ kind: 'inbox' }).map((r) => r.subject)).toEqual(['Your verification code'])
    expect(landed.mock.calls).toEqual([[1, expect.objectContaining({ subject: 'Your verification code', code: '482913' })]])
  })

  // The clock ticks every few seconds, and a sync the server called for can be done before the next one.
  it('mail that never waited is told of even when it came after the last tick, and once', async () => {
    gmail.add(rawMail({ subject: 'Your verification code', text: CODE }), { arrived: new Date(at(10, 30)) })
    clock = at(10, 30) - 1_000
    await service.tick()
    clock = at(10, 30) + 1_000
    await service.syncAll()
    expect(landed).toHaveBeenCalledTimes(1)
    clock += 1_000
    await service.tick()
    expect(landed).toHaveBeenCalledTimes(1)
  })

  it('a code in mail that is only HTML is found too', async () => {
    gmail.add(rawMail({ subject: 'Example', html: '<style>p{color:#123456}</style><p>Your sign-in code</p><table><tr><td>482 913</td></tr></table>' }), { arrived: new Date(at(10, 30)) })
    clock = at(10, 31)
    await service.tick()
    await service.syncAll()
    expect(landed.mock.calls).toEqual([[1, expect.objectContaining({ code: '482913' })]])
  })

  it('several codes at once are one notice, with none of them on it', async () => {
    for (const minute of [30, 31]) gmail.add(rawMail({ subject: 'Your verification code', text: CODE }), { arrived: new Date(at(10, minute)) })
    clock = at(10, 32)
    await service.tick()
    await service.syncAll()
    expect(landed.mock.calls).toEqual([[2, undefined]])
  })

  it('a new timetable never puts a code back to waiting', async () => {
    await arriveCode(10, 30)
    service.saveBatch({ ...service.settings().batch, times: ['15:00'] })
    expect(service.overview().held).toBe(0)
    expect(service.list({ kind: 'inbox' })).toHaveLength(1)
    // Its sender in the Summary, a code waits for that, and taken out it doesn't wait for a batch.
    service.saveSummary({ senders: ['no-reply@shop.example'], every: 'daily', time: '18:00', day: 1, chosen: true })
    await arriveCode(10, 40, 'Shop <no-reply@shop.example>')
    expect(service.overview()).toMatchObject({ held: 0, summary: { held: 1 } })
    expect(service.list({ kind: 'inbox' })).toHaveLength(1)
    service.saveSummary({ senders: [] })
    expect(service.overview()).toMatchObject({ held: 0, summary: { held: 0 } })
    expect(service.list({ kind: 'inbox' })).toHaveLength(2)
  })

  it('a code from a muted sender or a new one is there at once, and as untold of as ever', async () => {
    service.saveProfile({ muted: ['no-reply@accounts.example'], newSenders: true })
    await arriveCode(10, 30)
    await arriveCode(10, 40, 'Shop <no-reply@shop.example>')
    expect(service.list({ kind: 'inbox' }).map((r) => r.people[0]?.address)).toEqual(['no-reply@accounts.example'])
    expect(store.screenedRows().map((m) => m.from)).toEqual(['no-reply@shop.example'])
    expect(landed).not.toHaveBeenCalled()
  })

  it('adding a VIP frees what they already sent', async () => {
    await arrive('Urgent', 10, 30, 'Ada <ada@example.com>')
    await arrive('Other', 10, 40, 'Bob <bob@example.com>')
    expect(service.overview().held).toBe(2)
    service.saveBatch({ ...service.settings().batch, vip: ['ada@example.com'] })
    expect(service.overview().held).toBe(1)
    expect(service.list({ kind: 'inbox' }).map((r) => r.subject)).toEqual(['Urgent'])
  })

  it('changing the times never delivers early', async () => {
    await arrive('News', 10, 30)
    clock = at(11)
    service.saveBatch({ ...service.settings().batch, live: false, times: ['10:45', '15:00'] }) // 10:45 has passed
    expect(service.overview()).toMatchObject({ held: 1, nextBatch: at(15) })
  })

  it('turning batches off lets everything through', async () => {
    await arrive('News', 10, 30)
    service.saveBatch({ ...service.settings().batch, times: [] })
    expect(service.overview()).toMatchObject({ held: 0, nextBatch: null })
    expect(service.list({ kind: 'inbox' })).toHaveLength(1)
  })

  it('opening a thread marks it read here only', async () => {
    gmail.add(rawMail({ subject: 'Read me' }), { arrived: new Date(at(9)), thread: 3n })
    await service.syncAll()
    expect(service.list({ kind: 'inbox' })[0]?.unread).toBe(1)
    service.thread(ME, '3')
    expect(service.list({ kind: 'inbox' })[0]?.unread).toBe(0)
    expect(gmail.writes()).toEqual([])
  })

  it('a thread read without marking it read stays unread, for a wait Settings ask for', async () => {
    gmail.add(rawMail({ subject: 'Read me later' }), { arrived: new Date(at(9)), thread: 3n })
    await service.syncAll()
    expect(service.thread(ME, '3', false, true, false).map((m) => [m.subject, m.seen])).toEqual([['Read me later', false]])
    expect(service.list({ kind: 'inbox' })[0]?.unread).toBe(1)
    service.thread(ME, '3')
    expect(service.list({ kind: 'inbox' })[0]?.unread).toBe(0)
    service.saveProfile({ readAfter: 7.4 })
    expect(service.settings().readAfter).toBe(7)
    service.saveProfile({ readAfter: -5 })
    expect(service.settings().readAfter).toBe(-1)
  })
})

describe('as it arrives', () => {
  beforeEach(signedIn)

  /** The app ticks every few seconds, so one has gone by when a sync finds the message. */
  const arrive = async (subject: string, hour: number, minute = 0, from?: string): Promise<void> => {
    gmail.add(rawMail({ subject, from }), { arrived: new Date(at(hour, minute)) })
    clock = at(hour, minute + 1)
    await service.tick()
    await service.syncAll()
  }
  const live = (on: boolean): void => service.saveBatch({ ...service.settings().batch, live: on })

  it('settings saved before there was a switch keep behaving as they did', () => {
    const saved = (batch: object): void => store.setMeta('settings', JSON.stringify({ ...service.settings(), batch }))
    saved({ times: ['09:00', '17:00'], vip: [], earlyPerDay: 1 })
    expect(service.settings().batch).toEqual({ live: false, times: ['09:00', '17:00'], vip: [], earlyPerDay: 1 })
    saved({ times: [], vip: [], earlyPerDay: 1 })
    expect(service.settings().batch.live).toBe(true)
    store.deleteMeta('settings')
    expect(service.settings().batch).toMatchObject({ live: false, times: ['09:00', '13:00', '17:00'] })
  })

  it('going live lets what was waiting through, keeps the times, and leaves no delivery to show', async () => {
    await arrive('News', 10, 30)
    expect(service.overview()).toMatchObject({ held: 1, nextBatch: at(13) })
    live(true)
    expect(service.overview()).toMatchObject({ held: 0, nextBatch: null })
    expect(service.list({ kind: 'inbox' }).map((r) => r.subject)).toEqual(['News'])
    expect(service.settings().batch).toMatchObject({ live: true, times: ['09:00', '13:00', '17:00'] })
  })

  it('live, new mail lands as it comes, while the Summary still waits for its time', async () => {
    live(true)
    service.saveSummary({ senders: ['news@shop.example'], every: 'daily', time: '18:00', day: 1, chosen: true })
    await arrive('Hello', 10, 30, 'Ada <ada@example.com>')
    await arrive('Deals', 10, 40, 'Shop News <news@shop.example>')
    expect(service.list({ kind: 'inbox' }).map((r) => r.subject)).toEqual(['Hello'])
    expect(landed).toHaveBeenCalledWith(1, expect.objectContaining({ from: 'Ada', subject: 'Hello' }))
    expect(service.overview()).toMatchObject({ held: 0, nextBatch: null, summary: { held: 1, next: at(18) } })
  })

  it('the notice for one new message says which thread it is, so clicking it can open that', async () => {
    live(true)
    await arrive('Hello', 10, 30, 'Ada <ada@example.com>')
    expect(landed).toHaveBeenCalledWith(1, { from: 'Ada', subject: 'Hello', account: ME, thread: ref('Hello').thread })
  })

  it('with notices for Focused only, mail sorted into Other arrives without one, as it comes or in a batch', async () => {
    const bulk = (subject: string, hour: number, minute: number): void => {
      gmail.add(rawMail({ subject, from: 'Deals <deals@shop.example>', headers: ['List-Unsubscribe: <https://shop.example/u>'] }), { arrived: new Date(at(hour, minute)) })
    }
    service.saveProfile({ focused: true, notifyFocusedOnly: true })
    live(true)
    bulk('Sale', 10, 30)
    clock = at(10, 31)
    await service.tick()
    await service.syncAll()
    expect(service.list({ kind: 'inbox', focus: 'other' }).map((r) => r.subject)).toEqual(['Sale'])
    expect(landed).not.toHaveBeenCalled()
    await arrive('Hello', 10, 40, 'Ada <ada@example.com>')
    expect(landed).toHaveBeenCalledTimes(1)
    expect(landed).toHaveBeenCalledWith(1, expect.objectContaining({ subject: 'Hello' }))

    landed.mockClear()
    live(false)
    bulk('Another sale', 11, 0)
    await arrive('Lunch', 11, 5, 'Bao <bao@example.com>')
    clock = at(13, 1)
    await service.tick()
    expect(landed).toHaveBeenCalledWith(1) // Lunch, and not the sale beside it
    // With Focused and Other off, there's no Other to keep quiet.
    landed.mockClear()
    service.saveProfile({ focused: false })
    bulk('Last sale', 13, 30)
    clock = at(13, 31)
    await service.tick()
    await service.syncAll()
    clock = at(17, 1)
    await service.tick()
    expect(landed).toHaveBeenCalledWith(1)
  })

  it('back in batches, only what comes next waits, at the times kept', async () => {
    live(true)
    await arrive('Early', 10, 30)
    live(false)
    await arrive('Later', 10, 40)
    expect(service.list({ kind: 'inbox' }).map((r) => r.subject)).toEqual(['Early'])
    expect(service.overview()).toMatchObject({ held: 1, nextBatch: at(13) })
  })
})

// Mail moved back into the inbox, restored from Trash or Spam here or on another device, comes back
// under a new UID, and was told of as new mail all over again: "1 new message" for last week's invoice.
describe('mail moved back into the inbox', () => {
  /** As another device moving a message to another folder: a new UID there, the same message. */
  const moveOnServer = (server: FakeGmail, subject: string, from: string, to: string, labels: string[]): void => {
    const source = server.box(from)
    const mail = source.mails.find((m) => m.raw.toString('utf8').includes(`Subject: ${subject}\r\n`))
    if (!mail) throw new Error(`no ${subject} in ${from}`)
    source.mails = source.mails.filter((m) => m !== mail)
    const target = server.box(to)
    target.mails.push({ ...mail, uid: target.nextUid++, labels, modseq: ++server.modseq })
  }
  const inbox = (): string[] => service.list({ kind: 'inbox' }).map((r) => r.subject)
  const pass = async (): Promise<void> => {
    clock += 60_000
    await service.tick()
    await service.syncAll()
  }

  it('on Gmail, from Trash or Spam, is back in the inbox and isn\'t told of again', async () => {
    await signedIn()
    service.saveBatch({ ...service.settings().batch, live: true })
    gmail.add(rawMail({ subject: 'Invoice', from: 'Ada <ada@example.com>' }), { arrived: new Date(at(10, 30)) })
    clock = at(10, 30)
    await pass()
    expect(landed).toHaveBeenCalledTimes(1)
    for (const away of ['[Gmail]/Trash', '[Gmail]/Spam']) {
      moveOnServer(gmail, 'Invoice', '[Gmail]/All Mail', away, [])
      await pass()
      expect(inbox()).toEqual([])
      moveOnServer(gmail, 'Invoice', away, '[Gmail]/All Mail', ['\\Inbox'])
      await pass()
      expect(inbox()).toEqual(['Invoice'])
    }
    // Thrown away and brought back before this laptop looked.
    moveOnServer(gmail, 'Invoice', '[Gmail]/All Mail', '[Gmail]/Trash', [])
    moveOnServer(gmail, 'Invoice', '[Gmail]/Trash', '[Gmail]/All Mail', ['\\Inbox'])
    await pass()
    expect(inbox()).toEqual(['Invoice'])
    expect(landed).toHaveBeenCalledTimes(1)
  })

  it('elsewhere, found by its Message-ID, isn\'t told of again, while new mail still is', async () => {
    await gmail.stop()
    gmail = new FakeGmail({ plain: true })
    port = await gmail.listen()
    service = make()
    await signedIn()
    service.saveBatch({ ...service.settings().batch, live: true })
    gmail.add(rawMail({ subject: 'Invoice', from: 'Ada <ada@example.com>' }), { arrived: new Date(at(10, 30)) })
    clock = at(10, 30)
    await pass()
    moveOnServer(gmail, 'Invoice', 'INBOX', 'Trash', [])
    await pass()
    moveOnServer(gmail, 'Invoice', 'Trash', 'INBOX', [])
    gmail.add(rawMail({ subject: 'Lunch', from: 'Bao <bao@example.com>' }), { arrived: new Date(clock) })
    await pass()
    expect(inbox().sort()).toEqual(['Invoice', 'Lunch'])
    expect(landed.mock.calls).toEqual([[1, expect.objectContaining({ subject: 'Invoice' })], [1, expect.objectContaining({ subject: 'Lunch' })]])
  })
})

describe('delivering early', () => {
  beforeEach(async () => {
    await signedIn()
    gmail.add(rawMail({ subject: 'News' }), { arrived: new Date(at(10, 30)) })
    clock = at(10, 31)
    await service.syncAll()
  })

  it('makes you wait first', async () => {
    await expect(service.finishEarly()).rejects.toThrow('Not yet')
    expect(service.beginEarly()).toBe(30)
    clock += 29_000
    await expect(service.finishEarly()).rejects.toThrow('Not yet')
    expect(service.list({ kind: 'inbox' })).toEqual([])
    clock += 1_000
    expect(await service.finishEarly()).toBe(1)
    expect(service.list({ kind: 'inbox' })).toHaveLength(1)
  })

  it('counts per day and comes back tomorrow', async () => {
    service.beginEarly()
    clock += 30_000
    await service.finishEarly()
    expect(service.overview().earlyLeft).toBe(0)
    expect(() => service.beginEarly()).toThrow('None left')
    clock = at(8, 0, 7)
    expect(service.overview().earlyLeft).toBe(1)
  })

  it('a wait is good for one go', async () => {
    service.saveBatch({ ...service.settings().batch, earlyPerDay: 3 })
    service.beginEarly()
    clock += 30_000
    await service.finishEarly()
    await expect(service.finishEarly()).rejects.toThrow('Not yet')
  })

  it('finding nothing to deliver costs nothing', async () => {
    service.saveBatch({ ...service.settings().batch, times: [], earlyPerDay: 1 })
    service.beginEarly()
    clock += 30_000
    expect(await service.finishEarly()).toBe(0)
    expect(service.overview().earlyLeft).toBe(1)
  })
})

describe('the Summary', () => {
  beforeEach(signedIn)

  const NEWS = 'Shop News <news@shop.example>'
  const SUMMARY = { senders: ['news@shop.example'], every: 'daily' as const, time: '08:00', day: 1, chosen: true }
  const arrive = async (subject: string, hour: number, minute: number, from?: string, day = 6): Promise<void> => {
    gmail.add(rawMail({ subject, from, headers: from === NEWS ? ['List-Unsubscribe: <https://shop.example/u>'] : [] }), { arrived: new Date(at(hour, minute, day)) })
    clock = at(hour, minute + 1, day)
    await service.syncAll()
  }
  const subjects = (kind: 'inbox' | 'summary'): string[] => service.list({ kind }).map((row) => row.subject)

  it('holds its senders until its time, not the next batch, then lands them together and apart from the inbox', async () => {
    service.saveSummary(SUMMARY)
    await arrive('Weekend deals', 10, 30, NEWS)
    await arrive('Lunch?', 10, 40, 'Ada <ada@example.com>')
    expect(service.overview()).toMatchObject({ held: 1, nextBatch: at(13), summary: { held: 1, next: at(8, 0, 7), unread: 0, latest: null } })
    clock = at(13, 0) + 20_000
    await service.tick()
    expect(landed).toHaveBeenCalledWith(1)
    expect(summarized).not.toHaveBeenCalled()
    expect(subjects('inbox')).toEqual(['Lunch?'])
    expect(subjects('summary')).toEqual([])
    expect(service.list({ kind: 'search', text: 'weekend' })).toEqual([]) // waiting is waiting, as for a batch
    landed.mockClear()
    clock = at(8, 0, 7) + 20_000
    await service.tick()
    expect(summarized).toHaveBeenCalledWith(1, ['Shop News'])
    expect(landed).not.toHaveBeenCalled()
    expect(subjects('inbox')).toEqual(['Lunch?']) // kept apart from the inbox
    expect(service.list({ kind: 'summary' }).map((row) => [row.subject, row.summaryAt])).toEqual([['Weekend deals', at(8, 0, 7)]])
    expect(service.list({ kind: 'search', text: 'weekend' }).map((row) => row.subject)).toEqual(['Weekend deals'])
    expect(service.accounts()[0]?.unread).toBe(1) // Lunch? alone: the inbox's count leaves the Summary out
    expect(service.overview().summary).toMatchObject({ held: 0, unread: 1, latest: { at: at(8, 0, 7), unread: 1, senders: ['Shop News'] } })
    service.thread(ME, ref('Weekend deals', { kind: 'summary' }).thread)
    expect(service.overview().summary).toMatchObject({ unread: 0, latest: { at: at(8, 0, 7), unread: 0 } })
    await service.act([ref('Weekend deals', { kind: 'summary' })], { kind: 'archive' })
    expect(subjects('summary')).toEqual([]) // put away like anything else
    expect(gmail.writes().some((command) => /summary/i.test(command))).toBe(false)
  })

  it('gathers each Summary together, the last to land first, with a weekly one landing on its day', async () => {
    service.saveSummary({ ...SUMMARY, every: 'weekly', day: 1 }) // Mondays; the 6th is a Friday
    await arrive('First letter', 10, 30, NEWS)
    await arrive('Second letter', 11, 0, NEWS)
    clock = at(8, 0, 8)
    await service.tick()
    expect(subjects('summary')).toEqual([])
    clock = at(8, 0, 9) + 1000
    await service.tick()
    expect(summarized).toHaveBeenCalledWith(2, ['Shop News'])
    await arrive('Third letter', 9, 0, NEWS, 9)
    clock = at(8, 0, 16) + 1000
    await service.tick()
    expect(service.list({ kind: 'summary' }).map((row) => [row.subject, row.summaryAt])).toEqual([
      ['Third letter', at(8, 0, 16)], ['Second letter', at(8, 0, 9)], ['First letter', at(8, 0, 9)]
    ])
  })

  it('stays waiting when the batch is delivered early or batches are turned off', async () => {
    service.saveSummary(SUMMARY)
    await arrive('Weekend deals', 10, 30, NEWS)
    await arrive('Lunch?', 10, 40, 'Ada <ada@example.com>')
    service.beginEarly()
    clock += 30_000
    expect(await service.finishEarly()).toBe(1)
    expect(service.overview().summary.held).toBe(1)
    await arrive('Later', 11, 0, 'Ada <ada@example.com>')
    service.saveBatch({ ...service.settings().batch, times: [] })
    expect(service.overview()).toMatchObject({ held: 0, summary: { held: 1 } })
    expect(subjects('inbox')).toEqual(['Later', 'Lunch?'])
  })

  it('takes in what a sender has waiting for a batch, gives it back when they leave, and lets go of it all when turned off', async () => {
    await arrive('Weekend deals', 10, 30, NEWS)
    expect(service.overview()).toMatchObject({ held: 1, summary: { held: 0, next: null } })
    service.saveSummary(SUMMARY)
    expect(service.overview()).toMatchObject({ held: 0, summary: { held: 1, next: at(8, 0, 7) } })
    service.saveSummary({ ...SUMMARY, senders: [] })
    expect(service.overview()).toMatchObject({ held: 1, nextBatch: at(13), summary: { held: 0, next: null } })
    service.saveSummary(SUMMARY)
    service.saveSummary({ ...SUMMARY, time: '07:30' }) // a new time takes what's waiting with it
    expect(service.overview().summary).toMatchObject({ held: 1, next: at(7, 30, 7) })
    clock = at(7, 31, 7)
    expect(service.list({ kind: 'summary' }).map((row) => row.summaryAt)).toEqual([at(7, 30, 7)])
    await arrive('Midweek deals', 9, 0, NEWS, 7)
    service.saveSummary({ ...SUMMARY, senders: [], chosen: false }) // Turn off Summary
    expect(service.settings().summary).toMatchObject({ senders: [], chosen: false, time: '08:00' })
    expect(service.overview()).toMatchObject({ held: 1, nextBatch: at(13, 0, 7), summary: { held: 0 } })
  })

  it('and straight through pull opposite ways, so the newer choice wins', async () => {
    service.saveBatch({ ...service.settings().batch, vip: ['news@shop.example', '@shop.example'] })
    service.saveSummary(SUMMARY)
    expect(service.settings().batch.vip).toEqual(['@shop.example']) // the address itself left; a whole domain is a choice for Settings
    await arrive('Weekend deals', 10, 30, NEWS)
    expect(service.overview().summary.held).toBe(1) // the Summary is the narrower choice, and the domain doesn't undo it
    service.saveBatch({ ...service.settings().batch, vip: ['@shop.example', 'news@shop.example'] })
    expect(service.settings().summary.senders).toEqual([])
    expect(subjects('inbox')).toEqual(['Weekend deals'])
  })

  it('announces nothing from a muted sender, and nothing found already landed as ordinary new mail', async () => {
    service.saveSummary({ ...SUMMARY, senders: ['news@shop.example', '@letters.example'] })
    service.saveProfile({ muted: ['news@shop.example'] })
    await arrive('Weekend deals', 10, 30, NEWS)
    await arrive('Letter', 10, 40, 'Letters <hi@letters.example>')
    clock = at(8, 0, 7) + 20_000
    await service.tick()
    expect(summarized).toHaveBeenCalledWith(1, ['Letters'])
    summarized.mockClear()
    // Found by a sync after its Summary has already landed, as when the laptop was off at the time.
    gmail.add(rawMail({ subject: 'Overnight letter', from: 'Letters <hi@letters.example>' }), { arrived: new Date(at(9, 0, 7)) })
    clock = at(9, 0, 8)
    await service.tick()
    await service.syncAll()
    expect(landed).not.toHaveBeenCalled()
    expect(summarized).toHaveBeenCalledWith(1, ['Letters'], true)
    expect(service.list({ kind: 'summary' }).map((row) => [row.subject, row.summaryAt])[0]).toEqual(['Overnight letter', at(8, 0, 8)])
  })

  it('holds what a sync stores by the rules as they are by then, not as they were when it began', async () => {
    service.saveBatch({ ...service.settings().batch, live: false, times: ['09:00', '13:00', '17:00'] })
    gmail.add(rawMail({ subject: 'Fresh deals', from: NEWS, headers: ['List-Unsubscribe: <https://shop.example/u>'] }), { arrived: new Date(at(10, 30)) })
    clock = at(10, 31)
    // The sender goes into the Summary while the sync is signing in, after it has begun.
    const deps = (service as unknown as { deps: ServiceDeps }).deps
    const open = deps.openSource
    deps.openSource = (account, login) => {
      const source = open(account, login)
      const connect = source.connect.bind(source)
      source.connect = async () => {
        await connect()
        service.saveSummary(SUMMARY)
      }
      return source
    }
    await service.syncAll()
    expect(service.overview().summary.held).toBe(1) // not held for the 13:00 batch
    expect(service.overview().held).toBe(0)
  })

  it('has a side of Subscriptions to itself', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    await arrive('Deals', 9, 0, NEWS)
    await arrive('More deals', 9, 10, NEWS)
    expect(service.subscriptions().map((s) => [s.address, s.count])).toEqual([['news@shop.example', 2]])
    expect(service.summarySenders()).toEqual([])
    service.saveSummary({ ...SUMMARY, senders: ['NEWS@shop.example', 'gone@else.example', 'news@shop.example', 'nonsense'] })
    expect(service.settings().summary.senders).toEqual(['news@shop.example', 'gone@else.example'])
    expect(service.subscriptions()).toEqual([])
    expect(service.summarySenders().map((s) => [s.address, s.count])).toEqual([['news@shop.example', 2], ['gone@else.example', 0]])
    expect(subjects('inbox')).toEqual(['More deals', 'Deals']) // what came before it was in the Summary stays where it was
  })

  it('says how much each sender sends and how much of it is read, and gives each a page of their threads', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    await arrive('Old deals', 9, 0, NEWS, -2) // more than a week before the rest
    await arrive('Deals', 9, 0, NEWS)
    await arrive('More deals', 9, 10, NEWS)
    await arrive('Lunch?', 9, 20)
    service.thread(ME, ref('Deals').thread) // read one
    const [news] = service.subscriptions()
    expect(news).toMatchObject({ address: 'news@shop.example', count: 3, read: 1, week: 2 })
    expect(service.sender(ME, 'NEWS@shop.example')).toMatchObject({ count: 3, read: 1, week: 2, name: 'Shop News' })
    expect(service.sender(ME, 'nobody@else.example')).toBeNull()
    expect(service.list({ kind: 'from', account: ME, address: 'news@shop.example' }).map((r) => r.subject)).toEqual(['More deals', 'Deals', 'Old deals'])
    service.act([ref('More deals')], { kind: 'archive' }) // archived, it's still theirs; in Trash, it isn't
    service.act([ref('Old deals')], { kind: 'trash' })
    expect(service.list({ kind: 'from', account: ME, address: 'news@shop.example' }).map((r) => r.subject)).toEqual(['More deals', 'Deals'])
    expect(service.sender(ME, 'news@shop.example')).toMatchObject({ count: 2, read: 1 })
  })
})

describe('xrnhub', () => {
  const sent = (): Array<{ app: string; kind: string; value: number; detail: { held: number; nextBatch: number } }> =>
    post.mock.calls.flatMap((call) => JSON.parse(call[1].body).events)

  beforeEach(async () => {
    await signedIn()
    await service.connectHub('https://hub.example/xrnhub/', 'alex', 'hub-secret')
    post.mockClear()
  })

  it('checks the login first and never over plain http', async () => {
    await expect(service.connectHub('http://hub.example', 'alex', 'x')).rejects.toThrow('https')
    post.mockResolvedValueOnce({ ok: false })
    await expect(service.connectHub('https://hub.example', 'alex', 'bad')).rejects.toThrow("didn't accept")
  })

  it('sends counts and times, and nothing about the mail', async () => {
    gmail.add(rawMail({ subject: 'Private subject', from: 'Secret Sender <secret@sender.example>', text: 'private body' }),
      { arrived: new Date(at(10, 30)) })
    clock = at(10, 31)
    await service.syncAll()
    expect(sent()).toEqual([expect.objectContaining({ app: 'xrnmail', kind: 'state.held', value: 1, detail: { held: 1, nextBatch: at(13) } })])
    const everything = JSON.stringify(post.mock.calls)
    for (const word of ['Private', 'private', 'Secret', 'secret@', ME]) expect(everything).not.toContain(word)
  })

  it('reports a batch landing', async () => {
    gmail.add(rawMail({ subject: 'A' }), { arrived: new Date(at(10, 30)) })
    clock = at(10, 31)
    await service.syncAll()
    post.mockClear()
    clock = at(13, 0, 6) + 1000
    await service.tick()
    expect(sent()).toEqual([expect.objectContaining({ kind: 'batch', value: 1 })])
    expect(sent()[0]?.detail.held).toBe(0)
  })

  it('going live says nothing waits and no batch is due, and live mail is no batch', async () => {
    gmail.add(rawMail({ subject: 'A' }), { arrived: new Date(at(10, 30)) })
    clock = at(10, 31)
    await service.syncAll()
    post.mockClear()
    service.saveBatch({ ...service.settings().batch, live: true })
    await eventually(() => expect(sent()).toEqual([expect.objectContaining({ kind: 'state.held', value: 0, detail: { held: 0, nextBatch: null } })]))
    await service.tick() // what was waiting landed when the switch was made
    post.mockClear()
    gmail.add(rawMail({ subject: 'B' }), { arrived: new Date(at(10, 35)) })
    clock = at(10, 36)
    await service.syncAll()
    await service.tick()
    expect(sent().filter((event) => event.kind === 'batch' || event.value !== 0)).toEqual([])
  })

  it('says nothing when the count has not moved', async () => {
    await service.syncAll()
    await service.syncAll()
    expect(post.mock.calls.length).toBeLessThanOrEqual(1)
  })

  it('never follows a redirect, which would carry the password away', async () => {
    await service.syncAll()
    gmail.add(rawMail({ subject: 'A' }), { arrived: new Date(at(10, 30)) })
    clock = at(10, 31)
    await service.syncAll()
    expect(post.mock.lastCall?.[1].redirect).toBe('error')
  })

  it('a hub that is down changes nothing here', async () => {
    post.mockRejectedValue(new Error('down'))
    gmail.add(rawMail({ subject: 'A' }), { arrived: new Date(at(10, 30)) })
    clock = at(10, 31)
    await service.syncAll()
    expect(service.overview().held).toBe(1)
    expect(service.accounts()[0]?.error).toBeNull()
  })

  it('disconnecting forgets the password', () => {
    service.disconnectHub()
    expect(secrets.get('hub')).toBeNull()
    expect(service.settings().hub).toEqual({ url: '', user: '', connected: false })
  })
})

describe('settings', () => {
  it('cleans what it is given', () => {
    expect(cleanBatch({ live: false, times: ['17:00', '09:00', '09:00', 'noon'], vip: [' Boss@Work.com ', 'nonsense', ''], earlyPerDay: 99 }))
      .toEqual({ live: false, times: ['09:00', '17:00'], vip: ['boss@work.com'], earlyPerDay: 5 })
    // Batches need a time to land at.
    expect(cleanBatch({ live: false, times: ['noon'], vip: [], earlyPerDay: 1 })).toMatchObject({ live: true, times: [] })
  })

  it('survives a restart', () => {
    service.saveBatch({ live: false, times: ['08:00'], vip: [], earlyPerDay: 2 })
    expect(make().settings().batch).toEqual({ live: false, times: ['08:00'], vip: [], earlyPerDay: 2 })
  })
})

describe('urls', () => {
  it('only hands safe links to the system', () => {
    expect(['https://a.b', 'http://a.b', 'mailto:a@b.c'].every(isSafeExternalUrl)).toBe(true)
    expect(['file:///etc/passwd', 'smb://x/y', 'javascript:alert(1)', 'not a url', ''].some(isSafeExternalUrl)).toBe(false)
  })

  it('keeps hub logins on https or this machine', () => {
    expect(['https://a.b/xrnhub', 'http://127.0.0.1:5238'].every(isSafeHubUrl)).toBe(true)
    expect(['http://a.b', 'https://user:x@a.b', 'ftp://a.b'].some(isSafeHubUrl)).toBe(false)
  })

  it('builds Gmail addresses in hex', () => {
    expect(gmailThreadUrl('me@x.com', '255')).toBe('https://mail.google.com/mail/?authuser=me%40x.com#all/ff')
  })
})

const ids = (): string[] => service.list({ kind: 'inbox' }).map((r) => r.subject)
const ref = (subject: string, query: Parameters<MailService['list']>[0] = { kind: 'inbox' }): { account: string; thread: string } => {
  const row = service.list(query).find((r) => r.subject === subject)
  if (!row) throw new Error(`no thread called ${subject}`)
  return { account: row.account, thread: row.thread }
}
const past = (hours: number): Date => new Date(clock - hours * 3_600_000)
const later = async (ms: number): Promise<void> => {
  clock += ms
  await service.tick()
}

describe('changing mail', () => {
  beforeEach(signedIn)

  /** Two messages from before the account was added, so neither is held. */
  beforeEach(async () => {
    gmail.add(rawMail({ subject: 'One' }), { arrived: past(30) })
    gmail.add(rawMail({ subject: 'Two' }), { arrived: past(20) })
    await service.syncAll()
  })

  const fakeMail = (subject: string): NonNullable<ReturnType<typeof gmail.mails.find>> => {
    const mail = gmail.mails.find((m) => m.raw.toString().includes(`Subject: ${subject}`))
    if (!mail) throw new Error(`Gmail has no ${subject}`)
    return mail
  }

  it('archiving leaves the inbox at once and reaches Gmail after Undo has had its chance', async () => {
    service.act([ref('One')], { kind: 'archive' })
    expect(ids()).toEqual(['Two'])
    await later(1000)
    expect(fakeMail('One').labels).toContain('\\Inbox')
    await later(UNDO_MS)
    expect(fakeMail('One').labels).not.toContain('\\Inbox')
    await service.syncAll()
    expect(ids()).toEqual(['Two'])
  })

  it('Undo lasts as long as Settings say, and the change waits that long before it reaches Gmail', async () => {
    expect(service.settings().undoActionSeconds).toBe(5) // as it always was
    service.saveProfile({ undoActionSeconds: 20 })
    expect(service.settings().undoActionSeconds).toBe(20)
    const token = service.act([ref('One')], { kind: 'archive' })
    await later(UNDO_MS + 1000)
    expect(fakeMail('One').labels).toContain('\\Inbox') // still Undo's to call back
    service.undo(token)
    service.act([ref('Two')], { kind: 'archive' })
    await later(19_000)
    expect(fakeMail('Two').labels).toContain('\\Inbox')
    await later(3000)
    expect(fakeMail('Two').labels).not.toContain('\\Inbox')
    expect(fakeMail('One').labels).toContain('\\Inbox')
    service.saveProfile({ undoActionSeconds: 99 })
    expect(service.settings().undoActionSeconds).toBe(30)
    service.saveProfile({ undoActionSeconds: 0 })
    expect(service.settings().undoActionSeconds).toBe(1)
  })

  it('undo puts it back and Gmail never hears about it', async () => {
    const token = service.act([ref('One')], { kind: 'archive' })
    service.undo(token)
    expect(ids().sort()).toEqual(['One', 'Two'])
    await later(UNDO_MS + 1000)
    expect(fakeMail('One').labels).toContain('\\Inbox')
    expect(gmail.writes().filter((c) => c.includes('STORE'))).toEqual([])
  })

  // Move on Gmail put the label on (or rather, asked Gmail to move the mail into a folder it doesn't
  // read, which it turned down) and the thread stayed in the inbox. On Gmail and in Edison, Move puts
  // the label on and takes it out of the inbox, and one Undo takes both back.
  it('Move on Gmail puts the label on and takes the thread out of the inbox, and Undo takes both back', async () => {
    gmail.labels = ['Receipts']
    await service.syncAll()
    const moved = service.act([ref('One')], { kind: 'move', to: 'Receipts' })
    expect(ids()).toEqual(['Two'])
    expect(service.list({ kind: 'label', account: ME, label: 'Receipts' }).map((r) => r.subject)).toEqual(['One'])
    service.undo(moved)
    expect(ids().sort()).toEqual(['One', 'Two'])
    service.act([ref('One')], { kind: 'move', to: 'Receipts' })
    await later(UNDO_MS + 1000)
    await eventually(() => expect(fakeMail('One').labels).toEqual(['Receipts']))
    await service.syncAll()
    expect(ids()).toEqual(['Two'])
    expect(service.list({ kind: 'label', account: ME, label: 'Receipts' }).map((r) => r.subject)).toEqual(['One'])
  })

  // "Labelled Receipts", "Marked as read" and "Moved to Inbox" offered Undo for changes that went to
  // Gmail at once, and only a change still waiting can be called back: Undo put the mail back here,
  // the server kept it as changed, and the next sync changed it here again.
  it('a change offered with Undo waits for it, whatever it is, and Undo calls it back before Gmail hears', async () => {
    const labelled = service.act([ref('One')], { kind: 'label', label: 'Receipts', add: true }, true)
    const read = service.act([ref('Two')], { kind: 'read' }, true)
    await later(1000)
    expect(fakeMail('One').labels).not.toContain('Receipts')
    service.undo(labelled)
    service.undo(read)
    await later(UNDO_MS)
    await service.syncAll()
    expect(fakeMail('One').labels).not.toContain('Receipts')
    expect(fakeMail('Two').flags).not.toContain('\\Seen')
    expect(service.list({ kind: 'inbox' }).find((r) => r.subject === 'Two')?.unread).toBe(1)
    expect(gmail.writes().filter((c) => c.includes('STORE'))).toEqual([])
    service.act([ref('One')], { kind: 'label', label: 'Receipts', add: true }, true)
    await later(UNDO_MS - 1000)
    expect(fakeMail('One').labels).not.toContain('Receipts')
    await later(1000)
    await eventually(() => expect(fakeMail('One').labels).toContain('Receipts'))
  })

  // Undo pressed while the change was already on its way put the mail back here, and the server
  // made the change anyway: the inbox showed it until a later sync took it out again.
  it('undo once the change is on its way to Gmail leaves the mail where Gmail will have it', async () => {
    const token = service.act([ref('One')], { kind: 'archive' })
    gmail.hold = /^UID STORE$/
    const going = later(UNDO_MS + 1000)
    await eventually(() => expect(gmail.holding).toHaveLength(1))
    service.undo(token)
    gmail.release()
    await going
    expect(fakeMail('One').labels).not.toContain('\\Inbox')
    expect(ids()).toEqual(['Two'])
    expect(service.accounts()[0]?.error).toBe('Too late to undo')
  })

  it('delete moves to Trash, and the mail is gone from here', async () => {
    const thread = ref('One')
    service.act([thread], { kind: 'trash' })
    expect(ids()).toEqual(['Two'])
    expect(service.list({ kind: 'all' }).map((r) => r.subject)).toEqual(['Two'])
    expect(service.thread(thread.account, thread.thread)).toEqual([])
    await later(UNDO_MS + 1000)
    expect(gmail.moved.map((m) => m.to)).toEqual(['[Gmail]/Trash'])
    await service.syncAll()
    expect(ids()).toEqual(['Two'])
  })

  it('spam goes to the spam folder', async () => {
    service.act([ref('One')], { kind: 'spam' })
    await later(UNDO_MS + 1000)
    expect(gmail.moved.map((m) => m.to)).toEqual(['[Gmail]/Spam'])
  })

  it('opening a thread marks it read in Gmail too, without marking anything else', async () => {
    expect(service.list({ kind: 'inbox' }).find((r) => r.subject === 'One')?.unread).toBe(1)
    const thread = ref('One')
    service.thread(thread.account, thread.thread)
    await eventually(() => expect(fakeMail('One').flags).toContain('\\Seen'))
    expect(fakeMail('Two').flags).not.toContain('\\Seen')
  })

  it('stars, marks unread and labels', async () => {
    const thread = ref('One')
    service.act([thread], { kind: 'star' })
    await eventually(() => expect(fakeMail('One').flags).toContain('\\Flagged'))
    expect(service.list({ kind: 'starred' }).map((r) => r.subject)).toEqual(['One'])
    service.thread(thread.account, thread.thread)
    await eventually(() => expect(fakeMail('One').flags).toContain('\\Seen'))
    service.act([thread], { kind: 'unread' })
    await eventually(() => expect(fakeMail('One').flags).not.toContain('\\Seen'))
    service.act([thread], { kind: 'label', label: 'Work', add: true })
    await eventually(() => expect(fakeMail('One').labels).toContain('Work'))
    expect(service.overview().labels).toEqual([{ account: ME, label: 'Work', count: 1, unread: 1 }])
  })

  it('Gmail\'s importance shows on a thread, both ways, and marking it goes to Gmail as its label, offline too', async () => {
    gmail.add(rawMail({ subject: 'Matters' }), { arrived: past(10), labels: ['\\Inbox', '\\Important'] })
    await service.syncAll()
    const important = (subject: string): boolean | undefined => service.list({ kind: 'inbox' }).find((r) => r.subject === subject)?.important
    expect(important('Matters')).toBe(true)
    expect(important('One')).toBe(false)
    expect(service.overview().labels).toEqual([]) // it's Gmail's own, not one of yours
    // Marked on the phone, it shows here.
    gmail.change(fakeMail('Two').uid, ['\\Inbox', '\\Important'])
    await service.syncAll()
    expect(important('Two')).toBe(true)

    gmail.dropNextConnection = true
    service.act([ref('One')], { kind: 'label', label: '\\Important', add: true })
    service.act([ref('Matters')], { kind: 'label', label: '\\Important', add: false })
    expect(important('One')).toBe(true)
    expect(important('Matters')).toBe(false)
    await eventually(() => expect(service.accounts()[0]?.error).toBe("Couldn't reach Gmail."))
    expect(fakeMail('One').labels).not.toContain('\\Important') // not reached: it waits, and goes again
    await later(61_000)
    await eventually(() => expect(fakeMail('One').labels).toContain('\\Important'))
    await eventually(() => expect(fakeMail('Matters').labels).toEqual(['\\Inbox']))
    expect(important('One')).toBe(true)
  })

  it('never touches a held message in the thread', async () => {
    gmail.add(rawMail({ subject: 'One' }), { arrived: new Date(clock + 60_000), thread: fakeMail('One').thread })
    await later(120_000)
    await service.syncAll()
    expect(service.overview().held).toBe(1)
    service.act([ref('One')], { kind: 'archive' })
    await later(UNDO_MS + 1000)
    const [first, second] = gmail.mails.filter((m) => m.thread === fakeMail('One').thread)
    expect(first?.labels).not.toContain('\\Inbox')
    expect(second?.labels).toContain('\\Inbox')
  })

  it('a sync while a change waits does not bring the mail back', async () => {
    service.act([ref('One')], { kind: 'archive' })
    gmail.change(fakeMail('One').uid, ['\\Inbox', 'Other'])
    await service.syncAll()
    expect(ids()).toEqual(['Two'])
  })

  it('keeps a change through being offline and a restart, then does it', async () => {
    service.act([ref('One')], { kind: 'archive' })
    gmail.dropNextConnection = true
    await later(UNDO_MS + 1000)
    expect(fakeMail('One').labels).toContain('\\Inbox')
    expect(service.accounts()[0]?.error).toBe("Couldn't reach Gmail.")
    service = make()
    await later(61_000)
    expect(fakeMail('One').labels).not.toContain('\\Inbox')
    expect(ids()).toEqual(['Two'])
  })

  it('a change Gmail keeps refusing is put back and said', async () => {
    service.act([ref('One')], { kind: 'archive' })
    gmail.refuseWrites = true
    await later(UNDO_MS + 1000)
    expect(ids()).toEqual(['Two'])
    await later(61_000)
    await later(61_000)
    expect(ids().sort()).toEqual(['One', 'Two'])
    expect(service.accounts()[0]?.error).toBe("Gmail wouldn't make a change, so it's been put back.")
  })

  it('syncing alone still writes nothing', async () => {
    const writes = gmail.writes().length
    gmail.add(rawMail({ subject: 'Three' }), { arrived: past(1) })
    await service.syncAll()
    await service.syncAll()
    expect(gmail.writes()).toHaveLength(writes)
  })
})

// A pass that connected and then heard nothing more sat for minutes, and while it sat the account
// counted as syncing, so every Sync now, timer and wake-up for it was turned away.
describe('a server that goes quiet', () => {
  beforeEach(async () => {
    timeouts = { connect: 1000, greeting: 600, quiet: 800 }
    service = make()
    gmail.add(rawMail({ subject: 'One' }), { arrived: past(30) })
    await signedIn()
  })

  const quietPass = async (): Promise<number> => {
    const started = Date.now()
    await service.syncAll()
    return Date.now() - started
  }

  it('a pass stopped partway gives up within its time, says so, and the next one goes', async () => {
    gmail.stall = /^LIST$/
    expect(await quietPass()).toBeLessThan(6000)
    expect(service.accounts()[0]).toMatchObject({ syncing: false, error: "Couldn't reach Gmail." })
    gmail.stall = null
    gmail.add(rawMail({ subject: 'After the quiet' }), { arrived: new Date(clock) })
    await service.syncAll()
    expect(service.accounts()[0]?.error).toBeNull()
    expect(service.list({ kind: 'all' }).map((r) => r.subject)).toContain('After the quiet')
  })

  it('a server that takes the connection and never says hello is given up on too', async () => {
    gmail.silent = true
    expect(await quietPass()).toBeLessThan(6000)
    expect(service.accounts()[0]).toMatchObject({ syncing: false, error: "Couldn't reach Gmail." })
    gmail.silent = false
    await service.syncAll()
    expect(service.accounts()[0]?.error).toBeNull()
  })

  it('a change waiting to go is kept through a quiet server, and goes once it answers', async () => {
    gmail.stall = /^UID STORE$/
    service.act([ref('One')], { kind: 'star' })
    await eventually(() => expect(service.accounts()[0]?.error).toBe("Couldn't reach Gmail."))
    // Not a refusal, which three of would put the change back: it waits to go again.
    expect((store as unknown as { all(sql: string): { attempts: number }[] }).all('SELECT attempts FROM pending').map((p) => p.attempts)).toEqual([0])
    gmail.stall = null
    await later(61_000)
    await eventually(() => expect(gmail.mails.find((m) => m.raw.toString().includes('Subject: One'))?.flags).toContain('\\Flagged'))
  })
})

describe('a search the server turns down', () => {
  beforeEach(signedIn)

  it('forgets nothing, loses no change, and announces nothing old as new', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    gmail.add(rawMail({ subject: 'Fresh' }), { arrived: new Date(at(10, 5)) })
    gmail.add(rawMail({ subject: 'Kept' }), { arrived: past(30) })
    clock = at(10, 6)
    await service.tick()
    await service.syncAll()
    expect(landed).toHaveBeenCalledTimes(1)
    landed.mockClear()
    service.act([ref('Fresh')], { kind: 'archive' })
    gmail.modseq++ // something changed there, so it's searched
    gmail.refuseSearch.add(gmail.allMail)
    await service.syncAll()
    expect(service.accounts()[0]?.error).toBe("Couldn't reach Gmail.")
    expect(service.list({ kind: 'all' }).map((r) => r.subject).sort()).toEqual(['Fresh', 'Kept'])
    gmail.refuseSearch.clear()
    await later(UNDO_MS)
    await service.syncAll()
    expect(gmail.mails.find((m) => m.raw.toString().includes('Subject: Fresh'))?.labels).not.toContain('\\Inbox')
    expect(ids()).toEqual(['Kept'])
    expect(landed).not.toHaveBeenCalled()
  })
})

describe('snoozing', () => {
  beforeEach(signedIn)

  beforeEach(async () => {
    gmail.add(rawMail({ subject: 'Later' }), { arrived: past(30) })
    await service.syncAll()
  })

  it('leaves the inbox, then comes back on top and tells', async () => {
    gmail.add(rawMail({ subject: 'Newer' }), { arrived: past(20) })
    await service.syncAll()
    service.snooze([ref('Later')], clock + 3_600_000)
    expect(ids()).toEqual(['Newer'])
    expect(service.list({ kind: 'snoozed' }).map((r) => r.subject)).toEqual(['Later'])
    await later(3_600_000 + 1000)
    expect(landed).toHaveBeenCalledTimes(1)
    expect(ids()).toEqual(['Later', 'Newer'])
    expect(service.list({ kind: 'snoozed' })).toEqual([])
  })

  // A snooze's end was told of as "xrnmail: 1 new message", though no new mail had come, and its
  // notice didn't say which thread or open it: it read as a notice about nothing.
  it('a thread back from its snooze is named on its notice, as one new message is', async () => {
    const thread = ref('Later')
    service.snooze([thread], clock + 3_600_000)
    await later(3_600_000 + 1000)
    expect(landed).toHaveBeenCalledWith(1, { from: 'Ada Lovelace', subject: 'Later', ...thread }, true)
  })

  // Asked for at this time, so its notice isn't one that goes quiet while the phone is in use.
  it('says a thread came back when it lands with new mail, and not for new mail alone', async () => {
    service.saveBatch({ ...service.settings().batch, live: false, times: ['13:00'] })
    service.snooze([ref('Later')], at(13))
    gmail.add(rawMail({ subject: 'News' }), { arrived: new Date(at(10, 30)) })
    clock = at(10, 31)
    await service.syncAll()
    clock = at(13, 0, 6) + 20_000
    await service.tick()
    expect(landed.mock.calls).toEqual([[2, undefined, true]])
  })

  it('a new reply wakes it early', async () => {
    const thread = gmail.mails[0]?.thread
    service.snooze([ref('Later')], clock + 3_600_000 * 48)
    service.saveBatch({ ...service.settings().batch, times: [] })
    gmail.add(rawMail({ subject: 'Later' }), { arrived: new Date(clock + 60_000), thread })
    clock += 120_000
    await service.syncAll()
    expect(ids()).toEqual(['Later'])
  })

  it('archiving ends it', async () => {
    const thread = ref('Later')
    service.snooze([thread], clock + 3_600_000)
    service.act([thread], { kind: 'archive' })
    await later(3_600_000 + 1000)
    expect(ids()).toEqual([])
  })

  // Archiving or deleting a snoozed thread ends its snooze, and its Undo put the mail back but not
  // the snooze: the thread was back in the inbox at once, for good, and the phone heard it had ended.
  it('Undo of archiving it puts the snooze back, and the thread still comes back at its time', async () => {
    const thread = ref('Later')
    service.snooze([thread], clock + 3_600_000)
    const token = service.act([thread], { kind: 'archive' })
    expect(service.list({ kind: 'snoozed' })).toEqual([])
    service.undo(token)
    expect(ids()).toEqual([])
    expect(service.list({ kind: 'snoozed' }).map((r) => r.subject)).toEqual(['Later'])
    await later(3_600_000 + 1000)
    expect(ids()).toEqual(['Later'])
    expect(gmail.writes().filter((c) => /STORE|MOVE/.test(c))).toEqual([])
  })

  it('a change Undo was too late for leaves the snooze ended', async () => {
    const thread = ref('Later')
    service.snooze([thread], clock + 3_600_000)
    const token = service.act([thread], { kind: 'archive' })
    await later(UNDO_MS + 1000)
    await eventually(() => expect(gmail.writes().filter((c) => /STORE|MOVE/.test(c))).not.toEqual([]))
    service.undo(token)
    expect(service.list({ kind: 'snoozed' })).toEqual([])
  })

  // Every snooze whose time came was told of as "1 new message", whatever had become of its
  // thread since: one a reply had already brought back (told of as it came) rang again at the
  // snooze's old time, one archived on the phone or in Gmail itself rang though nothing came back,
  // and an account whose notices are off rang too.
  it('a thread a reply has already brought back is not told of again when its snooze ends', async () => {
    service.saveBatch({ ...service.settings().batch, live: true })
    const thread = gmail.mails[0]?.thread
    service.snooze([ref('Later')], clock + 3_600_000)
    gmail.add(rawMail({ subject: 'Later', from: 'Ada <ada@example.com>' }), { arrived: new Date(clock + 60_000), thread })
    await later(120_000) // the app ticks every few seconds, so one has gone by when a sync finds it
    await service.syncAll()
    expect(landed).toHaveBeenCalledTimes(1) // the reply, as it came
    await later(3_600_000)
    expect(landed).toHaveBeenCalledTimes(1)
    expect(ids()).toEqual(['Later'])
  })

  it('a thread archived elsewhere meanwhile is not told of when its snooze ends', async () => {
    service.snooze([ref('Later')], clock + 3_600_000)
    gmail.change(gmail.mails[0]?.uid ?? 0, [])
    clock += 60_000
    await service.syncAll()
    await later(3_600_000)
    expect(landed).not.toHaveBeenCalled()
    expect(ids()).toEqual([])
  })

  it('an account whose notices are off tells nothing of a snooze ending', async () => {
    service.saveProfile({ identities: { [ME]: { name: '', signature: '', aliases: [], color: '', notify: false } } })
    service.snooze([ref('Later')], clock + 3_600_000)
    await later(3_600_000 + 1000)
    expect(landed).not.toHaveBeenCalled()
    expect(ids()).toEqual(['Later'])
  })

  // A snooze whose time came while the laptop slept was told of when it woke, hours late, as if it
  // had just come back; the phone had told of it at its time.
  it('a snooze that ended more than five minutes ago brings its thread back without a notice', async () => {
    service.snooze([ref('Later')], clock + 3_600_000)
    await later(3_600_000 + 6 * 60_000) // asleep from before its time until six minutes after
    expect(landed).not.toHaveBeenCalled()
    expect(ids()).toEqual(['Later'])
  })

  it('refuses the past', () => {
    expect(() => service.snooze([ref('Later')], clock - 1)).toThrow('Pick a time in the future.')
  })
})

describe('reminders', () => {
  beforeEach(signedIn)

  /** A message you sent, alone in its thread, as Gmail keeps it: in Sent and not the inbox. */
  const sentOne = async (subject: string): Promise<{ id: number; thread: bigint }> => {
    gmail.add(rawMail({ subject, from: `Me <${ME}>`, to: 'ada@example.com' }), { arrived: past(30), labels: ['\\Sent'], flags: ['\\Seen'] })
    await service.syncAll()
    const row = service.list({ kind: 'sent' }).find((r) => r.subject === subject)
    const [message] = store.thread(ME, row?.thread ?? '', clock)
    return { id: message?.id ?? 0, thread: gmail.mails.at(-1)?.thread ?? 0n }
  }

  it('brings a sent message\'s thread back to the top of the inbox, unread and marked, if nobody has written by then', async () => {
    gmail.add(rawMail({ subject: 'Newer' }), { arrived: past(1) })
    const { id } = await sentOne('Any news?')
    expect(() => service.remind(id, clock - 1)).toThrow('Pick a time in the future.')
    service.remind(id, clock + 3_600_000)
    expect(ids()).toEqual(['Newer'])
    expect(service.list({ kind: 'reminders' }).map((r) => [r.subject, r.remind])).toEqual([['Any news?', { at: clock + 3_600_000, fired: false }]])
    service = make() // and it survives a restart
    await later(3_600_000 + 1000)
    expect(landed).toHaveBeenCalledTimes(1)
    expect(ids()).toEqual(['Any news?', 'Newer'])
    const [back] = service.list({ kind: 'inbox' })
    expect(back).toMatchObject({ unread: 1, remind: { fired: true } })
    expect(service.list({ kind: 'unread' }).map((r) => r.subject)).toContain('Any news?')
    expect(service.accounts()[0]?.unread).toBe(2)
    expect(service.list({ kind: 'reminders' })).toEqual([])
    // Opened, it's read, and stays in the inbox, marked, until it's archived.
    const ref = { account: ME, thread: back?.thread ?? '' }
    expect(service.thread(ME, ref.thread)[0]?.remind).toEqual({ at: clock - 1000, fired: true })
    expect(service.list({ kind: 'inbox' })[0]).toMatchObject({ subject: 'Any news?', unread: 0 })
    expect(service.accounts()[0]?.unread).toBe(1)
    service.act([ref], { kind: 'archive' })
    expect(ids()).toEqual(['Newer'])
    await later(UNDO_MS + 1000)
    expect(gmail.writes().filter((c) => /STORE|MOVE/.test(c))).toEqual([]) // it was only here that it came back
    expect(store.reminder(ref)).toBeNull()
  })

  // As the phone's Remind me: any thread, not only one with mail you sent.
  it('Remind me brings any thread back to the top of the inbox, unless someone else writes first', async () => {
    gmail.add(rawMail({ subject: 'Lease', from: 'Ada <ada@example.com>' }), { arrived: past(30) })
    gmail.add(rawMail({ subject: 'Tickets', from: 'Bo <bo@example.org>' }), { arrived: past(20) })
    await service.syncAll()
    const ref = (subject: string): { account: string; thread: string } =>
      ({ account: ME, thread: service.list({ kind: 'all' }).find((r) => r.subject === subject)?.thread ?? '' })
    expect(() => service.remindThreads([ref('Lease')], clock - 1)).toThrow('Pick a time in the future.')
    service.remindThreads([ref('Lease'), ref('Tickets')], clock + 3_600_000)
    expect(service.list({ kind: 'reminders' }).map((r) => r.subject).sort()).toEqual(['Lease', 'Tickets'])
    gmail.add(rawMail({ subject: 'Re: Tickets', from: 'Bo <bo@example.org>' }), { arrived: new Date(clock + 60_000), thread: gmail.mails.at(-1)?.thread })
    clock += 120_000
    await service.syncAll()
    await later(1000)
    expect(service.list({ kind: 'reminders' }).map((r) => r.subject)).toEqual(['Lease'])
    await later(3_600_000)
    expect(service.list({ kind: 'inbox' })[0]).toMatchObject({ subject: 'Lease', remind: { fired: true } })
  })

  it('goes when someone else writes in the thread, and not when you do', async () => {
    const { id, thread } = await sentOne('Plans')
    service.remind(id, clock + 3_600_000)
    gmail.add(rawMail({ subject: 'Re: Plans', from: `Me <${ME}>` }), { arrived: new Date(clock + 60_000), labels: ['\\Sent'], thread })
    clock += 120_000
    await service.syncAll()
    await later(1000)
    expect(service.list({ kind: 'reminders' }).map((r) => r.subject)).toHaveLength(1)
    gmail.add(rawMail({ subject: 'Re: Plans', from: 'Ada <ada@example.com>' }), { arrived: new Date(clock + 60_000), thread })
    clock += 120_000
    await service.syncAll()
    await later(1000)
    expect(service.list({ kind: 'reminders' })).toEqual([])
    await later(3_600_000)
    expect(ids()).toEqual([]) // nothing came back: Ada's reply waits for the next delivery, as any mail does
  })

  // A reminder coming back was told of as "xrnmail: 1 new message", though nothing new had come,
  // and its notice didn't say which thread or open it.
  it('a thread back from its reminder is named on its notice, as one new message is', async () => {
    const { id } = await sentOne('Any news?')
    service.remind(id, clock + 3_600_000)
    await later(3_600_000 + 1000)
    const thread = ref('Any news?')
    expect(landed).toHaveBeenCalledWith(1, { from: 'Me', subject: 'Any news?', ...thread }, true)
  })

  // A reminder that came due while the laptop was off or asleep was told of as "1 new message" at
  // the first tick after, however late.
  it('a reminder that came due more than five minutes ago brings its thread back without a notice', async () => {
    const { id } = await sentOne('Any news?')
    service.remind(id, clock + 3_600_000)
    await later(3_600_000 + 6 * 60_000)
    expect(landed).not.toHaveBeenCalled()
    expect(ids()).toEqual(['Any news?'])
  })

  // Deleting a thread ends its reminder, and Undo put the mail back without it.
  it('Undo of deleting its thread puts the reminder back', async () => {
    const { id } = await sentOne('Any news?')
    service.remind(id, clock + 3_600_000)
    const thread = ref('Any news?', { kind: 'sent' })
    const token = service.act([thread], { kind: 'trash' })
    expect(service.list({ kind: 'reminders' })).toEqual([])
    service.undo(token)
    expect(service.list({ kind: 'reminders' }).map((r) => r.subject)).toEqual(['Any news?'])
    await later(3_600_000 + 1000)
    expect(ids()).toEqual(['Any news?'])
  })

  // A thread in the inbox only because its reminder brought it back is archived by letting the
  // reminder go, with nothing for the server; its Undo had nothing to put back, and the thread was gone.
  it('Undo of archiving a thread its reminder brought back puts it back in the inbox', async () => {
    const { id } = await sentOne('Any news?')
    service.remind(id, clock + 3_600_000)
    await later(3_600_000 + 1000)
    const thread = ref('Any news?')
    const token = service.act([thread], { kind: 'archive' })
    expect(ids()).toEqual([])
    service.undo(token)
    expect(ids()).toEqual(['Any news?'])
    expect(service.list({ kind: 'inbox' })[0]).toMatchObject({ unread: 1, remind: { fired: true } })
  })

  it('is only for what you sent, and is cancelled from the reader', async () => {
    gmail.add(rawMail({ subject: 'From Ada' }), { arrived: past(2) })
    await service.syncAll()
    const [theirs] = store.thread(ME, ref('From Ada').thread, clock)
    expect(() => service.remind(theirs?.id ?? 0, clock + 60_000)).toThrow('Only for mail you sent.')
    const { id } = await sentOne('Ping')
    service.remind(id, clock + 60_000)
    const sent = service.list({ kind: 'sent' }).find((r) => r.subject === 'Ping')
    service.unremind([{ account: ME, thread: sent?.thread ?? '' }])
    await later(120_000)
    expect(ids()).toEqual(['From Ada'])
  })

  it('can be set as a message is sent, and finds its thread once the copy in Sent is here', async () => {
    const draft = await service.startDraft({ kind: 'new' })
    const edit = { account: ME, from: '', to: 'ada@example.com', cc: '', bcc: '', subject: 'Quote please', html: 'Hi', text: 'Hi', quote: null }
    service.saveDraft(draft.id, { ...edit, remind: clock + 5_000 })
    expect(() => service.send(draft.id)).toThrow('Pick a reminder after it goes.')
    service.saveDraft(draft.id, { ...edit, remind: clock + 86_400_000 })
    service.send(draft.id)
    await later(10_000)
    expect(smtp.sent).toHaveLength(1)
    await later(1000)
    expect(service.list({ kind: 'reminders' }).map((r) => r.subject)).toEqual(['Quote please'])
    await later(86_400_000)
    expect(ids()).toEqual(['Quote please'])
  })
})

describe('blocking', () => {
  beforeEach(signedIn)

  it('sends new mail from them to Trash, unseen', async () => {
    service.block('Spammer@Junk.example')
    gmail.add(rawMail({ subject: 'Buy', from: 'S <spammer@junk.example>' }), { arrived: new Date(clock + 60_000) })
    clock += 120_000
    await service.syncAll()
    expect(service.overview().held).toBe(0)
    await eventually(() => expect(gmail.moved.map((m) => m.to)).toEqual(['[Gmail]/Trash']))
    expect(landed).not.toHaveBeenCalled()
  })

  // Block Domain, as the phone's address menu offers it: "@shop.example" is everyone there, and no
  // one at a subdomain of it unless that's written too.
  it('a whole @domain: everyone at it, and nobody at a subdomain of it', async () => {
    service.block('@Shop.example')
    expect(service.settings().blocked).toEqual(['@shop.example'])
    gmail.add(rawMail({ subject: 'Sale', from: 'Shop <news@shop.example>' }), { arrived: new Date(clock + 60_000) })
    gmail.add(rawMail({ subject: 'Receipt', from: 'Shop mail <news@mail.shop.example>' }), { arrived: new Date(clock + 60_000) })
    clock += 120_000
    await service.syncAll()
    await eventually(() => expect(gmail.moved.map((m) => m.to)).toEqual(['[Gmail]/Trash']))
    expect(gmail.mails.filter((m) => m.labels.includes('\\Inbox')).map((m) => m.raw.toString().includes('Subject: Receipt'))).toEqual([true])
  })
})

// Block sender and Let straight through over a thread left out only the account's own address, so
// mail from one of its aliases offered to block it, and blocking it sent your own mail to Trash.
describe('your own addresses', () => {
  beforeEach(signedIn)

  it('can be neither blocked nor let straight through, alias or not', () => {
    service.saveProfile({ identities: { [ME]: { name: 'Me', signature: '', aliases: ['me+shop@example.com'], color: '', notify: true } } })
    for (const address of [ME, 'Me+Shop@example.com']) {
      expect(() => service.block(address)).toThrow('your own')
      expect(() => service.editSenders('vip', [address], true)).toThrow('your own')
    }
    expect(service.settings().blocked).toEqual([])
    expect(service.settings().batch.vip).toEqual([])
    service.editSenders('vip', [ME], false) // taking one off is fine
    service.block('ada@example.com')
    expect(service.settings().blocked).toEqual(['ada@example.com'])
  })
})

describe('attachments', () => {
  beforeEach(signedIn)

  it('fetches the bytes when asked, without marking the mail read', async () => {
    gmail.add(rawMail({ subject: 'Notes', attachment: { name: 'notes.txt', type: 'text/plain', body: 'hello file' } }), { arrived: past(30) })
    await service.syncAll()
    const thread = ref('Notes')
    const [message] = store.thread(thread.account, thread.thread, clock)
    const found = await service.attachment(message?.id ?? 0, 0)
    expect(found.name).toBe('notes.txt')
    expect(found.content.toString()).toBe('hello file')
    expect(gmail.commands).not.toContain('TOUCHED-SEEN')
  })

  it('will not hand over one from a held message', async () => {
    gmail.add(rawMail({ subject: 'Held', attachment: { name: 'a.txt', type: 'text/plain', body: 'x' } }), { arrived: new Date(clock + 60_000) })
    clock += 120_000
    await service.syncAll()
    expect(service.overview().held).toBe(1)
    const id = Number(store['one']('SELECT id FROM messages WHERE subject = ?', 'Held')?.['id'])
    await expect(service.attachment(id, 0)).rejects.toThrow("That message isn't here any more.")
  })

  it('fetches a message as the server has it for View original, named for its subject, without reading it', async () => {
    const raw = rawMail({ subject: 'Notes / plans', headers: ['X-Mailer: Made Up 1.0'], attachment: { name: 'notes.txt', type: 'text/plain', body: 'hello file' } })
    gmail.add(raw, { arrived: past(30) })
    await service.syncAll()
    const thread = ref('Notes / plans')
    const [message] = store.thread(thread.account, thread.thread, clock)
    const found = await service.original(message?.id ?? 0)
    expect(found.name).toBe('Notes / plans.eml') // made safe for a file name where it's saved
    expect(found.bytes.toString().replace(/\r\n/g, '\n')).toBe(raw.replace(/\r\n/g, '\n'))
    expect(gmail.commands).not.toContain('TOUCHED-SEEN')
    await expect(service.original(123_456)).rejects.toThrow("That message isn't here any more.")
  })

  it('lists, opens and forwards every file of a message too big to keep whole', async () => {
    const files = ['a', 'b', 'c'].map((c) => ({ name: `${c}.pdf`, type: 'application/pdf', body: c.repeat(2.5 * 1024 * 1024) }))
    gmail.add(rawMail({ subject: 'Scans', attachments: files }), { arrived: past(30) })
    await service.syncAll()
    const thread = ref('Scans')
    const names = (): string[] => service.thread(thread.account, thread.thread)[0]?.attachments.map((a) => a.name) ?? []
    const [cut] = service.thread(thread.account, thread.thread)
    expect(cut?.truncated).toBe(true)
    expect(cut?.attachments.length).toBeLessThan(3) // all the part that was kept could say
    await eventually(() => expect(names()).toEqual(['a.pdf', 'b.pdf', 'c.pdf']))
    expect(service.thread(thread.account, thread.thread)[0]?.attachments.map((a) => a.size)).toEqual(files.map((f) => f.body.length))
    expect((await service.attachment(cut?.id ?? 0, 2)).content.equals(Buffer.from(files[2]?.body ?? ''))).toBe(true)
    const forward = await service.startDraft({ kind: 'forward', message: cut?.id ?? 0 })
    expect(forward.files.map((f) => f.name)).toEqual(['a.pdf', 'b.pdf', 'c.pdf'])
    expect(forward.error).toBeNull()
  })

  // A message was fetched whole with nothing to stop it, so a server could have the laptop hold as
  // much as it cared to send.
  it('opens a message as big as Gmail delivers, 50 MB', async () => {
    gmail.add(rawMail({ subject: 'Scans', attachment: { name: 'scans.pdf', type: 'application/pdf', body: '%PDF-1.4 scans' } }), { arrived: past(30) })
    await service.syncAll()
    const thread = ref('Scans')
    const [message] = store.thread(thread.account, thread.thread, clock)
    const asked: number[] = []
    service = make({
      openSource: (account, login) => {
        const source = new ImapSource({ host: '127.0.0.1', port, security: 'none', user: account.user, ...login })
        const whole = source.whole.bind(source)
        source.whole = (uid, most) => (asked.push(most), whole(uid, most))
        return source
      }
    })
    await service.original(message?.id ?? 0)
    expect(asked.length).toBeGreaterThan(0)
    for (const most of asked) expect(most).toBeGreaterThanOrEqual(50 * 1024 * 1024)
  })

  it('fetches no more of a message than a mail service takes, and says when it is bigger', async () => {
    gmail.add(rawMail({ subject: 'Huge', attachment: { name: 'big.bin', type: 'application/octet-stream', body: Buffer.alloc(6000, 7) } }), { arrived: past(30) })
    await service.syncAll()
    const thread = ref('Huge')
    const [message] = store.thread(thread.account, thread.thread, clock)
    // The limit is above what a mail service delivers, 64 MB; here it's made small, so the test needn't be that big.
    service = make({
      openSource: (account, login) => {
        const source = new ImapSource({ host: '127.0.0.1', port, security: 'none', user: account.user, ...login })
        const whole = source.whole.bind(source)
        source.whole = (uid) => whole(uid, 4000)
        return source
      }
    })
    await expect(service.attachment(message?.id ?? 0, 0)).rejects.toThrow('Too big to open here.')
    await expect(service.original(message?.id ?? 0)).rejects.toThrow('Too big to open here.')
    const asked = gmail.commands.filter((c) => /BODY\.PEEK\[\]/i.test(c))
    expect(asked.length).toBeGreaterThan(0)
    for (const command of asked) expect(command).toMatch(/BODY\.PEEK\[\]<0\.\d+>/i) // only ever a part, never all of it
  })
})

// Each open and each save signed in to the server and fetched the whole message again.
describe('attachments kept on the laptop', () => {
  let kept: KeptFiles
  const wholes = (): number => gmail.commands.filter((c) => /BODY\.PEEK\[\]/i.test(c)).length
  const scan = (letter: string): { name: string; type: string; body: string } => ({ name: `${letter}.pdf`, type: 'application/pdf', body: letter.repeat(2.5 * 1024 * 1024) })
  const idOf = (subject: string): number => {
    const { account, thread } = ref(subject)
    return store.thread(account, thread, clock)[0]?.id ?? 0
  }

  beforeEach(async () => {
    kept = new KeptFiles(join(folder, 'files'))
    service = make({ kept })
    await signedIn()
  })

  it('are here from the moment their mail is: opened, saved and forwarded with no server', async () => {
    gmail.add(rawMail({ subject: 'Plan', attachments: [{ name: 'a.txt', type: 'text/plain', body: 'one' }, { name: 'b.txt', type: 'text/plain', body: 'two' }] }), { arrived: past(2) })
    await service.syncAll()
    const id = idOf('Plan')
    const before = gmail.commands.length
    expect((await service.attachment(id, 1)).content.toString()).toBe('two')
    expect((await service.startDraft({ kind: 'forward', message: id })).files.map((f) => f.name)).toEqual(['a.txt', 'b.txt'])
    expect(gmail.commands.slice(before)).toEqual([])
  })

  it('too big to keep as it arrived, come in after the pass, ready before they\'re asked for', async () => {
    gmail.add(rawMail({ subject: 'Scans', attachments: [scan('a'), scan('b')] }), { arrived: past(2) })
    await service.syncAll()
    const id = idOf('Scans')
    await eventually(() => expect(store.message(id, clock)?.attachments).toHaveLength(2))
    await eventually(() => expect(kept.has(fileKey(store.fileMail(id) as MailWithFiles))).toBe(true))
    const before = wholes()
    expect((await service.attachment(id, 1)).content.length).toBe(2.5 * 1024 * 1024)
    expect(wholes()).toBe(before)
  })

  it('asked for while they\'re coming, are waited for and not fetched twice, saying how far along they are', async () => {
    const told: [number, number, number][] = []
    service = make({ kept, fetching: (message, got, size) => void told.push([message, got, size]) })
    gmail.add(rawMail({ subject: 'Scans', attachments: [scan('a'), scan('b')] }), { arrived: past(2) })
    // Nothing brings them in by itself here: only what's asked for is counted.
    vi.spyOn(kept, 'fits').mockReturnValue(false)
    await service.syncAll()
    const id = idOf('Scans')
    gmail.options.trickle = { bytes: 400_000, ms: 30 }
    const before = wholes()
    const [one, two] = await Promise.all([service.attachment(id, 0), service.attachment(id, 1)])
    expect([one.name, two.name]).toEqual(['a.pdf', 'b.pdf'])
    expect(wholes()).toBe(before + 1)
    const shares = told.map(([message, got, size]) => {
      expect(message).toBe(id)
      return got / size
    })
    expect(shares.length).toBeGreaterThan(2)
    expect(shares).toEqual([...shares].sort((x, y) => x - y))
    expect(shares.at(-1)).toBeLessThanOrEqual(1)
    expect(shares.some((share) => share > 0.1 && share < 0.9)).toBe(true)
  })

  it('pressed while they\'re being brought in after a pass, are waited for there', async () => {
    gmail.add(rawMail({ subject: 'Scans', attachments: [scan('a'), scan('b')] }), { arrived: past(2) })
    await service.syncAll()
    const id = idOf('Scans')
    await eventually(() => expect(kept.has(fileKey(store.fileMail(id) as MailWithFiles))).toBe(true))
    kept.sweep([]) // as in a profile from before files were kept
    clock += 11 * 60_000
    gmail.options.trickle = { bytes: 400_000, ms: 30 }
    const before = wholes()
    await service.syncAll()
    await eventually(() => expect(wholes()).toBe(before + 1))
    expect((await service.attachment(id, 1)).name).toBe('b.pdf')
    expect(wholes()).toBe(before + 1)
  })

  it('of a message that can\'t be read, are fetched once and not again after every pass', async () => {
    // More headers than the parser takes, in a message too big to keep as it arrived.
    const raw = `From: a@example.com\nSubject: Broken\n${`X-Filler: ${'x'.repeat(900)}\n`.repeat(5000)}\nwords`
    gmail.add(raw, { arrived: past(2) })
    gmail.add(rawMail({ subject: 'Scans', attachments: [scan('a'), scan('b')] }), { arrived: past(3) })
    await service.syncAll()
    // The one after it still comes in.
    await eventually(() => expect(kept.has(fileKey(store.fileMail(idOf('Scans')) as MailWithFiles))).toBe(true))
    const before = wholes()
    clock += 11 * 60_000
    gmail.add(rawMail({ subject: 'Next' }), { arrived: past(1) })
    await service.syncAll()
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(wholes()).toBe(before + 1) // only the new message
  })

  it('go with their mail, and with their account', async () => {
    gmail.add(rawMail({ subject: 'Old', attachment: { name: 'a.txt', type: 'text/plain', body: 'one' } }), { arrived: past(3) })
    gmail.add(rawMail({ subject: 'New', attachment: { name: 'b.txt', type: 'text/plain', body: 'two' } }), { arrived: past(2) })
    await service.syncAll()
    expect(readdirSync(join(folder, 'files'))).toHaveLength(2)
    gmail.mails = gmail.mails.filter((mail) => !mail.raw.includes('Subject: Old'))
    await service.syncAll()
    await eventually(() => expect(readdirSync(join(folder, 'files'))).toHaveLength(1))
    service.removeAccount(ME)
    await eventually(() => expect(readdirSync(join(folder, 'files'))).toEqual([]))
  })

  it('of mail still waiting for its delivery can\'t be opened before it lands', async () => {
    service.saveBatch(cleanBatch({ ...service.settings().batch, live: false, times: ['18:00'], vip: [] }))
    gmail.add(rawMail({ subject: 'Held', attachment: { name: 'a.txt', type: 'text/plain', body: 'one' } }), { arrived: new Date(clock + 1000) })
    await service.syncAll()
    const id = Number(store['one']('SELECT id FROM messages WHERE subject = ?', 'Held')?.['id'])
    await expect(service.attachment(id, 0)).rejects.toThrow("That message isn't here any more.")
  })
})

describe('sending', () => {
  beforeEach(signedIn)

  const write = async (over: Partial<Draft> = {}): Promise<Draft> => {
    const draft = await service.startDraft({ kind: 'new' })
    const edit = { account: ME, from: '', to: 'ada@example.com', cc: '', bcc: '', subject: 'Hi', html: '<p>Hello</p>', text: 'Hello', quote: null, ...over }
    service.saveDraft(draft.id, edit)
    return { ...draft, ...edit }
  }

  it('waits out Undo, then sends and lands in Sent', async () => {
    const draft = await write()
    expect(service.send(draft.id)).toBe(clock + 10_000)
    await later(5000)
    expect(smtp.sent).toEqual([])
    await later(5000)
    expect(smtp.sent).toHaveLength(1)
    expect(smtp.sent[0]?.to).toEqual(['ada@example.com'])
    expect(smtp.sent[0]?.raw).toContain('Subject: Hi')
    expect(service.drafts()).toEqual([])
    expect(service.list({ kind: 'sent' }).map((r) => r.subject)).toEqual(['Hi'])
    expect(gmail.writes().filter((c) => /STORE|MOVE|APPEND/.test(c))).toEqual([])
  })

  it('undo sends nothing and gives the draft back', async () => {
    const draft = await write()
    service.send(draft.id)
    service.unsend(draft.id)
    await later(60_000)
    expect(smtp.sent).toEqual([])
    expect(service.drafts()[0]?.state).toBe('draft')
  })

  it('can wait for a time of your choosing, and that survives a restart', async () => {
    const draft = await write()
    service.send(draft.id, clock + 3_600_000)
    service = make()
    await later(3_000_000)
    expect(smtp.sent).toEqual([])
    await later(700_000)
    expect(smtp.sent).toHaveLength(1)
  })

  it('says what is wrong before queueing anything', async () => {
    const empty = await write({ to: '' })
    expect(() => service.send(empty.id)).toThrow('Add someone to send this to.')
    const bad = await write({ to: 'not an address' })
    expect(() => service.send(bad.id)).toThrow('Check this address')
    expect(service.drafts().every((d) => d.state === 'draft')).toBe(true)
  })

  it('tries again when it never reached the server', async () => {
    const draft = await write()
    await smtp.stop()
    service.send(draft.id)
    await later(10_000)
    expect(service.drafts()[0]).toMatchObject({ state: 'queued', error: 'Waiting for a connection.' })
    await smtp.listen(smtp.port)
    await later(61_000)
    expect(smtp.sent).toHaveLength(1)
  })

  it('says plainly that nothing went when an attachment has gone from the profile, not to check Sent', async () => {
    const draft = await write()
    const withFile = service.addFileBytes(draft.id, 'plan.txt', 'text/plain', Buffer.from('the plan'))
    rmSync(join(folder, String(draft.id)), { recursive: true, force: true })
    service.send(draft.id)
    await later(11_000)
    expect(smtp.sent).toEqual([])
    expect(service.drafts()[0]).toMatchObject({ id: draft.id, state: 'failed' })
    expect(service.drafts()[0]?.error).toContain('nothing was sent')
    expect(withFile.files).toHaveLength(1)
  })

  it('never retries once the message may have gone', async () => {
    const draft = await write()
    smtp.dropAfterData = true
    service.send(draft.id)
    await later(10_000)
    await later(120_000)
    expect(smtp.received).toBe(1)
    expect(service.drafts()[0]).toMatchObject({ state: 'failed', error: 'This may not have been sent. Check Sent before trying again.' })
  })

  // A send that failed marked its draft and said nothing else: no word beside the account, so with
  // the composer gone the only sign was a count by Drafts.
  it('a send that fails says so beside the account until its draft is sent or thrown away', async () => {
    const draft = await write()
    smtp.dropAfterData = true
    service.send(draft.id)
    await later(10_000)
    expect(service.drafts()[0]).toMatchObject({ id: draft.id, state: 'failed' })
    expect(service.accounts()[0]?.error).toBe(SEND_FAILED)
    smtp.dropAfterData = false
    service.send(draft.id)
    await later(10_000)
    expect(smtp.sent).toHaveLength(1)
    expect(service.accounts()[0]?.error).toBeNull()

    const other = await write({ subject: 'Plan' })
    service.addFileBytes(other.id, 'plan.txt', 'text/plain', Buffer.from('the plan'))
    rmSync(join(folder, String(other.id)), { recursive: true, force: true })
    service.send(other.id)
    await later(11_000)
    expect(service.accounts()[0]?.error).toBe(SEND_FAILED)
    service.discardDraft(other.id)
    expect(service.accounts()[0]?.error).toBeNull()
  })

  it('sends nothing called back, changed or thrown away while another message was going', async () => {
    const [first, second, third] = [await write({ subject: 'First' }), await write({ subject: 'Second' }), await write({ subject: 'Third' })]
    let release = (): void => undefined
    smtp.hold = new Promise((resolve) => (release = resolve))
    for (const draft of [first, second, third]) {
      service.send(draft.id)
      clock += 1
    }
    clock += 10_000
    const sending = service.tick()
    await eventually(() => expect(smtp.received).toBe(1)) // the first is with the server, and taking its time
    service.unsend(second.id)
    service.saveDraft(second.id, { account: ME, from: '', to: 'ada@example.com', cc: '', bcc: '', subject: 'Second, changed', html: 'x', text: 'x', quote: null })
    service.discardDraft(third.id)
    smtp.hold = null
    release()
    await sending
    expect(smtp.sent.map((m) => /^Subject: ([^\r\n]*)/m.exec(m.raw)?.[1])).toEqual(['First'])
    expect(service.drafts()).toMatchObject([{ id: second.id, state: 'draft', subject: 'Second, changed' }])
  })

  it('a send cut off by the app stopping comes back to be checked, not sent again', async () => {
    const draft = await write()
    store.saveDraft({ ...store.draft(draft.id)!, state: 'sending' })
    service = make()
    await later(60_000)
    expect(smtp.received).toBe(0)
    expect(service.drafts()[0]).toMatchObject({ state: 'failed', error: 'The app stopped while sending this. Check Sent before trying again.' })
  })

  it('waits for a keyring that is not open yet, and gives nothing up', async () => {
    const draft = await write()
    secrets.locked = true
    service.send(draft.id)
    await later(10_000)
    expect(service.drafts()[0]).toMatchObject({ state: 'queued', error: 'Waiting for the system keyring.' })
    await service.syncAll()
    expect(service.accounts()[0]?.error).toBe('Unlock your system keyring, then restart xrnmail.')
    secrets.locked = false
    await later(61_000)
    expect(smtp.sent).toHaveLength(1)
    expect(service.drafts()).toEqual([])
  })

  it('says a wrong password in fixed words', async () => {
    const draft = await write()
    smtp.secret = 'changed'
    service.send(draft.id)
    await later(10_000)
    expect(service.drafts()[0]).toMatchObject({ state: 'failed', error: 'The mail server refused this password.' })
  })

  it('a reply threads with the message it answers', async () => {
    gmail.add(rawMail({ subject: 'Question', from: 'Ada <ada@example.com>', headers: ['Reply-To: Desk <desk@example.com>', 'References: <older@example.com>'] }), { arrived: past(30) })
    await service.syncAll()
    const thread = ref('Question')
    const [message] = store.thread(thread.account, thread.thread, clock)
    const reply = await service.startDraft({ kind: 'reply', message: message?.id ?? 0 })
    expect(reply).toMatchObject({ to: '"Desk" <desk@example.com>', subject: 'Re: Question' })
    service.saveDraft(reply.id, { ...reply, html: 'Answer', text: 'Answer' })
    service.send(reply.id)
    await later(10_000)
    const raw = smtp.sent[0]?.raw ?? ''
    expect(raw).toMatch(/In-Reply-To: <\S+@example\.com>/)
    expect(raw).toMatch(/References: <older@example\.com> <\S+@example\.com>/)
    expect(raw).toContain('> Hi there')
  })

  it('a reply starts without the message it answers when Settings say so, and a forward always has it', async () => {
    gmail.add(rawMail({ subject: 'Lunch', from: 'Ada <ada@example.com>', to: `${ME}, Bao <bao@example.com>`, text: 'Pho or bun cha?' }), { arrived: past(30) })
    await service.syncAll()
    const thread = ref('Lunch')
    const [message] = store.thread(thread.account, thread.thread, clock)
    const id = message?.id ?? 0
    expect(service.settings().quoteReplies).toBe(true) // as it always was
    expect((await service.startDraft({ kind: 'reply', message: id })).quote).toMatchObject({ kind: 'reply', text: expect.stringContaining('Pho or bun cha?') })
    service.saveProfile({ quoteReplies: false })
    const reply = await service.startDraft({ kind: 'reply', message: id })
    expect(reply).toMatchObject({ to: '"Ada" <ada@example.com>', subject: 'Re: Lunch', quote: null })
    expect(reply.inReplyTo).toMatch(/@example\.com>$/) // still an answer to it, threaded with it
    expect((await service.startDraft({ kind: 'replyAll', message: id })).quote).toBeNull()
    expect((await service.startDraft({ kind: 'forward', message: id })).quote).toMatchObject({ kind: 'forward', text: expect.stringContaining('Pho or bun cha?') })
    service.saveDraft(reply.id, { ...reply, html: 'Bun cha', text: 'Bun cha' })
    service.send(reply.id)
    await later(10_000)
    expect(smtp.sent[0]?.raw).toContain('Bun cha')
    expect(smtp.sent[0]?.raw).not.toContain('Pho or bun cha?')
  })

  it('a forward carries the attachments', async () => {
    gmail.add(rawMail({ subject: 'Doc', attachment: { name: 'doc.txt', type: 'text/plain', body: 'contents' } }), { arrived: past(30) })
    await service.syncAll()
    const thread = ref('Doc')
    const [message] = store.thread(thread.account, thread.thread, clock)
    const forward = await service.startDraft({ kind: 'forward', message: message?.id ?? 0 })
    expect(forward.subject).toBe('Fwd: Doc')
    expect(forward.files.map((f) => f.name)).toEqual(['doc.txt'])
    service.saveDraft(forward.id, { ...forward, to: 'b@example.com' })
    service.send(forward.id)
    await later(10_000)
    expect(smtp.sent[0]?.raw).toContain('filename=doc.txt')
    expect(smtp.sent[0]?.raw).toContain(Buffer.from('contents').toString('base64'))
  })

  it('signs with the account identity', async () => {
    service.saveProfile({
      identities: { [ME]: { name: 'Sơn', signature: '', aliases: [], color: '', notify: true } },
      signatures: [{ id: 'plain', name: 'Plain', html: 'Regards', text: 'Regards' }], signatureFor: { [ME]: 'plain' }
    })
    const draft = await write()
    service.send(draft.id)
    await later(10_000)
    expect(smtp.sent[0]?.raw).toContain('Regards')
    expect(smtp.sent[0]?.raw).toMatch(/From: =\?UTF-8\?.*<me@example\.com>/)
  })

  it('signs with the one chosen for the message, or else its From address\'s, an alias taking its account\'s', async () => {
    const logo = `data:image/png;base64,${png().toString('base64')}`
    service.saveProfile({
      identities: { [ME]: { name: 'Me', signature: '', aliases: ['shop@example.com', 'club@example.com'], color: '', notify: true } },
      signatures: [
        { id: 'work', name: 'Work', html: `<b>Mai</b> at Work<br><img src="${logo}" alt="logo">`, text: 'Mai at Work' },
        { id: 'shop', name: 'Shop', html: 'The Shop', text: 'The Shop' }
      ],
      signatureFor: { [ME]: 'work', 'shop@example.com': 'shop' }
    })
    const sent = async (over: Partial<Draft>): Promise<string> => {
      const draft = await write(over)
      service.send(draft.id)
      await later(10_000)
      return (smtp.sent.at(-1)?.raw ?? '').replace(/=\r?\n/g, '').replace(/=3D/g, '=')
    }
    const work = await sent({})
    expect(work).toContain('<b>Mai</b> at Work')
    expect(work).toContain('-- \r\nMai at Work') // the text part has the words
    expect(work).toContain('multipart/related') // and the logo goes with the message, named by cid
    expect(work).not.toContain('data:image')
    expect(await sent({ from: 'shop@example.com' })).toContain('The Shop')
    expect(await sent({ from: 'club@example.com' })).toContain('Mai at Work') // nothing chosen for it: the account's
    const none = await sent({ signature: '' })
    expect(none).not.toContain('Mai at Work')
    expect(none).not.toContain('-- ')
    expect(await sent({ signature: 'shop' })).toContain('The Shop')
  })

  it('makes each plain signature of before into one of the new kind, with the same words, once', async () => {
    store.setMeta('settings', JSON.stringify({ identities: { [ME]: { name: 'Me', signature: 'Regards,\nMe', aliases: [], color: '', notify: true } } }))
    service = make()
    const { signatures, signatureFor: chosen, identities } = service.settings()
    expect(signatures).toEqual([{ id: expect.any(String), name: 'Signature', html: 'Regards,<br>Me', text: 'Regards,\nMe' }])
    expect(chosen).toEqual({ [ME]: signatures[0]?.id })
    expect(identities[ME]?.signature).toBe('')
    expect(JSON.parse(store.meta('settings') ?? '{}').signatures).toEqual(signatures) // kept, so it happens the once
    const draft = await write()
    service.send(draft.id)
    await later(10_000)
    expect(smtp.sent[0]?.raw).toContain('Regards,')
  })

  it('refuses attachments over what Gmail would take', async () => {
    const draft = await write()
    expect(() => service.addFileBytes(draft.id, 'big.bin', 'application/octet-stream', Buffer.alloc(20 * 1024 * 1024))).toThrow('18 MB')
    expect(service.drafts()[0]?.files).toEqual([])
  })

  // It was copied whole into the profile, on the main process, and only then found too big.
  it('measures a picked file before copying it in', async () => {
    const draft = await write()
    const big = join(folder, 'disk.iso')
    writeFileSync(big, '')
    truncateSync(big, 20 * 1024 * 1024)
    const copy = vi.spyOn(DraftFiles.prototype, 'fromDisk')
    expect(() => service.addFilesFromDisk(draft.id, [big])).toThrow('18 MB')
    expect(copy).not.toHaveBeenCalled()
    copy.mockRestore()
    expect(service.drafts()[0]?.files).toEqual([])
  })

  it('puts a picture in the words only when its own bytes say it is one, and sends it named by Content-ID', async () => {
    const draft = await write()
    const shot = service.addFileBytes(draft.id, 'shot.png', 'image/png', png(), true).files[0]
    expect(shot).toMatchObject({ name: 'shot.png', type: 'image/png', cid: `${shot?.id}@xrnmail` })
    expect(service.draftPicture(draft.id, shot?.id ?? '')).toBe(`data:image/png;base64,${png().toString('base64')}`)
    const fake = service.addFileBytes(draft.id, 'run.png', 'image/png', Buffer.from('#!/bin/sh\necho hi'), true).files[1]
    expect(fake).toMatchObject({ name: 'run.png', type: 'image/png' }) // attached, as any other file
    expect(fake?.cid).toBeUndefined()
    expect(() => service.draftPicture(draft.id, fake?.id ?? '')).toThrow("That picture isn't here any more.")
    const gone = service.addFileBytes(draft.id, 'gone.png', 'image/png', png(), true).files[2]
    service.saveDraft(draft.id, { account: ME, from: '', to: 'ada@example.com', cc: '', bcc: '', subject: 'Hi', quote: null,
      html: `<p>Look</p><img src="cid:${shot?.cid}" alt="shot.png">`, text: 'Look\n[image: shot.png]' })
    service.send(draft.id)
    // The one taken out of the words has gone already, and Undo of the send wouldn't bring it back.
    expect(service.drafts()[0]?.files.map((f) => f.name)).toEqual(['shot.png', 'run.png'])
    expect(existsSync(join(folder, String(draft.id), gone?.id ?? ''))).toBe(false)
    await later(10_000)
    const raw = smtp.sent[0]?.raw ?? ''
    expect(raw).toContain('multipart/related')
    expect(raw).toContain(`Content-ID: <${shot?.cid}>`)
    expect(raw).toContain(`cid:${shot?.cid}`)
    expect(raw).toContain('[image: shot.png]')
    expect(raw).toContain('filename=run.png')
    expect(raw).not.toContain('gone.png')
  })

  it('a forward keeps the pictures of the message it passes on in its words', async () => {
    const lines = png().toString('base64')
    gmail.add([
      'From: Ada <ada@example.com>', `To: ${ME}`, 'Subject: Screenshot', 'Message-ID: <shot-mail@example.com>', 'MIME-Version: 1.0',
      'Content-Type: multipart/related; boundary="REL"', '', '--REL', 'Content-Type: text/html; charset=utf-8', '',
      '<p>Look at this:</p><img src="cid:shot@example.com">', '--REL', 'Content-Type: image/png', 'Content-Transfer-Encoding: base64',
      'Content-ID: <shot@example.com>', 'Content-Disposition: inline; filename="shot.png"', '', lines, '--REL--', ''
    ].join('\r\n'), { arrived: past(30) })
    await service.syncAll()
    const [message] = store.thread(ME, ref('Screenshot').thread, clock)
    const forward = await service.startDraft({ kind: 'forward', message: message?.id ?? 0 })
    expect(forward.files).toEqual([]) // in the words, not attached
    service.saveDraft(forward.id, { ...forward, to: 'bao@example.com' })
    service.send(forward.id)
    await later(10_000)
    const raw = smtp.sent[0]?.raw ?? ''
    expect(raw).toContain('multipart/related')
    expect(raw).not.toContain('data:image')
    const cid = /Content-ID: <([^>]+)>/.exec(raw)?.[1]
    expect(raw).toContain(`cid:${cid}`)
    expect(raw.replace(/\r?\n/g, '')).toContain(lines)
  })

  const again = async (subject: string): Promise<Draft> => {
    await service.syncAll()
    const thread = ref(subject, { kind: 'sent' })
    const sent = store.thread(thread.account, thread.thread, clock).find((m) => m.labels.includes('\\Sent'))
    return service.startDraft({ kind: 'again', message: sent?.id ?? 0 })
  }

  it('a sent message opens as a new one, filled in, and goes only when it is sent', async () => {
    service.saveProfile({ signatures: [{ id: 'one', name: 'One', html: 'Alex<br>Harbour Club', text: 'Alex\nHarbour Club' }] })
    const was = rawMail({
      subject: 'Timetable', from: `Alex <${ME}>`, to: 'Ada <ada@example.com>, bao@example.com', text: 'Here is the timetable.\n\nSee you there.\n\n-- \nAlex\nHarbour Club',
      headers: ['Cc: Linh <linh@example.com>', 'Bcc: hidden@example.com', 'Reply-To: desk@example.com', 'References: <stray@example.com>'],
      attachments: [{ name: 'times.csv', type: 'text/csv', body: 'a,b' }, { name: '../map.pdf', type: 'application/pdf', body: '%PDF-1' }]
    })
    gmail.add(was, { arrived: past(30), labels: ['\\Sent'], flags: ['\\Seen'] })
    const draft = await again('Timetable')
    expect(draft).toMatchObject({
      state: 'draft', account: ME, to: '"Ada" <ada@example.com>, bao@example.com', cc: '"Linh" <linh@example.com>', bcc: 'hidden@example.com', replyTo: 'desk@example.com',
      subject: 'Timetable', text: 'Here is the timetable.\n\nSee you there.', signature: 'one', quote: null, inReplyTo: '', references: ''
    })
    expect(draft.about).toBeUndefined()
    expect(draft.files.map((f) => f.name)).toEqual(['times.csv', 'map.pdf'])
    await later(60 * 60_000)
    expect(smtp.sent).toEqual([]) // never by itself
    service.send(draft.id)
    await later(10_000)
    const raw = smtp.sent[0]?.raw ?? ''
    expect(smtp.sent[0]?.to.sort()).toEqual(['ada@example.com', 'bao@example.com', 'hidden@example.com', 'linh@example.com'])
    const idOf = (source: string): string | undefined => /^Message-ID: *(<[^>]+>)/im.exec(source)?.[1]
    expect(idOf(raw)).toMatch(/^<.+>$/)
    expect(idOf(raw)).not.toBe(idOf(was))
    expect(raw).not.toMatch(/^(In-Reply-To|References):/im)
    expect(raw.match(/Harbour/g)).toHaveLength(2) // signed once, in the text and in the HTML
  })

  it('an answer sent again is still an answer, in its thread, and one with no signature gets none', async () => {
    service.saveProfile({ signatures: [{ id: 'one', name: 'One', html: 'Alex', text: 'Alex' }], signatureFor: { [ME]: 'one' } })
    gmail.add(rawMail({ subject: 'Re: Lunch', from: ME, to: 'ada@example.com', text: 'Noon.\n\nOn Tue, 6 May 2025, Ada wrote:\n> When?', headers: ['In-Reply-To: <q@example.com>', 'References: <p@example.com> <q@example.com>'] }), { arrived: past(30), thread: 9n, labels: ['\\Sent'] })
    const draft = await again('Re: Lunch')
    expect(draft).toMatchObject({ text: 'Noon.', signature: '', inReplyTo: '<q@example.com>', references: '<p@example.com> <q@example.com>', quote: { asIs: true } })
    expect(draft.about).toEqual(ref('Re: Lunch', { kind: 'sent' }))
  })

  it('only a message you sent can be sent again, and one that cannot be fetched leaves no draft', async () => {
    gmail.add(rawMail({ subject: 'Not mine', from: 'Ada <ada@example.com>' }), { arrived: past(30) })
    gmail.add(rawMail({ subject: 'Mine', from: ME, to: 'ada@example.com' }), { arrived: past(30), labels: ['\\Sent'] })
    await service.syncAll()
    const idOf = (subject: string, query: Parameters<typeof ref>[1]): number => {
      const thread = ref(subject, query)
      return store.thread(thread.account, thread.thread, clock)[0]?.id ?? 0
    }
    await expect(service.startDraft({ kind: 'again', message: idOf('Not mine', { kind: 'inbox' }) })).rejects.toThrow("That isn't a message you sent.")
    const mine = idOf('Mine', { kind: 'sent' })
    await gmail.stop()
    await expect(service.startDraft({ kind: 'again', message: mine })).rejects.toThrow()
    expect(service.drafts()).toEqual([])
  })

  it('Send & Archive sends as Send does and archives the thread, which Undo of the send brings back', async () => {
    gmail.add(rawMail({ subject: 'Lunch', from: 'Ada <ada@example.com>' }), { arrived: past(30) })
    await service.syncAll()
    const thread = ref('Lunch')
    const [message] = store.thread(ME, thread.thread, clock)
    const inbox = (): boolean => gmail.mails.find((m) => m.raw.toString().includes('Subject: Lunch'))?.labels.includes('\\Inbox') ?? false
    const reply = async (): Promise<Draft> => {
      const draft = await service.startDraft({ kind: 'reply', message: message?.id ?? 0 })
      service.saveDraft(draft.id, { ...draft, html: 'Yes', text: 'Yes' })
      return draft
    }
    const first = await reply()
    expect(first.archivable).toBe(true)
    expect(service.drafts().find((d) => d.id === first.id)?.archivable).toBe(true)
    // Undone, nothing went and the thread is back, here and on the server, which never heard of it.
    const undone = service.sendAndArchive(first.id)
    expect(ids()).toEqual([])
    service.unsend(first.id)
    service.undo(undone.undo)
    expect(ids()).toEqual(['Lunch'])
    await later(30_000)
    expect(smtp.sent).toEqual([])
    expect(inbox()).toBe(true)
    // Left alone, it goes when Undo of the send runs out, and the archiving only once that has.
    service.discardDraft(first.id)
    const second = await reply()
    expect(service.sendAndArchive(second.id).when).toBe(clock + 10_000)
    expect(ids()).toEqual([])
    await later(6_000)
    expect(inbox()).toBe(true) // archiving alone would have gone by now
    await later(5_000)
    expect(smtp.sent).toHaveLength(1)
    await later(1_000)
    expect(inbox()).toBe(false)
    // Its own reply left in Sent, it's offered only for a thread in the inbox.
    expect((await service.startDraft({ kind: 'forward', message: message?.id ?? 0 })).archivable).toBe(false)
    expect((await service.startDraft({ kind: 'new' })).archivable).toBeUndefined()
  })

  it('removing an account takes its drafts and identity', async () => {
    const draft = await write()
    service.saveProfile({ identities: { [ME]: { name: 'Me', signature: '', aliases: [], color: '', notify: true } } })
    service.addFileBytes(draft.id, 'a.txt', 'text/plain', Buffer.from('x'))
    service.removeAccount(ME)
    expect(service.drafts()).toEqual([])
    expect(service.settings().identities).toEqual({})
  })
})

describe('drafts on the server', () => {
  beforeEach(signedIn)

  const edit = { account: ME, from: '', to: 'ada@example.com', cc: '', bcc: '', subject: 'Plans', html: 'Hello', text: 'Hello', quote: null }
  const write = async (over: Partial<typeof edit> = {}): Promise<number> => {
    const draft = await service.startDraft({ kind: 'new' })
    service.saveDraft(draft.id, { ...edit, ...over })
    return draft.id
  }
  const appends = (): string[] => gmail.commands.filter((c) => c.startsWith('APPEND'))
  const onServer = (): string[] => gmail.drafts().map((raw) => /^Subject: (.*)$/m.exec(raw)?.[1]?.trim() ?? '')
  /** As the phone does: a draft saved there, as its own message. */
  const phone = (subject: string, text: string, headers: string[] = [], attachment?: { name: string; type: string; body: string }): number =>
    gmail.draft(rawMail({ from: ME, to: 'Ada <ada@example.com>', subject, text, headers, attachment }), { arrived: new Date(clock - 60_000) })

  // A composer opened on a copy from before a change, or a save that lands after a newer one, wrote
  // its older words over the newer ones. A save says which version its words started from.
  it('is never written over by words that started from an older version of it', async () => {
    const draft = await service.startDraft({ kind: 'new' })
    const newer = service.saveDraft(draft.id, { ...edit, text: 'Newer', html: 'Newer' }, draft.updated)
    expect(newer).toBeGreaterThan(draft.updated) // in the same millisecond too
    expect(() => service.saveDraft(draft.id, { ...edit, text: 'Older', html: 'Older' }, draft.updated)).toThrow(DRAFT_CHANGED)
    expect(service.draft(draft.id)).toMatchObject({ text: 'Newer', updated: newer })
    // Each save starts from where the one before left it.
    clock += 1000
    const next = service.saveDraft(draft.id, { ...edit, text: 'Newer still', html: 'Newer still' }, newer)
    expect(service.draft(draft.id)?.text).toBe('Newer still')
    expect(service.saveDraft(draft.id, { ...edit, text: 'Newer still', html: 'Newer still' }, next)).toBe(next) // nothing changed
  })

  it('goes up once it has been left alone a moment, not at every keystroke, and keeps out of the threads', async () => {
    const id = await write()
    await later(1000)
    service.saveDraft(id, { ...edit, text: 'Hello there', html: 'Hello there' })
    await later(3000) // still being written
    expect(appends()).toEqual([])
    await later(1500)
    expect(appends()).toHaveLength(1)
    expect(onServer()).toEqual(['Plans'])
    expect(gmail.drafts()[0]).toContain('Hello there')
    expect(gmail.draftBox.mails[0]?.flags).toEqual(['\\Draft', '\\Seen'])
    await later(10_000)
    expect(appends()).toHaveLength(1) // nothing changed since
    // Gmail has it in All Mail as well, as a draft, which stays out of every list.
    await service.syncAll()
    expect(service.list({ kind: 'all' }).map((r) => r.subject)).not.toContain('Plans')
    expect(service.drafts().map((d) => d.subject)).toEqual(['Plans'])
  })

  it('replaces its copy when it changes, deleting the old one for good, and goes up within a minute however long the typing lasts', async () => {
    const id = await write()
    await later(5000)
    for (let i = 0; i < 40; i++) {
      service.saveDraft(id, { ...edit, text: `Hello ${i}`, html: `Hello ${i}` })
      await later(2000)
    }
    expect(appends().length).toBeGreaterThanOrEqual(2) // the first, and one while the typing went on
    await later(5000)
    expect(gmail.drafts()).toHaveLength(1)
    expect(gmail.drafts()[0]).toContain('Hello 39')
    expect(gmail.box('[Gmail]/Trash').mails).toEqual([]) // moved there and deleted from there, not left for a month
  })

  it('leaves Drafts when it is sent, comes back with Undo, and is gone once it has gone', async () => {
    const id = await write()
    await later(5000)
    expect(onServer()).toEqual(['Plans'])
    service.send(id)
    await later(1000)
    expect(onServer()).toEqual([]) // on its way, so nothing else can send it too
    service.unsend(id)
    await later(5000)
    expect(onServer()).toEqual(['Plans'])
    service.send(id)
    await later(11_000)
    expect(smtp.sent).toHaveLength(1)
    expect(onServer()).toEqual([])
    expect(service.drafts()).toEqual([])
  })

  it('takes its copy away when it is thrown away, and waits for a connection to do it', async () => {
    const id = await write()
    await later(5000)
    gmail.dropNextConnection = true
    service.discardDraft(id)
    await later(1000)
    expect(onServer()).toEqual(['Plans']) // not reached
    service = make() // and a restart meanwhile
    await later(61_000)
    expect(onServer()).toEqual([])
  })

  // Discard draft took a draft and its copy on the server away at once, with no Undo and no word.
  it('a draft thrown away with Undo leaves Drafts at once, its copy only once Undo has had its time, and Undo gives it back', async () => {
    const id = await write()
    await later(5000)
    expect(onServer()).toEqual(['Plans'])
    service.discardDraft(id, true)
    expect(service.drafts()).toEqual([])
    await later(UNDO_MS - 1000)
    expect(onServer()).toEqual(['Plans'])
    service.undiscardDraft(id)
    expect(service.drafts().map((d) => d.subject)).toEqual(['Plans'])
    await later(UNDO_MS + 5000)
    expect(onServer()).toEqual(['Plans'])
    expect(service.drafts().map((d) => d.subject)).toEqual(['Plans'])

    service.discardDraft(id, true)
    await later(UNDO_MS - 1000)
    expect(onServer()).toEqual(['Plans'])
    await later(1000)
    await eventually(() => expect(onServer()).toEqual([]))
    expect(service.drafts()).toEqual([])
    expect(() => service.undiscardDraft(id)).toThrow('Too late')
  })

  it('a message waiting to go that is thrown away never goes, and Undo has it wait again', async () => {
    const id = await write()
    const when = service.send(id)
    service.discardDraft(id, true)
    await later(UNDO_MS + 5000)
    expect(smtp.sent).toEqual([])
    expect(service.drafts()).toEqual([])

    const other = await write({ subject: 'Later' })
    const at = service.send(other, clock + 3_600_000)
    service.discardDraft(other, true)
    await later(1000)
    service.undiscardDraft(other)
    expect(service.drafts()[0]).toMatchObject({ id: other, state: 'queued', sendAt: at })
    expect(when).toBeLessThan(at)
  })

  it('a draft thrown away while Undo lasts goes for good when the app closes', async () => {
    const id = await write()
    await later(5000)
    service.discardDraft(id, true)
    await service.finishUp()
    expect(onServer()).toEqual([])
    service = make()
    expect(service.drafts()).toEqual([])
  })

  it('works offline, and catches up once the server can be reached', async () => {
    gmail.dropNextConnection = true
    const id = await write()
    await later(5000)
    expect(onServer()).toEqual([])
    service.saveDraft(id, { ...edit, subject: 'Plans, again' })
    await later(61_000)
    expect(onServer()).toEqual(['Plans, again'])
  })

  it('takes nothing up that has nothing in it', async () => {
    await service.startDraft({ kind: 'new' })
    await later(70_000)
    expect(appends()).toEqual([])
  })

  it('carries its attachments, as sending would', async () => {
    const id = await write()
    service.addFileBytes(id, 'plan.txt', 'text/plain', Buffer.from('the plan'))
    await later(5000)
    expect(gmail.drafts()[0]).toContain('filename=plan.txt')
    expect(gmail.drafts()[0]).toContain(Buffer.from('the plan').toString('base64'))
  })

  it('brings in a draft written on the phone, which can be carried on and sent here', async () => {
    phone('From the phone', 'Count me in.\n\nOn Mon, Ada wrote:\n> Coming on Friday?', ['In-Reply-To: <friday@example.com>'], { name: 'map.txt', type: 'text/plain', body: 'turn left' })
    await service.syncAll()
    const [draft] = service.drafts()
    expect(draft).toMatchObject({ subject: 'From the phone', to: '"Ada" <ada@example.com>', text: 'Count me in.', from: '', inReplyTo: '<friday@example.com>', state: 'draft' })
    expect(draft?.quote).toMatchObject({ kind: 'reply', asIs: true, text: 'On Mon, Ada wrote:\n> Coming on Friday?' })
    expect(draft?.files.map((f) => [f.name, f.size])).toEqual([['map.txt', 9]])
    await service.syncAll()
    expect(service.drafts()).toHaveLength(1) // read once
    await later(70_000)
    expect(appends()).toEqual([]) // unchanged here, so nothing goes back up
    // Carried on here, it replaces the phone's copy, and goes as it was quoted.
    service.saveDraft(draft?.id ?? 0, { ...edit, to: draft?.to ?? '', subject: 'From the phone', text: 'Count me in. Bringing cake.', html: 'Count me in. Bringing cake.', quote: draft?.quote ?? null })
    await later(5000)
    expect(gmail.drafts()).toHaveLength(1)
    expect(gmail.drafts()[0]).toContain('Bringing cake')
    service.send(draft?.id ?? 0)
    await later(11_000)
    expect(smtp.sent[0]?.raw).toContain('Bringing cake.')
    expect(smtp.sent[0]?.raw).toContain('> Coming on Friday?')
    expect(smtp.sent[0]?.raw).not.toContain('> > Coming') // quoted once, not twice
    expect(smtp.sent[0]?.raw).toContain('filename=map.txt')
    expect(onServer()).toEqual([])
  })

  it('takes the phone\'s version of a draft that was not changed here, and goes when the phone sends it', async () => {
    const id = await write()
    await later(5000)
    const [ours] = gmail.draftBox.mails
    gmail.remove(ours?.uid ?? 0, gmail.draftBox.path) // the phone saving it again: the old copy goes...
    phone('Plans', 'Hello, from the bus') // ...and a new one comes
    await service.syncAll()
    expect(service.drafts().map((d) => d.text)).toEqual(['Hello, from the bus'])
    expect(service.drafts()[0]?.id).not.toBe(id)
    gmail.remove(gmail.draftBox.mails[0]?.uid ?? 0, gmail.draftBox.path) // sent from the phone
    await service.syncAll()
    expect(service.drafts()).toEqual([])
  })

  it('keeps both when a draft was changed here and on the phone, and keeps what was typed here when the phone threw it away', async () => {
    const id = await write()
    await later(5000)
    service.saveDraft(id, { ...edit, text: 'Hello from the laptop', html: 'Hello from the laptop' })
    gmail.remove(gmail.draftBox.mails[0]?.uid ?? 0, gmail.draftBox.path)
    phone('Plans', 'Hello from the phone')
    await service.syncAll()
    expect(service.drafts().map((d) => d.text).sort()).toEqual(['Hello from the laptop', 'Hello from the phone'])
    await later(5000)
    expect(gmail.drafts().map((raw) => /Hello from the \w+/.exec(raw)?.[0]).sort()).toEqual(['Hello from the laptop', 'Hello from the phone'])
    // Thrown away on the phone while it was being changed here: it stays, and goes up again.
    const laptop = service.drafts().find((d) => d.text === 'Hello from the laptop')
    service.saveDraft(laptop?.id ?? 0, { ...edit, text: 'Hello again', html: 'Hello again' })
    const copy = gmail.draftBox.mails.find((m) => m.raw.toString().includes('Hello from the laptop'))
    gmail.remove(copy?.uid ?? 0, gmail.draftBox.path)
    await service.syncAll()
    expect(service.drafts().map((d) => d.text)).toContain('Hello again')
    await later(5000)
    expect(gmail.drafts().some((raw) => raw.includes('Hello again'))).toBe(true)
  })

  it('leaves a draft that is open in a composer as it is, and settles it once it is let go', async () => {
    const id = await write()
    await later(5000)
    service.holdDraft(id, true)
    gmail.remove(gmail.draftBox.mails[0]?.uid ?? 0, gmail.draftBox.path)
    await service.syncAll()
    expect(service.drafts().map((d) => d.id)).toEqual([id])
    service.holdDraft(id, false)
    await service.syncAll()
    expect(service.drafts()).toEqual([])
  })

  it('finds its copies again by Message-ID when the Drafts folder is renumbered', async () => {
    const id = await write()
    await later(5000)
    gmail.draftBox.uidValidity = 9
    await service.syncAll()
    expect(service.drafts().map((d) => d.id)).toEqual([id]) // not brought in a second time
    service.saveDraft(id, { ...edit, subject: 'Plans, renumbered' })
    await later(5000)
    expect(onServer()).toEqual(['Plans, renumbered'])
  })

  it('reads the Drafts folder without changing anything there', async () => {
    phone('From the phone', 'Hi')
    gmail.commands = []
    await service.syncAll()
    expect(service.drafts()).toHaveLength(1)
    expect(gmail.writes()).toEqual([])
    expect(gmail.commands.some((c) => c.startsWith('EXAMINE') && c.includes('[Gmail]/Drafts'))).toBe(true)
  })

  it('leaves a draft with more attached than could be sent from here on the server, and fetches it once', async () => {
    phone('Huge', 'See attached', [], { name: 'big.bin', type: 'application/octet-stream', body: 'x'.repeat(20 * 1024 * 1024) })
    await service.syncAll()
    expect(service.drafts()).toEqual([])
    const before = gmail.commands.length
    await service.syncAll()
    expect(gmail.commands.slice(before).filter((c) => /BODY\.PEEK\[\]/.test(c))).toEqual([]) // not downloaded again
    expect(onServer()).toEqual(['Huge'])
  })

  it('leaves a draft saved before the keeping window began on the server', async () => {
    gmail.draft(rawMail({ from: ME, subject: 'Ancient', text: 'Old' }), { arrived: new Date(clock - 400 * 86_400_000) })
    await service.syncAll()
    expect(service.drafts()).toEqual([])
    expect(onServer()).toEqual(['Ancient'])
  })

  it('shows a message Gmail no longer has as a draft, as when the phone sends one it saved', async () => {
    const uid = gmail.add(rawMail({ from: ME, to: 'ada@example.com', subject: 'Was a draft' }), { arrived: past(1), labels: ['\\Draft'], flags: ['\\Seen'] })
    await service.syncAll()
    expect(service.list({ kind: 'all' }).map((r) => r.subject)).not.toContain('Was a draft')
    gmail.change(uid, ['\\Sent'], ['\\Seen'])
    await service.syncAll()
    expect(service.list({ kind: 'sent' }).map((r) => r.subject)).toContain('Was a draft')
  })
})

describe('unsubscribing', () => {
  beforeEach(signedIn)

  const arrived = async (headers: string[]): Promise<number> => {
    gmail.add(rawMail({ subject: 'List', headers }), { arrived: past(30) })
    await service.syncAll()
    const thread = ref('List')
    return store.thread(thread.account, thread.thread, clock)[0]?.id ?? 0
  }

  it('one click sends the fixed POST and nothing else', async () => {
    const id = await arrived(['List-Unsubscribe: <https://list.example/u/1>', 'List-Unsubscribe-Post: List-Unsubscribe=One-Click'])
    expect(await service.unsubscribe(id)).toEqual({ kind: 'done' })
    const [url, init] = post.mock.calls[0] ?? []
    expect(url).toBe('https://list.example/u/1')
    expect(init).toMatchObject({ method: 'POST', body: 'List-Unsubscribe=One-Click', redirect: 'error' })
    expect(JSON.stringify(init)).not.toContain('Authorization')
  })

  it('will not aim the request at this machine or its network', async () => {
    const id = await arrived(['List-Unsubscribe: <https://127.0.0.1/admin>', 'List-Unsubscribe-Post: List-Unsubscribe=One-Click'])
    expect(await service.unsubscribe(id)).toEqual({ kind: 'opened', url: 'https://127.0.0.1/admin' })
    expect(post).not.toHaveBeenCalled()
  })

  // The check was on the name alone: a public-looking name that resolves to this laptop, the home
  // network or the tailnet got the POST, with no click on anything but Unsubscribe.
  it('will not post to a name that leads to this machine, its network or the tailnet', async () => {
    const id = await arrived(['List-Unsubscribe: <https://list.example/u/1>', 'List-Unsubscribe-Post: List-Unsubscribe=One-Click'])
    for (const found of [['127.0.0.1'], ['192.168.1.1'], ['10.0.0.8'], ['100.101.102.103'], ['169.254.169.254'], ['203.0.113.7', '::1'],
      ['fd7a:115c:a1e0::1'], ['fe80::1'], ['ff02::1'], ['::ffff:192.168.0.1'], ['224.0.0.1'], []]) {
      service = make({ addresses: async () => found })
      expect(await service.unsubscribe(id), found.join()).toEqual({ kind: 'opened', url: 'https://list.example/u/1' })
    }
    service = make({ addresses: async () => { throw new Error('ENOTFOUND') } })
    expect(await service.unsubscribe(id)).toEqual({ kind: 'opened', url: 'https://list.example/u/1' })
    expect(post).not.toHaveBeenCalled()
    service = make({ addresses: async (host) => (host === 'list.example' ? ['2001:db8::5', '198.51.100.4'] : []) })
    expect(await service.unsubscribe(id)).toEqual({ kind: 'done' })
  })

  it('without one-click it opens the sender page', async () => {
    const id = await arrived(['List-Unsubscribe: <https://list.example/u/2>'])
    expect(await service.unsubscribe(id)).toEqual({ kind: 'opened', url: 'https://list.example/u/2' })
  })

  it('a mail-only sender gets a draft to look at, not a mail sent behind your back', async () => {
    const id = await arrived(['List-Unsubscribe: <mailto:off@list.example?subject=stop>'])
    const result = await service.unsubscribe(id)
    expect(result).toMatchObject({ kind: 'draft', draft: { to: 'off@list.example', subject: 'stop' } })
    expect(smtp.received).toBe(0)
  })

  it('ignores addresses it should not trust', () => {
    expect(parseUnsubscribe('<javascript:alert(1)>, <file:///etc/passwd>', '')).toBeNull()
  })
})

describe('finding people', () => {
  beforeEach(signedIn)

  it('offers senders, but never one known only from held mail', async () => {
    gmail.add(rawMail({ from: 'Ada Lovelace <ada@example.com>' }), { arrived: past(30) })
    gmail.add(rawMail({ from: 'Grace Hopper <grace@example.com>' }), { arrived: new Date(clock + 60_000) })
    clock += 120_000
    await service.syncAll()
    expect(service.contacts('ada')).toEqual([{ name: 'Ada Lovelace', address: 'ada@example.com' }])
    expect(service.contacts('grace')).toEqual([])
    expect(service.contacts('100%')).toEqual([])
  })
})

describe('straight-through mail tells you', () => {
  beforeEach(signedIn)

  it('notifies when a sync finds a VIP message that arrived a while ago', async () => {
    service.saveBatch({ ...service.settings().batch, vip: ['ada@example.com'] })
    clock = at(10, 30)
    await service.tick()
    gmail.add(rawMail({ subject: 'Urgent', from: 'Ada <ada@example.com>' }), { arrived: new Date(at(10, 31)) })
    clock = at(10, 33)
    await service.tick()
    await service.syncAll()
    clock += 3000
    await service.tick()
    expect(landed).toHaveBeenCalledWith(1, expect.objectContaining({ from: 'Ada', subject: 'Urgent' }))
    expect(landed).toHaveBeenCalledTimes(1)
  })

  it('says nothing about a muted sender, whose mail arrives all the same', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    service.saveProfile({ muted: [' Ada@Example.com ', '@shop.example', 'not an address'] })
    expect(service.settings().muted).toEqual(['ada@example.com', '@shop.example'])
    clock = at(10, 30)
    await service.tick()
    gmail.add(rawMail({ subject: 'Quiet', from: 'Ada <ada@example.com>' }), { arrived: new Date(at(10, 31)) })
    gmail.add(rawMail({ subject: 'Sale', from: 'Deals <deals@shop.example>' }), { arrived: new Date(at(10, 31)) })
    clock = at(10, 33)
    await service.tick()
    await service.syncAll()
    clock += 3000
    await service.tick()
    expect(landed).not.toHaveBeenCalled()
    expect(service.list({ kind: 'inbox' }).map((row) => [row.subject, row.unread]).sort()).toEqual([['Quiet', 1], ['Sale', 1]])
    gmail.add(rawMail({ subject: 'Loud', from: 'Bob <bob@example.com>' }), { arrived: new Date(at(10, 34)) })
    gmail.add(rawMail({ subject: 'Quiet again', from: 'Ada <ada@example.com>' }), { arrived: new Date(at(10, 34)) })
    clock = at(10, 36)
    await service.tick()
    await service.syncAll()
    expect(landed).toHaveBeenCalledWith(1, expect.objectContaining({ from: 'Bob', subject: 'Loud' })) // one of the two, and it's named
    expect(landed).toHaveBeenCalledTimes(1)
    landed.mockClear()
    service.saveProfile({ muted: [] })
    gmail.add(rawMail({ subject: 'Heard', from: 'Ada <ada@example.com>' }), { arrived: new Date(at(10, 37)) })
    clock = at(10, 39)
    await service.tick()
    await service.syncAll()
    expect(landed).toHaveBeenCalledWith(1, expect.objectContaining({ from: 'Ada', subject: 'Heard' }))
  })

  it('a delivery counts out what muted senders sent, and one of only theirs lands unannounced', async () => {
    service.saveProfile({ muted: ['ada@example.com'] })
    gmail.add(rawMail({ subject: 'Quiet', from: 'Ada <ada@example.com>' }), { arrived: new Date(at(10, 30)) })
    gmail.add(rawMail({ subject: 'News', from: 'Bob <bob@example.com>' }), { arrived: new Date(at(10, 30)) })
    clock = at(10, 31)
    await service.syncAll()
    expect(service.overview().held).toBe(2)
    clock = at(13, 0, 6) + 20_000
    await service.tick()
    expect(landed).toHaveBeenCalledWith(1)
    expect(landed).toHaveBeenCalledTimes(1)
    expect(service.list({ kind: 'inbox' }).map((row) => row.subject).sort()).toEqual(['News', 'Quiet'])
    landed.mockClear()
    changed.mockClear()
    gmail.add(rawMail({ subject: 'Quiet again', from: 'Ada <ada@example.com>' }), { arrived: new Date(at(13, 30)) })
    clock = at(13, 31)
    await service.syncAll()
    expect(service.overview().held).toBe(1)
    changed.mockClear()
    clock = service.overview().nextBatch! + 26_000
    await service.tick()
    expect(landed).not.toHaveBeenCalled()
    expect(changed).toHaveBeenCalled() // the list still has to show it
    expect(service.list({ kind: 'inbox' }).map((row) => row.subject)).toContain('Quiet again')
  })

  it('stays quiet about a message found just as its batch lands, then tells once', async () => {
    clock = at(12, 59) + 59_500
    await service.tick()
    gmail.add(rawMail({ subject: 'Slotted' }), { arrived: new Date(at(12, 59)) })
    clock = at(13) + 1000
    await service.syncAll()
    await service.tick()
    expect(landed).toHaveBeenCalledTimes(1)
  })

  it('stays quiet about old mail, your own and what was read elsewhere', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    gmail.add(rawMail({ subject: 'Mine', from: `Me <${ME}>` }), { arrived: new Date(clock + 1000) })
    gmail.add(rawMail({ subject: 'Read on my phone' }), { arrived: new Date(clock + 1000), flags: ['\\Seen'] })
    clock += 60_000
    await service.tick()
    await service.syncAll()
    expect(landed).not.toHaveBeenCalled()
  })
})

describe('the sidebar', () => {
  beforeEach(signedIn)

  const arrive = async (subject: string, hour: number, minute: number, options: { attachment?: boolean; from?: string } = {}): Promise<void> => {
    const attachment = options.attachment ? { name: 'plan.pdf', type: 'application/pdf', body: 'x' } : undefined
    gmail.add(rawMail({ subject, from: options.from, attachment }), { arrived: new Date(at(hour, minute)) })
    clock = at(hour, minute + 1)
    await service.syncAll()
  }

  const subjects = (kind: 'unread' | 'attachments' | 'today'): string[] => service.list({ kind }).map((row) => row.subject)

  it('Unread, Attachments and Today keep held mail out until it lands', async () => {
    await arrive('Held', 10, 30, { attachment: true })
    for (const kind of ['unread', 'attachments', 'today'] as const) expect(subjects(kind)).toEqual([])
    clock = at(13, 1)
    for (const kind of ['unread', 'attachments', 'today'] as const) expect(subjects(kind)).toEqual(['Held'])
  })

  it('Today counts what of it is unread, as Edison\'s sidebar does, and held mail once it lands', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    gmail.add(rawMail({ subject: 'Yesterday' }), { arrived: new Date(at(9, 0) - 86_400_000) })
    await arrive('Morning', 9, 0)
    await arrive('Later', 9, 5)
    expect(subjects('today')).toEqual(['Later', 'Morning'])
    expect(service.overview().today).toBe(2)
    service.thread(ME, ref('Morning').thread)
    expect(service.overview().today).toBe(1)
    service.saveBatch({ ...service.settings().batch, live: false, times: ['13:00'] })
    await arrive('Held', 10, 30)
    expect(service.overview().today).toBe(1)
    clock = at(13, 1)
    expect(service.overview().today).toBe(2)
  })

  it('Unread keeps the thread it is asked to keep once it has been read, read, and only that one', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    await arrive('First', 9, 0)
    await arrive('Second', 9, 5)
    await arrive('Third', 9, 10)
    const second = ref('Second')
    service.thread(ME, second.thread) // opened, so read
    service.thread(ME, ref('Third').thread)
    expect(subjects('unread')).toEqual(['First'])
    const kept = service.list({ kind: 'unread', keep: second })
    expect(kept.map((row) => [row.subject, row.unread])).toEqual([['Second', 0], ['First', 1]])
    expect(service.list({ kind: 'unread', account: ME, keep: second }).map((row) => row.subject)).toEqual(['Second', 'First'])
    expect(service.list({ kind: 'unread', account: 'someone@else.example', keep: second })).toEqual([])
  })

  it('Archive lists what was put away, and neither the inbox nor what you sent', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    await arrive('Keep in the inbox', 9, 0)
    await arrive('Put away', 9, 5)
    gmail.add(rawMail({ subject: 'Mine', from: `Me <${ME}>` }), { arrived: new Date(at(9, 10)), labels: ['\\Sent'] })
    clock = at(9, 11)
    await service.syncAll()
    await service.act([ref('Put away')], { kind: 'archive' })
    expect(service.list({ kind: 'archive' }).map((row) => row.subject)).toEqual(['Put away'])
    expect(service.list({ kind: 'archive', account: 'someone@else.example' })).toEqual([])
    expect(service.list({ kind: 'all' }).map((row) => row.subject).sort()).toEqual(['Keep in the inbox', 'Mine', 'Put away'])
  })

  it('Pinned gathers pinned threads from wherever they are, and tells the server nothing', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    await arrive('Keep', 9, 0)
    await arrive('Other', 9, 5)
    const before = JSON.stringify(gmail.mails.map((m) => [m.flags, m.labels]))
    service.pin([ref('Keep')], true)
    service.pin([ref('Keep')], true) // twice is once
    await service.syncAll()
    expect(JSON.stringify(gmail.mails.map((m) => [m.flags, m.labels]))).toBe(before)
    expect(service.list({ kind: 'pinned' }).map((row) => row.subject)).toEqual(['Keep'])
    expect(service.list({ kind: 'inbox' }).map((row) => [row.subject, row.pinned])).toEqual([['Other', false], ['Keep', true]]) // it stays in its place
    expect(service.thread(ME, ref('Keep').thread).map((m) => m.pinned)).toEqual([true])
    expect(service.thread(ME, ref('Other').thread).map((m) => m.pinned)).toEqual([false])
    expect(service.list({ kind: 'pinned', account: 'someone@else.example' })).toEqual([])
    const kept = ref('Keep')
    await service.act([kept], { kind: 'archive' })
    expect(service.list({ kind: 'pinned' }).map((row) => row.subject)).toEqual(['Keep']) // archived, still pinned
    await service.act([kept], { kind: 'trash' })
    expect(service.list({ kind: 'pinned' })).toEqual([]) // what's in Trash is in Trash
    await service.act([kept], { kind: 'inbox' })
    expect(service.list({ kind: 'pinned' }).map((row) => row.subject)).toEqual(['Keep'])
    service.pin([kept], false)
    expect(service.list({ kind: 'pinned' })).toEqual([])
    expect(service.list({ kind: 'inbox' }).every((row) => !row.pinned)).toBe(true)
  })

  it('removing an account forgets its pins', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    await arrive('Keep', 9, 0)
    const kept = ref('Keep')
    service.pin([kept], true)
    service.removeAccount(ME)
    await signedIn()
    expect(service.list({ kind: 'inbox' }).map((row) => [row.subject, row.pinned])).toEqual([['Keep', false]])
    expect(service.list({ kind: 'pinned' })).toEqual([])
  })

  it('Recently Seen lists what was opened, the last one first, wherever it is now', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    await arrive('First', 9, 0)
    await arrive('Second', 9, 5)
    await arrive('Third', 9, 10)
    const seen = (): string[] => service.list({ kind: 'recent' }).map((row) => row.subject)
    expect(seen()).toEqual([])
    service.thread(ME, ref('First').thread)
    clock += 1000
    service.thread(ME, ref('Third').thread)
    clock += 1000
    service.thread(ME, ref('Second').thread)
    expect(seen()).toEqual(['Second', 'Third', 'First'])
    service.thread(ME, ref('First').thread) // opened again in the same moment still goes to the top
    expect(seen()).toEqual(['First', 'Second', 'Third'])
    service.thread(ME, ref('Third').thread, false, false) // read from Recently Seen itself: the list keeps still
    expect(seen()).toEqual(['First', 'Second', 'Third'])
    await service.act([ref('Second')], { kind: 'archive' })
    await service.act([ref('First')], { kind: 'unread' })
    expect(service.list({ kind: 'recent' }).map((row) => [row.subject, row.unread])).toEqual([['First', 1], ['Second', 0], ['Third', 0]]) // archived and unread, as anywhere
    const thrown = ref('Third')
    await service.act([thrown], { kind: 'trash' })
    expect(seen()).toEqual(['First', 'Second']) // what's in Trash is in Trash
    await service.act([thrown], { kind: 'inbox' })
    expect(seen()).toEqual(['First', 'Second', 'Third'])
    expect(service.list({ kind: 'recent', account: 'someone@else.example' })).toEqual([])
    service.clearRecent()
    expect(seen()).toEqual([])
  })

  it('Recently Seen keeps the last hundred threads opened, never held mail, and forgets an account that goes', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    for (let i = 0; i < 102; i++) gmail.add(rawMail({ subject: `Thread ${i}` }), { arrived: new Date(at(8, 0) + i * 1000), thread: BigInt(500 + i) })
    clock = at(11)
    await service.syncAll()
    for (let i = 0; i < 102; i++) {
      clock += 1000
      service.thread(ME, String(500 + i))
    }
    const seen = service.list({ kind: 'recent' }, 500).map((row) => row.subject)
    expect(seen).toHaveLength(100)
    expect(seen[0]).toBe('Thread 101')
    expect(seen.at(-1)).toBe('Thread 2') // the two opened first have gone
    service.saveBatch({ ...service.settings().batch, live: false, times: ['13:00'] })
    gmail.add(rawMail({ subject: 'Held' }), { arrived: new Date(clock), thread: 900n })
    clock += 60_000
    await service.syncAll()
    expect(service.thread(ME, '900')).toEqual([]) // nothing to open yet, so nothing is seen
    clock = at(13, 1)
    expect(service.list({ kind: 'recent' }, 500).map((row) => row.subject)).not.toContain('Held')
    service.removeAccount(ME)
    await signedIn()
    expect(service.list({ kind: 'recent' }, 500)).toEqual([])
  })

  it('forgets how an account arranged its own labels once the account goes', () => {
    const other = { order: [], hidden: ['Old'] }
    service.saveProfile({ sidebar: { ...service.settings().sidebar, labels: { [ME]: { order: ['Work'], hidden: ['Work'] }, 'other@example.org': other } } })
    expect(Object.keys(service.settings().sidebar.labels ?? {})).toEqual([ME, 'other@example.org'])
    service.removeAccount(ME)
    expect(service.settings().sidebar.labels).toEqual({ 'other@example.org': other })
  })

  it('a saved search lists what it finds and counts its threads with something unread, held mail once it lands', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    await arrive('Quiz 3 opens', 9, 0, { from: 'Canvas <notifications@canvas.example>' })
    await arrive('Lunch?', 9, 5, { from: 'Mai Tran <mai@example.com>' })
    const canvas = { id: 'c1', name: 'Canvas', text: 'from:canvas' }
    service.saveProfile({ sidebar: { ...service.settings().sidebar, saved: [canvas, { id: 'f1', name: 'Files', text: 'has:attachment' }] } })
    expect(service.settings().sidebar.saved).toEqual([canvas, { id: 'f1', name: 'Files', text: 'has:attachment' }])
    expect(service.settings().sidebar.order.slice(-8, -6)).toEqual(['search:c1', 'search:f1']) // at the end of the folders
    expect(service.list({ kind: 'saved', ...canvas }).map((row) => row.subject)).toEqual(['Quiz 3 opens'])
    expect(service.overview().saved).toEqual({ c1: 1, f1: 0 })
    service.thread(ME, ref('Quiz 3 opens').thread)
    expect(service.overview().saved).toEqual({ c1: 0, f1: 0 })
    service.saveBatch({ ...service.settings().batch, live: false, times: ['13:00'] })
    await arrive('Quiz 4 opens', 10, 30, { from: 'Canvas <notifications@canvas.example>', attachment: true })
    expect(service.overview().saved).toEqual({ c1: 0, f1: 0 }) // held, so not yet
    clock = at(13, 1)
    expect(service.overview().saved).toEqual({ c1: 1, f1: 1 })
  })

  it('keeps which entries the sidebar shows and their order, made whole whatever was saved', () => {
    expect(service.settings().sidebar.hidden).toEqual([])
    expect(service.settings().sidebar.order.slice(0, 4)).toEqual(['today', 'unread', 'starred', 'pinned'])
    service.saveProfile({ sidebar: { order: ['sent', 'today', 'nonsense', 'sent'] as never, hidden: ['spam', 'spam', 'x'] as never } })
    const saved = service.settings().sidebar
    expect(saved.order.slice(0, 4)).toEqual(['sent', 'recent', 'today', 'unread'])
    expect(saved.hidden).toEqual(['spam'])
    expect(new Set(saved.order).size).toBe(20)
    service.saveProfile({ theme: 'dark' }) // another setting leaves it be
    expect(service.settings().sidebar).toEqual(saved)
    // As a version before Pinned would have saved it: Pinned turns up after Flagged, shown.
    const old = { ...service.settings(), sidebar: { order: saved.order.filter((entry) => entry !== 'pinned'), hidden: ['spam'] } }
    store.setMeta('settings', JSON.stringify(old))
    const read = service.settings().sidebar
    expect(read.order[read.order.indexOf('starred') + 1]).toBe('pinned')
    expect(read.hidden).toEqual(['spam'])
  })

  it('a row names its first three files, for the cards under it', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    const file = (name: string): { name: string; type: string; body: string } => ({ name, type: 'application/pdf', body: 'x' })
    gmail.add(rawMail({ subject: 'Four files', attachment: file('a.pdf'), attachments: [file('b.pdf'), file('c.pdf'), file('d.pdf')] }), { arrived: new Date(at(9, 0)) })
    gmail.add(rawMail({ subject: 'No files' }), { arrived: new Date(at(9, 1)) })
    clock = at(9, 5)
    await service.syncAll()
    const rows = service.list({ kind: 'inbox' })
    expect(rows.map((row) => [row.subject, row.cards.map((file) => file.name), row.files])).toEqual([['No files', [], 0], ['Four files', ['a.pdf', 'b.pdf', 'c.pdf'], 4]])
    expect(service.settings().attachmentCards).toBe(true)
    service.saveProfile({ attachmentCards: false })
    expect(service.settings().attachmentCards).toBe(false)
  })

  it('Today starts at midnight', async () => {
    service.saveBatch({ ...service.settings().batch, times: [] })
    gmail.add(rawMail({ subject: 'Yesterday' }), { arrived: new Date(at(23, 0, 5)) })
    await arrive('This morning', 9, 0)
    expect(subjects('today')).toEqual(['This morning'])
  })

  it('a row names who is in the thread and what is attached, never someone held back', async () => {
    gmail.add(rawMail({ subject: 'Trip', from: 'Mai <mai@example.com>' }), { arrived: new Date(at(8)), thread: 5n })
    clock = at(8, 30)
    gmail.add(rawMail({ subject: 'Trip', from: 'Linh <linh@example.com>', attachment: { name: 'map.pdf', type: 'application/pdf', body: 'x' } }), { arrived: new Date(at(8, 10)), thread: 5n })
    service.saveBatch({ ...service.settings().batch, times: [] })
    await service.syncAll()
    service.saveBatch({ ...service.settings().batch, live: false, times: ['13:00'] })
    await arrive('Trip', 10, 30, { from: 'Hidden <hidden@example.com>' })
    const row = service.list({ kind: 'inbox' }).find((one) => one.subject === 'Trip')
    expect(row?.people.map((who) => who.address)).toEqual(expect.arrayContaining(['mai@example.com', 'linh@example.com']))
    expect(JSON.stringify(row)).not.toContain('hidden@example.com')
    expect(row).toMatchObject({ file: 'map.pdf', files: 1 })
  })

  it('counts Spam and what the Assistant found, without held mail', async () => {
    gmail.add(rawMail({ subject: 'Junk' }), { box: '[Gmail]/Spam', arrived: new Date(at(9)) })
    await service.syncAll()
    expect(service.overview().spam).toBe(1)
    await arrive('Your order has shipped', 10, 30)
    gmail.add(rawMail({ subject: 'Your order has shipped', text: 'Number 1Z999AA10123456784' }), { arrived: new Date(at(10, 40)) })
    clock = at(10, 41)
    await service.syncAll()
    expect(service.overview().assistant.packages).toBe(0)
    clock = at(13, 1)
    expect(service.overview().assistant.packages).toBe(1)
  })
})

describe('an account kept out of All Inboxes', () => {
  const SECOND = 'second@example.com'

  /** Two accounts, both reading the same fake server, so each message is there once for each. */
  beforeEach(async () => {
    await signedIn()
    service.saveBatch({ ...service.settings().batch, times: [] })
    await service.addAccount({ email: SECOND, secret: gmail.secret, provider: GMAIL })
    await eventually(() => expect(service.accounts().every((a) => a.syncedAt !== null && !a.syncing)).toBe(true))
  })

  const arrive = async (subject: string, hour: number, minute: number): Promise<void> => {
    gmail.add(rawMail({ subject, text: 'Plans for the weekend.' }), { arrived: new Date(at(hour, minute)) })
    clock = at(hour, minute + 1)
    await service.syncAll()
  }
  const whose = (query: Parameters<MailService['list']>[0]): string[] => service.list(query).map((row) => `${row.account} ${row.subject}`)
  const unreadAcrossAccounts = (): number => allInboxesUnread(service.accounts())

  it("leaves its mail out of All Inboxes, Unread, Today and their counts, while its own inbox and search still have it", async () => {
    await arrive('Lunch?', 10, 0)
    expect(whose({ kind: 'inbox' })).toEqual([`${ME} Lunch?`, `${SECOND} Lunch?`])
    expect(unreadAcrossAccounts()).toBe(2)

    // As the page sends it: the address as it was typed.
    service.saveProfile({ hiddenFromAllInboxes: ['Second@Example.com '] })
    expect(service.settings().hiddenFromAllInboxes).toEqual([SECOND])
    expect(whose({ kind: 'inbox' })).toEqual([`${ME} Lunch?`])
    expect(whose({ kind: 'unread' })).toEqual([`${ME} Lunch?`])
    expect(whose({ kind: 'today' })).toEqual([`${ME} Lunch?`])
    expect(service.overview().today).toBe(1)
    expect(unreadAcrossAccounts()).toBe(1)
    expect(service.accounts().map((a) => [a.email, a.inAllInboxes, a.unread])).toEqual([[ME, true, 1], [SECOND, false, 1]])

    // Still listed with the rest, its own inbox, Unread and Today whole; and a search finds it.
    expect(whose({ kind: 'inbox', account: SECOND })).toEqual([`${SECOND} Lunch?`])
    expect(whose({ kind: 'unread', account: SECOND })).toEqual([`${SECOND} Lunch?`])
    expect(whose({ kind: 'search', text: 'weekend' })).toEqual([`${ME} Lunch?`, `${SECOND} Lunch?`])
  })

  it('still syncs: new mail reaches its own inbox, and stays out of All Inboxes', async () => {
    service.saveProfile({ hiddenFromAllInboxes: [SECOND] })
    gmail.add(rawMail({ subject: 'Tickets' }), { arrived: new Date(at(11, 0)) })
    const seats = gmail.add(rawMail({ subject: 'Seats' }), { arrived: new Date(at(11, 2)) })
    clock = at(11, 3)
    await service.syncAll()
    expect(whose({ kind: 'inbox', account: SECOND })).toEqual([`${SECOND} Seats`, `${SECOND} Tickets`])
    expect(service.accounts().find((a) => a.email === SECOND)).toMatchObject({ unread: 2, inAllInboxes: false, error: null })
    expect(whose({ kind: 'inbox' })).toEqual([`${ME} Seats`, `${ME} Tickets`])
    // Read on the server meanwhile, it's read here too: the account is followed as any other.
    gmail.change(seats, ['\\Inbox'], ['\\Seen'])
    clock = at(11, 5)
    await service.syncAll()
    expect(service.accounts().map((a) => a.unread)).toEqual([1, 1])
  })

  it('is the only inbox there is once it is the only account, and goes back out with a second', async () => {
    await arrive('Lunch?', 10, 0)
    service.saveProfile({ hiddenFromAllInboxes: [SECOND] })
    service.removeAccount(ME)
    await eventually(() => expect(service.accounts().map((a) => a.email)).toEqual([SECOND]))
    expect(whose({ kind: 'inbox' })).toEqual([`${SECOND} Lunch?`])
    expect(service.accounts()[0]?.inAllInboxes).toBe(true)
    expect(unreadAcrossAccounts()).toBe(1)
    expect(service.overview().today).toBe(1)
  })
})

describe('notices off for an account', () => {
  const SECOND = 'second@example.com'

  it('tells nothing of its mail, as it comes or when a batch lands, while the other account still tells', async () => {
    await signedIn()
    await service.addAccount({ email: SECOND, secret: gmail.secret, provider: GMAIL })
    await eventually(() => expect(service.accounts().every((a) => a.syncedAt !== null && !a.syncing)).toBe(true))
    service.saveProfile({ identities: { [SECOND]: { name: '', signature: '', aliases: [], color: '', notify: false } } })

    // Live: one notice, for the account whose notices are on.
    service.saveBatch({ ...service.settings().batch, live: true })
    gmail.add(rawMail({ subject: 'Hello', from: 'Ada <ada@example.com>' }), { arrived: new Date(at(10, 30)) })
    clock = at(10, 31)
    await service.tick()
    await service.syncAll()
    expect(landed).toHaveBeenCalledTimes(1)
    expect(landed).toHaveBeenCalledWith(1, expect.objectContaining({ account: ME, subject: 'Hello' }))

    // In a batch: the landing counts only that account's.
    landed.mockClear()
    service.saveBatch({ ...service.settings().batch, live: false, times: ['13:00'] })
    gmail.add(rawMail({ subject: 'Lunch', from: 'Bao <bao@example.com>' }), { arrived: new Date(at(11, 0)) })
    clock = at(11, 1)
    await service.syncAll()
    expect(service.overview().held).toBe(2)
    clock = at(13, 1)
    await service.tick()
    expect(landed).toHaveBeenCalledTimes(1)
    expect(landed).toHaveBeenCalledWith(1)
    expect(service.list({ kind: 'inbox', account: SECOND }).map((row) => row.subject)).toEqual(['Lunch', 'Hello'])
  })
})

describe('settings', () => {
  // They were read and parsed again each time they were asked for, about five times for every
  // message stored: with a signature holding a 2 MB picture, 200 messages took 1.6 s more.
  it('are read again only once what is stored has changed', async () => {
    await signedIn()
    const picture = `<img src="data:image/png;base64,${'A'.repeat(2_000_000)}">`
    service.saveProfile({ signatures: [{ id: 'logo', name: 'Logo', html: picture, text: '' }], signatureFor: { [ME]: 'logo' } })
    for (let i = 0; i < 20; i++) gmail.add(rawMail({ subject: `Note ${i}`, from: 'Mai Tran <mai@example.com>', text: 'Hi' }), { arrived: new Date(clock - 60_000) })
    const parse = vi.spyOn(JSON, 'parse')
    const readWhole = (): number => parse.mock.calls.filter(([text]) => typeof text === 'string' && text.length > 1_000_000).length
    try {
      await service.syncAll()
      expect(service.list({ kind: 'inbox' }).filter((row) => row.subject.startsWith('Note '))).toHaveLength(20)
      expect(readWhole()).toBe(1)
      expect(service.settings()).toBe(service.settings())
      service.saveProfile({ theme: 'dark' })
      expect(service.settings().theme).toBe('dark')
      expect(service.settings().signatures[0]?.html).toBe(picture)
      expect(readWhole()).toBe(2)
    } finally {
      parse.mockRestore()
    }
  })

  it('ignores what the page has no business setting', () => {
    const before = service.settings()
    service.saveProfile({ swipeLeft: 'explode' as never, swipeRight: 'explode' as never })
    expect(service.settings()).toMatchObject({ swipeLeft: before.swipeLeft, swipeRight: before.swipeRight })
  })

  it('keeps each set\'s own changed keys, made whole, and a set it has never heard of as Edison\'s', () => {
    expect(service.settings()).toMatchObject({ keys: 'edison', keyChanges: {} })
    service.saveProfile({ keys: 'outlook', keyChanges: { outlook: { archive: 'g', reply: 'Ctrl+N', bogus: 'x' } as never, edison: { flag: 'Ctrl+G' } } })
    expect(service.settings()).toMatchObject({ keys: 'outlook', keyChanges: { outlook: { archive: 'g' }, edison: { flag: 'Ctrl+G' } } })
    service.saveProfile({ keys: 'nonsense' as never })
    expect(service.settings().keys).toBe('outlook')
    service.saveProfile({ theme: 'dark' }) // another setting leaves them be
    expect(service.settings().keyChanges).toEqual({ outlook: { archive: 'g' }, edison: { flag: 'Ctrl+G' } })
    store.setMeta('settings', JSON.stringify({ ...service.settings(), keys: 'vim', keyChanges: undefined })) // as an older version would have it
    expect(service.settings()).toMatchObject({ keys: 'edison', keyChanges: {} })
  })

  it('starts a new profile with each inbox in one piece, and keeps the choice a profile has saved', () => {
    expect(service.settings().focused).toBe(false)
    service.saveProfile({ focused: true })
    expect(make().settings().focused).toBe(true)
    service.saveProfile({ focused: false })
    expect(make().settings().focused).toBe(false)
    // Older versions started with the split on and saved it with every other setting.
    store.setMeta('settings', JSON.stringify({ ...service.settings(), focused: true }))
    expect(service.settings().focused).toBe(true)
  })

  it('keeps the order of a thread\'s messages, oldest first to start with, and nothing else', () => {
    expect(service.settings().threadOrder).toBe('oldest')
    service.saveProfile({ threadOrder: 'newest' })
    expect(service.settings().threadOrder).toBe('newest')
    service.saveProfile({ threadOrder: 'sideways' as never })
    expect(service.settings().threadOrder).toBe('newest')
    service.saveProfile({ threadOrder: 'oldest' })
    expect(service.settings().threadOrder).toBe('oldest')
  })

  it('keeps the list\'s choices within what a row can show', () => {
    expect(service.settings()).toMatchObject({
      previewLines: 2, quickOn: true, quickActions: ['archive', 'flag', 'trash', 'read'],
      swipes: true, swipeLeft: 'archive', swipeLeftLong: 'star', swipeRight: 'read', swipeRightLong: 'trash'
    })
    service.saveProfile({ previewLines: 9, quickActions: ['snooze', 'explode' as never, 'spam', 'none', 'archive', 'trash'], swipeLeftLong: 'explode' as never })
    expect(service.settings()).toMatchObject({ previewLines: 4, quickActions: ['snooze', 'none', 'spam', 'none'], swipeLeftLong: 'star' })
    service.saveProfile({ previewLines: -3, quickActions: ['flag'], swipeRightLong: 'snooze', quickOn: false, swipes: false })
    expect(service.settings()).toMatchObject({
      previewLines: 0, quickActions: ['flag', 'none', 'none', 'none'], swipeRightLong: 'snooze', quickOn: false, swipes: false
    })
  })

  it('reads "compact" rows saved by an older version as one line of the message', () => {
    const saved = (settings: object): void => (service as unknown as { store: { setMeta(key: string, value: string): void } }).store.setMeta('settings', JSON.stringify(settings))
    saved({ density: 'compact' })
    expect(service.settings().previewLines).toBe(1)
    saved({ density: 'comfortable' })
    expect(service.settings().previewLines).toBe(2)
    saved({ density: 'compact', previewLines: 3 })
    expect(service.settings().previewLines).toBe(3)
  })

  it('keeps trusted senders tidy and in one case', () => {
    service.saveProfile({ imagesFrom: ['News@Shop.example', 'news@shop.example', 'not an address'] })
    expect(service.settings().imagesFrom).toEqual(['news@shop.example'])
  })

  it('changes only what a save names, so a page that is behind puts nothing back', () => {
    service.saveBatch({ live: false, times: ['09:00'], vip: ['boss@work.example'], earlyPerDay: 2 })
    service.saveBatch({ times: ['09:00', '17:00'] }) // from a page that never heard of the boss
    expect(service.settings().batch).toEqual({ live: false, times: ['09:00', '17:00'], vip: ['boss@work.example'], earlyPerDay: 2 })
    service.saveSummary({ senders: ['news@shop.example'], every: 'weekly', day: 3, time: '18:00', chosen: true })
    service.saveSummary({ time: '07:30' })
    expect(service.settings().summary).toEqual({ senders: ['news@shop.example'], every: 'weekly', day: 3, time: '07:30', chosen: true })
  })

  it('puts senders into a list one at a time, with the rest of it as it is then', () => {
    for (const list of ['muted', 'blocked', 'imagesFrom'] as const) {
      service.editSenders(list, ['Ada@Example.com'], true)
      service.editSenders(list, ['@shop.example', 'not an address'], true)
      service.editSenders(list, ['ada@example.com'], true) // already there
      expect(service.settings()[list]).toEqual(['ada@example.com', '@shop.example'])
      service.editSenders(list, ['ADA@example.com'], false)
      expect(service.settings()[list]).toEqual(['@shop.example'])
    }
    service.editSenders('vip', ['ada@example.com'], true)
    service.editSenders('summary', ['news@shop.example'], true)
    service.editSenders('summary', ['letters@post.example'], true)
    expect(service.settings().summary.senders).toEqual(['news@shop.example', 'letters@post.example'])
    expect(service.settings().batch.vip).toEqual(['ada@example.com'])
    service.editSenders('summary', ['ada@example.com'], true) // the Summary and straight through pull opposite ways
    expect(service.settings().batch.vip).toEqual([])
  })

  // Each list keeps 200 senders. Blocking a 201st showed "Blocked" and kept nothing: the list was
  // cut back to its first 200, so the newest went, and their mail went on arriving.
  it('says so when a list of senders is full, rather than dropping the one added', () => {
    for (const list of ['blocked', 'muted', 'imagesFrom', 'vip', 'summary'] as const) {
      service.editSenders(list, Array.from({ length: 200 }, (_, i) => `sender${i}@shop.example`), true)
      expect(() => service.editSenders(list, ['pest@example.com'], true)).toThrow('200 at most.')
      expect(() => service.editSenders(list, ['sender5@shop.example'], true)).not.toThrow() // already there
      const kept = list === 'vip' ? service.settings().batch.vip : list === 'summary' ? service.settings().summary.senders : service.settings()[list]
      expect(kept).toHaveLength(200)
      service.editSenders(list, ['sender0@shop.example'], false)
      service.editSenders(list, ['pest@example.com'], true)
      const now = list === 'vip' ? service.settings().batch.vip : list === 'summary' ? service.settings().summary.senders : service.settings()[list]
      expect(now).toContain('pest@example.com')
    }
  })

  it('saves one account\'s identity without touching another\'s, and never one for an account that has gone', async () => {
    await signedIn()
    const mine = { name: 'Me', signature: 'Regards', aliases: [], color: '', notify: true }
    service.saveProfile({ identities: { [ME]: mine } })
    service.saveProfile({ identities: { 'gone@example.com': { ...mine, name: 'Gone' } } })
    expect(service.settings().identities).toEqual({ [ME]: mine })
    service.saveProfile({ theme: 'dark' })
    expect(service.settings().identities).toEqual({ [ME]: mine })
  })
})

describe('the first sync', () => {
  it('says how far it has got when there is a lot to fetch', async () => {
    for (let i = 0; i < 60; i++) gmail.add(rawMail({ subject: `Old ${i}` }), { arrived: new Date(at(8)) })
    const seen: { done: number; total: number }[] = []
    changed.mockImplementation(() => {
      const progress = service.accounts()[0]?.progress
      if (progress) seen.push(progress)
    })
    await signedIn()
    expect(seen.at(-1)?.total).toBe(60)
    expect(seen.at(-1)?.done).toBeLessThan(60)
    expect(service.accounts()[0]?.progress).toBeNull()
  })

  it('says nothing for a handful', async () => {
    gmail.add(rawMail({ subject: 'One' }), { arrived: new Date(at(8)) })
    const seen: unknown[] = []
    changed.mockImplementation(() => {
      const progress = service.accounts()[0]?.progress
      if (progress) seen.push(progress)
    })
    await signedIn()
    expect(seen).toEqual([])
  })
})

describe('new mail as it lands', () => {
  it('shows without waiting for the next pass, and never writes', async () => {
    await signedIn()
    service.saveBatch({ ...service.settings().batch, times: [] })
    service.watchAll()
    await eventually(() => expect(gmail.commands.some((line) => /\bIDLE\b/.test(line))).toBe(true))
    gmail.add(rawMail({ subject: 'Right now' }), { arrived: new Date(clock) })
    await eventually(() => expect(service.list({ kind: 'inbox' }).map((row) => row.subject)).toEqual(['Right now']))
    service.stopWatching()
    expect(gmail.writes()).toEqual([])
  })

  it('shows mail read, flagged, archived or deleted on another device, and keeps watching after each', async () => {
    gmail.add(rawMail({ subject: 'On the phone' }), { arrived: new Date(at(9)), thread: 41n })
    gmail.add(rawMail({ subject: 'Thrown away' }), { arrived: new Date(at(9)), thread: 42n })
    await signedIn()
    service.watchAll()
    await eventually(() => expect(gmail.idling).toBe(1))
    const row = (thread: string): { unread: number; starred: boolean } | undefined => service.list({ kind: 'inbox' }).find((r) => r.thread === thread)
    const [phone, thrown] = gmail.mails
    gmail.change(phone?.uid ?? 0, ['\\Inbox'], ['\\Seen'])
    await eventually(() => expect(row('41')?.unread).toBe(0))
    await eventually(() => expect(gmail.idling).toBe(1))
    gmail.change(phone?.uid ?? 0, ['\\Inbox'], ['\\Seen', '\\Flagged'])
    await eventually(() => expect(row('41')?.starred).toBe(true))
    gmail.change(phone?.uid ?? 0, [], ['\\Seen', '\\Flagged']) // archived: Gmail takes the label away
    await eventually(() => expect(row('41')).toBeUndefined())
    gmail.remove(thrown?.uid ?? 0)
    await eventually(() => expect(service.list({ kind: 'inbox' })).toEqual([]))
    await eventually(() => expect(gmail.idling).toBe(1))
    service.stopWatching()
    expect(gmail.writes()).toEqual([])
  })

  it('a burst of news from the server is one sync', async () => {
    await signedIn()
    let tell: (() => void) | null = null
    service = make({
      openWatcher: () => ({
        watch: (changed) => {
          tell = changed
          return new Promise<void>(() => undefined)
        },
        holds: async () => true,
        close: async () => undefined
      })
    })
    service.watchAll()
    await eventually(() => expect(tell).not.toBeNull())
    const told = (): void => tell?.()
    const passes = (): number => gmail.commands.filter((line) => line.startsWith('LIST')).length
    const before = passes()
    for (let i = 0; i < 30; i++) told()
    await new Promise((resolve) => setTimeout(resolve, WATCH_SETTLE_MS + 400))
    await eventually(() => expect(service.accounts()[0]?.syncing).toBe(false))
    expect(passes() - before).toBe(1)
    told()
    await new Promise((resolve) => setTimeout(resolve, WATCH_SETTLE_MS + 400))
    await eventually(() => expect(passes() - before).toBe(2))
    service.stopWatching()
  })

  it('closes a watch that couldn\'t open the inbox, so failed tries don\'t pile up connections', async () => {
    await signedIn()
    gmail.refuseOpen.add('INBOX')
    service.watchAll()
    await eventually(() => expect(gmail.commands.filter((c) => c.startsWith('EXAMINE "INBOX"') || c === 'EXAMINE INBOX')).toHaveLength(1))
    await eventually(() => expect(gmail.connections).toBe(0)) // Gmail allows fifteen, and this tried every minute
    service.stopWatching()
  })

  it('keeps one watch per account however often the laptop wakes, and stopping ends it', async () => {
    await signedIn()
    service.watchAll()
    service.watchAll() // asked twice before the first has signed in
    await eventually(() => expect(gmail.idling).toBe(1))
    for (let wake = 0; wake < 3; wake++) {
      service.stopWatching()
      service.watchAll()
      await eventually(() => expect([gmail.connections, gmail.idling]).toEqual([1, 1]))
      await new Promise((resolve) => setTimeout(resolve, 50)) // the old watch has finished closing
    }
    service.stopWatching()
    await eventually(() => expect(gmail.connections).toBe(0))
  })
})

describe('a message\'s details', () => {
  const TOP = [
    'Delivered-To: me@example.com',
    'Received: from mail.shop.example (mail.shop.example [1.2.3.4]) by mx.google.com with ESMTPS id 1 (version=TLS1_3 cipher=TLS_AES_256_GCM_SHA384)',
    'Authentication-Results: mx.google.com; dkim=pass header.i=@shop.example; spf=pass smtp.mailfrom=bounce@mail.shop.example; dmarc=pass header.from=shop.example'
  ].join('\n')
  const news = (): string => `${TOP}\n${rawMail({ subject: 'Offers', from: 'Shop <news@shop.example>', headers: ['List-Id: "Shop News" <news.shop.example>'] })}`
  /** Found in the store, so nothing is opened, and nothing marked read. */
  const idOf = (subject: string): number => {
    const row = service.list({ kind: 'all' }).find((r) => r.subject === subject)
    return store.thread(ME, row?.thread ?? '', clock).find((m) => m.subject === subject)?.id ?? 0
  }

  it('keeps what a new message\'s headers say, and knows whether you\'ve written to the sender', async () => {
    gmail.add(news(), { arrived: new Date(at(9)) })
    await signedIn()
    const before = gmail.commands.length
    expect(await service.details(idOf('Offers'))).toEqual({
      bcc: [], deliveredTo: 'me@example.com', recorded: true, wroteTo: false,
      checks: { by: 'mx.google.com', spf: 'pass', dkim: 'pass', dmarc: 'pass' }, mailedBy: 'mail.shop.example', signedBy: ['shop.example'],
      tls: 'TLS 1.3', list: { id: 'news.shop.example', name: 'Shop News' }, sent: expect.any(Number)
    })
    expect(gmail.commands.length).toBe(before) // kept when it arrived, so nothing was asked
    gmail.add(rawMail({ subject: 'Re: Offers', from: `Me <${ME}>`, to: 'news@shop.example', headers: ['Bcc: Linh <linh@example.com>'] }), { arrived: new Date(at(9, 30)), labels: ['\\Sent'], flags: ['\\Seen'] })
    await service.syncAll()
    expect((await service.details(idOf('Offers'))).wroteTo).toBe(true)
    expect((await service.details(idOf('Re: Offers'))).bcc).toEqual([{ name: 'Linh', address: 'linh@example.com' }])
  })

  it('reads the headers of mail kept before they were, once, without marking it read', async () => {
    gmail.add(news(), { arrived: new Date(at(9)) })
    await signedIn()
    ;(store as unknown as { db: { exec(sql: string): void } }).db.exec(`UPDATE messages SET details = ''`)
    const id = idOf('Offers')
    const asked = (): string[] => gmail.commands.filter((line) => /BODY\.PEEK\[HEADER\]/.test(line))
    expect(await service.details(id)).toMatchObject({ recorded: true, mailedBy: 'mail.shop.example', tls: 'TLS 1.3' })
    expect(asked()).toHaveLength(1)
    await service.details(id)
    expect(asked()).toHaveLength(1)
    expect(gmail.mails[0]?.flags).not.toContain('\\Seen')
    expect(gmail.writes()).toEqual([])
  })

  it('says what it can when the server can\'t be reached, and tries again next time', async () => {
    gmail.add(news(), { arrived: new Date(at(9)) })
    await signedIn()
    ;(store as unknown as { db: { exec(sql: string): void } }).db.exec(`UPDATE messages SET details = ''`)
    gmail.dropNextConnection = true
    expect(await service.details(idOf('Offers'))).toMatchObject({ recorded: false, checks: null, wroteTo: false })
    expect(await service.details(idOf('Offers'))).toMatchObject({ recorded: true, mailedBy: 'mail.shop.example' })
  })
})

describe('faces', () => {
  it('names the senders of new mail as it arrives, so their faces are looked up then and not when it\'s read', async () => {
    const noticed = vi.fn()
    gmail.add(rawMail({ subject: 'Old', from: 'Old Friend <old@example.com>' }), { arrived: new Date(at(8)) })
    service = make({ noticed })
    await signedIn()
    expect(noticed).not.toHaveBeenCalled() // there before the account was added
    service.block('pest@example.com')
    gmail.add(rawMail({ subject: 'Hello', from: 'Ada <Ada@Example.com>' }), { arrived: new Date(at(10, 1)) })
    gmail.add(rawMail({ subject: 'Again', from: 'Ada <ada@example.com>' }), { arrived: new Date(at(10, 2)) })
    gmail.add(rawMail({ subject: 'Junk', from: 'Pest <pest@example.com>' }), { arrived: new Date(at(10, 3)) })
    clock = at(10, 5)
    await service.syncAll()
    expect(noticed.mock.calls).toEqual([[['ada@example.com']]])
    noticed.mockClear()
    const row = store.list({ kind: 'all' }, clock).find((r) => r.subject === 'Old')
    service.thread(ME, row?.thread ?? '')
    expect(noticed).not.toHaveBeenCalled()
  })

  it('marks a row whose newest message has a sender warning, so it shows initials', async () => {
    gmail.add(rawMail({ subject: 'Locked', from: 'Bank <x@bank-login.example>', headers: ['Authentication-Results: mx.example; dmarc=fail'] }), { arrived: new Date(at(9)) })
    gmail.add(rawMail({ subject: 'Fine', from: 'Ada <ada@example.com>' }), { arrived: new Date(at(9)) })
    await signedIn()
    expect(Object.fromEntries(service.list({ kind: 'inbox' }).map((r) => [r.subject, r.warned]))).toEqual({ Locked: true, Fine: false })
  })

  // The top Authentication-Results line was believed whoever wrote it. On a server that adds none,
  // a sender's own "dmarc=pass" there loaded a trusted sender's pictures and showed as a pass.
  it('believes only the lines the account\'s own server wrote', async () => {
    const pass = 'dkim=pass header.d=shop.example; spf=pass smtp.mailfrom=b@shop.example; dmarc=pass header.from=shop.example'
    gmail.add(rawMail({ subject: 'Planted', from: 'Shop <news@shop.example>', headers: [`Authentication-Results: mx.evil.example; ${pass}`] }), { arrived: new Date(at(9)) })
    gmail.add(rawMail({ subject: 'Real', from: 'Shop <news@shop.example>', headers: [`Authentication-Results: mx.google.com; ${pass}`] }), { arrived: new Date(at(9, 5)) })
    gmail.add(rawMail({ subject: 'Me?', from: `Me <${ME}>`, headers: ['Authentication-Results: mx.google.com; spf=softfail smtp.mailfrom=x@cheap.example; dkim=none'] }), { arrived: new Date(at(9)) })
    await signedIn()
    const open = (subject: string) => {
      const row = service.list({ kind: 'all' }).find((r) => r.subject === subject)
      return store.thread(ME, row?.thread ?? '', clock).find((m) => m.subject === subject)
    }
    expect(open('Planted')?.authenticated).toBe(false)
    expect((await service.details(open('Planted')?.id ?? 0)).checks).toBeNull()
    expect(open('Real')?.authenticated).toBe(true)
    expect((await service.details(open('Real')?.id ?? 0)).checks?.dmarc).toBe('pass')
    expect(open('Me?')?.warnings).toEqual(['self'])
    // A company's logo is for the sender whose newest mail passed, by the account's own server.
    expect([...store.passedDmarc(['NEWS@shop.example', 'me@example.com', 'nobody@example.com'])]).toEqual(['news@shop.example'])
  })

  it('knows which of your accounts an address is, aliases too', async () => {
    await signedIn()
    service.saveProfile({ identities: { [ME]: { name: '', signature: '', aliases: ['Alias@Example.net'], color: '', notify: true } } })
    expect([service.ownerOf('ME@example.com'), service.ownerOf('alias@example.net'), service.ownerOf('ada@example.com')]).toEqual([ME, ME, null])
  })
})

describe('going back over old previews', () => {
  it('remakes them once for each version', async () => {
    gmail.add(rawMail({ subject: 'Reply', text: 'Fresh words.\n\nOn Tue, Mai <mai@example.com> wrote:\n> Older words' }), { arrived: new Date(at(8)) })
    await signedIn()
    const row = service.list({ kind: 'inbox' })[0]
    const id = service.thread(ME, row?.thread ?? '')[0]?.id ?? 0
    store.setSnippet(id, 'Stale')
    await service.refreshSnippets('1.0')
    expect(service.list({ kind: 'inbox' })[0]?.snippet).toBe('Fresh words.')
    store.setSnippet(id, 'Stale')
    await service.refreshSnippets('1.0')
    expect(service.list({ kind: 'inbox' })[0]?.snippet).toBe('Stale')
    await service.refreshSnippets('1.1')
    expect(service.list({ kind: 'inbox' })[0]?.snippet).toBe('Fresh words.')
  })

  it('remakes them when the way they are made changes, in the same version', async () => {
    gmail.add(rawMail({ subject: 'Code', text: '<!doctype html><p>Your code is 4821.</p>' }), { arrived: new Date(at(8)) })
    await signedIn()
    const row = service.list({ kind: 'inbox' })[0]
    store.setSnippet(service.thread(ME, row?.thread ?? '')[0]?.id ?? 0, '<!doctype html><p>Your code is 4821.</p>')
    store.setMeta('snippets', '0.1.0') // as the version before this left it
    await service.refreshSnippets('0.1.0')
    expect(service.list({ kind: 'inbox' })[0]?.snippet).toBe('Your code is 4821.')
  })
})

describe('quitting', () => {
  const queued = async (subject: string, at?: number): Promise<void> => {
    const draft = await service.startDraft({ kind: 'new' })
    service.saveDraft(draft.id, { ...draft, to: 'ada@example.com', subject, text: 'Hi', html: 'Hi' })
    await service.send(draft.id, at)
  }

  it('sends what was only waiting out Undo', async () => {
    await signedIn()
    await queued('Leaving now')
    await service.finishUp()
    expect(smtp.received).toBe(1)
    expect(service.drafts()).toEqual([])
  })

  it('leaves mail set for later to wait for its time', async () => {
    await signedIn()
    await queued('Tomorrow', clock + 86_400_000)
    await service.finishUp()
    expect(smtp.received).toBe(0)
    expect(service.drafts().map((draft) => draft.subject)).toEqual(['Tomorrow'])
  })

  it('takes changes still waiting to go out with it', async () => {
    gmail.add(rawMail({ subject: 'Done with' }), { arrived: new Date(at(8)) })
    await signedIn()
    const row = service.list({ kind: 'inbox' })[0]
    await service.act([{ account: ME, thread: row?.thread ?? '' }], { kind: 'star' })
    await service.finishUp()
    expect(gmail.commands.some((line) => /STORE/i.test(line))).toBe(true)
  })
})
