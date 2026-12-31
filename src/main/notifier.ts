import { execFile, spawn, type ChildProcess } from 'node:child_process'
import type { ThreadRef } from '@shared/types'

/**
 * New-mail notices on Linux with Archive and Mark read on them (and Copy, for a sign-in code), and the sound. Electron's Notification
 * has no actions on Linux, so a notice for one message goes to the desktop's notification server
 * through notify-send, which waits on the bus for the button pressed and says which. It's the one
 * connection that asked, so servers that tell only that connection (dunst, Plasma) are heard as well
 * as those that tell everyone (mako, Quickshell). The server is asked first, over gdbus, whether it
 * shows actions at all. Anything else, and any desktop where these can't be run, keeps Electron's
 * notice as before. Nothing here runs through a shell: the words are a stranger's.
 */

/** Programs run without a shell. */
export interface Runner {
  /** Runs [file] to its end, [ms] at most: what it wrote, or a rejection. */
  run(file: string, args: string[], ms: number): Promise<string>
  /** Starts [file] and leaves it running: what it wrote once it ends, and a way to end it first. */
  start(file: string, args: string[]): { ended: Promise<string>; stop(): void }
  /** Runs [file] with [input] on its standard input, and nothing read back: it may leave a program of
   *  its own behind. Rejects if it couldn't, or said it hadn't. */
  give(file: string, args: string[], input: string, ms: number): Promise<void>
}

export interface Preview extends ThreadRef {
  from: string
  subject: string
  /** The sign-in code in it, for a button that copies it. */
  code?: string
}

export interface NoticeDeps {
  runner: Runner
  platform: string
  /** The app's icon, as a file the notification server can read. */
  icon: string
  /** The chime, as a file a player can read. */
  chime: string
  /** Whether new mail makes a sound (Settings, Notifications). */
  sound(): boolean
  /** Whether new mail is shown without a sound just now, the phone being the one in use: false at
   *  once, or an answer that never fails and is never long in coming. Not given, it never is. */
  quiet?(): false | Promise<boolean>
  /** Inside the quiet hours chosen in Settings: notices come without a sound, as the phone's do. */
  quietHours?(): boolean
  /** Electron's notice, as there always was: for several messages, or where actions can't be had. */
  plain(count: number, preview: Preview | undefined, open: () => void, quiet: boolean): void
  /** Electron's notice for a Summary that landed. */
  plainSummary(count: number, senders: string[], open: () => void, quiet: boolean): void
  /** Archive or Mark read, as the thread's own buttons do. */
  act(ref: ThreadRef, action: 'archive' | 'read'): void
  /** Electron's clipboard, for a desktop without wl-copy. */
  copy(text: string): void
  /** The window, with the thread open when there's one. */
  open(ref?: ThreadRef): void
  openSummary(): void
  now?: () => number
}

const NOTIFY_SEND = 'notify-send'
const GDBUS = 'gdbus'
/** wl-clipboard's: it needs no window in front, which Electron's own does on Wayland, and it can mark
 *  what it copies as sensitive, so clipboard histories leave it out. */
const WL_COPY = 'wl-copy'
/** How long a capabilities answer is trusted: the server can be restarted, or swapped for another. */
const CAPABILITIES_MS = 10 * 60_000
const ASK_MS = 2_000
/** A notice that failed this soon was never shown, so Electron's goes up in its place. */
const FAILED_AT_ONCE_MS = 1_500
/** A chime is 0.8 s: one sooner than this after another would play on top of it, or run on from it. */
const CHIME_AGAIN_MS = 3_000
/** Notices waiting on a button at once: a server that keeps them until they're dismissed would
 *  otherwise keep one waiting program for each. The oldest stops waiting. */
const MOST_WAITING = 6

const MARKUP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }
/** A notification server may read the body as markup (mako and Quickshell's do, links and all), and a
 *  subject is a stranger's words. The title is always plain text. */
export const asText = (text: string): string => text.replace(/[&<>]/g, (c) => MARKUP[c] ?? c)

/** What notify-send is run with for one message: Open (a click on the notice), Copy with the code
 *  on it if there is one, Archive and Mark read,
 *  and the words after `--`, so a subject starting with a dash is still words. A [quiet] one asks the
 *  server for no sound of its own. */
export function noticeArgs(preview: Preview, icon: string, quiet = false): string[] {
  return [
    ...(quiet ? ['--urgency=low', '--hint=boolean:suppress-sound:true'] : []),
    '--app-name=xrnmail', `--icon=${icon}`, '--category=email.arrived', '--hint=string:desktop-entry:xrnmail',
    '--action=default=Open', ...(preview.code ? [`--action=copy=Copy ${preview.code}`] : []), '--action=archive=Archive', '--action=read=Mark read',
    '--', preview.from || 'xrnmail', asText(preview.subject || 'No subject')
  ]
}

/** Whether the server's answer to GetCapabilities, `(['actions', 'body', …],)`, has actions. */
export const hasActions = (answer: string): boolean => /'actions'/.test(answer)

/** The server's name from its answer to GetServerInformation, `('mako', 'emersion', '1.9', '1.2')`. */
export const serverName = (answer: string): string => /^\('([^']*)'/.exec(answer.trim())?.[1] ?? ''

/** How each notification server, by the name it gives, says whether it's been told to keep quiet (Do
 *  Not Disturb): a program to ask, and what its answer means. The notices themselves are the
 *  server's to hold back, but the chime is played here, so it asks first. */
const QUIET: Record<string, { file: string; args: string[]; quiet(answer: string): boolean }> = {
  // Omarchy's shell.
  quickshell: { file: 'omarchy-shell', args: ['notifications', 'isDnd'], quiet: (answer) => answer.trim() === 'on' },
  mako: { file: 'makoctl', args: ['mode'], quiet: (answer) => /^do-not-disturb$/m.test(answer) },
  dunst: { file: 'dunstctl', args: ['is-paused'], quiet: (answer) => answer.trim() === 'true' },
  SwayNotificationCenter: { file: 'swaync-client', args: ['--get-dnd'], quiet: (answer) => answer.trim() === 'true' }
}

export class Notices {
  private capabilities: { at: number; actions: boolean } | null = null
  private server: { at: number; name: Promise<string> } | null = null
  private waiting: { stop(): void }[] = []

  constructor(private readonly deps: NoticeDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  /** New mail: one message's notice has Archive and Mark read where the desktop shows them. With [back],
   *  a thread came back from its snooze or its reminder: asked for at this time, so it's never quiet. */
  landed(count: number, preview?: Preview, back = false): void {
    if (!back && this.deps.quietHours?.()) return this.tell(count, preview, true)
    const quiet = (!back && this.deps.quiet?.()) || false
    if (quiet) void quiet.catch(() => false).then((yes) => this.tell(count, preview, yes))
    else this.tell(count, preview, false)
  }

  private tell(count: number, preview: Preview | undefined, quiet: boolean): void {
    if (!quiet) this.ring()
    const open = (): void => this.deps.open(preview && { account: preview.account, thread: preview.thread })
    if (!preview || count !== 1 || this.deps.platform !== 'linux') return this.deps.plain(count, preview, open, quiet)
    void this.withActions().then((yes) => {
      if (!yes) return this.deps.plain(count, preview, open, quiet)
      this.show(preview, quiet, () => this.deps.plain(count, preview, open, quiet))
    })
  }

  /** A Summary comes at the time that was asked for, so it's never quiet, unless it's [late]: found
   *  after its time, which can be any time the laptop wakes. */
  summarized(count: number, senders: string[], late = false): void {
    const quiet = late && this.deps.quietHours?.() === true
    if (!quiet) this.ring()
    this.deps.plainSummary(count, senders, () => this.deps.openSummary(), quiet)
  }

  /** No more waiting on buttons: the app is going. A notice still up stays, and does nothing. */
  stop(): void {
    for (const each of this.waiting.splice(0)) each.stop()
  }

  private rangAt = -Infinity

  /** One chime for notices that come together: after a sleep each account is read at once, and tells
   *  of its own. */
  private ring(): void {
    if (!this.deps.sound() || this.deps.platform !== 'linux') return
    void this.keepingQuiet().then((quiet) => {
      const since = this.now() - this.rangAt
      if (quiet || (since >= 0 && since < CHIME_AGAIN_MS)) return
      this.rangAt = this.now()
      // PipeWire's player, or PulseAudio's where that's what there is.
      return this.deps.runner.run('pw-play', [this.deps.chime], 5_000).catch(() =>
        this.deps.runner.run('paplay', [this.deps.chime], 5_000))
    }).catch(() => undefined)
  }

  /** Whether the notification server has been told to keep quiet, asked each time: it's switched by
   *  hand. A server that isn't known here, or can't be asked, isn't keeping quiet. */
  private async keepingQuiet(): Promise<boolean> {
    const asking = QUIET[await this.serverName()]
    if (!asking) return false
    try {
      return asking.quiet(await this.deps.runner.run(asking.file, asking.args, ASK_MS))
    } catch {
      return false
    }
  }

  /** Which notification server is running, asked again once the last answer is old. */
  private serverName(): Promise<string> {
    const known = this.server
    if (known && this.now() - known.at < CAPABILITIES_MS) return known.name
    const name = this.deps.runner.run(GDBUS, [
      'call', '--session', '--dest', 'org.freedesktop.Notifications', '--object-path', '/org/freedesktop/Notifications',
      '--method', 'org.freedesktop.Notifications.GetServerInformation'
    ], ASK_MS).then(serverName, () => '')
    this.server = { at: this.now(), name }
    return name
  }

  /** Whether the server shows actions, asked again once the last answer is old. */
  private async withActions(): Promise<boolean> {
    const known = this.capabilities
    if (known && this.now() - known.at < CAPABILITIES_MS) return known.actions
    let actions = false
    try {
      const answer = await this.deps.runner.run(GDBUS, [
        'call', '--session', '--dest', 'org.freedesktop.Notifications', '--object-path', '/org/freedesktop/Notifications',
        '--method', 'org.freedesktop.Notifications.GetCapabilities'
      ], ASK_MS)
      actions = hasActions(answer)
    } catch {
      actions = false // no gdbus, or no server answering: Electron's notice, as before
    }
    this.capabilities = { at: this.now(), actions }
    return actions
  }

  /** The code goes in on standard input: a program's arguments can be read by any other. */
  private copy(code: string): void {
    this.deps.runner.give(WL_COPY, ['--type', 'text/plain', '--sensitive'], code, ASK_MS).catch(() => this.deps.copy(code))
  }

  private show(preview: Preview, quiet: boolean, instead: () => void): void {
    const started = this.now()
    const ref = { account: preview.account, thread: preview.thread }
    const running = this.deps.runner.start(NOTIFY_SEND, noticeArgs(preview, this.deps.icon, quiet))
    let stopped = false
    const notice = { stop: () => { stopped = true; running.stop() } }
    this.waiting.push(notice)
    while (this.waiting.length > MOST_WAITING) this.waiting.shift()?.stop()
    running.ended.then((said) => {
      const chosen = said.trim().split('\n').at(-1)
      if (chosen === 'archive' || chosen === 'read') this.deps.act(ref, chosen)
      else if (chosen === 'copy' && preview.code) this.copy(preview.code)
      else if (chosen === 'default') this.deps.open(ref)
    }, () => {
      if (stopped) return
      // It didn't get as far as showing anything: no notify-send, or one too old for actions.
      this.capabilities = null
      if (this.now() - started < FAILED_AT_ONCE_MS) instead()
    }).finally(() => {
      this.waiting = this.waiting.filter((each) => each !== notice)
    })
  }
}

/** The system's own programs, run without a shell, with nothing of the app's environment they
 *  don't need changed. */
export const systemRunner: Runner = {
  run: (file, args, ms) => new Promise((resolve, reject) => {
    execFile(file, args, { timeout: ms, maxBuffer: 64 * 1024, windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(String(stdout))))
  }),
  start: (file, args) => {
    let child: ChildProcess | null = null
    const ended = new Promise<string>((resolve, reject) => {
      child = execFile(file, args, { maxBuffer: 64 * 1024, windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(String(stdout))))
    })
    return { ended, stop: () => void child?.kill() }
  },
  give: (file, args, input, ms) => new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ['pipe', 'ignore', 'ignore'], timeout: ms, windowsHide: true })
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${file} ended with ${code}`))))
    child.stdin.on('error', () => undefined) // it ended without reading it, which its exit says
    child.stdin.end(input)
  })
}
