import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hasActions, noticeArgs, Notices, serverName, systemRunner, type NoticeDeps, type Runner } from '../src/main/notifier'

const CAPABILITIES = "(['actions', 'body', 'body-markup', 'icon-static', 'persistence'],)\n"
const ref = { account: 'me@example.com', thread: 't1' }
const preview = { ...ref, from: 'Mai Tran', subject: 'Venue moved to the Harbour Room' }

/** A runner that runs nothing: it notes what would have been run, and answers as told. Never the
 *  real gdbus or notify-send, which would show a notice on the desktop running the tests. */
function fakeRunner(answer: (file: string, args: string[]) => Promise<string> = async () => CAPABILITIES, wlCopy = true) {
  const ran: [string, string[]][] = []
  const started: { file: string; args: string[]; say(output: string): void; fail(): void; stopped: boolean }[] = []
  const given: { file: string; args: string[]; input: string }[] = []
  const runner: Runner = {
    give: async (file, args, input) => {
      given.push({ file, args, input })
      if (!wlCopy) throw new Error('spawn wl-copy ENOENT')
    },
    run: (file, args) => {
      ran.push([file, args])
      return answer(file, args)
    },
    start: (file, args) => {
      let say: (output: string) => void = () => undefined
      let fail: () => void = () => undefined
      const ended = new Promise<string>((resolve, reject) => {
        say = resolve
        fail = () => reject(new Error('spawn notify-send ENOENT'))
      })
      const one = { file, args, say: (output: string) => say(output), fail: () => fail(), stopped: false }
      started.push(one)
      return { ended, stop: () => { one.stopped = true; fail() } }
    }
  }
  return { runner, ran, started, given }
}

function notices(runner: Runner, extra: Partial<NoticeDeps> = {}) {
  const deps = {
    runner,
    platform: 'linux',
    icon: '/opt/xrnmail/resources/app.asar.unpacked/resources/icon.png',
    chime: '/opt/xrnmail/resources/app.asar.unpacked/resources/new-mail.wav',
    sound: () => false,
    plain: vi.fn<NoticeDeps['plain']>(),
    plainSummary: vi.fn<NoticeDeps['plainSummary']>(),
    copy: vi.fn<NoticeDeps['copy']>(),
    act: vi.fn<NoticeDeps['act']>(),
    open: vi.fn<NoticeDeps['open']>(),
    openSummary: vi.fn<NoticeDeps['openSummary']>()
  }
  return { deps, notices: new Notices({ ...deps, ...extra }) }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('a notice for one new message, on Linux', () => {
  it('asks the server whether it shows actions, then shows Open, Archive and Mark read through notify-send', async () => {
    const { runner, ran, started } = fakeRunner()
    const { deps, notices: shown } = notices(runner)
    shown.landed(1, preview)
    await settle()
    expect(ran).toEqual([['gdbus', ['call', '--session', '--dest', 'org.freedesktop.Notifications', '--object-path', '/org/freedesktop/Notifications',
      '--method', 'org.freedesktop.Notifications.GetCapabilities']]])
    expect(started.map((s) => [s.file, s.args])).toEqual([['notify-send', [
      '--app-name=xrnmail', `--icon=${deps.icon}`, '--category=email.arrived', '--hint=string:desktop-entry:xrnmail',
      '--action=default=Open', '--action=archive=Archive', '--action=read=Mark read', '--', 'Mai Tran', 'Venue moved to the Harbour Room'
    ]]])
    expect(deps.plain).not.toHaveBeenCalled()
  })

  it('archives, marks read or opens the thread, as the button pressed says, and does nothing when dismissed', async () => {
    const { runner, started } = fakeRunner()
    const { deps, notices: shown } = notices(runner)
    for (let i = 0; i < 4; i++) shown.landed(1, { ...preview, thread: `t${i}` })
    await settle()
    started[0]?.say('archive\n')
    started[1]?.say('read\n')
    started[2]?.say('default\n')
    started[3]?.say('') // closed, or gone by itself
    await settle()
    expect(deps.act.mock.calls).toEqual([[{ account: ref.account, thread: 't0' }, 'archive'], [{ account: ref.account, thread: 't1' }, 'read']])
    expect(deps.open.mock.calls).toEqual([[{ account: ref.account, thread: 't2' }]])
  })

  it("has the sign-in code on a button first, which copies it marked sensitive and leaves the mail as it is", async () => {
    const { runner, started, given } = fakeRunner()
    const { deps, notices: shown } = notices(runner)
    shown.landed(1, { ...preview, code: '482913' })
    await settle()
    expect(started[0]?.args.filter((arg) => arg.startsWith('--action'))).toEqual(['--action=default=Open', '--action=copy=Copy 482913', '--action=archive=Archive', '--action=read=Mark read'])
    started[0]?.say('copy\n')
    await settle()
    // On its standard input: what a program is run with can be read by any other.
    expect(given).toEqual([{ file: 'wl-copy', args: ['--type', 'text/plain', '--sensitive'], input: '482913' }])
    expect([deps.copy, deps.act, deps.open].map((f) => f.mock.calls.length)).toEqual([0, 0, 0])
  })

  it("copies through Electron's clipboard where wl-copy can't", async () => {
    const { runner, started } = fakeRunner(undefined, false)
    const { deps, notices: shown } = notices(runner)
    shown.landed(1, { ...preview, code: '482913' })
    await settle()
    started[0]?.say('copy\n')
    await settle()
    expect(deps.copy).toHaveBeenCalledExactlyOnceWith('482913')
  })

  it('gives a program its input and hears whether it went well', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xrnmail-give-'))
    try {
      await systemRunner.give('tee', [join(dir, 'given')], '482913', 5_000)
      expect(readFileSync(join(dir, 'given'), 'utf8')).toBe('482913')
      await expect(systemRunner.give('false', [], '482913', 5_000)).rejects.toThrow('false ended with 1')
      await expect(systemRunner.give(join(dir, 'missing'), [], '482913', 5_000)).rejects.toThrow('ENOENT')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // A subject is a stranger's words: a notification server may read markup in the body, and a word
  // starting with a dash would otherwise be taken for one of notify-send's own switches.
  it('passes the subject as words, never as markup or a switch', () => {
    const args = noticeArgs({ ...preview, from: '--action=x=Pwn', subject: '<a href="https://claim.example/">-u critical & win</a>' }, '/icon.png')
    expect(args.slice(-3)).toEqual(['--', '--action=x=Pwn', '&lt;a href="https://claim.example/"&gt;-u critical &amp; win&lt;/a&gt;'])
    expect(noticeArgs({ ...preview, from: '', subject: '' }, '/icon.png').slice(-2)).toEqual(['xrnmail', 'No subject'])
  })

  it("keeps Electron's plain notice where the server shows no actions, or can't be asked", async () => {
    for (const answer of [async () => "(['body', 'body-markup'],)", async () => { throw new Error('spawn gdbus ENOENT') }]) {
      const { runner, started } = fakeRunner(answer)
      const { deps, notices: shown } = notices(runner)
      shown.landed(1, preview)
      await settle()
      expect(started).toEqual([])
      expect(deps.plain).toHaveBeenCalledTimes(1)
      deps.plain.mock.calls[0]?.[2]() // its click still opens the thread
      expect(deps.open).toHaveBeenCalledWith(ref)
    }
  })

  it('falls back to the plain notice when notify-send fails at once, and asks the server again next time', async () => {
    const { runner, ran, started } = fakeRunner()
    const { deps, notices: shown } = notices(runner)
    shown.landed(1, preview)
    await settle()
    started[0]?.fail()
    await settle()
    expect(deps.plain).toHaveBeenCalledTimes(1)
    shown.landed(1, preview)
    await settle()
    expect(ran).toHaveLength(2)
  })

  it('asks the server once in ten minutes', async () => {
    let now = 1_000_000
    const { runner, ran } = fakeRunner()
    const { notices: shown } = notices(runner, { now: () => now })
    shown.landed(1, preview)
    await settle()
    now += 9 * 60_000
    shown.landed(1, preview)
    await settle()
    expect(ran).toHaveLength(1)
    now += 2 * 60_000
    shown.landed(1, preview)
    await settle()
    expect(ran).toHaveLength(2)
  })

  // A server that keeps notices until they're dismissed would keep one waiting notify-send for each.
  it('keeps six at most waiting on a button, and none once the app quits', async () => {
    const { runner, started } = fakeRunner()
    const { deps, notices: shown } = notices(runner)
    for (let i = 0; i < 8; i++) shown.landed(1, preview)
    await settle()
    expect(started.map((s) => s.stopped)).toEqual([true, true, false, false, false, false, false, false])
    shown.stop()
    expect(started.every((s) => s.stopped)).toBe(true)
    await settle()
    expect(deps.plain).not.toHaveBeenCalled() // stopping isn't failing
  })
})

describe('notices with no buttons', () => {
  it('are plain for several messages at once, a Summary, and anywhere but Linux', async () => {
    const { runner, ran, started } = fakeRunner()
    const { deps, notices: shown } = notices(runner)
    shown.landed(3)
    shown.summarized(4, ['Weekly Digest'])
    await settle()
    expect([ran, started]).toEqual([[], []])
    expect(deps.plain.mock.calls[0]?.slice(0, 2)).toEqual([3, undefined])
    deps.plainSummary.mock.calls[0]?.[2]()
    expect(deps.openSummary).toHaveBeenCalled()
    const elsewhere = notices(fakeRunner().runner, { platform: 'darwin' })
    elsewhere.notices.landed(1, preview)
    expect(elsewhere.deps.plain).toHaveBeenCalledTimes(1)
  })

  it('reads the server\'s capabilities as gdbus prints them', () => {
    expect(hasActions(CAPABILITIES)).toBe(true)
    expect(hasActions("(['body', 'body-hyperlinks'],)")).toBe(false)
    expect(hasActions("(['action-icons'],)")).toBe(false)
  })

  it('reads the server\'s name as gdbus prints it', () => {
    expect(serverName("('quickshell', 'quickshell', '', '1.2')\n")).toBe('quickshell')
    expect(serverName("('SwayNotificationCenter', 'ErikReider', '0.10', '1.2')")).toBe('SwayNotificationCenter')
    expect(serverName('')).toBe('')
  })
})

describe('new mail while the phone is the one in use', () => {
  const yes = async (): Promise<boolean> => true
  const no = async (): Promise<boolean> => false

  it('is shown with its buttons, low and with no sound, the server asked for none of its own', async () => {
    const { runner, ran, started } = fakeRunner()
    const { deps, notices: shown } = notices(runner, { sound: () => true, quiet: yes })
    shown.landed(1, preview)
    await settle()
    expect(started.map((s) => s.args)).toEqual([noticeArgs(preview, deps.icon, true)])
    expect(started[0]?.args.slice(0, 2)).toEqual(['--urgency=low', '--hint=boolean:suppress-sound:true'])
    expect(started[0]?.args.slice(2)).toEqual(noticeArgs(preview, deps.icon))
    expect(ran.map(([file]) => file)).toEqual(['gdbus']) // and no chime
  })

  it("is Electron's silent notice for several messages, and where there are no buttons", async () => {
    const { runner, ran } = fakeRunner(async () => "(['body'],)")
    const { deps, notices: shown } = notices(runner, { sound: () => true, quiet: yes })
    shown.landed(3)
    shown.landed(1, preview)
    await settle()
    expect(deps.plain.mock.calls.map((call) => [call[0], call[3]])).toEqual([[3, true], [1, true]])
    expect(ran.filter(([file]) => file !== 'gdbus')).toEqual([])
  })

  it('is an ordinary notice when the phone is put down, or that fails: never none', async () => {
    for (const quiet of [no, async () => { throw new Error('no answer') }, () => false as const]) {
      const { runner, ran } = fakeRunner()
      const { deps, notices: shown } = notices(runner, { sound: () => true, quiet })
      shown.landed(3)
      await settle()
      expect(deps.plain.mock.calls.map((call) => [call[0], call[3]])).toEqual([[3, false]])
      expect(ran.map(([file]) => file)).toContain('pw-play')
    }
  })

  it("holds nothing up while it asks, and a Summary or a thread back from its snooze doesn't ask", async () => {
    const quiet = vi.fn(() => new Promise<boolean>(() => undefined)) // never answers
    const { runner } = fakeRunner()
    const { deps, notices: shown } = notices(runner, { quiet })
    shown.landed(3)
    expect(quiet).toHaveBeenCalledTimes(1)
    shown.landed(2, undefined, true)
    shown.summarized(4, ['Weekly Digest'])
    expect(quiet).toHaveBeenCalledTimes(1)
    expect(deps.plain.mock.calls.map((call) => [call[0], call[3]])).toEqual([[2, false]])
    expect(deps.plainSummary).toHaveBeenCalledTimes(1)
  })
})

describe('new mail in the quiet hours', () => {
  it('is shown, low and with no sound, without asking the phone; a reminder coming back still rings', async () => {
    const quiet = vi.fn(async () => false)
    const { runner, ran } = fakeRunner(async () => "(['body'],)")
    const { deps, notices: shown } = notices(runner, { sound: () => true, quiet, quietHours: () => true })
    shown.landed(3)
    await settle()
    expect(quiet).not.toHaveBeenCalled()
    expect(deps.plain.mock.calls.map((call) => [call[0], call[3]])).toEqual([[3, true]])
    expect(ran.map(([file]) => file)).not.toContain('pw-play')
    shown.landed(1, undefined, true)
    await settle()
    expect(deps.plain.mock.calls.map((call) => [call[0], call[3]])).toEqual([[3, true], [1, false]])
    expect(ran.map(([file]) => file)).toContain('pw-play')
  })
})

// Woken at night, the laptop rang for a Summary whose time had been hours before.
describe('a Summary in the quiet hours', () => {
  it('rings at its own time, and is shown with no sound when it was found late', async () => {
    const { runner, ran } = fakeRunner()
    const { deps, notices: shown } = notices(runner, { sound: () => true, quietHours: () => true })
    shown.summarized(4, ['Weekly Digest'], true)
    await settle()
    expect(ran.map(([file]) => file)).not.toContain('pw-play')
    shown.summarized(4, ['Weekly Digest'])
    await settle()
    expect(ran.map(([file]) => file)).toContain('pw-play')
    expect(deps.plainSummary.mock.calls.map((call) => call[3])).toEqual([true, false])
  })

  it('found late by day, it rings as ever', async () => {
    const { runner, ran } = fakeRunner()
    const { notices: shown } = notices(runner, { sound: () => true, quietHours: () => false })
    shown.summarized(4, ['Weekly Digest'], true)
    await settle()
    expect(ran.map(([file]) => file)).toContain('pw-play')
  })
})

describe('the sound', () => {
  const players = (ran: [string, string[]][]): [string, string[]][] => ran.filter(([file]) => file !== 'gdbus')

  it('is off unless Settings turn it on', async () => {
    const { runner, ran } = fakeRunner()
    const { notices: shown } = notices(runner)
    shown.landed(1, preview)
    shown.landed(5)
    shown.summarized(2, ['Weekly Digest'])
    await settle()
    expect(players(ran)).toEqual([])
  })

  it('plays through PipeWire, or PulseAudio where that fails', async () => {
    const { runner, ran } = fakeRunner(async (file) => {
      if (file === 'pw-play') throw new Error('spawn pw-play ENOENT')
      return CAPABILITIES
    })
    const { deps, notices: shown } = notices(runner, { sound: () => true })
    shown.landed(1, preview)
    await settle()
    const chime = [deps.icon.replace('icon.png', 'new-mail.wav')]
    expect(players(ran)).toEqual([['pw-play', chime], ['paplay', chime]])
  })

  // Waking with three accounts played three chimes on top of each other.
  it('plays once for notices that come together, and again for the next', async () => {
    let now = 1_000_000
    const { runner, ran } = fakeRunner()
    const { deps, notices: shown } = notices(runner, { sound: () => true, now: () => now })
    const played = (): number => players(ran).filter(([file]) => file === 'pw-play').length
    shown.landed(1, preview)
    now += 700
    shown.landed(5)
    shown.summarized(2, ['Weekly Digest'])
    await settle()
    expect(played()).toBe(1)
    expect(deps.plain).toHaveBeenCalledTimes(1)
    expect(deps.plainSummary).toHaveBeenCalledTimes(1)
    now += 3_000
    shown.landed(5)
    await settle()
    expect(played()).toBe(2)
  })

  // The chime went through pw-play whatever the notification server was doing: with the desktop's
  // notifications silenced (Do Not Disturb), new mail still sounded.
  it('keeps quiet while the notification server is told to, and asks it each time', async () => {
    let dnd = 'on'
    const { runner, ran } = fakeRunner(async (file, args) => {
      if (args.includes('org.freedesktop.Notifications.GetServerInformation')) return "('quickshell', 'quickshell', '', '1.2')\n"
      if (file === 'omarchy-shell') return `${dnd}\n`
      return CAPABILITIES
    })
    const { deps, notices: shown } = notices(runner, { sound: () => true })
    shown.landed(1, preview)
    shown.landed(5)
    shown.summarized(2, ['Weekly Digest'])
    await settle()
    expect(players(ran).filter(([file]) => file !== 'omarchy-shell')).toEqual([])
    dnd = 'off'
    shown.landed(5)
    await settle()
    expect(players(ran).filter(([file]) => file !== 'omarchy-shell')).toEqual([['pw-play', [deps.chime]]])
    expect(ran.filter(([file]) => file === 'omarchy-shell')).toEqual(Array(4).fill(['omarchy-shell', ['notifications', 'isDnd']]))
  })

  it('asks each notification server the way it answers', async () => {
    const servers: [string, string, string, string][] = [
      ['mako', 'makoctl', 'default\ndo-not-disturb\n', 'default\n'],
      ['dunst', 'dunstctl', 'true\n', 'false\n'],
      ['SwayNotificationCenter', 'swaync-client', 'true\n', 'false\n']
    ]
    for (const [name, program, quiet, loud] of servers) {
      let answer = quiet
      const { runner, ran } = fakeRunner(async (file, args) => {
        if (args.includes('org.freedesktop.Notifications.GetServerInformation')) return `('${name}', 'someone', '1.0', '1.2')\n`
        if (file === program) return answer
        return CAPABILITIES
      })
      const { notices: shown } = notices(runner, { sound: () => true })
      shown.landed(5)
      await settle()
      answer = loud
      shown.landed(5)
      await settle()
      expect(players(ran).filter(([file]) => file === 'pw-play'), name).toHaveLength(1)
    }
  })

  it('plays where the server is one it doesn\'t know, or can\'t say', async () => {
    for (const information of ["('Plasma', 'KDE', '6.3', '1.2')\n", null]) {
      const { runner, ran } = fakeRunner(async (_file, args) => {
        if (args.includes('org.freedesktop.Notifications.GetServerInformation')) {
          if (information === null) throw new Error('no server')
          return information
        }
        return CAPABILITIES
      })
      const { notices: shown } = notices(runner, { sound: () => true })
      shown.landed(5)
      await settle()
      expect(players(ran)).toHaveLength(1)
    }
    const { runner, ran } = fakeRunner(async (file, args) => {
      if (args.includes('org.freedesktop.Notifications.GetServerInformation')) return "('quickshell', 'quickshell', '', '1.2')\n"
      if (file === 'omarchy-shell') throw new Error('spawn omarchy-shell ENOENT')
      return CAPABILITIES
    })
    const { notices: shown } = notices(runner, { sound: () => true })
    shown.landed(5)
    await settle()
    expect(players(ran).filter(([file]) => file === 'pw-play')).toHaveLength(1)
  })

  it('is new-mail.wav: a short mono WAV made here', async () => {
    const { readFileSync } = await import('node:fs')
    const wav = readFileSync(new URL('../resources/new-mail.wav', import.meta.url))
    expect([wav.toString('ascii', 0, 4), wav.toString('ascii', 8, 12), wav.readUInt16LE(20), wav.readUInt16LE(22)]).toEqual(['RIFF', 'WAVE', 1, 1])
    const seconds = wav.readUInt32LE(40) / wav.readUInt32LE(28)
    expect(seconds).toBeLessThan(1)
    expect(wav.length).toBeLessThan(64 * 1024)
  })
})
