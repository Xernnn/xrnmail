import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseMailto } from '@main/compose'
import { filesIn } from '@main/letters'

/** The launcher scripts/install-linux-app.sh writes, written by those lines of it for a made-up home. */
function entry(home = '/home/alex'): string {
  const script = readFileSync(new URL('../scripts/install-linux-app.sh', import.meta.url), 'utf8')
  const lines = /\nin_exec\(\)[\s\S]*?<<DESKTOP\n[\s\S]*?\nDESKTOP\n/.exec(script)?.[0] ?? ''
  const env = {
    PATH: process.env['PATH'] ?? '', UNPACK_DIR: `${home}/.cache/xrnmail`, TARGET: `${home}/Applications/xrnmail.AppImage`,
    ICON_DIR: `${home}/.local/share/icons`, APP_ID: 'xrnmail'
  }
  return execFileSync('bash', ['--norc', '-euc', lines.replace('cat > "$DESKTOP_DIR/${APP_ID}.desktop"', 'cat')], { env, encoding: 'utf8' })
}

const group = (text: string, name: string): Record<string, string> => {
  const at = text.indexOf(`[${name}]`)
  const lines = text.slice(at).split('\n').slice(1)
  const end = lines.findIndex((line) => line.startsWith('['))
  return Object.fromEntries((end < 0 ? lines : lines.slice(0, end)).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
}

describe('the launcher the install writes', () => {
  it('is found as a mail app, takes mail links and mail files, and has New Message', () => {
    const main = group(entry(), 'Desktop Entry')
    expect(main).toMatchObject({
      GenericName: 'Mail', Keywords: 'email;inbox;', MimeType: 'x-scheme-handler/mailto;x-scheme-handler/xrnmail;message/rfc822;', 'X-GNOME-UsesNotifications': 'true',
      Actions: 'NewMessage;', Categories: 'Network;Email;', StartupWMClass: 'xrnmail'
    })
    // Run from an unpacked copy in the cache, never the FUSE mount (see the script).
    expect(main['Exec']).toBe('env NO_CLEANUP=1 TMPDIR=/home/alex/.cache/xrnmail /home/alex/Applications/xrnmail.AppImage --appimage-extract-and-run %U')
    const action = group(entry(), 'Desktop Action NewMessage')
    expect(action).toEqual({ Name: 'New Message', Exec: main['Exec']?.replace('%U', 'mailto:') })
  })

  // xdg-open splits Exec at its spaces and keeps any quotes as part of the program's name, so a link
  // given to it (by xrnhub's search, a terminal, another app) opened nothing.
  it('has quotes only in a home folder that needs them', () => {
    expect(entry()).not.toContain('"')
    expect(group(entry('/home/alex b'), 'Desktop Entry')['Exec']).toBe('env NO_CLEANUP=1 "TMPDIR=/home/alex b/.cache/xrnmail" "/home/alex b/Applications/xrnmail.AppImage" --appimage-extract-and-run %U')
  })

  it('opens New Message as an empty mail link, which is an empty draft, and no file', () => {
    expect(parseMailto('mailto:')).toEqual({ kind: 'new', to: '', cc: '', bcc: '', subject: '', text: '' })
    expect(filesIn(['mailto:'], '/home/alex')).toEqual([])
  })

  it('passes desktop-file-validate, where it is installed', () => {
    const validate = '/usr/bin/desktop-file-validate'
    if (!existsSync(validate)) return
    const folder = mkdtempSync(join(tmpdir(), 'xrnmail-entry-'))
    try {
      const file = join(folder, 'xrnmail.desktop')
      writeFileSync(file, entry())
      expect(execFileSync(validate, [file], { encoding: 'utf8' }).trim()).toBe('')
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
