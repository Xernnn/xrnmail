import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeOldCopies } from '@main/old-copies'

let root: string
let folder: string
let proc: string
let appImage: string

const name = (build: string): string => `appimage_extracted_${createHash('md5').update(build).digest('hex')}`
/** A build's unpacked copy. */
const copy = (build: string): string => {
  const at = join(folder, name(build))
  mkdirSync(join(at, 'resources'), { recursive: true })
  writeFileSync(join(at, 'xrnmail'), build)
  return at
}
/** A process, as /proc shows it. */
const running = (pid: number, exe: string, cwd: string, maps = ''): void => {
  mkdirSync(join(proc, String(pid)), { recursive: true })
  symlinkSync(exe, join(proc, String(pid), 'exe'))
  symlinkSync(cwd, join(proc, String(pid), 'cwd'))
  writeFileSync(join(proc, String(pid), 'maps'), maps)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'xrnmail-copies-'))
  folder = join(root, 'cache', 'xrnmail')
  proc = join(root, 'proc')
  mkdirSync(folder, { recursive: true })
  mkdirSync(join(proc, 'sys'), { recursive: true })
  appImage = join(root, 'xrnmail.AppImage')
  writeFileSync(appImage, 'today')
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('the copies earlier builds ran from', () => {
  it('go once nothing uses them, and the one running stays', async () => {
    const [own, before, older] = [copy('today'), copy('yesterday'), copy('last week')]
    running(100, join(own, 'xrnmail'), '/')
    expect((await removeOldCopies(join(own, 'xrnmail'), appImage, folder, proc)).sort()).toEqual([before, older].sort())
    expect([own, before, older].map((at) => existsSync(at))).toEqual([true, false, false])
  })

  it('stay while a process runs from one, works in one, or has a file of one mapped', async () => {
    const [own, runs, works, maps] = [copy('today'), copy('runs'), copy('works'), copy('maps')]
    running(100, join(runs, 'xrnmail'), '/')
    running(101, '/usr/bin/bash', works)
    running(102, '/usr/bin/cat', '/', `7f00-7f01 r--p 00000000 00:1f 9 ${maps}/icudtl.dat\n`)
    mkdirSync(join(proc, '103')) // gone, or not to be looked into
    expect(await removeOldCopies(join(own, 'xrnmail'), appImage, folder, proc)).toEqual([])
    expect([runs, works, maps].every((at) => existsSync(at))).toBe(true)
  })

  it('leaves the build installed since, which may be unpacking, and everything that is not such a copy', async () => {
    const own = copy('today')
    writeFileSync(appImage, 'tomorrow')
    const next = copy('tomorrow')
    const others = ['scoped_dirAbCdEf', 'appimage_extracted_notes', 'files'].map((at) => join(folder, at))
    for (const at of others) mkdirSync(at)
    const elsewhere = join(root, 'elsewhere')
    mkdirSync(elsewhere)
    symlinkSync(elsewhere, join(folder, name('a link')))
    expect(await removeOldCopies(join(own, 'xrnmail'), appImage, folder, proc)).toEqual([])
    expect([own, next, elsewhere, ...others].every((at) => existsSync(at))).toBe(true)
  })

  it('touches nothing for a program that runs from anywhere else, or whose AppImage is gone', async () => {
    const [own, before] = [copy('today'), copy('yesterday')]
    for (const program of ['/tmp/.mount_xrnmaiAbC/xrnmail', join(root, 'dist', 'xrnmail'), join(folder, 'xrnmail')]) {
      expect(await removeOldCopies(program, appImage, folder, proc)).toEqual([])
    }
    await expect(removeOldCopies(join(own, 'xrnmail'), join(root, 'gone.AppImage'), folder, proc)).rejects.toThrow()
    expect(existsSync(before)).toBe(true)
  })
})
