import { execFile } from 'node:child_process'
import { safeStorage } from 'electron'

/**
 * Opening the system keyring without stopping the app.
 *
 * On Linux the keyring can still be locked when xrnmail starts with the session (a login by
 * fingerprint, or without a password). The first read of a saved password has the desktop ask for the
 * keyring's, and safeStorage's ordinary calls wait for that answer on the main thread: no window, no
 * tray and no mail for as long as the prompt is open, and a compositor may offer to end the app as
 * not responding.
 *
 * So whatever is about to read a secret waits here first. The question is asked through safeStorage's
 * asynchronous half, which shows the same prompt, opens the same key and stops nothing. Once the
 * keyring is open the ordinary calls answer at once.
 */

/** What the desktop can be asked. A test hands in its own. */
export interface KeyringDesk {
  /** Whether secrets come from a keyring that can be locked: the Secret Service. */
  canBeLocked(): boolean
  /** Have the desktop open the keyring. Resolves once the prompt is answered, whatever the answer. */
  ask(): Promise<unknown>
  /** Ask once more, with the app stopped until the answer. False when it was refused again. */
  askAgain(): boolean
  /** Whether the keyring is locked now; undefined when that can't be told. */
  locked(): Promise<boolean | undefined>
}

/** gdbus prints a property as `(<true>,)`. */
export function parseLocked(stdout: string): boolean | undefined {
  const value = /<\s*(true|false)\s*>/.exec(stdout)?.[1]
  return value === undefined ? undefined : value === 'true'
}

const QUESTION = [
  'call', '--session', '--dest', 'org.freedesktop.secrets',
  '--object-path', '/org/freedesktop/secrets/aliases/default',
  '--method', 'org.freedesktop.DBus.Properties.Get', 'org.freedesktop.Secret.Collection', 'Locked'
]

const desktop: KeyringDesk = {
  canBeLocked: () => process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'gnome_libsecret',
  ask: async () => safeStorage.isAsyncEncryptionAvailable(),
  askAgain: () => safeStorage.isEncryptionAvailable(),
  locked: () => new Promise((resolve) => {
    execFile('gdbus', QUESTION, { timeout: 2000 }, (error, stdout) => resolve(error ? undefined : parseLocked(String(stdout))))
  })
}

/** How often a keyring whose prompt was refused is looked at, for something else opening it. */
export const LOOK_AGAIN_MS = 15_000

export class Keyring {
  /** `unasked` until something needs a secret; `refused` once its prompt was turned down; `shut` when
   *  that happened twice, after which Electron answers no until the app starts again. */
  private state: 'unasked' | 'waiting' | 'open' | 'refused' | 'shut' = 'unasked'
  private answered: Promise<void> | null = null
  private timer: NodeJS.Timeout | null = null
  private readonly listeners = new Set<() => void>()

  constructor(private readonly desk: KeyringDesk = desktop) {}

  /** Whether a secret can be read now, with no prompt and no wait. */
  readable(): boolean {
    if (this.state === 'unasked' && !this.desk.canBeLocked()) this.state = 'open'
    return this.state === 'open'
  }

  /** Whether its answer is still to come. */
  pending(): boolean {
    return !this.readable() && (this.state === 'unasked' || this.state === 'waiting')
  }

  /** Whether only starting the app again can open it. */
  shut(): boolean {
    return this.state === 'shut'
  }

  /** Called when a keyring that was refused at first has been opened after all. */
  onOpened(listener: () => void): void {
    this.listeners.add(listener)
  }

  /** Waits until the keyring has been opened or refused. The first call asks; the rest share its
   *  answer, so one prompt shows, not one per account. */
  ready(): Promise<void> {
    this.answered ??= this.askOnce()
    return this.answered
  }

  /** The same for something the person just asked for: Sync, or signing in. After a refusal they get
   *  the prompt once more. safeStorage's asynchronous half asks only once in an app's life, so this
   *  time the ordinary call does: the app stops, for somebody who is there and looking at the prompt. */
  async readyForPerson(): Promise<void> {
    await this.ready()
    if (this.state !== 'refused') return
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.desk.askAgain()) this.opened()
    else this.state = 'shut'
  }

  private async askOnce(): Promise<void> {
    if (this.readable()) return
    this.state = 'waiting'
    // Its answer isn't used: after a refusal it is `true` as well, for a built-in key that opens none
    // of the saved passwords. The lock is asked.
    await this.desk.ask().catch(() => undefined)
    await this.look()
  }

  /** Follows the lock. Where it can't be told, reading goes ahead as it always did. */
  private async look(): Promise<void> {
    const locked = (await this.desk.locked().catch(() => undefined)) === true
    if (this.state !== 'waiting' && this.state !== 'refused') return // answered meanwhile
    if (!locked) return this.opened()
    this.state = 'refused'
    this.timer = setTimeout(() => {
      this.timer = null
      void this.look()
    }, LOOK_AGAIN_MS)
    this.timer.unref?.()
  }

  private opened(): void {
    const late = this.state === 'refused'
    this.state = 'open'
    if (late) for (const listener of this.listeners) listener()
  }
}
