import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DraftFiles } from '@main/draft-files'
import { fileKey, KeptFiles } from '@main/kept-files'
import { MemorySecrets } from '@main/secrets'
import { SmtpSender } from '@main/sender'
import { MailService, PASS_MS, WATCH_SETTLE_MS, type ServiceDeps } from '@main/service'
import { ImapSource, ImapWatcher, WATCH_ANSWER_MS } from '@main/source'
import { HttpSharedServer } from '@main/shared-server'
import { Store } from '@main/store'
import { ImapWriter } from '@main/writer'
import { FakeGmail, rawMail, type FakeOptions } from './fake-gmail'
import { FakeSmtp } from './fake-smtp'
import { PASSWORD, startSyncServer, USER } from './sync-server'

/** With no window shown, an account whose inbox is being watched is read through every fifteen
 *  minutes and not every three. Nothing anyone would wait for may come later for it. */

const eventually = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 15_000, interval: 15 })
const ME = 'me@example.com'
const MINUTE = 60_000

let gmail: FakeGmail
let port: number
let smtp: FakeSmtp
let folder: string
let store: Store
let clock: number
let service: MailService
/** What was announced. */
let landed: string[]

const make = (over: Partial<ServiceDeps> = {}): MailService => {
  const where = { host: '127.0.0.1', security: 'none' as const }
  return new MailService({
    store, secrets: new MemorySecrets(),
    changed: () => undefined,
    landed: (_count, preview) => void landed.push(preview?.subject ?? ''),
    now: () => clock,
    files: new DraftFiles(folder),
    openSource: (account, login) => new ImapSource({ ...where, port, user: account.user, ...login }),
    openWriter: (account, login) => new ImapWriter({ ...where, port, user: account.user, ...login }),
    openWatcher: (account, login) => new ImapWatcher({ ...where, port, user: account.user, ...login }),
    openSender: (account, login) => new SmtpSender({ ...where, port: smtp.port, user: account.user, ...login }),
    ...over
  })
}

/** Passes that reached the server: each one lists every folder first. */
const passes = (): number => gmail.commands.filter((line) => line === 'LIST "" "*"').length
const idle = async (): Promise<void> => eventually(() => expect(service.accounts()[0]?.syncing).toBe(false))
const watched = async (): Promise<void> => eventually(() => expect(gmail.idling).toBe(1))
/** A new message, a minute on. */
function arrives(subject: string): void {
  clock += MINUTE
  gmail.add(rawMail({ subject }), { arrived: new Date(clock) })
}
/** The timer going round once with no window shown: how many passes it brought. */
async function turn(): Promise<number> {
  clock += PASS_MS
  const before = passes()
  await service.syncDue(true)
  await idle()
  return passes() - before
}

async function start(options: FakeOptions = {}, over: Partial<ServiceDeps> = {}): Promise<void> {
  gmail = new FakeGmail(options)
  port = await gmail.listen()
  smtp = new FakeSmtp(gmail.secret)
  await smtp.listen()
  service = make(over)
  await service.addAccount({
    email: ME, secret: gmail.secret,
    ...(options.plain
      ? { provider: 'other', imap: { host: 'mail.example.com', port: 993, security: 'tls' }, smtp: { host: 'mail.example.com', port: 465, security: 'tls' }, user: ME }
      : { provider: 'gmail' })
  } as Parameters<MailService['addAccount']>[0])
  await eventually(() => expect(service.accounts()[0]?.syncedAt).not.toBeNull())
  await idle()
  service.saveBatch({ ...service.settings().batch, live: true })
  service.watchAll()
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'xrnmail-test-'))
  store = new Store(':memory:')
  clock = Date.now()
  landed = []
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  gmail.stall = null
  service.stopWatching()
  await service.finishUp()
  await idle()
  await new Promise((resolve) => setTimeout(resolve, 20))
  store.close()
  await gmail.stop()
  await smtp.stop()
  rmSync(folder, { recursive: true, force: true })
})

describe('an inbox being watched, with no window shown', () => {
  it('has the rest of its account read every fifteen minutes, and every three with one shown', async () => {
    await start()
    await watched()
    const turns: number[] = []
    for (let i = 0; i < 10; i++) turns.push(await turn())
    expect(turns).toEqual([0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
    const before = passes()
    await service.syncDue(false)
    await service.syncDue(false)
    expect(passes() - before).toBe(2)
  })

  it('brings a new message and announces it at once, also right after the watch was asked if it holds', async () => {
    await start()
    await watched()
    arrives('Lunch?')
    await eventually(() => expect(landed).toEqual(['Lunch?']))
    await idle()
    const before = passes()
    expect(await turn()).toBe(0)
    // IDLE is asked for again straight away, not after imapflow's fifteen quiet seconds.
    await vi.waitFor(() => expect(gmail.idling).toBe(1), { timeout: 2_000, interval: 5 })
    arrives('Dinner?')
    await vi.waitFor(() => expect(landed).toEqual(['Lunch?', 'Dinner?']), { timeout: 4_000, interval: 15 })
    await idle()
    expect(passes() - before).toBe(1)
  })

  it('is read every three minutes from when the server hangs up until it is watched again', async () => {
    await start()
    await watched()
    expect(await turn()).toBe(0)
    await watched()
    gmail.refuseOpen.add('INBOX') // hung up, and not opened again for now
    gmail.hangUp()
    await eventually(() => expect(gmail.idling).toBe(0))
    arrives('While it was down')
    expect(await turn()).toBe(1)
    expect(landed).toEqual(['While it was down'])
    expect([await turn(), await turn()]).toEqual([1, 1])
    gmail.refuseOpen.clear()
    await watched()
    await new Promise((resolve) => setTimeout(resolve, WATCH_SETTLE_MS + 200)) // what landed meanwhile is looked for
    await idle()
    expect([await turn(), await turn()]).toEqual([0, 0])
  })

  // A router that forgot the connection, or a server gone without a word: IDLE stays silent either way.
  it('is read at once when its watch no longer answers, and the watch starts again', async () => {
    await start()
    await watched()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    gmail.stall = /^NOOP$/
    gmail.deaf = true
    arrives('Unheard')
    gmail.deaf = false
    clock += PASS_MS
    const before = passes()
    const turned = service.syncDue(true)
    await eventually(() => expect(gmail.commands).toContain('NOOP'))
    expect(passes() - before).toBe(0)
    await vi.advanceTimersByTimeAsync(WATCH_ANSWER_MS)
    await turned
    expect(passes() - before).toBe(1)
    expect(landed).toEqual(['Unheard'])
    await vi.advanceTimersByTimeAsync(2_000)
    await watched()
  })

  it('is read at once after waking and when the network changes, and watched again', async () => {
    await start()
    await watched()
    expect(await turn()).toBe(0)
    for (const asleep of [MINUTE, 8 * 60 * MINUTE]) {
      clock += asleep
      const before = passes()
      await service.reconnect()
      await idle()
      expect(passes() - before).toBeGreaterThan(0)
      await watched()
      expect(await turn()).toBe(0)
    }
    // A sleep that long shows by itself, should nothing have told of it.
    clock += 8 * 60 * MINUTE
    expect(await turn()).toBe(1)
  })

  it.each([['has no IDLE', false], ['turns IDLE down', 'refused']] as const)('stays at three minutes on a server that %s', async (_what, idles) => {
    await start({ plain: true, idle: idles })
    await eventually(() => expect(gmail.commands.filter((line) => line === (idles ? 'IDLE' : 'NOOP'))).toHaveLength(1)) // the watch is up
    expect([await turn(), await turn(), await turn()]).toEqual([1, 1, 1])
  })

  it('stays at three minutes while its passes go wrong', async () => {
    await start()
    await watched()
    const logins = (): number => gmail.commands.filter((line) => line === 'LOGIN').length
    gmail.loginAnswer = 'NO [UNAVAILABLE] Try again later'
    clock += 12 * MINUTE
    for (let i = 0; i < 3; i++) {
      const before = logins()
      await turn()
      expect(logins() - before).toBe(1)
      expect(service.accounts()[0]?.error).toBe("Couldn't reach Gmail.")
    }
    gmail.loginAnswer = null
    expect([await turn(), await turn()]).toEqual([1, 0])
  })
})

describe('what else went with the passes keeps its pace', () => {
  it('what the phone shares is looked for every three minutes', async () => {
    const server = await startSyncServer()
    try {
      let asked = 0
      const counted: typeof fetch = async (input, init) => {
        asked++
        return fetch(input, init)
      }
      await start({}, { openShare: (url, user, secret) => new HttpSharedServer(url, user, secret, counted), shareSettleMs: 30 })
      await watched()
      await service.connectShare(server.url, USER, PASSWORD)
      const phone = new HttpSharedServer(server.url, USER, PASSWORD, fetch, 'xrnmail-android')
      const there = await phone.current()
      await phone.put(JSON.stringify({ ...there.doc, settings: { ...(there.doc['settings'] as object), readAfter: 9 } }), there.version, there.tag)
      asked = 0
      expect(await turn()).toBe(0)
      expect(service.settings().readAfter).toBe(9)
      expect(asked).toBeGreaterThan(0)
    } finally {
      service.disconnectShare()
      await server.stop()
    }
  })

  it('files of older mail go on coming in, twenty-five messages at a time', async () => {
    const kept = new KeptFiles(join(folder, 'files'))
    await start({}, { kept })
    await watched()
    const count = 60
    for (let i = 0; i < count; i++) {
      gmail.add(rawMail({ subject: `Scan ${i}`, attachment: { name: 'a.txt', type: 'text/plain', body: 'one' } }), { arrived: new Date(clock - 5 * MINUTE) })
    }
    await eventually(() => expect(store.withFiles().filter((mail) => kept.has(fileKey(mail)))).toHaveLength(count))
    await idle()
    kept.sweep([]) // as in a profile from before files were kept
    clock += 15 * MINUTE
    const here = (): number => store.withFiles().filter((mail) => kept.has(fileKey(mail))).length
    expect(await turn()).toBe(1)
    await eventually(() => expect(here()).toBe(25))
    expect(await turn()).toBe(0)
    await eventually(() => expect(here()).toBe(50))
    expect(await turn()).toBe(0)
    await eventually(() => expect(here()).toBe(count))
  })
})
