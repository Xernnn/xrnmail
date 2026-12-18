import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Started with the session, xrnmail read its saved passwords while the keyring was still locked, and
 *  stood still, with no window yet, until somebody answered the prompt. Reading now waits for that
 *  answer with nothing stopped. */

const electron = vi.hoisted(() => ({
  /** Ordinary calls made while the keyring was locked: each one would have stopped the app. */
  stops: 0,
  locked: false
}))
vi.mock('electron', () => ({
  safeStorage: {
    getSelectedStorageBackend: () => 'gnome_libsecret',
    isEncryptionAvailable: () => {
      if (electron.locked) electron.stops++
      return !electron.locked
    },
    encryptString: (text: string) => Buffer.from(`sealed ${text}`),
    decryptString: (sealed: Buffer) => sealed.toString().replace(/^sealed /, '')
  }
}))

import { DraftFiles } from '@main/draft-files'
import { Keyring, LOOK_AGAIN_MS, parseLocked, type KeyringDesk } from '@main/keyring'
import { KeyringSecrets, type Secrets } from '@main/secrets'
import { SmtpSender } from '@main/sender'
import { MailService } from '@main/service'
import { HttpSharedServer } from '@main/shared-server'
import { ImapSource, ImapWatcher } from '@main/source'
import { Store } from '@main/store'
import { ImapWriter } from '@main/writer'
import { FakeGmail, rawMail } from './fake-gmail'
import { FakeSmtp } from './fake-smtp'
import { PASSWORD, startSyncServer, USER, type SyncServer } from './sync-server'

/** A desktop whose prompt the test answers. */
class Desk implements KeyringDesk {
  asked = 0
  askedAgain = 0
  private answered: () => void = () => undefined
  constructor(locked = true) {
    electron.locked = locked
    electron.stops = 0
  }
  canBeLocked = (): boolean => true
  locked = async (): Promise<boolean | undefined> => electron.locked
  ask = (): Promise<void> => {
    this.asked++
    return electron.locked ? new Promise((resolve) => (this.answered = resolve)) : Promise.resolve()
  }
  /** What the second prompt is answered with. */
  second = false
  askAgain = (): boolean => {
    this.askedAgain++
    if (this.second) electron.locked = false
    return this.second
  }
  answer(opens: boolean): void {
    if (opens) electron.locked = false
    this.answered()
  }
}

describe('the system keyring', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const refused = async (): Promise<{ desk: Desk; ring: Keyring }> => {
    const desk = new Desk()
    const ring = new Keyring(desk)
    const ready = ring.ready()
    desk.answer(false) // resolves, as Electron's does after a refusal
    await ready
    return { desk, ring }
  }

  it("can't be read until its prompt is answered, and is asked for once however many wait", async () => {
    const desk = new Desk()
    const ring = new Keyring(desk)
    expect([ring.readable(), ring.pending()]).toEqual([false, true])
    const all = Promise.all([ring.ready(), ring.ready(), ring.readyForPerson()])
    expect([ring.readable(), ring.pending()]).toEqual([false, true])
    desk.answer(true)
    await all
    expect([ring.readable(), ring.pending(), desk.asked, desk.askedAgain]).toEqual([true, false, 1, 0])
  })

  it('counts as refused while it is locked, whatever Electron says after the prompt', async () => {
    const { ring } = await refused()
    expect([ring.readable(), ring.pending(), ring.shut()]).toEqual([false, false, false])
  })

  it('says so when something else opens it after a refusal, and stops looking', async () => {
    const { ring } = await refused()
    const opened = vi.fn()
    ring.onOpened(opened)
    await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS)
    expect(opened).not.toHaveBeenCalled()
    electron.locked = false
    await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS)
    expect(opened).toHaveBeenCalledTimes(1)
    expect(ring.readable()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is asked for once more when the person asks, and never by a pass', async () => {
    const { desk, ring } = await refused()
    await ring.ready()
    expect(desk.askedAgain).toBe(0)
    desk.second = true
    const opened = vi.fn()
    ring.onOpened(opened)
    await ring.readyForPerson()
    expect([ring.readable(), desk.askedAgain]).toEqual([true, 1])
    expect(opened).toHaveBeenCalledTimes(1)
  })

  it('stays shut after a second refusal, as Electron asks no more until the app starts again', async () => {
    const { desk, ring } = await refused()
    await ring.readyForPerson()
    await ring.readyForPerson()
    electron.locked = false
    await vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS * 2)
    expect([ring.readable(), ring.shut(), desk.askedAgain]).toEqual([false, true, 1])
  })

  it('goes ahead where no such keyring is in use, or its lock cannot be told', async () => {
    const none = new Desk()
    none.canBeLocked = () => false
    const plain = new Keyring(none)
    expect([plain.readable(), plain.pending()]).toEqual([true, false])
    await plain.ready()
    expect(none.asked).toBe(0)

    const silent = new Desk()
    silent.ask = () => Promise.reject(new Error('no bus'))
    silent.locked = async () => undefined
    const other = new Keyring(silent)
    await other.ready()
    expect(other.readable()).toBe(true)
  })

  it("reads gdbus's answer", () => {
    expect([parseLocked('(<true>,)\n'), parseLocked('(<false>,)\n'), parseLocked('')]).toEqual([true, false, undefined])
  })
})

describe('xrnmail started while the keyring is locked', () => {
  const ME = 'me@example.com'
  const eventually = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 15_000, interval: 15 })
  let gmail: FakeGmail
  let port: number
  let smtp: FakeSmtp
  let sharing: SyncServer
  let folder: string
  let store: Store
  let service: MailService

  const make = (secrets: Secrets): MailService => new MailService({
    store, secrets,
    changed: () => undefined,
    now: () => Date.now(),
    files: new DraftFiles(folder),
    openSource: (account, login) => new ImapSource({ host: '127.0.0.1', port, security: 'none', user: account.user, ...login }),
    openWriter: (account, login) => new ImapWriter({ host: '127.0.0.1', port, security: 'none', user: account.user, ...login }),
    openWatcher: (account, login) => new ImapWatcher({ host: '127.0.0.1', port, security: 'none', user: account.user, ...login }),
    openSender: (account, login) => new SmtpSender({ host: '127.0.0.1', port: smtp.port, security: 'none', user: account.user, ...login }),
    openShare: (url, user, secret) => new HttpSharedServer(url, user, secret, fetch)
  })
  const start = (desk: Desk): void => {
    service = make(new KeyringSecrets(store, new Keyring(desk)))
  }
  const subjects = (): string[] => service.list({ kind: 'inbox' }).map((row) => row.subject)

  // An account and the settings shared with the phone, both signed in to on an earlier day.
  beforeEach(async () => {
    gmail = new FakeGmail()
    port = await gmail.listen()
    smtp = new FakeSmtp(gmail.secret)
    await smtp.listen()
    sharing = await startSyncServer()
    folder = mkdtempSync(join(tmpdir(), 'xrnmail-test-'))
    store = new Store(':memory:')
    start(new Desk(false))
    service.saveBatch({ ...service.settings().batch, live: true })
    await service.addAccount({ email: ME, secret: gmail.secret, provider: 'gmail' })
    await service.connectShare(sharing.url, USER, PASSWORD)
    await eventually(() => expect(service.accounts()[0]?.syncing).toBe(false))
    await service.finishUp()
    gmail.add(rawMail({ subject: 'Overnight' }), { arrived: new Date() })
  })
  afterEach(async () => {
    service.stopWatching()
    await service.finishUp()
    await eventually(() => expect(service.accounts().every((account) => !account.syncing)).toBe(true))
    store.close()
    await gmail.stop()
    await smtp.stop()
    await sharing.stop()
    rmSync(folder, { recursive: true, force: true })
  })

  it('waits for the answer with nothing stopped, then every account and sharing go on', async () => {
    const desk = new Desk()
    start(desk)
    const passes = [service.syncAll(), service.syncAll()]
    service.watchAll()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect([desk.asked, electron.stops, subjects()]).toEqual([1, 0, []])
    expect(service.share().problem).toBe('Keyring locked')

    desk.answer(true)
    await Promise.all(passes)
    expect(subjects()).toEqual(['Overnight'])
    expect(service.accounts()[0]?.error).toBeNull()
    await eventually(() => expect(service.share()).toMatchObject({ problem: null, stopped: false }))
    expect(electron.stops).toBe(0)
  })

  it('says so when it is refused, asks again for Sync only, and goes on once it is open', async () => {
    const desk = new Desk()
    start(desk)
    const pass = service.syncAll()
    desk.answer(false)
    await pass
    expect(service.accounts()[0]?.error).toBe('Unlock your system keyring, then sync.')
    await service.syncAll()
    expect([desk.askedAgain, electron.stops]).toEqual([0, 0])

    desk.second = true
    await service.syncNow()
    expect(desk.askedAgain).toBe(1)
    await eventually(() => expect(subjects()).toEqual(['Overnight']))
    await eventually(() => expect(service.accounts()[0]?.error).toBeNull())
    await eventually(() => expect(service.share()).toMatchObject({ problem: null, stopped: false }))
  })

  it('asks for a restart when it is refused twice', async () => {
    const desk = new Desk()
    start(desk)
    const pass = service.syncAll()
    desk.answer(false)
    await pass
    await service.syncNow()
    expect(service.accounts()[0]?.error).toBe('Unlock your system keyring, then restart xrnmail.')
  })

  it('asks for nothing while no account is kept', async () => {
    const [empty, desk] = [new Store(':memory:'), new Desk()]
    const kept = store
    store = empty
    const fresh = make(new KeyringSecrets(empty, new Keyring(desk)))
    await fresh.syncAll()
    await fresh.syncNow()
    expect([desk.asked, desk.askedAgain, electron.stops]).toEqual([0, 0, 0])
    await fresh.finishUp()
    empty.close()
    store = kept
  })
})
