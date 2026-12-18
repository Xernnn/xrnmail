import { app, BrowserWindow, clipboard, dialog, Menu, nativeImage, nativeTheme, powerMonitor, protocol, screen, session, shell, WebContentsView, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { promises as dns } from 'node:dns'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net'
import { basename, join } from 'node:path'
import type {
  AccountConfig, AppCommand, AssistantSection, DraftEdit, DraftStart, ListQuery, MailAction, NewAccount, Quote, Rsvp, SenderList, Server, ThreadRef
} from '@shared/types'
import { cleanRule } from '@shared/rules'
import { soloKey, soloQuery, type Solo } from '@shared/solo'
import { allInboxesUnread, SENDER_LISTS } from '@shared/types'
import { inQuietHours } from '@shared/quiet'
import { batchSettings, number, profile, summarySettings, text, texts } from './checks'
import { parseMailto } from './compose'
import { addContextMenu, appMenu, AppTray, notify, notifySummary, ownCommand, resourceFile, setStartAtLogin, setUpSpelling, startedHidden } from './desktop'
import { DraftFiles } from './draft-files'
import { watchNetwork } from './network'
import { laptopInUse } from './in-use'
import { Notices, systemRunner } from './notifier'
import { Presence } from './presence'
import { passwordStoreSwitch } from './password-store'
import { filesIn, letterDetail, letterDetails, Letters, letterView } from './letters'
import { installed, launcherFolders, mailLinks, useForMailLinks, type Run } from './mail-links'
import { Parser } from './parser'
import readMail from './parse-worker?nodeWorker'
import { Avatars, pictureSize, sniff, webSources, type Picture, type PictureSources } from './avatars'
import { appLinkIn, AppLinks } from './app-links'
import { allowImages, devServerUrl, handle, handleFrom, lockDownContents, lockDownNetwork } from './guard'
import { openAttachment, xdgFiletype } from './opening'
import { LOOK_PARTITION, LOOK_SCHEME, lookToken, lookType, lookUrl, Looks } from './look'
import { genericUserAgent, isSafeExternalUrl, safeFileName } from './safe-url'
import { attachmentsOf } from './parse'
import { KeyringSecrets, MemorySecrets, type Secrets } from './secrets'
import { SmtpSender } from './sender'
import { background, MailService, type DomainRecords, type Login } from './service'
import { ADDRESS_ATTEMPT_MS, ImapSource, ImapWatcher, type ImapConfig } from './source'
import { Store } from './store'
import { SyncLog } from './sync-log'
import { ImapWriter } from './writer'

const SYNC_MS = 3 * 60_000 // what's missed while the inbox is being watched, and the rest of the account
const TICK_MS = 3_000 // also how late a message can leave after its Undo ends
/** Coming back to the window checks for mail, unless that happened just now. */
const FOCUS_SYNC_MS = 60_000
/** Closing shouldn't hang on a server that has stopped answering. */
const FINISH_WAIT_MS = 8_000
const WINDOW_KEY = 'window'

// The UI tests run the unpackaged build on a throwaway profile with a fake Gmail. An installed
// build ignores all of these, so nothing in the environment can redirect its mail or passwords.
const test = app.isPackaged ? {} : process.env
if (test['XRNMAIL_DATA']) app.setPath('userData', test['XRNMAIL_DATA'])

// A debugging port would let any program running as this user read the window.
const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'inspect', 'inspect-brk']
if (app.isPackaged && DEBUG_SWITCHES.some((name) => app.commandLine.hasSwitch(name))) app.exit(1)

// Save passwords to the system keyring on desktops Electron doesn't recognise (Hyprland and
// other Wayland compositors), where it would otherwise fall back to basic_text and refuse.
const passwordStore = passwordStoreSwitch(process.platform, process.env.XDG_CURRENT_DESKTOP, (s) => app.commandLine.hasSwitch(s))
if (passwordStore) app.commandLine.appendSwitch('password-store', passwordStore)

// The same patience for everything else this side opens, signing in to Microsoft and fetching
// pictures among them: they go through fetch, which tries addresses the way IMAP's sockets do.
setDefaultAutoSelectFamilyAttemptTimeout(ADDRESS_ATTEMPT_MS)

if (!app.requestSingleInstanceLock()) app.quit()

// Before any window or session exists, so nothing is ever fetched with Electron's own.
app.userAgentFallback = genericUserAgent(process.versions.chrome)

let window: BrowserWindow | null = null
let mail: MailService | null = null
/** Messages opened from files, while their windows are open. */
let letters: Letters | null = null
let tray: AppTray | null = null
let changeTimer: NodeJS.Timeout | null = null
/** Set once the app is really going, as opposed to the window closing to the tray. */
let quitting = false
/** Set once the store is closed on the way out: nothing refreshes after that. */
let closed = false

/** Many changes in a burst make one refresh. */
function tellPage(): void {
  if (changeTimer || closed) return
  changeTimer = setTimeout(() => {
    changeTimer = null
    for (const shown of [window, ...solos.values()]) if (shown && !shown.isDestroyed()) shown.webContents.send('changed')
    const unread = allInboxesUnread(mail?.accounts() ?? [])
    tray?.show(unread)
    app.setBadgeCount(unread)
  }, 150)
}

/** A command from the menu goes to the window it was given in when that window does it for itself;
 *  the rest is the main window's, which comes forward for it if it was asked from another. */
const tellCommand = (command: AppCommand, from?: Electron.BaseWindow): void => {
  const solo = [...solos.values()].find((shown) => shown === from && !shown.isDestroyed())
  if (solo && ownCommand(command)) return solo.webContents.send('command', command)
  if (solo) showWindow()
  window?.webContents.send('command', command)
}

/** Where a connection goes. The tests point every account at their fakes, in the clear. */
function connection(server: Server, fake: string | undefined, account: AccountConfig, login: Login): ImapConfig {
  const [host = '', port = ''] = (fake ?? '').split(':')
  const target = fake ? { host, port: Number(port), security: 'none' as const } : server
  return { ...target, user: account.user, secret: login.secret, accessToken: login.accessToken }
}

const imapConfig = (account: AccountConfig, login: Login): ImapConfig => connection(account.imap, test['XRNMAIL_IMAP'], account, login)
const smtpConfig = (account: AccountConfig, login: Login): ImapConfig => connection(account.smtp, test['XRNMAIL_SMTP'], account, login)

const domainRecords: DomainRecords = {
  mx: async (domain) => (await dns.resolveMx(domain)).sort((a, b) => a.priority - b.priority).map((r) => r.exchange),
  srv: async (name) => {
    try {
      const best = (await dns.resolveSrv(name)).sort((a, b) => a.priority - b.priority)[0]
      return best && best.name !== '.' ? { name: best.name, port: best.port } : null
    } catch {
      return null
    }
  }
}

/** A domain's TXT records, each joined from its parts. A name with none answers none. */
async function txt(name: string): Promise<string[]> {
  try {
    return (await dns.resolveTxt(name)).map((parts) => parts.join(''))
  } catch (e) {
    if (['ENOTFOUND', 'ENODATA', 'NXDOMAIN'].includes((e as { code?: string }).code ?? '')) return []
    throw e
  }
}

/** Every address a name resolves to. */
async function addressesOf(host: string): Promise<string[]> {
  return (await dns.lookup(host, { all: true })).map((found) => found.address)
}

/** The UI tests' DNS for the names XRNMAIL_ADDRESSES lists: each lookup takes the next answer, and
 *  the last one stays, as a name that answers one address and then another would. */
function testAddresses(spec: string): (host: string) => Promise<string[]> {
  const answers = JSON.parse(spec) as Record<string, string[][]>
  return async (host) => {
    const left = answers[host]
    if (!left) return addressesOf(host)
    return (left.length > 1 ? left.shift() : left[0]) ?? []
  }
}

/** The UI tests' faces, from the files XRNMAIL_PICTURES names, so no test reaches the network. Each
 *  lookup is noted where a test can read it. */
function testSources(spec: string): PictureSources {
  const files = JSON.parse(spec) as Record<string, string>
  const asked: string[] = []
  Object.assign(globalThis, { pictureLookups: asked, faceAsks: [] })
  const read = async (key: string): Promise<Picture | null> => {
    asked.push(key)
    const file = files[key]
    if (!file) return null
    const bytes = readFileSync(file)
    const type = sniff(bytes, true)
    return type ? { type, bytes } : null
  }
  return { photo: (address) => read(`photo:${address}`), logo: (domain) => read(`logo:${domain}`) }
}

/** PNG and JPEG are drawn again here, by Chromium's own decoder: smaller, and with nothing in them
 *  but pixels. One it can't read is no picture. The other kinds are left for the page's <img>. */
function redraw(picture: Picture, side = 128, square = false, most = MOST_LOOKED_UP): Picture | null {
  if (picture.type !== 'image/png' && picture.type !== 'image/jpeg') return picture
  // Measured first: a stranger's picture is drawn only if its header says a size worth drawing.
  const measured = pictureSize(picture.bytes)
  if (!measured || measured.width === 0 || measured.height === 0 || measured.width * measured.height > most) return null
  let image = nativeImage.createFromBuffer(picture.bytes)
  if (image.isEmpty()) return null
  const { width, height } = image.getSize()
  if (square && width !== height) {
    const edge = Math.min(width, height)
    image = image.crop({ x: Math.floor((width - edge) / 2), y: Math.floor((height - edge) / 2), width: edge, height: edge })
  }
  const size = image.getSize()
  if (size.width > side || size.height > side) image = image.resize(size.width >= size.height ? { width: side, quality: 'best' } : { height: side, quality: 'best' })
  return { type: 'image/png', bytes: image.toPNG() }
}

/** A chosen photo can be large, but not this large. */
const MOST_CHOSEN = 10 * 1024 * 1024
/** The most pixels a picture may have to be drawn: one looked up is a face, 96 pixels asked for;
 *  one chosen can be a phone camera's. */
const MOST_LOOKED_UP = 2048 * 2048
const MOST_CHOSEN_PIXELS = 12_000 * 9_000

/** Something new was found; with [again], Faces was turned off or on, and every face is asked anew. */
const tellFaces = (again = false): void => {
  for (const shown of [window, ...solos.values()]) if (shown && !shown.isDestroyed()) shown.webContents.send('faces', again)
}

function bringForward(shown: BrowserWindow | null): void {
  if (shown?.isMinimized()) shown.restore()
  shown?.show()
  shown?.focus()
}

const showWindow = (): void => bringForward(window)

/** A file dialog belongs to the window that asked, which is the one in front. */
const dialogParent = (): BrowserWindow | null => BrowserWindow.getFocusedWindow() ?? window

/** A draft for a mail address, opened in the composer for the person to read. */
async function composeTo(url: string): Promise<void> {
  if (!mail) return
  window?.webContents.send('compose', await mail.startDraft(parseMailto(url)))
  showWindow()
}

const MAILTO = /^mailto:/i
const mailtoIn = (argv: string[]): string | undefined => argv.find((arg) => MAILTO.test(arg))

/** `xrnmail:` links, opened in the main window (app-links.ts). */
const appLinks = new AppLinks((ref) => mail?.hasThread(ref) ?? false, () => window?.webContents.send('link'))

/** Each .eml file named, read-only in a window of its own; one that can't be read says why there. */
function openFiles(paths: string[]): void {
  for (const path of paths) {
    if (!letters) return
    const opened = letters
    opened.read(path).then((letter) => letter.token, (e: unknown) => opened.failure(e instanceof Error && !('code' in e) ? e.message : "That file couldn't be read."))
      .then((file) => showSolo({ kind: 'file', file }))
      .catch(() => undefined) // too many windows open already
  }
}

/** What runs xdg-mime for Settings' mail links. The UI tests' never runs it: it answers as the system
 *  would, starting from XRNMAIL_MAILTO, and notes what was asked where a test can read it. */
function mimeRunner(): Run {
  if (!test['XRNMAIL_DATA']) return (file, args) => systemRunner.run(file, args, 5_000)
  let handler = test['XRNMAIL_MAILTO'] ?? ''
  const asked: string[][] = []
  Object.assign(globalThis, { mimeAsked: asked })
  return async (file, args) => {
    asked.push([file, ...args])
    if (args[0] === 'default') handler = args[1] ?? ''
    return args[0] === 'query' ? `${handler}\n` : ''
  }
}

/** A message's attachment, whole: from a file opened here, or fetched for one kept here. */
async function attachmentFor(service: MailService, id: number, index: number): Promise<{ name: string; content: Buffer }> {
  const letter = letters?.byId(id)
  if (!letter) return service.attachment(id, index)
  const found = (await attachmentsOf(letter.source))[index]
  if (!found) throw new Error("That attachment isn't in the message.")
  return found
}

/** A message as it came, every byte: a file opened here is its own. */
async function originalFor(service: MailService, id: number): Promise<{ name: string; bytes: Buffer }> {
  const letter = letters?.byId(id)
  return letter ? { name: `${letter.mail.subject.trim() || 'Message'}.eml`, bytes: letter.source } : service.original(id)
}

const MAX_BODY = 8 * 1024 * 1024
const MAX_DROP = 26 * 1024 * 1024
/** Tracking and sign-in links can run past 8 KB; this is well inside what one argument to the
 *  program that opens it may be (128 KB). */
const MAX_LINK = 64 * 1024

/** How much of a message's source View original shows; Save as .eml keeps all of it. */
const ORIGINAL_SHOWN = 2 * 1024 * 1024

const SCOPED = ['starred', 'pinned', 'snoozed', 'reminders', 'sent', 'all', 'archive', 'trash', 'spam', 'unread', 'attachments', 'today', 'recent', 'summary', 'newSenders'] as const
const SECTIONS: AssistantSection[] = ['packages', 'travel', 'money', 'events']

function listQuery(value: unknown): ListQuery {
  const q = (value ?? {}) as Record<string, unknown>
  const scoped = SCOPED.find((kind) => kind === q['kind'])
  if (scoped === 'unread' && q['keep']) {
    const keep = q['keep'] as Record<string, unknown>
    const query: ListQuery = { kind: 'unread', keep: { account: text(keep['account'], 320), thread: text(keep['thread'], 64) } }
    return q['account'] ? { ...query, account: text(q['account']) } : query
  }
  if (scoped) return q['account'] ? { kind: scoped, account: text(q['account']) } : { kind: scoped }
  if (q['kind'] === 'inbox') {
    const focus = q['focus'] === 'focused' || q['focus'] === 'other' ? q['focus'] : undefined
    return { kind: 'inbox', ...(q['account'] ? { account: text(q['account']) } : {}), ...(focus ? { focus } : {}) }
  }
  if (q['kind'] === 'assistant') {
    const section = SECTIONS.find((s) => s === q['section'])
    if (section) return { kind: 'assistant', section }
  }
  if (q['kind'] === 'label') return { kind: 'label', account: text(q['account']), label: text(q['label']) }
  if (q['kind'] === 'search') return { kind: 'search', text: text(q['text'], 500) }
  if (q['kind'] === 'saved') return { kind: 'saved', id: text(q['id'], 40), text: text(q['text'], 500) }
  if (q['kind'] === 'from') return { kind: 'from', account: text(q['account'], 320), address: text(q['address'], 320) }
  throw new Error('Bad request')
}

function senderList(value: unknown): SenderList {
  const found = SENDER_LISTS.find((name) => name === value)
  if (!found) throw new Error('Bad request')
  return found
}

const SIMPLE_ACTIONS = ['archive', 'inbox', 'trash', 'spam', 'read', 'unread', 'star', 'unstar', 'forever'] as const

function mailAction(value: unknown): MailAction {
  const a = (value ?? {}) as Record<string, unknown>
  const simple = SIMPLE_ACTIONS.find((kind) => kind === a['kind'])
  if (simple) return { kind: simple }
  if (a['kind'] === 'label') return { kind: 'label', label: text(a['label'], 500), add: a['add'] === true }
  if (a['kind'] === 'move') return { kind: 'move', to: text(a['to'], 1000) }
  throw new Error('Bad request')
}

/** As many threads as the page acts on at once: Mark all as read, Empty Trash and Select All take a
 *  whole list, which it reads up to 20,000 threads of. */
const MOST_THREADS = 20_000

function targets(value: unknown): ThreadRef[] {
  if (!Array.isArray(value) || value.length > MOST_THREADS) throw new Error('Bad request')
  return value.map((item) => {
    const t = (item ?? {}) as Record<string, unknown>
    return { account: text(t['account'], 320), thread: text(t['thread'], 64) }
  })
}

function quote(value: unknown): Quote | null {
  if (value === null) return null
  const q = (value ?? {}) as Record<string, unknown>
  if (q['kind'] !== 'reply' && q['kind'] !== 'forward') throw new Error('Bad request')
  return {
    kind: q['kind'],
    intro: text(q['intro'], 4000),
    html: q['html'] === null ? null : text(q['html'], MAX_BODY),
    text: text(q['text'], MAX_BODY),
    ...(q['asIs'] === true ? { asIs: true } : {})
  }
}

function draftEdit(value: unknown): DraftEdit {
  const d = (value ?? {}) as Record<string, unknown>
  return {
    account: text(d['account'], 320),
    from: text(d['from'] ?? '', 320),
    to: text(d['to'], 8000),
    cc: text(d['cc'], 8000),
    bcc: text(d['bcc'], 8000),
    replyTo: text(d['replyTo'] ?? '', 8000),
    subject: text(d['subject'], 2000),
    html: text(d['html'], MAX_BODY),
    text: text(d['text'], MAX_BODY),
    quote: quote(d['quote']),
    // Not given, it's its From address's.
    signature: d['signature'] === undefined || d['signature'] === null ? undefined : text(d['signature'], 64),
    remind: d['remind'] === undefined || d['remind'] === null ? undefined : number(d['remind'])
  }
}

function draftStart(value: unknown): DraftStart {
  const d = (value ?? {}) as Record<string, unknown>
  if (d['kind'] === 'reply' || d['kind'] === 'replyAll' || d['kind'] === 'forward') return { kind: d['kind'], message: number(d['message']) }
  if (d['kind'] !== 'new') throw new Error('Bad request')
  const optional = (key: string): string | undefined => (d[key] === undefined ? undefined : text(d[key]))
  return { kind: 'new', account: optional('account'), to: optional('to'), subject: optional('subject'), text: optional('text') }
}

function server(value: unknown): Server | undefined {
  if (value === undefined) return undefined
  const s = (value ?? {}) as Record<string, unknown>
  // The main process decides what's allowed: `addAccount` refuses anything without TLS.
  return { host: text(s['host'], 253), port: number(s['port']), security: text(s['security'], 16) as Server['security'] }
}

function newAccount(value: unknown): NewAccount {
  const a = (value ?? {}) as Record<string, unknown>
  return {
    email: text(a['email'], 320),
    secret: text(a['secret'], 500),
    provider: text(a['provider'], 32),
    user: a['user'] === undefined ? undefined : text(a['user'], 320),
    imap: server(a['imap']),
    smtp: server(a['smtp'])
  }
}

const RSVPS: Rsvp[] = ['ACCEPTED', 'TENTATIVE', 'DECLINED']

function rsvp(value: unknown): Rsvp {
  const answer = RSVPS.find((r) => r === value)
  if (!answer) throw new Error('Bad request')
  return answer
}

/** Opens a file in the app the system has for it, if its name, its bytes and the system agree it's
 *  safe to: written to the private folder first. */
const openOutside = (name: string, bytes: Buffer): Promise<void> =>
  openAttachment(name, bytes, { folder: openedFolder, filetype: xdgFiletype, openPath: (path) => shell.openPath(path) })

/** The name a save suggests is a stranger's, in Downloads, and GTK's dialog writes over a file of that
 *  name there without asking unless it's told to. */
const SAVING: ('showOverwriteConfirmation' | 'createDirectory')[] = ['showOverwriteConfirmation', 'createDirectory']

let openedFiles: string | null = null
/** Where the profile notes the folder, so one a crash left behind is found at the next start. */
const OPENED_KEY = 'openedFolder'
let noteOpened: ((path: string) => void) | null = null

/** A private folder for attachments being looked at, gone when the app quits. Its name can't be
 *  guessed, so nothing else can make it first, and the profile keeps it. */
function openedFolder(): string {
  if (!openedFiles) {
    openedFiles = join(app.getPath('temp'), `xrnmail-${randomUUID()}`)
    noteOpened?.(openedFiles)
  }
  mkdirSync(openedFiles, { recursive: true, mode: 0o700 })
  return openedFiles
}

/** Takes away the folder of opened attachments the last run left, if it didn't quit: only one this
 *  profile noted, and named as this app names them. */
function clearOpened(store: Store): void {
  const left = store.meta(OPENED_KEY)
  if (left && /^xrnmail-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(basename(left))) rmSync(left, { recursive: true, force: true })
  store.deleteMeta(OPENED_KEY)
  noteOpened = (path) => store.setMeta(OPENED_KEY, path)
}

function register(service: MailService, avatars: Avatars): void {
  handle('accounts', () => service.accounts())
  handle('addAccount', (account: unknown) => service.addAccount(newAccount(account)))
  handle('startMicrosoft', async (email: unknown, clientId: unknown) => {
    const started = await service.startMicrosoft(text(email, 320), text(clientId, 64))
    if (isSafeExternalUrl(started.url)) await shell.openExternal(started.url)
    return started
  })
  handle('finishMicrosoft', () => service.finishMicrosoft())
  handle('detectProvider', (email: unknown) => service.detectProvider(text(email, 320)))
  handle('removeAccount', (email: unknown) => {
    const account = text(email, 320)
    service.removeAccount(account)
    avatars.forget(account)
  })
  handle('signInAgain', (email: unknown, secret: unknown) => service.signInAgain(text(email, 320), text(secret, 500)))
  handle('syncNow', () => background(service.syncNow()))
  handle('overview', () => service.overview())
  handle('list', (query: unknown, limit: unknown) => service.list(listQuery(query), limit === undefined ? undefined : number(limit)))
  handle('unsearched', (search: unknown) => service.unsearched(text(search, 500)))
  handle('searchAgain', () => service.searchAgain())
  handle('thread', async (account: unknown, thread: unknown, bins: unknown, remember: unknown, read: unknown) => {
    const ref = { account: text(account, 320), thread: text(thread, 64) }
    await service.reach([ref])
    return service.thread(ref.account, ref.thread, bins === true, remember !== false, read !== false)
  })
  handle('clearRecent', () => service.clearRecent())
  handle('searches', () => service.searches())
  handle('rememberSearch', (search: unknown) => service.rememberSearch(text(search, 500)))
  handle('forgetSearch', (search: unknown) => service.forgetSearch(search === null ? null : text(search, 500)))
  handle('settings', () => service.settings())
  handle('saveBatch', (batch: unknown) => service.saveBatch(batchSettings(batch)))
  handle('saveBackfill', (days: unknown) => service.saveBackfill(number(days)))
  handle('saveSummary', (summary: unknown) => service.saveSummary(summarySettings(summary)))
  handle('summarySenders', () => service.summarySenders())
  handle('editSenders', (name: unknown, addresses: unknown, on: unknown) => service.editSenders(senderList(name), texts(addresses, 500, 320), on === true))
  handle('mailRules', () => service.mailRules())
  handle('saveRule', (rule: unknown) => service.saveRule(cleanRule(rule)))
  handle('deleteRule', (id: unknown) => service.deleteRule(number(id)))
  handle('moveRule', (id: unknown, to: unknown) => service.moveRule(number(id), number(to)))
  handle('applyRule', (id: unknown) => service.applyRule(number(id)))
  handle('connectHub', (url: unknown, user: unknown, secret: unknown) =>
    service.connectHub(text(url, 500), text(user, 200), text(secret, 500)))
  handle('disconnectHub', () => service.disconnectHub())
  handle('share', () => service.share())
  handle('connectShare', (url: unknown, user: unknown, secret: unknown) =>
    service.connectShare(text(url, 500), text(user, 200), text(secret, 500)))
  handle('disconnectShare', () => service.disconnectShare())
  handle('beginEarly', () => service.beginEarly())
  handle('finishEarly', () => service.finishEarly())
  handleFrom('allowRemoteImages', (sender: Electron.WebContents, allow: unknown) => allowImages(sender, allow === true))
  handle('act', async (refs: unknown, action: unknown, undoable: unknown) => {
    const [chosen, what] = [targets(refs), mailAction(action)]
    await service.reach(chosen)
    return service.act(chosen, what, undoable === true)
  })
  handle('undo', (token: unknown) => service.undo(number(token)))
  handle('snooze', async (refs: unknown, until: unknown) => {
    const [chosen, at] = [targets(refs), number(until)]
    await service.reach(chosen)
    return service.snooze(chosen, at)
  })
  handle('unsnooze', (refs: unknown) => service.unsnooze(targets(refs)))
  handle('remind', (message: unknown, until: unknown) => service.remind(number(message), number(until)))
  handle('remindThreads', (refs: unknown, until: unknown) => service.remindThreads(targets(refs), number(until)))
  handle('unremind', (refs: unknown) => service.unremind(targets(refs)))
  handle('pin', async (refs: unknown, on: unknown) => {
    const chosen = targets(refs)
    await service.reach(chosen)
    service.pin(chosen, on === true)
  })
  handle('mute', async (refs: unknown, on: unknown) => {
    const chosen = targets(refs)
    await service.reach(chosen)
    return service.mute(chosen, on === true)
  })
  handle('block', (address: unknown) => service.block(text(address, 320)))
  handle('unsubscribe', async (message: unknown) => {
    const { url, ...result } = await service.unsubscribe(number(message))
    if (url && isSafeExternalUrl(url)) await shell.openExternal(url)
    return result
  })
  handle('subscriptions', () => service.subscriptions())
  handle('unsubscribed', () => service.unsubscribed())
  handle('sender', (account: unknown, address: unknown) => service.sender(text(account, 320), text(address, 320)))
  handle('clearSender', (account: unknown, address: unknown) => service.clearSender(text(account, 320), text(address, 320)))
  handle('setFocus', (address: unknown, focused: unknown) => service.setFocus(text(address, 320), focused === true))
  handle('rsvp', (message: unknown, answer: unknown) => service.rsvp(number(message), rsvp(answer)))
  handle('contacts', (query: unknown) => service.contacts(text(query, 200)))
  handle('saveAttachment', async (message: unknown, index: unknown) => {
    const found = await attachmentFor(service, number(message), number(index))
    const parent = dialogParent()
    const options = { defaultPath: join(app.getPath('downloads'), safeFileName(found.name)), properties: SAVING }
    const choice = await (parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options))
    if (choice.canceled || !choice.filePath) return false
    writeFileSync(choice.filePath, found.content, { mode: 0o600 })
    return true
  })
  // A PDF or a picture is looked at here, in a window of the app's; anything else opens in the app
  // the system has for it, if it's safe to.
  handle('openAttachment', async (message: unknown, index: unknown) => {
    const found = await attachmentFor(service, number(message), number(index))
    const name = safeFileName(found.name)
    const type = lookType(name, found.content)
    if (type) return showLook({ name, type, bytes: found.content })
    await openOutside(name, found.content)
  })
  handle('look', (token: unknown) => {
    const file = looks.get(text(token, 64))
    if (!file) throw new Error("That file isn't open any more.")
    return { name: file.name, type: file.type, size: file.bytes.length }
  })
  handle('saveLook', (token: unknown) => saveLook(text(token, 64)))
  handle('openLookOutside', async (token: unknown) => {
    const file = looks.get(text(token, 64))
    if (!file) throw new Error("That file isn't open any more.")
    await openOutside(file.name, file.bytes)
  })
  // A message's source is a stranger's bytes: the page gets it as text to show in a <pre>, no more
  // than a few megabytes of it, and saving writes it as it came.
  handle('original', async (message: unknown) => {
    const { bytes } = await originalFor(service, number(message))
    const cut = bytes.length > ORIGINAL_SHOWN
    return { text: new TextDecoder().decode(cut ? bytes.subarray(0, ORIGINAL_SHOWN) : bytes), size: bytes.length, cut }
  })
  handle('saveOriginal', async (message: unknown) => {
    const found = await originalFor(service, number(message))
    const parent = dialogParent()
    const options = { defaultPath: join(app.getPath('downloads'), safeFileName(found.name)), filters: [{ name: 'Mail message', extensions: ['eml'] }], properties: SAVING }
    const choice = await (parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options))
    if (choice.canceled || !choice.filePath) return false
    writeFileSync(choice.filePath, found.bytes, { mode: 0o600 })
    return true
  })
  handle('details', (message: unknown) => {
    const letter = letters?.byId(number(message))
    return letter ? letterDetails(letter) : service.details(number(message))
  })
  // A file's message, read-only, for its window; and a reply to it, or a forward, in a composer of its own.
  handle('letter', (token: unknown) => {
    const file = text(token, 64)
    const letter = letters?.get(file)
    if (!letter) throw new Error(letters?.problem(file) ?? "That file isn't open any more.")
    const owner = [...letter.mail.to, ...letter.mail.cc].map((a) => service.ownerOf(a.address)).find(Boolean)
    return letterView(letter, owner ?? service.accounts()[0]?.email ?? '')
  })
  handle('replyToLetter', async (token: unknown, kind: unknown) => {
    const letter = letters?.get(text(token, 64))
    if (!letter) throw new Error("That file isn't open any more.")
    if (kind !== 'reply' && kind !== 'replyAll' && kind !== 'forward') throw new Error('Bad request')
    const files = kind === 'forward' ? await attachmentsOf(letter.source) : []
    const draft = service.startDraftFromFile(letterDetail(letter, ''), files, kind)
    showSolo({ kind: 'draft', id: draft.id })
  })
  // An address and nothing else: a page gone wrong mustn't be able to put a command on the clipboard
  // for someone to paste into a terminal.
  handle('copyAddress', (address: unknown) => {
    const value = text(address, 320)
    if (!/^[^\s@<>"'`;|&$\\]+@[^\s@<>"'`;|&$\\]+$/.test(value)) throw new Error("That isn't an address.")
    clipboard.writeText(value)
  })
  handle('faces', (addresses: unknown, lookUp: unknown) => {
    if (!Array.isArray(addresses) || addresses.length > 500) throw new Error('Bad request')
    const asked = addresses.map((a) => text(a, 320))
    // The UI tests check which asks could look something up.
    if (test['XRNMAIL_PICTURES']) (globalThis as unknown as { faceAsks?: [string[], boolean][] }).faceAsks?.push([asked, lookUp === true])
    return avatars.faces(asked, lookUp === true)
  })
  handle('choosePhoto', async (account: unknown) => {
    const email = text(account, 320)
    if (!service.accounts().some((a) => a.email === email)) throw new Error('That account is gone.')
    const options = { properties: ['openFile'] as 'openFile'[], filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg'] }] }
    const parent = dialogParent()
    const choice = await (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options))
    const path = choice.canceled ? undefined : choice.filePaths[0]
    if (!path) return false
    if (statSync(path).size > MOST_CHOSEN) throw new Error('Pick a picture under 10 MB.')
    const bytes = readFileSync(path)
    const type = sniff(bytes)
    const drawn = type === 'image/png' || type === 'image/jpeg' ? redraw({ type, bytes }, 256, true, MOST_CHOSEN_PIXELS) : null
    if (!drawn) throw new Error("That picture couldn't be read. Pick a PNG or JPEG.")
    avatars.choose(email, drawn)
    tellFaces()
    return true
  })
  handle('removePhoto', (account: unknown) => {
    avatars.forget(text(account, 320))
    tellFaces()
  })
  handle('photos', () => service.accounts().map((a) => a.email).filter((email) => avatars.chosen(email)))
  handle('drafts', () => service.drafts())
  handle('draft', (id: unknown) => service.draft(number(id)))
  handle('openThreadWindow', (account: unknown, thread: unknown, bins: unknown) =>
    showSolo({ kind: 'thread', account: text(account, 320), thread: text(thread, 64), bins: bins === true }))
  handle('takeLink', () => appLinks.take())
  handle('openDraftWindow', (id: unknown) => showSolo({ kind: 'draft', id: number(id) }))
  handle('showDraftWindow', (id: unknown) => {
    const shown = solos.get(soloKey({ kind: 'draft', id: number(id) }))
    if (!shown || shown.isDestroyed()) return false
    bringForward(shown)
    return true
  })
  handle('createFolder', (account: unknown, name: unknown) => service.createFolder(text(account, 320), text(name, 500)))
  handle('startDraft', (start: unknown) => service.startDraft(draftStart(start)))
  handle('saveDraft', (id: unknown, edit: unknown, base: unknown) => service.saveDraft(number(id), draftEdit(edit), base === undefined ? undefined : number(base)))
  // A page that goes, crashed or closed, lets go of the drafts its composers had open.
  const held = new Map<number, number[]>()
  handleFrom('holdDraft', (sender: Electron.WebContents, id: unknown, on: unknown) => {
    const draft = number(id)
    if (!held.has(sender.id)) {
      held.set(sender.id, [])
      sender.once('destroyed', () => {
        for (const each of held.get(sender.id) ?? []) service.holdDraft(each, false)
        held.delete(sender.id)
      })
    }
    const mine = held.get(sender.id) ?? []
    if (on === true) mine.push(draft)
    else if (mine.includes(draft)) mine.splice(mine.indexOf(draft), 1)
    else return
    service.holdDraft(draft, on === true)
  })
  handle('discardDraft', (id: unknown, undoable: unknown) => service.discardDraft(number(id), undoable === true))
  handle('undiscardDraft', (id: unknown) => service.undiscardDraft(number(id)))
  handle('pickFiles', async (id: unknown) => {
    const options = { properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[] }
    const parent = dialogParent()
    const choice = await (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options))
    return service.addFilesFromDisk(number(id), choice.canceled ? [] : choice.filePaths)
  })
  handle('addFile', (id: unknown, name: unknown, type: unknown, bytes: unknown, inline: unknown) => {
    const data = bytes instanceof ArrayBuffer ? Buffer.from(bytes) : ArrayBuffer.isView(bytes) ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null
    if (!data) throw new Error('Bad request')
    if (data.length > MAX_DROP) throw new Error('Mail services take about 18 MB of attachments at most.')
    return service.addFileBytes(number(id), safeFileName(text(name, 500)), text(type, 200), data, inline === true)
  })
  handle('draftPicture', (id: unknown, file: unknown) => service.draftPicture(number(id), text(file, 64)))
  handle('removeFile', (id: unknown, file: unknown) => service.removeFile(number(id), text(file, 64)))
  handle('send', (id: unknown, at: unknown) => service.send(number(id), at === undefined ? undefined : number(at)))
  handle('sendAndArchive', (id: unknown) => service.sendAndArchive(number(id)))
  handle('unsend', (id: unknown) => service.unsend(number(id)))
  handle('saveProfile', (patch: unknown) => {
    const clean = profile(patch)
    service.saveProfile(clean)
    if (clean.startAtLogin !== undefined) setStartAtLogin(clean.startAtLogin)
    if (clean.faces !== undefined) tellFaces(true)
  })
  handle('version', () => app.getVersion())
  handle('openInGmail', (email: unknown, thread: unknown) => shell.openExternal(service.threadUrl(text(email, 320), text(thread, 64))))
  const mime = mimeRunner()
  const launcher = (): boolean => Boolean(test['XRNMAIL_DATA']) || installed(launcherFolders(process.env, homedir()))
  handle('mailLinks', () => mailLinks(mime, launcher()))
  handle('useForMailLinks', () => useForMailLinks(mime, launcher()))
  handle('openLink', async (url: unknown) => {
    const target = text(url, MAX_LINK)
    if (MAILTO.test(target)) await composeTo(target)
    else if (isSafeExternalUrl(target)) await shell.openExternal(target)
  })
}

interface WindowPlace {
  width: number
  height: number
  x?: number
  y?: number
  maximized?: boolean
}

function savedPlace(store: Store): WindowPlace {
  const fallback = { width: 1280, height: 840 }
  try {
    const saved = JSON.parse(store.meta(WINDOW_KEY) ?? 'null') as WindowPlace | null
    if (!saved) return fallback
    // A screen that's gone would leave the window somewhere it can't be reached.
    const onScreen = saved.x === undefined || saved.y === undefined || screen.getAllDisplays().some(({ workArea }) =>
      saved.x! < workArea.x + workArea.width && saved.y! < workArea.y + workArea.height && saved.x! + 100 > workArea.x && saved.y! + 100 > workArea.y)
    return onScreen ? saved : { ...saved, x: undefined, y: undefined }
  } catch {
    return fallback
  }
}

/** Every window is the same page behind the same walls: sandboxed, apart from the bridge's own
 *  world, and with nothing of Node in it. A window of its own differs only in what it's asked to show. */
const pagePreferences = (): Electron.WebPreferences => ({
  preload: join(__dirname, '../preload/index.js'),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  spellcheck: true
})

function loadPage(shown: BrowserWindow, query: Record<string, string> = {}): void {
  const dev = devServerUrl()
  if (!dev) return void shown.loadFile(join(__dirname, '../renderer/index.html'), { query })
  const url = new URL(dev)
  url.search = new URLSearchParams(query).toString()
  void shown.loadURL(url.href)
}

/** Windows that hold one thread or one draft, by which. */
const solos = new Map<string, BrowserWindow>()
/** More than anyone reads at once, and a bound on what a page gone wrong could open. */
const MOST_SOLOS = 12
/** How long a window of its own gets to keep what's typed before it's closed regardless. */
const LEAVING_MS = 2000
const SOLO_SIZE = { thread: { width: 900, height: 780 }, draft: { width: 720, height: 680 }, file: { width: 900, height: 780 }, look: { width: 860, height: 960 } }

/** A thread, or a draft in the composer, in a window of its own: the page the main window has,
 *  told in its address what to show. Asking again for the same one brings its window forward. */
function showSolo(solo: Solo): void {
  const key = soloKey(solo)
  const open = solos.get(key)
  if (open && !open.isDestroyed()) return bringForward(open)
  if (solos.size >= MOST_SOLOS) throw new Error('Close one of the open windows first.')
  const shown = new BrowserWindow({
    ...SOLO_SIZE[solo.kind],
    minWidth: 480,
    minHeight: 360,
    show: false,
    autoHideMenuBar: true,
    title: 'xrnmail',
    icon: join(__dirname, '../../resources/icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1a1a1c' : '#ffffff',
    webPreferences: pagePreferences()
  })
  solos.set(key, shown)
  lockDownContents(shown.webContents)
  addContextMenu(shown.webContents)
  shown.on('ready-to-show', () => shown.show())
  // What's typed in a composer lives in its page until it's saved, so the page is told first. It
  // saves and closes the window again, and that second time goes through. One that never answers
  // still closes. Quitting doesn't wait, as it doesn't for the main window's composer.
  let told = false
  shown.on('close', (event) => {
    if (told || quitting) return
    told = true
    event.preventDefault()
    shown.webContents.send('leaving')
    setTimeout(() => { if (!shown.isDestroyed()) shown.destroy() }, LEAVING_MS)
  })
  shown.on('closed', () => {
    if (solos.get(key) === shown) solos.delete(key)
    if (solo.kind === 'file') letters?.forget(solo.file)
  })
  loadPage(shown, soloQuery(solo))
}

/** Files being looked at, and their windows, by token. */
const looks = new Looks()
const lookWindows = new Map<string, BrowserWindow>()
/** The bar over the file: its name, Save, and Open in another app. */
const LOOK_BAR = 52

/** A file being looked at, saved where the person picks. False when they picked nowhere. */
async function saveLook(token: string): Promise<boolean> {
  const file = looks.get(token)
  if (!file) throw new Error("That file isn't open any more.")
  const parent = lookWindows.get(token) ?? dialogParent()
  const options = { defaultPath: join(app.getPath('downloads'), safeFileName(file.name)), properties: SAVING }
  const choice = await (parent && !parent.isDestroyed() ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options))
  if (choice.canceled || !choice.filePath) return false
  writeFileSync(choice.filePath, file.bytes, { mode: 0o600 })
  return true
}

/** What shows the file may only show it: no window, no page, no link followed, not even in the
 *  system's browser, whatever a PDF asks. Esc and Ctrl+W close it, Ctrl+S saves. */
function lockDownLook(contents: WebContents): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-frame-navigate', (event) => {
    if (!looks.mayLoad(event.url) && !event.url.startsWith('about:')) event.preventDefault()
  })
  contents.on('will-redirect', (event) => event.preventDefault())
  contents.on('will-attach-webview', (event) => event.preventDefault())
}

/** The look windows' session: it answers the files open in them and nothing else. Set up once. */
let lookSession: Electron.Session | null = null
function lookSessionReady(): Electron.Session {
  if (lookSession) return lookSession
  const ses = session.fromPartition(LOOK_PARTITION)
  ses.protocol.handle(LOOK_SCHEME, (request) => {
    const file = looks.get(lookToken(request.url) ?? '')
    if (!file) return new Response(null, { status: 404 })
    return new Response(new Uint8Array(file.bytes), { headers: { 'content-type': file.type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
  })
  // Every request, whatever its scheme: the file and the PDF viewer go, nothing else does.
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !looks.mayLoad(details.url) }))
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  // The PDF viewer's own download button: saved as the bar's Save does, from the bytes here.
  ses.on('will-download', (event, item) => {
    event.preventDefault()
    const token = lookToken(item.getURL())
    if (token) void saveLook(token).catch(() => undefined)
  })
  lookSession = ses
  return ses
}

/** A PDF or a picture in a window of the app's: the bar is the app's own page, the file a view of
 *  its own under it, in the look session, with no bridge, no Node and no network. */
function showLook(file: { name: string; type: string; bytes: Buffer }): void {
  const ses = lookSessionReady()
  const token = looks.add(file)
  const pdf = file.type === 'application/pdf'
  const shown = new BrowserWindow({
    ...(pdf ? SOLO_SIZE.look : { width: 900, height: 720 }),
    minWidth: 420,
    minHeight: 320,
    show: false,
    autoHideMenuBar: true,
    title: file.name,
    icon: join(__dirname, '../../resources/icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1a1a1c' : '#ffffff',
    webPreferences: pagePreferences()
  })
  lookWindows.set(token, shown)
  lockDownContents(shown.webContents)
  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      // Chromium's PDF viewer is a plugin with a page of its own; a picture needs neither.
      plugins: pdf,
      javascript: pdf,
      spellcheck: false,
      webgl: false,
      navigateOnDragDrop: false,
      disableDialogs: true
    }
  })
  shown.contentView.addChildView(view)
  const place = (): void => {
    const [width = 0, height = 0] = shown.getContentSize()
    view.setBounds({ x: 0, y: LOOK_BAR, width, height: Math.max(0, height - LOOK_BAR) })
  }
  place()
  shown.on('resize', place)
  // The file's view has the keys while it has the focus; the bar has its own.
  const keys = (event: Electron.Event, input: Electron.Input): void => {
    if (input.type !== 'keyDown') return
    const key = input.key.toLowerCase()
    if (key === 'escape' || ((input.control || input.meta) && key === 'w')) {
      event.preventDefault()
      shown.close()
    } else if ((input.control || input.meta) && key === 's') {
      event.preventDefault()
      void saveLook(token).catch(() => undefined)
    }
  }
  view.webContents.on('before-input-event', keys)
  shown.on('ready-to-show', () => shown.show())
  shown.on('closed', () => {
    looks.forget(token)
    lookWindows.delete(token)
    if (!view.webContents.isDestroyed()) view.webContents.close()
  })
  loadPage(shown, soloQuery({ kind: 'look', look: token }))
  void view.webContents.loadURL(lookUrl(token, file.name)).catch(() => undefined)
}

function createWindow(store: Store, hidden: boolean): void {
  const place = savedPlace(store)
  const shown = new BrowserWindow({
    width: place.width,
    height: place.height,
    x: place.x,
    y: place.y,
    minWidth: 720,
    minHeight: 480,
    show: false,
    autoHideMenuBar: true,
    title: 'xrnmail',
    icon: join(__dirname, '../../resources/icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1a1a1c' : '#ffffff',
    webPreferences: pagePreferences()
  })
  window = shown
  if (place.maximized) shown.maximize()
  lockDownContents(shown.webContents)
  addContextMenu(shown.webContents)
  shown.on('ready-to-show', () => { if (!hidden) shown.show() })
  // While the window is up, what's changed on the phone is waited for at the home server and shows
  // at once; in the tray, it's looked for with each pass through the mail.
  shown.on('show', () => mail?.holdShare('window'))
  shown.on('restore', () => mail?.holdShare('window'))
  shown.on('hide', () => mail?.releaseShare('window'))
  shown.on('minimize', () => mail?.releaseShare('window'))
  shown.on('closed', () => mail?.releaseShare('window'))
  const remember = (): void => {
    if (shown.isDestroyed()) return
    const place: WindowPlace = { ...shown.getNormalBounds(), maximized: shown.isMaximized() }
    store.setMeta(WINDOW_KEY, JSON.stringify(place))
  }
  shown.on('close', (event) => {
    if (!quitting) remember()
    // Mail still has to arrive and go out. A desktop without a tray keeps the old way, or the window
    // would vanish with nothing left to bring it back.
    if (quitting || !tray || !mail?.settings().background) return
    event.preventDefault()
    shown.hide()
  })
  shown.on('closed', () => {
    window = null
    // Without the main window there'd be no way back to the rest, so the others go with it.
    for (const solo of solos.values()) if (!solo.isDestroyed()) solo.close()
    for (const look of lookWindows.values()) if (!look.isDestroyed()) look.close()
  })
  let lastSync = Date.now()
  shown.on('focus', () => {
    if (Date.now() - lastSync < FOCUS_SYNC_MS) return
    lastSync = Date.now()
    if (mail) background(mail.syncAll())
  })
  loadPage(shown)
}

app.on('second-instance', (_event, argv, from) => {
  // A file opens in a window of its own, over whatever else is open.
  const files = filesIn(argv.slice(1), from)
  if (files.length > 0) return openFiles(files)
  showWindow()
  const url = mailtoIn(argv)
  if (url) return background(composeTo(url))
  const link = appLinkIn(argv)
  if (link) appLinks.open(link)
})
app.on('window-all-closed', () => { if (quitting || !tray) app.quit() })
// Before the app is ready, as Electron asks: the address a file being looked at is served from.
protocol.registerSchemesAsPrivileged([{ scheme: LOOK_SCHEME, privileges: { standard: true, secure: true, stream: true } }])
// Whatever the look session shows, the PDF viewer's own pages included, is held to the same walls.
app.on('web-contents-created', (_event, contents) => {
  if (contents.session === lookSession) lockDownLook(contents)
})

void app.whenReady().then(() => {
  const addresses = test['XRNMAIL_ADDRESSES'] ? testAddresses(test['XRNMAIL_ADDRESSES']) : addressesOf
  // Pictures stay refused if the proxy can't start.
  background(lockDownNetwork({ localPictures: test['XRNMAIL_LOCAL_PICTURES'] === '1', addresses }))
  const store = new Store(join(app.getPath('userData'), 'mail.sqlite'))
  clearOpened(store)
  const secrets: Secrets = test['XRNMAIL_TEST_SECRETS'] ? new MemorySecrets() : new KeyringSecrets(store)
  // The UI tests look nothing up unless they hand over pictures of their own.
  const sources = test['XRNMAIL_PICTURES'] ? testSources(test['XRNMAIL_PICTURES']) : test['XRNMAIL_DATA'] ? null : webSources(fetch, txt, addressesOf)
  const avatars = new Avatars({
    dir: join(app.getPath('userData'), 'faces'),
    sources,
    now: () => Date.now(),
    found: () => tellFaces(),
    redraw: (picture) => redraw(picture),
    ownerOf: (address) => mail?.ownerOf(address) ?? null,
    on: () => mail?.settings().faces ?? true,
    vouched: (addresses) => store.passedDmarc(addresses)
  })
  const parser = new Parser(() => readMail({}))
  letters = new Letters(parser.parse)
  const syncLog = new SyncLog(join(app.getPath('userData'), 'sync.log'))
  // A notice for one message opens it, and its Archive and Mark read act as the thread's own buttons
  // do, with no window needed; one for several brings the window up.
  // The UI tests run beside someone at work on this laptop, and tell no one of it.
  const inUse = test['XRNMAIL_DATA'] ? null : laptopInUse(powerMonitor)
  const presence = inUse && new Presence({
    on: () => mail?.settings().quietElsewhere === true,
    inUse: inUse.now,
    say: () => mail?.sayInUse() ?? Promise.resolve(),
    phone: () => mail?.phoneInUse() ?? Promise.resolve(null)
  })
  const notices = new Notices({
    runner: systemRunner,
    platform: process.platform,
    icon: resourceFile('icon.png'),
    chime: resourceFile('new-mail.wav'),
    sound: () => mail?.settings().sound === true,
    quiet: () => presence?.quiet() ?? false,
    quietHours: () => mail !== null && inQuietHours(mail.settings().quietHours, Date.now()),
    plain: notify,
    plainSummary: notifySummary,
    act: (ref, action) => {
      try {
        mail?.act([ref], { kind: action })
      } catch {
        // The thread, or its account, went in the meantime.
      }
    },
    open: (ref) => {
      showWindow()
      if (ref) window?.webContents.send('open-thread', ref)
    },
    openSummary: () => {
      showWindow()
      tellCommand('summary')
    }
  })
  const service = new MailService({
    store,
    secrets,
    parse: parser.parse,
    openSource: (account, login) => new ImapSource(imapConfig(account, login)),
    openWriter: (account, login) => new ImapWriter(imapConfig(account, login)),
    openSender: (account, login) => new SmtpSender(smtpConfig(account, login)),
    openWatcher: (account, login) => new ImapWatcher(imapConfig(account, login)),
    records: test['XRNMAIL_IMAP'] ? undefined : domainRecords,
    addresses: addressesOf,
    files: new DraftFiles(join(app.getPath('userData'), 'drafts')),
    // Read through Date each time, so the UI tests can move the main process's clock on.
    now: () => Date.now(),
    changed: tellPage,
    landed: test['XRNMAIL_DATA'] ? undefined : (count, preview, back) => notices.landed(count, preview, back),
    summarized: test['XRNMAIL_DATA'] ? undefined : (count, senders) => notices.summarized(count, senders),
    earlyWaitSeconds: test['XRNMAIL_EARLY_WAIT'] ? Number(test['XRNMAIL_EARLY_WAIT']) : undefined,
    failed: (failure) => syncLog.write(failure)
  })
  mail = service
  presence?.start()
  register(service, avatars)
  Menu.setApplicationMenu(appMenu({ command: tellCommand, sync: () => background(service.syncNow()) }))
  setUpSpelling()
  // Tests run many at once, and a tray icon per run would only get in the way.
  if (!test['XRNMAIL_DATA']) {
    try {
      tray = new AppTray({
        show: showWindow,
        command: tellCommand,
        sync: () => background(service.syncNow()),
        quit: () => app.quit()
      })
    } catch {
      tray = null // no tray on this desktop: closing the window quits, as it would have anyway
    }
  }
  createWindow(store, tray !== null && startedHidden(process.argv))
  const link = appLinkIn(process.argv)
  if (link) appLinks.open(link) // the page takes it once it's up
  const opening = mailtoIn(process.argv)
  if (opening) window?.webContents.once('did-finish-load', () => background(composeTo(opening)))
  // Started from a file manager's Open With, or `xrnmail some.eml`: from where it was started, which
  // an AppImage notes before moving.
  openFiles(filesIn(process.argv.slice(1), process.env['OWD'] || process.cwd()))
  background(service.syncAll())
  background(service.refreshSnippets(app.getVersion()))
  service.watchAll()
  const syncing = setInterval(() => background(service.syncAll()), SYNC_MS)
  const ticking = setInterval(() => background(service.tick()), TICK_MS)
  powerMonitor.on('resume', () => background(service.reconnect()))
  // A VPN reconnecting, its kill switch, another Wi-Fi: the same as waking for every connection,
  // and nothing else notices until the next pass.
  const stopNetwork = watchNetwork(() => background(service.reconnect()))
  let finished = false
  app.on('before-quit', (event) => {
    quitting = true
    if (finished) {
      clearInterval(syncing)
      clearInterval(ticking)
      // A refresh still to come would read the closed store and set the destroyed tray's image.
      closed = true
      if (changeTimer) clearTimeout(changeTimer)
      tray?.destroy()
      tray = null
      notices.stop()
      void parser.close()
      store.close()
      if (openedFiles) rmSync(openedFiles, { recursive: true, force: true })
      return
    }
    // Mail waiting out Undo would otherwise sit here until the next launch.
    event.preventDefault()
    stopNetwork()
    presence?.stop()
    inUse?.stop()
    service.stopWatching()
    const giveUp = new Promise((resolve) => setTimeout(resolve, FINISH_WAIT_MS))
    void Promise.race([service.finishUp().catch(() => undefined), giveUp]).finally(() => {
      finished = true
      app.quit()
    })
  })
})
