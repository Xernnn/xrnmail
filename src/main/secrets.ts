import { safeStorage } from 'electron'
import { Keyring } from './keyring'
import type { Store } from './store'

export interface Secrets {
  /** Whether a secret can be read and kept now. Never waits, and never raises a prompt. */
  available(): boolean
  /** Whether the keyring's answer is still to come: `ready` waits for it. */
  pending(): boolean
  /** Waits until the keyring is open or refused, with nothing stopped. Before any `get`. */
  ready(): Promise<void>
  /** The same before something the person asked for: a keyring they refused is asked for once more. */
  readyForPerson(): Promise<void>
  /** Whether only starting the app again can open the keyring. */
  shut(): boolean
  /** A keyring that was refused has been opened after all. */
  onOpened(listener: () => void): void
  /** Null when it isn't kept, and also when it can't be read now. */
  get(key: string): string | null
  /** Whether it's kept at all, readable now or not. */
  has(key: string): boolean
  set(key: string, value: string): void
  remove(key: string): void
}

/** Encrypted by the system keyring, stored beside the mail. On Linux with no keyring Electron falls
 *  back to `basic_text`, a key built into every copy of Chromium, so that counts as no encryption. */
export class KeyringSecrets implements Secrets {
  constructor(private store: Store, private keyring = new Keyring()) {}

  pending = (): boolean => this.keyring.pending()
  ready = (): Promise<void> => this.keyring.ready()
  readyForPerson = (): Promise<void> => this.keyring.readyForPerson()
  shut = (): boolean => this.keyring.shut()
  onOpened = (listener: () => void): void => this.keyring.onOpened(listener)

  available(): boolean {
    try {
      if (!this.keyring.readable()) return false
      if (!safeStorage.isEncryptionAvailable()) return false
      return !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
    } catch {
      return false
    }
  }

  get(key: string): string | null {
    const stored = this.store.meta(`secret:${key}`)
    if (!stored || !this.available()) return null
    try {
      return safeStorage.decryptString(Buffer.from(stored, 'base64'))
    } catch {
      return null
    }
  }

  has(key: string): boolean {
    return this.store.meta(`secret:${key}`) !== null
  }

  set(key: string, value: string): void {
    if (!this.available()) throw new Error('Unlock your system keyring first.')
    this.store.setMeta(`secret:${key}`, safeStorage.encryptString(value).toString('base64'))
  }

  remove(key: string): void {
    this.store.deleteMeta(`secret:${key}`)
  }
}

/** For tests only: forgets everything on exit and never touches the real keyring. */
export class MemorySecrets implements Secrets {
  private values = new Map<string, string>()
  /** As a keyring that isn't open yet: everything is still there, and none of it can be read. */
  locked = false
  available = (): boolean => !this.locked
  pending = (): boolean => false
  ready = async (): Promise<void> => undefined
  readyForPerson = async (): Promise<void> => undefined
  shut = (): boolean => this.locked
  onOpened = (_listener: () => void): void => undefined
  get = (key: string): string | null => (this.locked ? null : (this.values.get(key) ?? null))
  has = (key: string): boolean => this.values.has(key)
  set = (key: string, value: string): void => {
    if (this.locked) throw new Error('Unlock your system keyring first.')
    this.values.set(key, value)
  }
  remove = (key: string): void => void this.values.delete(key)
}
