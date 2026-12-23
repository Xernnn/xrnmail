import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AttachmentInfo } from '@shared/types'
import type { WholeAttachment } from './parse'

/** The most kept, in all: past it, the files of the oldest mail go first. */
export const MOST_KEPT = 1024 * 1024 * 1024

/** What names a message's files: where it is on its server, and enough of the message itself that a
 *  number used again for another message never brings up the wrong file. */
export interface FileKey {
  account: string
  box: string
  uid: number
  messageId: string
  arrived: number
}

export const fileKey = (m: FileKey): string =>
  createHash('sha256').update(JSON.stringify([m.account, m.box, m.uid, m.messageId, m.arrived])).digest('hex').slice(0, 40)

const NAME = /^[0-9a-f]{40}$/

/**
 * Mail's attachments, kept in the profile beside the mail they came with and readable only by this
 * user, as the mail is. Opening one used to sign in to the server and fetch its whole message each
 * time, which took from seconds to most of a minute; read from here it takes milliseconds. A
 * message's files are a folder: each by its number, and a list of what they are. They're written
 * under another name first, so a folder that's there is whole.
 */
export class KeptFiles {
  /** Bytes kept, by message. */
  private readonly sizes = new Map<string, number>()

  constructor(private readonly root: string, private readonly most = MOST_KEPT) {
    let found: string[] = []
    try {
      found = readdirSync(root)
    } catch {
      return // nothing kept yet
    }
    for (const name of found) {
      const list = NAME.test(name) ? this.listed(name) : null
      if (list) this.sizes.set(name, list.reduce((sum, file) => sum + file.size, 0))
      else rmSync(join(root, name), { recursive: true, force: true }) // half written when the app ended
    }
  }

  has(key: string): boolean {
    return this.sizes.has(key)
  }

  /** Whether [bytes] more fit without anything having to go. */
  fits(bytes: number): boolean {
    let sum = bytes
    for (const size of this.sizes.values()) sum += size
    return sum <= this.most
  }

  /** One file, or null when it isn't kept, or isn't as it was written. */
  async read(key: string, index: number): Promise<WholeAttachment | null> {
    const info = this.has(key) ? this.listed(key)?.[index] : undefined
    if (!info) return null
    try {
      const content = await readFile(join(this.root, key, String(index)))
      if (content.length === info.size) return { name: info.name, type: info.type, content }
    } catch {
      // Gone from the disk: fetched again.
    }
    this.forget(key)
    return null
  }

  /** Every file of a message, or null when they aren't all here. */
  async all(key: string): Promise<WholeAttachment[] | null> {
    const list = this.has(key) ? this.listed(key) : null
    if (!list) return null
    const files = await Promise.all(list.map((_, index) => this.read(key, index)))
    return files.every((file) => file !== null) ? files : null
  }

  async keep(key: string, files: WholeAttachment[]): Promise<void> {
    if (this.has(key)) return
    const size = files.reduce((sum, file) => sum + file.content.length, 0)
    if (size > this.most) return
    const making = join(this.root, `making-${randomUUID()}`)
    try {
      await mkdir(making, { recursive: true, mode: 0o700 })
      await Promise.all(files.map((file, index) => writeFile(join(making, String(index)), file.content, { mode: 0o600 })))
      const list: AttachmentInfo[] = files.map(({ name, type, content }) => ({ name, type, size: content.length }))
      await writeFile(join(making, 'list.json'), JSON.stringify(list), { mode: 0o600 })
      if (this.has(key)) return // fetched twice at once
      await rename(making, join(this.root, key))
      this.sizes.set(key, size)
    } finally {
      await rm(making, { recursive: true, force: true })
    }
  }

  /** Lets go of what belongs to no message in [live], newest first, and of the oldest past the most kept. */
  sweep(live: string[]): void {
    const wanted = new Set(live)
    for (const key of [...this.sizes.keys()]) if (!wanted.has(key)) this.forget(key)
    let sum = 0
    for (const key of live) {
      sum += this.sizes.get(key) ?? 0
      if (sum > this.most) this.forget(key)
    }
  }

  private forget(key: string): void {
    this.sizes.delete(key)
    rmSync(join(this.root, key), { recursive: true, force: true })
  }

  private listed(key: string): AttachmentInfo[] | null {
    try {
      const path = join(this.root, key, 'list.json')
      if (!existsSync(path) || statSync(path).size > 4 * 1024 * 1024) return null
      const list = JSON.parse(readFileSync(path, 'utf8')) as unknown
      return Array.isArray(list) ? (list as AttachmentInfo[]) : null
    } catch {
      return null
    }
  }
}
