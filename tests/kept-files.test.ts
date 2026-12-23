import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileKey, KeptFiles, type FileKey } from '@main/kept-files'

const mail = (uid: number, over: Partial<FileKey> = {}): FileKey => ({ account: 'me@example.com', box: '@all', uid, messageId: `<${uid}@example.com>`, arrived: 1000 + uid, ...over })
const files = (...texts: string[]): { name: string; type: string; content: Buffer }[] =>
  texts.map((text, i) => ({ name: `../${i}.txt`, type: 'text/plain', content: Buffer.from(text) }))

let root: string
beforeEach(() => { root = join(mkdtempSync(join(tmpdir(), 'xrnmail-kept-')), 'files') })
afterEach(() => rmSync(join(root, '..'), { recursive: true, force: true }))

describe('files kept with the mail', () => {
  it('come back as they were, after a restart too, and only this user can read them', async () => {
    const key = fileKey(mail(1))
    await new KeptFiles(root).keep(key, files('one', 'two'))
    const kept = new KeptFiles(root)
    expect((await kept.read(key, 1))?.content.toString()).toBe('two')
    expect((await kept.read(key, 1))?.name).toBe('../1.txt') // a name is only words here, never a path
    expect((await kept.all(key))?.map((f) => f.content.toString())).toEqual(['one', 'two'])
    expect(await kept.read(key, 2)).toBeNull()
    expect(statSync(join(root, key)).mode & 0o777).toBe(0o700)
    expect(statSync(join(root, key, '0')).mode & 0o777).toBe(0o600)
  })

  it('are never taken for another message\'s that has its number now', () => {
    expect(fileKey(mail(1))).not.toBe(fileKey(mail(1, { messageId: '<other@example.com>' })))
    expect(fileKey(mail(1))).not.toBe(fileKey(mail(1, { box: 'Work' })))
  })

  it('are fetched again when what\'s on the disk isn\'t whole', async () => {
    const [cut, half] = [fileKey(mail(1)), 'making-half']
    await new KeptFiles(root).keep(cut, files('one'))
    truncateSync(join(root, cut, '0'), 1)
    mkdirSync(join(root, half))
    writeFileSync(join(root, half, '0'), 'x')
    const kept = new KeptFiles(root)
    expect(await kept.read(cut, 0)).toBeNull()
    expect(kept.has(cut)).toBe(false)
    expect(readdirSync(root)).toEqual([])
  })

  it('go when their mail does, and the oldest when there are too many', async () => {
    const kept = new KeptFiles(root, 8)
    const [a, b, c] = [fileKey(mail(1)), fileKey(mail(2)), fileKey(mail(3))]
    await kept.keep(a, files('aaaa'))
    await kept.keep(b, files('bbbb'))
    expect(kept.fits(1)).toBe(false)
    await kept.keep(c, files('cccc'))
    kept.sweep([c, b, a]) // newest first
    expect([a, b, c].map((key) => kept.has(key))).toEqual([false, true, true])
    kept.sweep([c])
    expect(readdirSync(root)).toEqual([c])
  })
})
