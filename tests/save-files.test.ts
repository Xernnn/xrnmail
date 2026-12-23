import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { saveFiles } from '@main/save-files'

const file = (name: string, content = name): { name: string; content: Buffer } => ({ name, content: Buffer.from(content) })

describe('saving every file of a message', () => {
  let box = ''
  let folder = ''
  beforeEach(() => {
    box = mkdtempSync(join(tmpdir(), 'xrnmail-save-'))
    folder = join(box, 'chosen')
    mkdirSync(folder)
  })
  afterEach(() => {
    chmodSync(folder, 0o700)
    rmSync(box, { recursive: true, force: true })
  })
  const read = (name: string): string => readFileSync(join(folder, name), 'utf8')

  it('writes each one there, for this user only', () => {
    saveFiles(folder, [file('plan.pdf'), file('Báo cáo.docx')])
    expect(readdirSync(folder).sort()).toEqual(['Báo cáo.docx', 'plan.pdf'])
    expect(statSync(join(folder, 'plan.pdf')).mode & 0o777).toBe(0o600)
  })

  it('keeps every name inside the folder', () => {
    const names = ['../out.txt', '../../etc/out.txt', '/tmp/out.txt', '..\\..\\out.txt', 'C:\\Windows\\out.txt', '..', '.', '', '/', '.bashrc', 'a/../../out.txt', 'nul\u0000l.txt', 'x'.repeat(5000)]
    saveFiles(folder, names.map((name, i) => file(name, String(i))))
    expect(readdirSync(box)).toEqual(['chosen'])
    const saved = readdirSync(folder)
    expect(saved).toHaveLength(names.length) // each one there, none in another's place
    expect(saved.every((name) => !name.startsWith('.') && statSync(join(folder, name)).isFile())).toBe(true)
    expect(saved.map(read).sort()).toEqual(names.map((_, i) => String(i)).sort())
  })

  it('numbers a second one of the same name, and never writes over what is there', () => {
    writeFileSync(join(folder, 'plan.pdf'), 'mine')
    mkdirSync(join(folder, 'notes'))
    saveFiles(folder, [file('plan.pdf', 'one'), file('plan.pdf', 'two'), file('plan (2).pdf', 'three'), file('notes', 'four')])
    expect(read('plan.pdf')).toBe('mine')
    expect([read('plan (2).pdf'), read('plan (3).pdf'), read('plan (2) (2).pdf'), read('notes (2)')]).toEqual(['one', 'two', 'three', 'four'])
  })

  it('writes through no link that is waiting there', () => {
    symlinkSync(join(box, 'elsewhere'), join(folder, 'plan.pdf')) // to nothing yet: a plain write would make it
    saveFiles(folder, [file('plan.pdf')])
    expect(existsSync(join(box, 'elsewhere'))).toBe(false)
    expect(read('plan (2).pdf')).toBe('plan.pdf')
  })

  it('says how far it got when it cannot write', () => {
    chmodSync(folder, 0o500)
    expect(() => saveFiles(folder, [file('a.txt'), file('b.txt')])).toThrow("Saved 0 of 2: a.txt couldn't be written there.")
  })
})
