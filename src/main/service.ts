import type {
  AccountConfig, AccountView, Address, BatchSettings, Detected, Draft, DraftEdit, DraftStart, HeaderDetails, Identity, ListQuery, MailAction, MessageDetails, MessageView, QuickAction,
  NewAccount, NewSender, Overview, ProfilePatch, Rsvp, SenderList, Server, Settings, ShareView, Signature, Subscription, SummarySettings, SwipeAction, ThreadRef, ThreadRow, UnsubscribeResult
} from '@shared/types'
import { DRAFT_CHANGED, EVERYTHING_DAYS, IMPORTANT, INLINE_PICTURES, QUICK_SLOTS, signatureFor } from '@shared/types'
import { editedSenders } from '@shared/keeper'
import { cleanSidebar } from '@shared/sidebar'
import { cleanSearches, withSearch } from '@shared/searches'
import { cleanLater, DEFAULT_LATER } from '@shared/later'
import { cleanAllChanges, isKeySet } from '@shared/keys'
import { cleanNicknames } from '@shared/nicknames'
import { cleanQuiet, DEFAULT_QUIET } from '@shared/quiet'
import { MAX_RULES, type MailRule, type RuleApplied, type RuleEdit } from '@shared/rules'
import { configFor, provider, providerFor, type Provider } from '@shared/providers'
import { applied, binOf, endsSnooze, INBOX, labelsOf, reachesBins, takesAway, touched, type MailState } from './actions'
import { sortMail } from './assistant'
import { sniff } from './avatars'
import { dayKey, holdOf, isTime, isVip, nextBatchAfter, nextSummaryAfter, type BatchRules } from './batches'
import { signInCode } from './codes'
import { draftCopy, escapeHtml, withBccSelf, forwardSubject, outgoing, parseMailto, placePictures, quoteOf, replySubject, replyTargets, type SignedWith } from './compose'
import { MAX_DRAFT_BYTES, type DraftFiles } from './draft-files'
import { replyIcs } from './invite'
import { pollDeviceCode, refreshTokens, SignInExpired, startDeviceCode, type DeviceCode, type Tokens } from './oauth'
import { changesOf, decide, ruleHolds, rulingOf, type RuleMail } from './rules'
import { createHash } from 'node:crypto'
import { NO_DETAILS } from './details'
import { fileKey, type KeptFiles } from './kept-files'
import { attachmentsOf, detailsOf, makeSnippet, parseDraft, parseMail, receiverOf, SNIPPET_RULES, type ParsedMail, type WholeAttachment } from './parse'
import { changes, DRAFT_MOST_MS, DRAFT_QUIET_MS, draftMessageId, draftRaw, importedDraft, isBlank, MAX_DRAFT_SOURCE } from './remote-drafts'
import { gmailThreadUrl, isPrivateAddress, isPublicHttps, isSafeHubUrl, safeFileName } from './safe-url'
import type { Secrets } from './secrets'
import { describeSendFailure, NeverLeft, Unmade, type MailSender } from './sender'
import { OldMail, SEARCH_SETTLE_MS } from './server-search'
import { cleanSecret, threadOf, TooBig, type MailSource, type MailWatcher, type RemoteMail } from './source'
import type { Failure } from './sync-log'
import type { DraftCopy, DraftLink, KeptReminder, Landing, Located, MessageDetail, PendingAction, Store, StoredMail, MailWithFiles } from './store'
import { syncAccount, type Looked, type Ruled } from './sync'
import { heldAsNew, inInbox, namesSender, screening, wasSent } from './screener'
import { Refused, type MailWriter, type Moved } from './writer'
import { batchSettings, identity as checkedIdentity, profile, MOST_LISTED, summarySettings, texts } from './checks'
import { LaptopShare } from './shared-place'
import { HttpSharedServer, type SharedServer } from './shared-server'
import { blankIdentity, isObject, type JsonObject } from './shared-state'
import { Sharing } from './shared-sync'

/** Everything the app does, with the clock and the outside world passed in. */

export const EARLY_WAIT_S = 30
/** How long a change that takes mail away waits past the Undo the page offers, before it sets off
 *  for the server. */
const UNDO_GRACE_MS = 1_000
/** How long that is in all, with Undo as long as Settings start out. */
export const UNDO_MS = 5_000 + UNDO_GRACE_MS
const RETRY_MS = 60_000
const REFUSALS_ALLOWED = 3
const NOT_SURE_SENT = 'The app stopped while sending this. Check Sent before trying again.'
const SECRET_GONE = 'Add this account again: its password is gone.'
/** The password is still kept, behind a keyring that wasn't open when the app first asked. The
 *  answer to that first question lasts as long as the app does, hence the restart. */
const KEYRING_SHUT = 'Unlock your system keyring, then restart xrnmail.'
/** The same after one refusal: Sync asks for it again, and opening it any other way does as well. */
const KEYRING_LOCKED = 'Unlock your system keyring, then sync.'
const SIGN_IN_AGAIN = 'Sign in to this account again.'
/** Sends and receives the same 25 MB or so on every big service, once it's encoded. */
const TOO_BIG = 'Mail services take about 18 MB of attachments at most.'
/** A token is renewed with this much left: Exchange ends a session when its token runs out, so one
 *  handed to a watch with a minute left had it cut off within the minute. */
const TOKEN_MARGIN_MS = 5 * 60_000
const DAY_MS = 86_400_000
/** The most of one message fetched whole, for its attachments or View original: past what any
 *  big service delivers (Gmail takes 50 MB in, once encoded), so none of their mail is too big to
 *  open, and no server can have the laptop hold more than this of one message. */
export const MAX_WHOLE = 64 * 1024 * 1024
/** A successful sync clears a sync error, and something like a change that was put back has to
 *  stay on screen longer than that to be read at all. */
const NOTE_MS = 10 * 60_000
/** Files bigger than this, with their message, wait to be asked for: nothing fetches them ahead. */
const MOST_AHEAD = 30 * 1024 * 1024
/** How long before files that couldn't be fetched ahead are tried that way again. */
const AHEAD_AGAIN_MS = 10 * 60_000
/** Of older mail, the most messages whose files one pass through an account brings in. */
const MOST_CATCH_UP = 25
/** Beside the account when a message didn't go. What went wrong is on the draft, in Drafts. */
export const SEND_FAILED = 'Sending failed. See Drafts.'
/** A snooze or reminder whose time was longer ago than this brings its thread back without a notice:
 *  the laptop was asleep or off at its time, and it isn't news by now. The phone's is the same. */
export const BACK_TOLD_WITHIN_MS = 5 * 60_000

const DEFAULT_SETTINGS: Settings = {
  batch: { live: false, times: ['09:00', '13:00', '17:00'], vip: [], earlyPerDay: 1 },
  summary: { senders: [], every: 'daily', time: '08:00', day: 1, chosen: false },
  backfillDays: 90,
  hub: { url: '', user: '', connected: false },
  identities: {},
  signatures: [],
  signatureFor: {},
  templates: [],
  blocked: [],
  muted: [],
  notifyFocusedOnly: false,
  sound: false,
  quietElsewhere: true,
  undoSeconds: 10,
  undoActionSeconds: 5,
  defaultReply: 'reply',
  quoteReplies: true,
  theme: 'system',
  darkMail: true,
  /** Off until it's asked for: a guess at who's a person sends real mail to a side tab unseen. A
   *  profile that saved it on keeps it on, since every save writes the whole of the settings. */
  focused: false,
  alwaysFocused: [],
  alwaysOther: [],
  unsubscribed: [],
  microsoftClientId: '',
  layout: 'panes',
  afterRemove: 'next',
  previewLines: 2,
  attachmentCards: true,
  sidebar: cleanSidebar(null),
  sidebarIcons: true,
  importanceMarks: true,
  clock24: true,
  keys: 'edison',
  keyChanges: {},
  quickOn: true,
  quickActions: ['archive', 'flag', 'trash', 'read'],
  swipes: true,
  swipeLeft: 'archive',
  swipeLeftLong: 'star',
  swipeRight: 'read',
  swipeRightLong: 'trash',
  background: true,
  startAtLogin: false,
  images: 'ask',
  imagesFrom: [],
  readAfter: 0,
  threadOrder: 'oldest',
  later: DEFAULT_LATER,
  faces: true,
  hiddenFromAllInboxes: [],
  newSenders: false,
  accepted: [],
  bccSelf: false,
  accountNicknames: {},
  folderNicknames: {},
  quietHours: DEFAULT_QUIET
}

const SWIPES: readonly SwipeAction[] = ['archive', 'trash', 'read', 'star', 'snooze', 'none']
const swipe = (value: SwipeAction | undefined, fallback: SwipeAction): SwipeAction => (value && SWIPES.includes(value) ? value : fallback)

const QUICK: readonly QuickAction[] = ['archive', 'flag', 'trash', 'read', 'snooze', 'spam', 'none']
/** Always as many as a row has room for, with nothing where the page sent something else. */
const cleanQuick = (actions: QuickAction[]): QuickAction[] =>
  Array.from({ length: QUICK_SLOTS }, (_, i) => (QUICK.includes(actions[i] as QuickAction) ? actions[i] as QuickAction : 'none'))

const ACCOUNT_COLORS = ['#5e7f1b', '#2f6fb2', '#b4532a', '#7a4fb5', '#0f8a7e', '#b03a6a']

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
const HUB_SECRET = 'hub'

/** What signs in: a password, or a token for services that have dropped passwords. */
export interface Login {
  secret: string
  accessToken?: string
}

/** A domain's public records, for working out who runs its mail. */
export interface DomainRecords {
  mx(domain: string): Promise<string[]>
  srv(name: string): Promise<{ name: string; port: number } | null>
}

/** One new message, as its notice tells of it. */
export interface Landed extends ThreadRef {
  from: string
  subject: string
  /** The sign-in code in it, if it carries one. */
  code?: string
}

export interface ServiceDeps {
  store: Store
  secrets: Secrets
  openSource(account: AccountConfig, login: Login): MailSource
  openWriter(account: AccountConfig, login: Login): MailWriter
  openSender(account: AccountConfig, login: Login): MailSender
  /** Not given, the inbox is only looked at on each sync. */
  openWatcher?(account: AccountConfig, login: Login): MailWatcher
  files: DraftFiles
  now(): number
  /** Something on screen may be out of date. */
  changed(): void
  /** New mail landed. [preview] says who and what, and which thread it's in, when it's one message
   *  found the moment it came. [back] when a thread back from its snooze or reminder is among them. */
  landed?(count: number, preview?: Landed, back?: boolean): void
  /** A Summary landed: how many messages it brought, and who from. */
  summarized?(count: number, senders: string[], late?: boolean): void
  /** New mail came from these senders, so their faces are worth looking up now, not when it's read. */
  noticed?(addresses: string[]): void
  post?: typeof fetch
  /** Every address a name resolves to, for a request a stranger's header aims (unsubscribing). */
  addresses?: (host: string) => Promise<string[]>
  records?: DomainRecords
  /** How synced mail is read, when not on this thread. */
  parse?: (source: Buffer) => Promise<ParsedMail>
  /** Where mail's attachments are kept. Not given, each is fetched whenever it's asked for. */
  kept?: KeptFiles
  /** How a whole message's attachments are read, when not on this thread. */
  parseFiles?: (source: Buffer) => Promise<WholeAttachment[]>
  /** How much of a message being fetched for its files has come, of how much. */
  fetching?(message: number, got: number, size: number): void
  /** A connection failed: for the log of failures, which keeps its codes and never its words. */
  failed?(failure: Failure): void
  earlyWaitSeconds?: number
  /** How long a search waits for typing to stop before asking the servers about older mail. */
  searchSettleMs?: number
  /** Where what's shared with the phone is kept: xrnmail-sync on the home server. */
  openShare?(url: string, user: string, secret: string): SharedServer
  /** How long after a change made here it goes to the home server, and how long each wait there for
   *  the phone's lasts, for tests to shorten. */
  shareSettleMs?: number
  sharePollSeconds?: number
}

/** What names a message on its account's server whatever folder it's in: Gmail's own id, or its
 *  Message-ID, or failing both who sent it what, when. */
function ruleKey(remote: RemoteMail, mail: ParsedMail): string {
  if (remote.gmailId) return `g:${remote.gmailId}`
  if (mail.messageId) return `m:${mail.messageId}`
  return `h:${createHash('sha256').update(`${mail.from.address}\n${mail.subject}\n${remote.arrived}`).digest('hex')}`
}

const ruleMail = (mail: ParsedMail): RuleMail => ({
  from: mail.from, to: mail.to, cc: mail.cc, subject: mail.subject, text: mail.text, list: mail.details.list,
  attachments: mail.attachments.map((a) => a.name)
})

const changesSomething = (state: MailState, action: MailAction): boolean => {
  const next = applied(state, action)
  return next.seen !== state.seen || next.flagged !== state.flagged || next.labels.join('\n') !== state.labels.join('\n')
}

/** What a change to mail is called in Apply now's note. */
const doneBy = (action: MailAction): RuleApplied['did'] => {
  switch (action.kind) {
    case 'label':
      return action.label === IMPORTANT ? 'important' : 'label'
    case 'star':
      return 'flag'
    case 'trash':
    case 'move':
    case 'archive':
    case 'read':
      return action.kind
    default:
      return null
  }
}

/** The kind of picture that can go in a message's words, by its own bytes, or null. */
const pictureType = (bytes: Buffer): string | null => {
  const type = sniff(bytes)
  return type && INLINE_PICTURES.includes(type) ? type : null
}

/** A message that went while its files were being fetched. */
class Gone extends Error {
  constructor() {
    super("That attachment isn't in the message any more.")
  }
}

/** A message that's here whole and whose files can't be read out of it. */
class Unreadable extends Error {
  constructor() {
    super("That message's files couldn't be read.")
  }
}

/** Work nobody waits for. It can outlive the store when the app quits, and that's harmless: what
 *  was unfinished is still queued and carries on next time. */
export const background = (work: Promise<unknown>): void => void work.catch(() => undefined)

const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, Math.round(Number.isFinite(value) ? value : low)))

const unique = (items: string[]): string[] => [...new Set(items)]

/** How many senders a list can be given here, as on the phone. A list that holds more, from both
 *  devices' additions merged, keeps them all: one cut short here would be sent back cut, and the
 *  merge would take what was cut off both devices. */
const MOST_SENDERS = 200

/** Addresses and @domains, trimmed, lower case and each once. Never one dropped for the count. */
const cleanSenders = (senders: string[]): string[] =>
  unique(senders.map((v) => v.trim().toLowerCase()).filter((v) => v.includes('@')))

/** SQL that leaves out rows whose [column] is one of [values], a `?` for each; nothing with none. */
const notIn = (column: string, values: readonly string[]): string => (values.length > 0 ? ` AND ${column} NOT IN (${values.map(() => '?').join(', ')})` : '')

/** Text set as a new draft's body, in the form the editor keeps. */
const escapeForEditor = (text: string): string => escapeHtml(text).replace(/\r?\n/g, '<br>')

/** Settings saved before there were several signatures: each account's plain one becomes a signature
 *  of its own with the same words, the one its mail is signed with, and the identity keeps none. */
function migratedSignatures(identities: Record<string, Partial<Identity>>): Pick<Settings, 'signatures' | 'signatureFor'> & { identities: Record<string, Partial<Identity>> } {
  const signatures: Signature[] = []
  const signatureFor: Record<string, string> = {}
  const accounts = Object.entries(identities)
  const cleared = accounts.map(([email, who], i): [string, Partial<Identity>] => {
    const text = (who.signature ?? '').trim()
    if (text) {
      const id = `signature-${i + 1}`
      signatures.push({ id, name: accounts.length > 1 ? email : 'Signature', html: escapeForEditor(text), text })
      signatureFor[email.toLowerCase()] = id
    }
    return [email, { ...who, signature: '' }]
  })
  return { signatures, signatureFor, identities: Object.fromEntries(cleared) }
}

/** The settings as stored, made whole: what an older version saved gets what's been added since, and
 *  text that can't be read gives the defaults. */
function readSettings(stored: string | null): Settings {
  try {
    const saved = JSON.parse(stored ?? '{}') as Partial<Settings>
    // "Compact" rows, from before the list counted lines, were rows with one line of the message.
    const lines = saved.previewLines ?? ((saved as { density?: string }).density === 'compact' ? 1 : DEFAULT_SETTINGS.previewLines)
    const batch = { ...DEFAULT_SETTINGS.batch, ...saved.batch }
    // Saved before there was a switch: no times meant mail came as it arrived, and still does.
    batch.live = saved.batch?.live === true || batch.times.length === 0
    const signed = saved.signatures === undefined ? migratedSignatures(saved.identities ?? {}) : {}
    const merged = { ...DEFAULT_SETTINGS, ...saved, ...signed, batch, previewLines: lines, summary: cleanSummary({ ...DEFAULT_SETTINGS.summary, ...saved.summary }) }
    const filledIn = ([email, who]: [string, Partial<Identity>]): [string, Identity] =>
      [email, { name: '', signature: '', aliases: [], color: '', notify: true, ...who }]
    // A choice of sidebar entries saved before one of them existed gets it now, in its usual place.
    return {
      ...merged, sidebar: cleanSidebar(merged.sidebar), keys: isKeySet(merged.keys) ? merged.keys : 'edison', keyChanges: cleanAllChanges(merged.keyChanges),
      accepted: cleanSenders(Array.isArray(merged.accepted) ? merged.accepted : []),
      accountNicknames: cleanNicknames(merged.accountNicknames, true),
      folderNicknames: cleanNicknames(merged.folderNicknames, false),
      quietHours: cleanQuiet(merged.quietHours),
      identities: Object.fromEntries(Object.entries(merged.identities).map(filledIn))
    }
  } catch {
    return DEFAULT_SETTINGS
  }
}

export function cleanSummary(summary: Partial<SummarySettings>): SummarySettings {
  return {
    senders: cleanSenders(Array.isArray(summary.senders) ? summary.senders : []),
    every: summary.every === 'weekly' ? 'weekly' : 'daily',
    time: typeof summary.time === 'string' && isTime(summary.time) ? summary.time : '08:00',
    day: clamp(Number(summary.day), 0, 6),
    chosen: summary.chosen === true
  }
}

/** Batches need a time to land at, so without one mail is live. Live keeps its times, for
 *  switching back. */
export function cleanBatch(batch: BatchSettings): BatchSettings {
  const times = unique(batch.times.filter(isTime)).sort().slice(0, 12)
  return {
    live: batch.live === true || times.length === 0,
    times,
    vip: cleanSenders(batch.vip),
    earlyPerDay: clamp(batch.earlyPerDay, 0, 5)
  }
}

/** What's said while a service can't be reached, which a pass that gets through takes away. */
const unreachable = (service: string): string => `Couldn't reach ${service}.`

/** What a server turns a sign-in away with when it's busy, not when the password is wrong: RFC 5530's
 *  codes for that, and Gmail's words for too many connections at once, which come as an [ALERT]. */
const BUSY_CODES = new Set(['UNAVAILABLE', 'INUSE', 'LIMIT', 'SERVERBUG'])
const BUSY_WORDS = /too many (simultaneous )?connections|try again later/i

const named = (service: string): string => `${service.charAt(0).toUpperCase()}${service.slice(1)}`
const refusedWords = (service: string): string => `${named(service)} refused this password.`
const webWords = (service: string): string => `Sign in to ${named(service)} on the web.`

/** Gmail's words for turning a sign-in away until the person signs in on its website, as an [ALERT]. */
const WEB_WORDS = /web login required|log ?in via your web browser/i

/** Gmail turning a sign-in away until the person signs in on its website, after one it found unusual
 *  (a new network, a VPN's exit): `NO [WEBALERT <address>] Web login required.`, or an [ALERT] saying
 *  to log in through the browser. The password is right. */
export function webSignIn(error: unknown): boolean {
  const e = error as { authenticationFailed?: boolean; serverResponseCode?: string; responseText?: string; code?: string; response?: string } | null
  // Sending says it as SMTP's 534 5.7.14, with the same words.
  if (e?.code === 'EAUTH') return WEB_WORDS.test(String(e.response ?? ''))
  return e?.authenticationFailed === true && (String(e.serverResponseCode ?? '').toUpperCase() === 'WEBALERT' || WEB_WORDS.test(String(e.responseText ?? '')))
}

/** The server turned the password away: not a busy one, which is waited out like a lost connection,
 *  nor Gmail wanting a sign-in on its website, which is waited out more slowly. */
export function refusedLogin(error: unknown): boolean {
  const e = error as { authenticationFailed?: boolean; serverResponseCode?: string; responseText?: string } | null
  const busy = BUSY_CODES.has(String(e?.serverResponseCode ?? '').toUpperCase()) || BUSY_WORDS.test(String(e?.responseText ?? ''))
  return e?.authenticationFailed === true && !busy && !webSignIn(error)
}

/** Asked for a connection to an account whose password the server refused: nothing is sent. */
class LoginRefused extends Error {}

/** The password is kept, behind a keyring that isn't open. */
const keyringLocked = (error: unknown): boolean =>
  [KEYRING_SHUT, KEYRING_LOCKED].includes((error as Error | undefined)?.message ?? '')

/** Fixed words: what a server says is never shown, and can't carry anything back to the page. It's
 *  only read for whether a sign-in turned away was busy, which is waited out like a lost connection
 *  and tried again: told "refused this password", people changed a password that was right. */
export function describeFailure(error: unknown, service = 'the mail server'): string {
  const e = error as { authenticationFailed?: boolean; serverResponseCode?: string; responseText?: string; message?: string }
  if (error instanceof SignInExpired) return SIGN_IN_AGAIN
  if (error instanceof LoginRefused) return error.message
  if (webSignIn(error)) return webWords(service)
  if (refusedLogin(error)) return refusedWords(service)
  if (e?.message === SECRET_GONE || keyringLocked(error)) return String(e.message)
  if (e?.message?.includes('All Mail') || e?.message?.includes('no folders')) return String(e.message)
  if (e?.message?.includes('read-only')) return String(e.message)
  return unreachable(service)
}

const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i

/** A server someone typed in. Plain connections aren't possible: only the two kinds of TLS pass. */
function checkServer(server: Server | undefined, what: string): Server {
  const fine = server && HOST.test(server.host) && Number.isInteger(server.port) && server.port > 0 && server.port < 65536 &&
    (server.security === 'tls' || server.security === 'starttls')
  if (!fine) throw new Error(`Check the ${what} server.`)
  return { host: server.host.toLowerCase(), port: server.port, security: server.security }
}

/** Who runs a domain's mail, by where its MX records point. */
const MX_OWNERS: [RegExp, string][] = [
  [/\.(google|googlemail)\.com\.?$/i, 'gmail'],
  [/\.(outlook|hotmail)\.com\.?$/i, 'outlook'],
  [/\.mail\.icloud\.com\.?$/i, 'icloud'],
  [/\.messagingengine\.com\.?$/i, 'fastmail'],
  [/\.zoho\.[a-z.]+$/i, 'zoho'],
  [/\.yahoodns\.net\.?$/i, 'yahoo']
]

const lower = (items: string[]): string[] => items.map((v) => v.trim().toLowerCase())

/** A name typed for a new folder or label, as the parts of its path. What a server keeps for itself,
 *  and what can't be a name anywhere, is turned down in words. */
export function folderParts(name: string, kind: 'folder' | 'label'): string[] {
  const parts = name.split('/').map((part) => part.trim())
  if (!name.trim()) throw new Error(`Give the ${kind} a name.`)
  if (parts.some((part) => !part)) throw new Error('Leave no part of the name empty, before or after a slash.')
  if (name.length > 200) throw new Error('That name is too long.')
  if (/[\u0000-\u001f\u007f*%"\\]/.test(name)) throw new Error('Leave out *, %, " and \\ from the name.')
  const first = parts[0]?.toLowerCase() ?? ''
  if (first === 'inbox' || first === '[gmail]' || first === '[google mail]') throw new Error(`${parts[0]} is the service's own.`)
  return parts
}

type AccountStatus = Pick<AccountView, 'syncedAt' | 'syncing' | 'error' | 'progress'>

/** How many messages have to be coming before it's worth saying so. */
const WORTH_SHOWING = 40
/** How long a lost watch on the inbox waits before trying again, longer each time it's lost again
 *  without having opened, and then the last each time. Syncs carry on regardless. */
const WATCH_RETRY_MS = [2_000, 10_000, 30_000, 60_000]
/** How often every account is read through, whatever its watch says. */
export const PASS_MS = 3 * 60_000
/** The same for an account whose inbox is being watched, while no window is shown: its new mail comes
 *  by itself, and the rest (Sent, labels, folders) is read as soon as a window is. */
export const WATCHED_PASS_MS = 15 * 60_000
/** How long an account waits to try again after a pass that couldn't reach its server, longer each
 *  time it fails again: the network is often back within seconds of waking or of a VPN reconnecting.
 *  After the last, the three-minute passes carry on as usual. */
export const PASS_RETRY_MS = [5_000, 15_000, 30_000, 60_000]
/** How long an account Gmail wants signed in to on its website goes without signing in, before a pass
 *  tries once more: soon enough to carry on by itself after that's done, seldom enough that the tries
 *  don't look like someone guessing. */
export const WEB_SIGN_IN_WAIT_MS = 15 * 60_000
/** How many previews are remade at a time, so the app stays quick while it happens. */
const SNIPPET_STEP = 50
/** How long a watch waits after the server's last word before syncing, so a burst of them (a
 *  phone marking thirty messages read) is one sync. */
export const WATCH_SETTLE_MS = 750

/** One account's snoozes and reminders that a change ended, and whether it queued anything for the
 *  server: archiving a thread that's in the inbox only because a reminder brought it back doesn't. */
interface Ended {
  account: string
  queued: boolean
  snoozes: (ThreadRef & { at: number; until: number })[]
  reminders: { ref: ThreadRef; reminder: KeptReminder }[]
}

/** One account's watch on its inbox, from the moment it starts signing in. */
interface Watch {
  stopped: boolean
  /** The inbox is open and being watched. */
  up: boolean
  watcher: MailWatcher | null
  /** A sync is due once the server has been quiet a moment. */
  settle: NodeJS.Timeout | null
}

export class MailService {
  private status = new Map<string, AccountStatus>()
  private lastTick: number
  /** What landed while the laptop was asleep, (after, upto], for each account that hasn't been read
   *  through since: its next pass tells of what's still unread then, and not the tick, which knows
   *  only what was so before. */
  private readonly overslept = new Map<string, { after: number; upto: number }>()
  private earlyStarted: number | null = null
  private lastHeld: number | null = null
  /** One thing at a time per account: a sync reading Gmail while a change is on its way could put
   *  back what was just archived. */
  private lanes = new Map<string, Promise<unknown>>()
  private flushQueued = new Set<string>()
  private sending = false
  private group: number
  /** Short-lived tokens, kept only in memory. What renews them is in the keyring. */
  private tokens = new Map<string, Tokens>()
  /** A Microsoft sign-in under way: for a new account, or [again] for one that's here. */
  private signingIn: { email: string; clientId: string; code: DeviceCode; again: boolean } | null = null
  private notes = new Map<string, { text: string; until: number }>()
  /** Changes being made on the server now, by their id. */
  private readonly underWay = new Set<number>()
  /** In here before it has signed in, so a second can't start alongside it, and only a watch's own
   *  entry is taken out when it ends: a newer one may have it by then. */
  private watchers = new Map<string, Watch>()
  private watching = false
  /** Accounts whose watch was lost: how many times in a row, and the try waiting to replace it. */
  private rewatches = new Map<string, { losses: number; timer: NodeJS.Timeout | null }>()
  /** Something arrived, or a sync was asked for, during a sync, too late for it to have seen. */
  private syncAgain = new Set<string>()
  /** Each account's folders as its last passes left them (sync.ts). */
  private looked = new Map<string, Map<string, Looked>>()
  /** Each account's pass under way, by its connection, and those cut short because the network changed. */
  private passing = new Map<string, MailSource>()
  private readonly cut = new WeakSet<MailSource>()
  /** Accounts whose passes couldn't reach the server: how many tries in a row, and the next one. */
  private retries = new Map<string, { tries: number; timer: NodeJS.Timeout | null }>()
  /** How many times each account has been removed. A pass notes it as it starts, and stops when it
   *  changes, even if the account has been added back since. */
  private removals = new Map<string, number>()
  /** Messages whose files are being listed from the whole message right now. */
  private listing = new Set<number>()
  /** Drafts open in a composer, and how many composers have each. What the server says about one
   *  waits until it's let go. */
  private holds = new Map<number, number>()
  /** When each draft started changing since it last went up, so a long stretch of typing still goes. */
  private dirtySince = new Map<number, number>()
  private draftsQueued = new Set<string>()
  /** An account whose drafts couldn't reach the server waits this long before they try again. */
  private draftsRetryAt = new Map<string, number>()
  /** How often each copy that has to go has been refused. */
  private copyRefusals = new Map<number, number>()
  /** Drafts thrown away while Undo lasts: when each goes for good, and how it was. */
  private discarding = new Map<number, { at: number; was: Draft }>()
  /** The snoozes and reminders a change ended, by its Undo's number, for Undo to put back with the
   *  mail: each account's, whether it queued anything for the server, and until when it's kept. */
  private ended = new Map<number, { until: number; accounts: Ended[] }>()
  /** Drafts on the server too big to bring here, so they aren't fetched again each pass. */
  private tooBig = new Set<string>()
  /** Searches of the servers, for mail from before the keeping window. */
  private readonly old: OldMail
  /** What's shared with the phone through the home server: settings, snoozes, reminders, pins. */
  private readonly sharing: Sharing

  constructor(private deps: ServiceDeps) {
    this.sharing = new Sharing({
      store: deps.store,
      secrets: deps.secrets,
      place: new LaptopShare({
        settings: () => this.settings(),
        defaults: () => DEFAULT_SETTINGS,
        accounts: () => this.emails(),
        colorOf: (email) => this.identity(email).color,
        takeSettings: (part) => this.takeShared(part),
        rules: () => deps.store.sharedRules() as JsonObject[],
        takeRules: (rules) => {
          deps.store.replaceRules(rules)
          this.rulesChanged(false)
        },
        store: deps.store,
        now: () => this.deps.now(),
        changed: () => this.deps.changed()
      }),
      serverFor: (url, user, secret) => (deps.openShare ?? ((u, n, p) => new HttpSharedServer(u, n, p, this.post)))(url, user, secret),
      changed: () => this.deps.changed(),
      now: () => this.deps.now(),
      settleMs: deps.shareSettleMs,
      pollSeconds: deps.sharePollSeconds
    })
    // A keyring refused at first and opened later: sharing, every account and its watch start again.
    deps.secrets.onOpened(() => {
      this.sharing.goOn()
      background(this.reconnect())
    })
    this.lastTick = deps.now()
    this.group = Math.max(deps.store.lastActionGroup(), deps.now())
    deps.store.failInterrupted(NOT_SURE_SENT)
    // Plain signatures become signatures of the new kind once, the first time this version runs.
    const saved = deps.store.meta('settings')
    if (saved && !('signatures' in (JSON.parse(saved) as object))) this.saveSettings(this.settings())
    this.old = new OldMail({
      store: deps.store,
      accounts: () => this.emails(),
      open: (email) => this.openSource(email),
      keepFrom: () => this.deps.now() - this.settings().backfillDays * DAY_MS,
      now: () => this.deps.now(),
      changed: () => this.deps.changed(),
      parse: (source) => (this.deps.parse ?? parseMail)(source),
      receiver: (email) => receiverOf(this.config(email), this.ownAddresses(email)),
      settleMs: deps.searchSettleMs ?? SEARCH_SETTLE_MS
    })
  }

  /** A read-only connection to an account, signed in, or nothing left open. */
  private async openSource(email: string): Promise<MailSource> {
    const source = this.deps.openSource(this.config(email), await this.login(email))
    try {
      await source.connect()
    } catch (e) {
      await source.close().catch(() => undefined)
      throw e
    }
    return source
  }

  /** The app is on its way out: nothing new is fetched. */
  private ending = false

  private inLane<T>(email: string, work: () => Promise<T>): Promise<T> {
    const last = this.lanes.get(email) ?? Promise.resolve()
    const next = last.then(work, work)
    this.lanes.set(email, next.catch(() => undefined))
    return next
  }

  private get store(): Store {
    return this.deps.store
  }

  private emails(): string[] {
    try {
      return JSON.parse(this.store.meta('accounts') ?? '[]') as string[]
    } catch {
      return []
    }
  }

  private saveEmails(emails: string[]): void {
    this.store.setMeta('accounts', JSON.stringify(emails))
  }

  private statusOf(email: string): AccountStatus {
    let found = this.status.get(email)
    if (!found) {
      found = { syncedAt: null, syncing: false, error: null, progress: null }
      this.status.set(email, found)
    }
    return found
  }

  /** How to reach an account. One added before there were other services is Gmail. */
  private config(email: string): AccountConfig {
    try {
      const saved = JSON.parse(this.store.meta(`config:${email}`) ?? 'null') as AccountConfig | null
      if (saved) return saved
    } catch {
      // Falls through.
    }
    return configFor(email, provider('gmail'))
  }

  private serviceName(email: string): string {
    const name = provider(this.config(email).provider).name
    return name === 'Other' ? 'the mail server' : name
  }

  private folders(email: string): string[] {
    try {
      return JSON.parse(this.store.meta(`folders:${email}`) ?? '[]') as string[]
    } catch {
      return []
    }
  }

  /** What the server lists, each pass: a folder or label made or taken away elsewhere comes and goes. */
  private noteFolders(email: string, source: MailSource): void {
    this.store.setMeta(`folders:${email}`, JSON.stringify(source.folders()))
  }

  /** A folder, or a Gmail label, made from Edit Menu. It goes straight to the server in the account's
   *  lane, as nothing here could show one the server might refuse, and there's nothing to undo; the
   *  next pass lists it like any other. */
  async createFolder(email: string, name: string): Promise<string> {
    if (!this.emails().includes(email)) throw new Error('That account is gone.')
    const { gmail } = this.config(email)
    const kind = gmail ? 'label' : 'folder'
    const parts = folderParts(name, kind)
    const wanted = parts.join('/').toLowerCase()
    if (this.folders(email).some((path) => path.toLowerCase() === wanted)) throw new Error(`There's a ${kind} called that already.`)
    const service = this.serviceName(email)
    return this.inLane(email, async () => {
      let writer: MailWriter | null = null
      try {
        writer = this.deps.openWriter(this.config(email), await this.login(email))
        await writer.connect()
        const path = await writer.createFolder(parts)
        this.store.setMeta(`folders:${email}`, JSON.stringify(unique([...this.folders(email), path])))
        this.deps.changed()
        return path
      } catch (e) {
        if (e instanceof Refused || (e as { responseStatus?: string })?.responseStatus === 'NO') throw new Error(`${service.charAt(0).toUpperCase()}${service.slice(1)} wouldn't make that ${kind}.`)
        throw new Error(describeFailure(e, service))
      } finally {
        await writer?.close().catch(() => undefined)
      }
    })
  }

  /** The accounts whose mail stays out of All Inboxes and what counts every account at once, while
   *  there are several: the only account's inbox is the inbox, whatever was chosen for it. */
  private outsideAll(settings = this.settings()): string[] {
    const emails = this.emails()
    if (emails.length < 2) return []
    const hidden = new Set(settings.hiddenFromAllInboxes)
    return emails.filter((email) => hidden.has(email.toLowerCase()))
  }

  accounts(): AccountView[] {
    const now = this.deps.now()
    const outside = this.outsideAll()
    return this.emails().map((email) => {
      const config = this.config(email)
      const status = this.statusOf(email)
      const note = this.notes.get(email)
      return {
        id: email,
        email,
        ...status,
        error: status.error ?? (this.isRefused(email) ? this.refusedText(email) : note && note.until > now ? note.text : null),
        provider: config.provider,
        providerName: provider(config.provider).name,
        labels: config.gmail,
        folders: this.folders(email),
        unread: this.store.unreadThreads(now, 'm.account = ?', email) + this.store.remindedUnseen(email),
        otherUnread: this.store.unreadThreads(now, 'm.account = ? AND m.focus = 0', email),
        color: this.identity(email).color,
        inAllInboxes: !outside.includes(email)
      }
    })
  }

  /** Signs in to read and to send, so a wrong password is said here and not found later. */
  private async verify(config: AccountConfig, login: Login): Promise<AccountConfig> {
    const name = provider(config.provider).name
    const service = name === 'Other' ? 'the mail server' : name
    const source = this.deps.openSource(config, login)
    let checked = config
    try {
      await source.connect()
      const [first] = source.mailboxes()
      if (first) await source.open(first)
      checked = { ...config, gmail: source.gmail, savesSent: config.savesSent || source.gmail }
    } catch (e) {
      throw new Error(describeFailure(e, service))
    } finally {
      await source.close().catch(() => undefined)
    }
    const sender = this.deps.openSender(checked, login)
    try {
      await sender.check()
    } catch {
      throw new Error(`Mail can be read, but ${service} wouldn't sign in to send.`)
    } finally {
      sender.close()
    }
    return checked
  }

  private keepAccount(email: string, config: AccountConfig, secret: string): void {
    this.deps.secrets.set(`account:${email}`, secret)
    this.store.setMeta(`config:${email}`, JSON.stringify(config))
    this.saveEmails([...this.emails(), email])
    this.deps.changed()
    background(this.syncOne(email))
    this.watch(email)
  }

  private async cleanEmail(raw: string): Promise<string> {
    const email = raw.trim().toLowerCase()
    if (!EMAIL.test(email)) throw new Error("That isn't an email address.")
    await this.deps.secrets.readyForPerson()
    if (!this.deps.secrets.available()) throw new Error('Unlock your system keyring first.')
    if (this.emails().includes(email)) throw new Error('That account is already here.')
    return email
  }

  async addAccount(account: NewAccount): Promise<void> {
    const email = await this.cleanEmail(account.email)
    const chosen: Provider = provider(account.provider)
    if (chosen.signIn === 'microsoft') throw new Error('Outlook signs in with Microsoft, not a password.')
    if (!account.secret.trim()) throw new Error('Enter the password.')
    const custom = chosen.id === 'other'
    const config = configFor(email, chosen, custom ? {
      imap: checkServer(account.imap, 'incoming'),
      smtp: checkServer(account.smtp, 'outgoing'),
      user: account.user?.trim() || email
    } : {})
    // A big service shows its app passwords in groups. On a server of someone's own, a space is a space.
    const secret = custom ? account.secret : cleanSecret(account.secret)
    this.keepAccount(email, await this.verify(config, { secret }), secret)
  }

  /** A new password, or app password, for an account that's here: checked as adding one is, then
   *  kept in place of the old one. Nothing else of the account changes. Its mail, drafts, settings
   *  and the changes waiting to go stay as they are, where removing it and adding it again lost them
   *  all. Its watch and a pass start again at once. */
  async signInAgain(rawEmail: string, rawSecret: string): Promise<void> {
    const email = rawEmail.trim().toLowerCase()
    if (!this.emails().includes(email)) throw new Error('That account is gone.')
    const config = this.config(email)
    if (config.signIn === 'microsoft') throw new Error('Outlook signs in with Microsoft, not a password.')
    if (!rawSecret.trim()) throw new Error('Enter the password.')
    await this.deps.secrets.readyForPerson()
    if (!this.deps.secrets.available()) throw new Error('Unlock your system keyring first.')
    const secret = config.provider === 'other' ? rawSecret : cleanSecret(rawSecret)
    const checked = await this.verify(config, { secret })
    if (!this.emails().includes(email)) throw new Error('That account is gone.')
    this.deps.secrets.set(`account:${email}`, secret)
    this.store.setMeta(`config:${email}`, JSON.stringify(checked))
    this.signedInAgain(email)
  }

  /** The account's new login is kept: what waited on the old one goes again now. */
  private signedInAgain(email: string): void {
    this.store.deleteMeta(`refused:${email}`)
    this.store.deleteMeta(`web-sign-in:${email}`)
    const status = this.statusOf(email)
    status.error = null
    this.stopRetrying(email)
    const rewatch = this.rewatches.get(email)
    if (rewatch?.timer) clearTimeout(rewatch.timer)
    this.rewatches.delete(email)
    const watch = this.watchers.get(email)
    if (watch) this.endWatch(watch)
    this.watchers.delete(email)
    this.draftsRetryAt.delete(email)
    this.deps.changed()
    background(this.syncOne(email))
    this.watch(email)
  }

  /** For an Outlook account that's here, it's Sign in again: the application ID it signed in with,
   *  unless another is given, and finishing keeps everything of the account but its sign-in. */
  async startMicrosoft(rawEmail: string, rawClientId: string): Promise<{ code: string; url: string }> {
    const typed = rawEmail.trim().toLowerCase()
    const again = this.emails().includes(typed) && this.config(typed).signIn === 'microsoft'
    const email = again ? typed : await this.cleanEmail(rawEmail)
    const clientId = rawClientId.trim() || (again ? this.config(email).clientId || this.settings().microsoftClientId : '')
    if (!/^[0-9a-f-]{36}$/i.test(clientId)) throw new Error('That application ID should look like 00000000-0000-0000-0000-000000000000.')
    let code: DeviceCode
    try {
      code = await startDeviceCode(this.post, clientId, this.deps.now())
    } catch (e) {
      throw new Error((e as Error).message.includes('application ID') ? (e as Error).message : "Couldn't reach Microsoft.")
    }
    this.signingIn = { email, clientId, code, again }
    return { code: code.userCode, url: code.url }
  }

  /** Waits for the person to finish on Microsoft's page. */
  async finishMicrosoft(): Promise<void> {
    const pending = this.signingIn
    if (!pending) throw new Error('Start signing in first.')
    const { email, clientId, code, again } = pending
    let tokens: Tokens | null = null
    while (!tokens) {
      if (this.signingIn !== pending || this.deps.now() > code.expiresAt) throw new Error('The sign-in code ran out. Try again.')
      tokens = await pollDeviceCode(this.post, clientId, code, this.deps.now())
      if (!tokens) await new Promise((resolve) => setTimeout(resolve, code.intervalMs))
    }
    this.signingIn = null
    if (again) {
      if (!this.emails().includes(email)) throw new Error('That account is gone.')
      const config = await this.verify({ ...this.config(email), clientId }, { secret: '', accessToken: tokens.access })
      this.tokens.set(email, tokens)
      this.deps.secrets.set(`account:${email}`, tokens.refresh)
      this.store.setMeta(`config:${email}`, JSON.stringify(config))
      return this.signedInAgain(email)
    }
    const domain = email.split('@')[1] ?? ''
    const chosen = provider('outlook')
    // Personal addresses and company ones use different outgoing servers.
    const smtp = chosen.domains.includes(domain) ? chosen.smtp : { ...chosen.smtp, host: 'smtp.office365.com' }
    const config = await this.verify(configFor(email, chosen, { smtp, clientId }), { secret: '', accessToken: tokens.access })
    this.tokens.set(email, tokens)
    this.keepAccount(email, config, tokens.refresh)
  }

  /** Fills in the form for an address on a domain of its own, which is often a big service underneath.
   *  Only ever a guess to be checked by signing in, and only the domain is looked up. */
  async detectProvider(rawEmail: string): Promise<Detected> {
    const email = rawEmail.trim().toLowerCase()
    const known = providerFor(email)
    const domain = email.split('@')[1] ?? ''
    const records = this.deps.records
    if (known.id !== 'other' || !records || !HOST.test(domain)) return { provider: known.id }
    try {
      const hosts = await records.mx(domain)
      const owner = MX_OWNERS.find(([pattern]) => hosts.some((host) => pattern.test(host)))?.[1]
      if (owner) return { provider: owner }
      const imap = await records.srv(`_imaps._tcp.${domain}`)
      const smtp = await records.srv(`_submission._tcp.${domain}`)
      if (!imap || !smtp) return { provider: 'other' }
      return {
        provider: 'other',
        imap: { host: imap.name, port: imap.port, security: 'tls' },
        smtp: { host: smtp.name, port: smtp.port, security: smtp.port === 465 ? 'tls' : 'starttls' }
      }
    } catch {
      return { provider: 'other' }
    }
  }

  private get post(): typeof fetch {
    return this.deps.post ?? fetch
  }

  /** What to sign in with. A token is renewed here, ahead of it running out. */
  private async login(email: string): Promise<Login> {
    // Every connection signs in here, so nothing else need know: an account whose password was
    // refused sends no LOGIN until it's entered again.
    if (this.isRefused(email)) throw new LoginRefused(this.refusedText(email))
    if (this.waitingForWeb(email)) throw new LoginRefused(webWords(this.serviceName(email)))
    const key = `account:${email}`
    const { secrets } = this.deps
    await secrets.ready()
    const secret = secrets.get(key)
    if (!secret) throw new Error(!secrets.has(key) || secrets.available() ? SECRET_GONE : secrets.shut() ? KEYRING_SHUT : KEYRING_LOCKED)
    const config = this.config(email)
    if (config.signIn !== 'microsoft') return { secret }
    const held = this.tokens.get(email)
    const now = this.deps.now()
    if (held && held.expiresAt > now + TOKEN_MARGIN_MS) return { secret: '', accessToken: held.access }
    // An account from before each kept its own ID used the one in settings, which nothing changes now.
    const tokens = await refreshTokens(this.post, config.clientId || this.settings().microsoftClientId, secret, now)
    this.tokens.set(email, tokens)
    if (tokens.refresh !== secret) this.deps.secrets.set(`account:${email}`, tokens.refresh)
    return { secret: '', accessToken: tokens.access }
  }

  /** The server refused this account's password, and it hasn't been entered again since. Kept in the
   *  store, so a restart doesn't try it again either. */
  private isRefused(email: string): boolean {
    return this.store.meta(`refused:${email}`) === '1'
  }

  /** What an account waiting to be signed in to again says: a password refused, or Microsoft's
   *  sign-in no longer renewed. */
  private refusedText(email: string): string {
    return this.config(email).signIn === 'microsoft' ? SIGN_IN_AGAIN : refusedWords(this.serviceName(email))
  }

  /** A refused password is tried again by nothing: not the watch every minute, not the passes, not the
   *  changes or drafts waiting to go. Each try was a wrong LOGIN, sixty or more an hour per account,
   *  which Gmail answers by blocking sign-ins for a while. It waits for Sign in again. */
  private refuse(email: string): void {
    if (!this.emails().includes(email)) return
    this.store.setMeta(`refused:${email}`, '1')
    this.leaveAlone(email, this.refusedText(email))
  }

  /** No more tries, by a pass or the watch, and [said] beside the account. */
  private leaveAlone(email: string, said: string): void {
    this.stopRetrying(email)
    const rewatch = this.rewatches.get(email)
    if (rewatch?.timer) clearTimeout(rewatch.timer)
    this.rewatches.delete(email)
    const watch = this.watchers.get(email)
    if (watch) this.endWatch(watch)
    this.watchers.delete(email)
    this.statusOf(email).error = said
    this.deps.changed()
  }

  /** Until when an account Gmail wants signed in to on its website is left alone, if it is. Kept in
   *  the store, so a restart waits too. */
  private webWaitUntil(email: string): number | null {
    const saved = this.store.meta(`web-sign-in:${email}`)
    return saved === null ? null : Number(saved)
  }

  private waitingForWeb(email: string): boolean {
    return (this.webWaitUntil(email) ?? 0) > this.deps.now()
  }

  /** As a refused password, for a while only: the password is right, and works again once the person
   *  has signed in on the website. Then a pass tries once more, and one that gets through starts the
   *  watch again. */
  private waitForWeb(email: string): void {
    if (!this.emails().includes(email)) return
    this.store.setMeta(`web-sign-in:${email}`, String(this.deps.now() + WEB_SIGN_IN_WAIT_MS))
    this.leaveAlone(email, webWords(this.serviceName(email)))
  }

  removeAccount(email: string): void {
    this.store.deleteMeta(`refused:${email}`)
    this.store.deleteMeta(`web-sign-in:${email}`)
    this.saveEmails(this.emails().filter((e) => e !== email))
    this.removals.set(email, (this.removals.get(email) ?? 0) + 1)
    const watch = this.watchers.get(email)
    if (watch) this.endWatch(watch)
    this.watchers.delete(email)
    const rewatch = this.rewatches.get(email)
    if (rewatch?.timer) clearTimeout(rewatch.timer)
    this.rewatches.delete(email)
    this.stopRetrying(email)
    this.deps.secrets.remove(`account:${email}`)
    this.store.deleteMeta(`config:${email}`)
    this.store.deleteMeta(`folders:${email}`)
    this.tokens.delete(email)
    this.notes.delete(email)
    this.looked.delete(email)
    this.overslept.delete(email)
    this.store.wipeAccount(email)
    for (const draft of this.store.forgetAccount(email)) {
      this.deps.files.clear(draft)
      this.dirtySince.delete(draft)
    }
    this.draftsRetryAt.delete(email)
    const { identities, ...rest } = this.settings()
    const { [email]: _gone, ...kept } = identities
    const { [email]: _arranged, ...labels } = rest.sidebar.labels ?? {}
    this.saveSettings({ ...rest, identities: kept, sidebar: { ...rest.sidebar, labels } })
    this.status.delete(email)
    this.deps.kept?.sweep(this.store.withFiles().map(fileKey))
    this.deps.changed()
  }

  async syncAll(): Promise<void> {
    await Promise.all([...this.emails().map((email) => this.syncOne(email)), this.sharing.check()])
  }

  /** Runs on a timer, every PASS_MS. With no window shown ([hidden]) an account whose inbox is being
   *  watched is read only every WATCHED_PASS_MS; the watch is asked each time whether it still holds,
   *  and one that has been lost or doesn't answer leaves its account to be read now, and each time
   *  until the inbox is watched again. What else went with each pass keeps its pace. */
  async syncDue(hidden: boolean): Promise<void> {
    const due = async (email: string): Promise<void> => {
      const waits = hidden && this.readLately(email) && await this.watchHolds(email)
      if (this.ending) return
      if (!waits) return this.syncOne(email)
      if (this.behind.has(email)) background(this.catchUpFiles(email))
      await this.reportHeld()
    }
    await Promise.all([...this.emails().map(due), this.sharing.check()])
  }

  /** Read through within WATCHED_PASS_MS, with nothing wrong. Half a turn of the timer short of it, as
   *  the timer isn't exact and the pass took a moment, so it's every fifth turn and not every sixth. */
  private readLately(email: string): boolean {
    const { syncedAt, error } = this.statusOf(email)
    const ago = this.deps.now() - (syncedAt ?? -Infinity)
    return !error && ago >= 0 && ago < WATCHED_PASS_MS - PASS_MS / 2
  }

  private async watchHolds(email: string): Promise<boolean> {
    const watch = this.watchers.get(email)
    return watch?.up === true && !watch.stopped && await watch.watcher?.holds() === true
  }

  /** The person asked: a keyring they refused at first is asked for again. */
  async syncNow(): Promise<void> {
    if (this.emails().length > 0) await this.deps.secrets.readyForPerson()
    await this.syncAll()
  }

  /** After waking from sleep, or when the network changes: every connection may be dead, so each
   *  watch starts again, the waits between tries start over, and every account syncs. A pass that
   *  runs before the network is back is tried again within seconds. */
  async reconnect(): Promise<void> {
    this.sharing.restart()
    // A pass on the old connection holds its account until imapflow gives up on it: with the folder
    // locked, a silence it expects, it waits out its quiet time, asks NOOP, and waits it out again,
    // two to three minutes. It's let go of now and runs again at once, on the network there is.
    for (const [email, source] of this.passing) {
      this.cut.add(source)
      this.syncAgain.add(email)
      source.drop()
    }
    for (const email of [...this.retries.keys()]) this.stopRetrying(email)
    if (this.watching) {
      this.stopWatching()
      this.watchAll()
    }
    await this.syncAll()
  }

  /** Soon after a pass that couldn't get through, and a little later each time it fails again. */
  private retrySoon(email: string): void {
    const retry = this.retries.get(email) ?? { tries: 0, timer: null }
    this.retries.set(email, retry)
    const wait = PASS_RETRY_MS[retry.tries]
    if (retry.timer || wait === undefined) return
    retry.tries++
    retry.timer = setTimeout(() => {
      retry.timer = null
      background(this.syncOne(email))
    }, wait)
    retry.timer.unref?.()
  }

  /** The server answered, so saying it can't be reached is out of date. Anything else it said stays
   *  until a pass shows otherwise. */
  private reached(email: string): void {
    const status = this.status.get(email)
    if (!status?.error || status.error !== unreachable(this.serviceName(email))) return
    status.error = null
    this.deps.changed()
  }

  /** Into the log of failures (sync-log.ts), timed from when the connection was opened. */
  private logFailure(email: string, doing: Failure['doing'], error: unknown, started: number, idle = false): void {
    if (error instanceof LoginRefused) return // nothing went out
    // A token turned away is no wrong password: Exchange ends a session's token early (a password
    // change, a new network) and says AUTHENTICATE failed now and then. The next sign-in renews it,
    // and only Microsoft refusing to renew it means signing in again.
    if (this.config(email).signIn === 'microsoft') {
      if (refusedLogin(error)) this.tokens.delete(email)
      if (error instanceof SignInExpired) this.refuse(email)
    } else if (webSignIn(error)) this.waitForWeb(email)
    else if (refusedLogin(error)) this.refuse(email)
    this.deps.failed?.({ account: email, provider: this.config(email).provider, doing, error, ms: performance.now() - started, idle })
  }

  private stopRetrying(email: string): void {
    const retry = this.retries.get(email)
    if (retry?.timer) clearTimeout(retry.timer)
    this.retries.delete(email)
  }

  private async syncOne(email: string): Promise<void> {
    if (!this.emails().includes(email)) return
    const status = this.statusOf(email)
    if (this.isRefused(email)) {
      status.error = this.refusedText(email)
      return void this.deps.changed()
    }
    if (this.waitingForWeb(email)) {
      status.error = webWords(this.serviceName(email))
      return void this.deps.changed()
    }
    // Asked for while one runs, by waking, the window coming back or the button, it goes again once
    // that one ends: the one running may be stuck on a connection that died, and dropping this left
    // its error up until the next three-minute pass.
    if (status.syncing) return void this.syncAgain.add(email)
    status.syncing = true
    this.deps.changed()
    await this.inLane(email, async () => {
      await this.flushNow(email)
      await this.pass(email)
      if (this.draftsDue(email)) await this.pushDraftsNow(email)
    })
    await this.reportHeld()
    if (this.syncAgain.delete(email)) await this.syncOne(email)
  }

  /** Mail shows up as it lands, instead of at the next sync. A sync does the actual reading, so
   *  there's one way into the store, and this only says when. */
  watchAll(): void {
    this.watching = true
    this.emails().forEach((email) => this.watch(email))
  }

  stopWatching(): void {
    this.watching = false
    for (const { timer } of this.rewatches.values()) if (timer) clearTimeout(timer)
    this.rewatches.clear()
    for (const watch of this.watchers.values()) this.endWatch(watch)
    this.watchers.clear()
  }

  private endWatch(watch: Watch): void {
    watch.stopped = true
    if (watch.settle) clearTimeout(watch.settle)
    watch.settle = null
    if (watch.watcher) background(watch.watcher.close())
  }

  private watch(email: string): void {
    const open = this.deps.openWatcher
    if (!open || !this.watching || this.watchers.has(email) || this.isRefused(email) || this.waitingForWeb(email)) return
    const mine: Watch = { stopped: false, up: false, watcher: null, settle: null }
    this.watchers.set(email, mine)
    const started = performance.now()
    // Mail landing, leaving the inbox, or read or flagged elsewhere: each is a reason to look, and
    // what's said in one burst is one look.
    const changed = (): void => {
      if (mine.stopped || mine.settle) return
      mine.settle = setTimeout(() => {
        mine.settle = null
        if (mine.stopped) return
        if (this.statusOf(email).syncing) this.syncAgain.add(email)
        else background(this.syncOne(email))
      }, WATCH_SETTLE_MS)
      mine.settle.unref?.()
    }
    const run = async (): Promise<void> => {
      const login = await this.login(email)
      if (mine.stopped || !this.emails().includes(email)) return
      mine.watcher = open(this.config(email), login)
      await mine.watcher.watch(changed, () => {
        mine.up = true
        if (mine.stopped) return
        // Back after being lost: the server only tells of what happens from now on, so what landed
        // meanwhile is looked for now rather than at the next pass.
        const again = this.rewatches.has(email)
        this.rewatches.delete(email)
        this.reached(email)
        if (again) changed()
      })
    }
    const lost = (): void => {
      // A watch that failed partway, signed in but unable to open the inbox say, still holds its
      // connection: left open, one more was added at every try, a minute apart, until the service
      // turned the account away for having too many.
      if (mine.watcher) background(mine.watcher.close())
      if (this.watchers.get(email) !== mine) return // stopped, or a newer watch has taken over
      this.watchers.delete(email)
      if (!this.watching || !this.emails().includes(email) || this.isRefused(email) || this.waitingForWeb(email)) return
      const rewatch = this.rewatches.get(email) ?? { losses: 0, timer: null }
      this.rewatches.set(email, rewatch)
      if (rewatch.timer) return
      const wait = WATCH_RETRY_MS[Math.min(rewatch.losses, WATCH_RETRY_MS.length - 1)]
      rewatch.losses++
      rewatch.timer = setTimeout(() => {
        rewatch.timer = null
        if (this.emails().includes(email)) this.watch(email)
      }, wait)
      rewatch.timer.unref?.()
    }
    const ended = (error: unknown): void => {
      if (!mine.stopped && (mine.up || error)) this.logFailure(email, 'watch', error, started, mine.up)
    }
    void run().then(() => ended(null), ended).finally(lost)
  }

  private async pass(email: string): Promise<void> {
    if (!this.emails().includes(email)) return // removed while this waited its turn
    const removals = this.removals.get(email) ?? 0
    const removed = (): boolean => (this.removals.get(email) ?? 0) !== removals
    const status = this.statusOf(email)
    const settings = this.settings()
    const config = this.config(email)
    const focusRules = new Map([...settings.alwaysOther.map((a) => [a, false] as const), ...settings.alwaysFocused.map((a) => [a, true] as const)])
    const known = new Map<string, boolean>()
    const knows = (address: string): boolean => {
      const who = address.toLowerCase()
      let answer = known.get(who)
      if (answer === undefined) {
        answer = isVip(who, settings.batch.vip) || this.store.wroteTo(email, who)
        known.set(who, answer)
      }
      return answer
    }
    const own = this.ownAddresses(email)
    let fresh = 0
    let preview: Landed = { from: '', subject: '', account: email, thread: '' }
    /** Who sent what a Summary has already brought, found by this pass. */
    const summed: string[] = []
    /** Who sent new mail, held or not. */
    const senders: string[] = []
    const blocked: number[] = []
    const looked = this.looked.get(email) ?? new Map<string, Looked>()
    this.looked.set(email, looked)
    let source: MailSource | null = null
    let through = false
    const started = performance.now()
    try {
      source = this.deps.openSource(config, await this.login(email))
      this.passing.set(email, source)
      await source.connect()
      this.noteFolders(email, source)
      await syncAccount(source, this.store, {
        account: email,
        email,
        backfillDays: settings.backfillDays,
        // Read for each message as it's stored: a pass can take a while to sign in and fetch, and
        // mail it stores after a sender went into the Summary, or after going live, must follow that.
        rules: () => this.rules(),
        now: this.deps.now(),
        progress: (done, total) => {
          status.progress = total >= WORTH_SHOWING && done < total ? { done, total } : null
          this.deps.changed()
        },
        busy: (box) => this.store.busyUids(email, box),
        looked,
        stopped: removed,
        sort: (mail) => sortMail(mail, own, focusRules.get(mail.from.address.toLowerCase()) ?? null, knows(mail.from.address)),
        parse: this.deps.parse,
        receiver: receiverOf(config, own),
        ruling: (mail, remote, labels, holdFrom) => this.ruled(email, mail, remote, labels, holdFrom),
        screens: (mail, labels, holdFrom, ruled) => this.screens(email, mail, labels, holdFrom, ruled),
        files: async (id, whole) => {
          if (!this.deps.kept || removed()) return
          await this.unpack(id, this.keyOf(id), whole).catch(() => undefined) // fetched when it's asked for
        },
        added: (mail, id, holdFrom, ruled) => {
          if (ruled) this.followRules(email, id, mail.arrived, ruled)
          if (mail.arrived <= holdFrom || binOf(mail.labels) > 0) return
          const current = this.settings() // a sender blocked or muted meanwhile counts
          if (isVip(mail.from.address, current.blocked)) return void blocked.push(id)
          // Back from Trash or Spam, or moved back by another app: a new UID, but not new mail.
          if (this.store.holdsElsewhere(email, id, mail)) return
          if (mail.from.address) senders.push(mail.from.address)
          // Waiting in New senders: nothing is said of a sender until they're accepted.
          if (mail.screened) return
          // Where the rules left it: filed away, or read, it isn't news.
          const left = ruled ? this.store.visibleState(id) : null
          if (ruled && (ruled.quiet || !left)) return
          const labels = left?.labels ?? mail.labels
          const seen = left?.seen ?? mail.seen
          // Mail that waited and has landed since the last tick is the next tick's to tell of. Mail that
          // never waited is no tick's, however lately it came.
          // Nor is what landed while the laptop slept, which the end of this pass tells of together.
          const slept = this.overslept.get(email)
          const together = slept !== undefined && mail.releaseAt > slept.after && mail.releaseAt <= slept.upto
          const mine = mail.releaseAt <= mail.arrived || (mail.releaseAt <= this.lastTick && !together)
          if (!isVip(mail.from.address, current.muted) && this.worthTelling(labels, mail.from.address, seen, email, mail.focused) && mine) {
            if (mail.summary) summed.push(mail.from.name || mail.from.address)
            else {
              fresh++
              const code = signInCode(mail.subject, mail.text)
              preview = { from: mail.from.name || mail.from.address, subject: mail.subject, account: email, thread: mail.thread, ...(code && { code }) }
            }
          }
        }
      })
      await this.readDrafts(email, source, this.deps.now() - settings.backfillDays * DAY_MS, removed)
      status.syncedAt = this.deps.now()
      through = true
      status.error = null
      this.stopRetrying(email)
      // Let in again after Gmail wanted a sign-in on its website: the watch starts again too.
      if (this.webWaitUntil(email) !== null) {
        this.store.deleteMeta(`web-sign-in:${email}`)
        this.watch(email)
      }
    } catch (e) {
      const service = this.serviceName(email)
      // Cut short on purpose: the pass that follows says how it went.
      if (!(source && this.cut.has(source))) {
        status.error = describeFailure(e, service)
        if (!removed()) this.logFailure(email, 'sync', e, started)
        // A token turned away is renewed for the next try, which is soon, as for a lost connection.
        const renew = config.signIn === 'microsoft' && refusedLogin(e)
        if ((status.error === unreachable(service) || renew) && !removed()) this.retrySoon(email)
      }
    } finally {
      if (source && this.passing.get(email) === source) this.passing.delete(email)
      await source?.close().catch(() => undefined)
      status.syncing = false
      status.progress = null
      this.deps.changed()
    }
    if (removed()) {
      // It stopped at its next step. Anything it kept before that goes the way of the account.
      this.store.wipeAccount(email)
      this.store.deleteMeta(`folders:${email}`)
      return
    }
    if (!status.error) background(this.catchUpFiles(email))
    // A reply found in this pass, or mail written to someone, lets what waits from them in.
    this.rescreen()
    const unwanted = this.store.locate(blocked).map((row) => this.store.visibleState(row.id)).filter((s) => s !== null)
    if (unwanted.length > 0) this.change(email, unwanted, { kind: 'trash' }, this.nextGroup(), 0)
    if (senders.length > 0) this.deps.noticed?.(unique(senders.map((a) => a.toLowerCase())))
    const slept = through ? this.overslept.get(email) : undefined
    if (slept) this.overslept.delete(email)
    const late = slept ? this.toTell(this.store.landedFrom(slept.after, slept.upto).filter((mail) => mail.account === email)) : { batch: [], summary: [] }
    summed.push(...late.summary.map((mail) => mail.name || mail.from))
    const all = fresh + late.batch.length
    if (all > 0) this.deps.landed?.(all, fresh === 1 && all === 1 ? preview : undefined)
    if (summed.length > 0) this.deps.summarized?.(summed.length, unique(summed), true)
  }

  /** What of the mail that landed is worth a notice: still unread, and from no one muted, on an account
   *  whose notices are on. A muted sender's mail lands like any other, and only goes unannounced. */
  private toTell(landed: Landing[]): { batch: Landing[]; summary: Landing[] } {
    const settings = this.settings()
    const quiet = this.quietOther(settings)
    const told = landed.filter((mail) =>
      mail.unread && !mail.quiet && !isVip(mail.from, settings.muted) && settings.identities[mail.account]?.notify !== false)
    return { batch: told.filter((mail) => !mail.summary && (mail.focused || !quiet)), summary: told.filter((mail) => mail.summary) }
  }

  /** The rules that are on, in their order: read again only once they change. */
  private rulesOn: MailRule[] | null = null

  private activeRules(email?: string): MailRule[] {
    this.rulesOn ??= this.store.rules().filter((rule) => rule.on)
    return this.rulesOn.filter((rule) => email === undefined || !rule.account || rule.account === email)
  }

  /** What the rules make of a message a sync is storing: only new mail in the inbox, from after the
   *  account was added, that they haven't looked at before. A blocked sender's is going to Trash
   *  whatever they say. */
  private ruled(email: string, mail: ParsedMail, remote: RemoteMail, labels: string[], holdFrom: number): Ruled | null {
    if (remote.arrived <= holdFrom || !labels.includes(INBOX) || binOf(labels) > 0) return null
    if (isVip(mail.from.address, this.settings().blocked)) return null
    const rules = this.activeRules(email)
    // The thread as the store will key it. One with nothing to trace it by is a thread of its own,
    // keyed by where it landed, so it can't be one that was muted.
    const thread = remote.thread || threadOf(mail.references, mail.inReplyTo, mail.messageId, '')
    const muted = this.store.muteOf({ account: email, thread }) !== null
    if (rules.length === 0 && !muted) return null
    const key = ruleKey(remote, mail)
    if (this.store.ruledAlready(email, key, remote.arrived)) return null
    const ruling = decide(rules, ruleMail(mail))
    // A muted thread never comes back to the inbox: its new mail is archived as it lands, unannounced,
    // whatever the rules say, unless one sends it further (to Trash, or a folder).
    if (muted) Object.assign(ruling, { archive: true, mute: true })
    const { gmail } = this.config(email)
    return { key, changes: changesOf(ruling, gmail, this.folders(email)), hold: ruling.hold, quiet: ruling.mute }
  }

  /** A message the rules have looked at is noted, and what they asked of the server goes into the
   *  queue as any change does, so it's shown at once, waits out being offline, and is put back if
   *  the server won't have it. One that would change nothing isn't sent. */
  private followRules(email: string, id: number, arrived: number, ruled: Ruled): void {
    this.store.markRuled(email, ruled.key, arrived)
    const group = this.nextGroup()
    for (const action of ruled.changes) {
      const state = this.store.visibleState(id)
      if (!state) return
      if (changesSomething(state, action)) this.change(email, [state], action, group, 0)
    }
  }

  /** The mail rules, in their order. */
  mailRules(): MailRule[] {
    return this.store.rules()
  }

  /** A rule kept, new or changed, for an account that's here or for all of them. A rule left with no
   *  name is named by its place. */
  saveRule(edit: RuleEdit): MailRule {
    const rules = this.store.rules()
    const old = edit.id === undefined ? undefined : rules.find((rule) => rule.id === edit.id)
    if (edit.id !== undefined && !old) throw new Error('That rule is gone.')
    if (!old && rules.length >= MAX_RULES) throw new Error(`${MAX_RULES} rules at most.`)
    if (edit.account && !this.emails().includes(edit.account) && edit.account !== old?.account) throw new Error('That account is gone.')
    const name = edit.name || old?.name || `Rule ${rules.length + 1}`
    const kept = this.store.saveRule({ ...edit, name })
    if (kept === null) throw new Error('That rule is gone.')
    this.rulesChanged()
    return { ...edit, name, ...kept }
  }

  deleteRule(id: number): void {
    this.store.deleteRule(id)
    this.rulesChanged()
  }

  /** A rule to [to] in the order, counting from 0. */
  moveRule(id: number, to: number): void {
    this.store.moveRule(id, to)
    this.rulesChanged()
  }

  /** The rules changed, here or on the phone: read again before the next message, and shared. */
  private rulesChanged(here = true): void {
    this.rulesOn = null
    if (here) this.sharing.changedHere()
    this.deps.changed()
  }

  /** Apply now: a rule, on or off, over the inbox kept here, as if each message had just come. What
   *  goes to the server waits out Undo, as anything else that takes mail away does, and Undo puts it
   *  all back. What only matters as mail arrives (the Summary, straight through, muting) is left
   *  out: it's here already. */
  applyRule(id: number): RuleApplied {
    const rule = this.store.rules().find((r) => r.id === id)
    if (!rule) throw new Error('That rule is gone.')
    const now = this.deps.now()
    const group = this.nextGroup()
    const wait = this.settings().undoActionSeconds * 1000 + UNDO_GRACE_MS
    const ruling = rulingOf(rule)
    const changed = new Set<number>()
    const did = new Set<RuleApplied['did']>()
    for (const email of this.emails().filter((e) => !rule.account || rule.account === e)) {
      const matched: number[] = []
      for (const row of this.store.ruleRows(email, now)) if (ruleHolds(rule, row.mail)) matched.push(row.id)
      if (matched.length === 0) continue
      for (const action of changesOf(ruling, this.config(email).gmail, this.folders(email))) {
        const states = matched.map((m) => this.store.visibleState(m)).filter((s) => s !== null).filter((s) => changesSomething(s, action))
        if (states.length === 0) continue
        this.change(email, states, action, group, wait)
        states.forEach((s) => changed.add(s.id))
        did.add(doneBy(action))
      }
    }
    const order: RuleApplied['did'][] = ['trash', 'move', 'label', 'archive', 'read', 'flag', 'important']
    return { count: changed.size, undo: changed.size > 0 ? group : null, did: order.find((kind) => did.has(kind)) ?? null }
  }

  /** What decides when mail lands: the batches, who comes straight through, and the Summary. Live,
   *  there are no batch times to wait for, and the Summary keeps its own. */
  private rules(settings = this.settings()): BatchRules {
    const { batch, summary } = settings
    return { times: batch.live ? [] : batch.times, vip: batch.vip, summary }
  }

  /** Mail a sync finds that's already due never passes through a tick's window, which only sees
   *  mail landing from now on, so a sync has to tell about it itself. */
  private worthTelling(labels: string[], from: string, seen: boolean, email: string, focused: boolean): boolean {
    return !seen && labels.includes(INBOX) && !this.ownAddresses(email).includes(from.toLowerCase()) && this.identity(email).notify && (focused || !this.quietOther())
  }

  /** Mail sorted into Other arrives unannounced, when the inbox is split and Settings say so. */
  private quietOther(settings = this.settings()): boolean {
    return settings.focused && settings.notifyFocusedOnly
  }

  /** Who someone is on an account, with anything not yet set filled in. */
  private identity(email: string): Identity {
    const at = this.emails().indexOf(email)
    const spare = ACCOUNT_COLORS[Math.max(0, at) % ACCOUNT_COLORS.length] ?? ''
    const saved: Partial<Identity> = this.settings().identities[email] ?? {}
    return { name: '', signature: '', aliases: [], notify: true, ...saved, color: saved.color || spare }
  }

  private ownAddresses(email: string): string[] {
    return lower([email, ...this.identity(email).aliases])
  }

  /** The account an address is yours on, if it is one of yours. */
  ownerOf(address: string): string | null {
    const who = address.trim().toLowerCase()
    return this.emails().find((email) => this.ownAddresses(email).includes(who)) ?? null
  }

  /** Runs on a timer. Time passing is what delivers a batch and sends what's due, so nothing else
   *  would notice. */
  async tick(): Promise<void> {
    const now = this.deps.now()
    const landed = this.store.landedFrom(this.lastTick, now)
    const batch = landed.filter((mail) => !mail.summary).length
    // Landed while the laptop slept, and its account not read through since: it may have been read or
    // archived on the phone by now, which the pass that waking starts will find.
    const slept = (mail: Landing): boolean => now - mail.at >= BACK_TOLD_WITHIN_MS && (this.statusOf(mail.account).syncedAt ?? 0) <= mail.at
    for (const account of unique(landed.filter(slept).map((mail) => mail.account))) {
      this.overslept.set(account, { after: this.overslept.get(account)?.after ?? this.lastTick, upto: now - BACK_TOLD_WITHIN_MS })
    }
    // Back as a snooze comes back, and told of the same way.
    const reminded = this.store.settleReminders(now, (email) => this.ownAddresses(email))
    if (reminded.length > 0) this.sharing.changedHere()
    const woken = this.store.wokenBetween(this.lastTick, now)
    this.lastTick = now
    if (landed.length + woken.length + reminded.length > 0) {
      const { identities } = this.settings()
      const tell = this.toTell(landed.filter((mail) => !slept(mail)))
      // A snooze or reminder whose time was more than BACK_TOLD_WITHIN_MS ago (the laptop was asleep
      // or off then) brings its thread back to the inbox without a notice: it isn't news by now.
      const recent = (back: { until: number }): boolean => now - back.until <= BACK_TOLD_WITHIN_MS
      const back = [...woken, ...reminded].filter((ref) => recent(ref) && identities[ref.account]?.notify !== false)
      const loud = tell.batch.length + back.length
      // One thread back from its snooze or its reminder, and nothing else: its notice names it, as one
      // new message's does, and opens it. No new mail came, so "1 new message" would be a notice
      // about nothing.
      const only = loud === 1 && back.length === 1 && back[0] ? this.previewOf(back[0], now) : undefined
      if (only) this.deps.landed?.(1, only, true)
      else if (back.length > 0) this.deps.landed?.(loud, undefined, true)
      else if (loud > 0) this.deps.landed?.(loud)
      // A Summary is announced as one, apart from the batch.
      const { summary } = tell
      if (summary.length > 0) this.deps.summarized?.(summary.length, unique(summary.map((mail) => mail.name || mail.from)))
      this.deps.changed()
    }
    if (batch > 0) await this.report('batch', batch)
    this.discardThrown()
    await Promise.all(this.emails().map((email) => this.flush(email)))
    await this.sendDue()
    await Promise.all(this.emails().map((email) => this.pushDrafts(email)))
  }

  /** Who and what a thread is, for its notice: the newest message in it someone else wrote, or the
   *  newest if it's all yours. */
  private previewOf(ref: ThreadRef, now: number): Landed | undefined {
    const messages = this.store.thread(ref.account, ref.thread, now)
    const own = this.ownAddresses(ref.account)
    const last = messages.filter((m) => !own.includes(m.from.address.toLowerCase())).at(-1) ?? messages.at(-1)
    return last && { from: last.from.name || last.from.address, subject: last.subject, account: ref.account, thread: ref.thread }
  }

  private nextGroup(): number {
    this.group += 1
    return this.group
  }

  private change(email: string, states: MailState[], action: MailAction, group: number, wait: number): void {
    if (states.length === 0) return
    this.store.setMailStates(states.map((state) => applied(state, action)))
    this.store.enqueue({ group, account: email, action, ids: states.map((state) => state.id), before: states, due: this.deps.now() + wait })
    this.deps.changed()
    if (wait === 0) background(this.flush(email))
  }

  /** Done here at once, then sent to the server: straight away, or after Undo's had its chance for
   *  the ones that take mail out of sight and any other the page offers Undo for ([undoable]). A
   *  change already sent can't be called back, so an Undo offered for one that went at once would do
   *  nothing. It survives a restart, and waits out being offline. */
  act(targets: ThreadRef[], action: MailAction, undoable = false): number {
    return this.actAfter(targets, action, takesAway(action) || undoable ? this.settings().undoActionSeconds * 1000 + UNDO_GRACE_MS : 0)
  }

  /** The same, waiting [wait] before the server hears of it. */
  private actAfter(targets: ThreadRef[], action: MailAction, wait: number): number {
    const now = this.deps.now()
    const group = this.nextGroup()
    for (const email of new Set(targets.map((t) => t.account))) {
      const mine = targets.filter((t) => t.account === email)
      const { gmail } = this.config(email)
      if (action.kind === 'label' && !gmail) throw new Error('Only Gmail has labels. Use Move instead.')
      if (action.kind === 'move' && !this.folders(email).includes(action.to)) throw new Error("That folder isn't there any more.")
      // On Gmail a label is where mail is moved to: Move puts it on and takes the thread out of the
      // inbox, as Gmail's and Edison's Move do, as one change for Undo.
      const steps: MailAction[] = gmail && action.kind === 'move' ? [{ kind: 'label', label: action.to, add: true }, { kind: 'archive' }] : [action]
      let touchedAny = false
      for (const step of steps) {
        const states = mine.flatMap((ref) => {
          const found = touched(step, this.store.visibleMail(ref, now, reachesBins(step)), gmail)
          // In the inbox only because a reminder brought it back, it's archived by letting the reminder
          // go: on a service with folders, archiving would move your own copy out of Sent.
          return step.kind === 'archive' && this.store.reminder(ref)?.fired && !found.some((s) => s.labels.includes(INBOX)) ? [] : found
        })
        this.change(email, states, step, group, wait)
        touchedAny ||= states.length > 0
      }
      if (endsSnooze(action)) this.endSnoozes(group, email, mine, touchedAny, now + wait)
      if (action.kind === 'read') mine.forEach((ref) => this.store.seeReminder(ref))
    }
    return group
  }

  /** A change already on its way to the server can't be called back: put back here, the server
   *  would make it anyway, and the mail would show where the server no longer has it. */
  undo(token: number): void {
    const restored = new Set<string>()
    const late = new Set<string>()
    for (const item of this.store.actionsInGroup(token)) {
      if (this.underWay.has(item.id)) {
        this.note(item.account, 'Too late to undo')
        late.add(item.account)
        continue
      }
      this.store.restoreMail(item.before)
      this.store.finishAction(item.id)
      restored.add(item.account)
    }
    this.snoozesBack(token, (ended) => !late.has(ended.account) && (restored.has(ended.account) || !ended.queued))
    this.deps.changed()
  }

  /** Archiving, deleting or moving a thread ends its snooze and its reminder. What they were is kept
   *  while Undo lasts, so Undo puts them back with the mail: undone, a snoozed thread went back to
   *  the inbox for good, and one waiting on a reminder lost it. */
  private endSnoozes(group: number, email: string, refs: ThreadRef[], queued: boolean, due: number): void {
    const now = this.deps.now()
    for (const [token, kept] of this.ended) if (kept.until < now) this.ended.delete(token)
    const snoozes = refs.flatMap((ref) => {
      const snooze = this.store.snoozeOf(ref)
      return snooze ? [{ ...ref, ...snooze }] : []
    })
    const reminders = refs.flatMap((ref) => {
      const reminder = this.store.reminderRow(ref)
      return reminder ? [{ ref, reminder }] : []
    })
    if (snoozes.length + reminders.length > 0) {
      const kept = this.ended.get(group) ?? { until: 0, accounts: [] }
      kept.until = Math.max(kept.until, due + RETRY_MS)
      kept.accounts.push({ account: email, queued, snoozes, reminders })
      this.ended.set(group, kept)
    }
    refs.forEach((ref) => this.store.unsnooze(ref))
    refs.forEach((ref) => this.store.unremind(ref))
    this.sharing.changedHere()
  }

  /** The snoozes and reminders [token] ended, put back for the accounts [back] says, unless a new
   *  one was set meanwhile. A snooze whose time has passed meanwhile stays ended. */
  private snoozesBack(token: number, back: (ended: Ended) => boolean): void {
    const kept = this.ended.get(token)
    if (!kept) return
    this.ended.delete(token)
    const now = this.deps.now()
    let any = false
    for (const ended of kept.accounts.filter(back)) {
      for (const { at, until, ...ref } of ended.snoozes) {
        if (until <= now || this.store.snoozeOf(ref)) continue
        this.store.snooze(ref, at, until)
        any = true
      }
      for (const { ref, reminder } of ended.reminders) {
        if (this.store.reminderRow(ref)) continue
        this.store.putReminderBack(ref, reminder)
        any = true
      }
    }
    if (any) this.sharing.changedHere()
  }

  /** At most one waits behind the one running, so a change made as a flush finishes isn't left for
   *  the next tick, and a stalled connection doesn't pile them up. */
  private async flush(email: string): Promise<void> {
    if (this.flushQueued.has(email) || this.isRefused(email) || this.store.dueActions(email, this.deps.now()).length === 0) return
    this.flushQueued.add(email)
    await this.inLane(email, () => {
      this.flushQueued.delete(email)
      return this.flushNow(email)
    })
  }

  private async flushNow(email: string): Promise<void> {
    const due = this.store.dueActions(email, this.deps.now())
    if (due.length === 0) return
    let writer: MailWriter | null = null
    const started = performance.now()
    try {
      writer = this.deps.openWriter(this.config(email), await this.login(email))
      await writer.connect()
      this.reached(email)
      for (const item of due) await this.perform(writer, email, item)
    } catch (e) {
      this.logFailure(email, 'changes', e, started)
      // Not reached, so nothing is lost: it all goes again later, in the same order.
      this.statusOf(email).error = describeFailure(e, this.serviceName(email))
      const later = this.deps.now() + RETRY_MS
      for (const item of this.store.dueActions(email, this.deps.now())) this.store.retryAction(item.id, later, item.attempts)
    } finally {
      await writer?.close().catch(() => undefined)
      this.deps.changed()
    }
  }

  /** Each folder is its own command, and a message's folder and UID are looked up now, not when it
   *  was queued: an earlier move in the queue may have changed both. */
  private async perform(writer: MailWriter, email: string, item: PendingAction): Promise<void> {
    const byBox = new Map<string, Located[]>()
    for (const row of this.store.locate(item.ids)) byBox.set(row.box, [...(byBox.get(row.box) ?? []), row])
    this.underWay.add(item.id)
    try {
      for (const [box, rows] of byBox) {
        const moved = await writer.apply(box, rows.map((row) => row.uid), item.action)
        this.settle(email, item.action, rows, moved)
      }
    } catch (e) {
      if (!(e instanceof Refused)) throw e
      if (item.attempts + 1 < REFUSALS_ALLOWED) return this.store.retryAction(item.id, this.deps.now() + RETRY_MS, item.attempts + 1)
      this.store.restoreMail(item.before)
      this.store.finishAction(item.id)
      this.note(email, `${this.serviceName(email)} wouldn't make a change, so it's been put back.`)
      return
    } finally {
      this.underWay.delete(item.id)
    }
    this.store.finishAction(item.id)
  }

  private note(email: string, text: string): void {
    this.notes.set(email, { text, until: this.deps.now() + NOTE_MS })
    this.deps.changed()
  }

  /** Brings rows in line with where the server put the mail. Without a new UID to go on, the row goes
   *  and the next sync finds the message where it landed. */
  private settle(email: string, action: MailAction, rows: Located[], moved: Moved | null): void {
    if (action.kind === 'forever') return this.store.dropIds(rows.map((row) => row.id))
    if (!moved) return
    const { to, map } = moved
    if (!to || !map) return this.store.dropIds(rows.map((row) => row.id))
    const { gmail } = this.config(email)
    for (const row of rows) {
      const uid = map.get(row.uid)
      if (uid === undefined) this.store.dropIds([row.id])
      else this.store.rehome(row.id, to.id, uid, gmail ? null : labelsOf(to, [], false))
    }
  }

  /** Snoozed, a thread leaves the inbox here until [until], then comes back to the top of it. One
   *  that isn't in the inbox, archived or from before the window, is put back in it first, or it would
   *  have nowhere to come back to; the number undoes that, as an action's does. */
  snooze(targets: ThreadRef[], until: number): number | null {
    const now = this.deps.now()
    if (until <= now) throw new Error('Pick a time in the future.')
    const away = targets.filter((ref) => !this.store.visibleMail(ref, now, false).some((mail) => mail.labels.includes(INBOX)))
    targets.forEach((ref) => this.store.keepOutside(ref))
    const back = away.length > 0 ? this.act(away, { kind: 'inbox' }, true) : null
    targets.forEach((ref) => this.store.snooze(ref, now, until))
    this.sharing.changedHere()
    this.deps.changed()
    return back
  }

  unsnooze(targets: ThreadRef[]): void {
    targets.forEach((ref) => this.store.unsnooze(ref))
    this.sharing.changedHere()
    this.deps.changed()
  }

  /** A message you sent, and its thread, come back to the inbox at [until] if nobody else has
   *  written in it since. All kept here, as a snooze is: the server isn't told. */
  remind(id: number, until: number): void {
    const now = this.deps.now()
    if (until <= now) throw new Error('Pick a time in the future.')
    const message = this.store.message(id, now)
    if (!message) throw new Error("That message isn't here any more.")
    if (!this.ownAddresses(message.account).includes(message.from.address.toLowerCase())) throw new Error('Only for mail you sent.')
    this.store.remind({ account: message.account, thread: message.thread, messageId: message.messageId }, message.date, until)
    this.sharing.changedHere()
    this.deps.changed()
  }

  /** Remind me, on any thread: each comes back to the top of the inbox at [until], unread and with a
   *  notice, unless someone else writes in it first, as the phone's Remind me does. Mail already in
   *  it is never the answer: the reminder counts from its newest, or from now. */
  remindThreads(targets: ThreadRef[], until: number): void {
    const now = this.deps.now()
    if (until <= now) throw new Error('Pick a time in the future.')
    let set = 0
    for (const ref of targets) {
      const newest = this.store.thread(ref.account, ref.thread, now).reduce<MessageView | null>((a, m) => (a && a.date >= m.date ? a : m), null)
      const message = newest && this.store.message(newest.id, now)
      if (!message) continue
      this.store.remind({ account: ref.account, thread: ref.thread, messageId: message.messageId }, Math.max(now, message.date), until)
      set++
    }
    if (set === 0) throw new Error("That thread isn't here any more.")
    this.sharing.changedHere()
    this.deps.changed()
  }

  unremind(targets: ThreadRef[]): void {
    targets.forEach((ref) => this.store.unremind(ref))
    this.sharing.changedHere()
    this.deps.changed()
  }

  /** Only this laptop ever knew what was opened, so this is all there is to forget. */
  clearRecent(): void {
    this.store.forgetSeen()
    this.deps.changed()
  }

  /** The searches made lately, newest first, for the empty search box to offer. */
  searches(): string[] {
    try {
      return cleanSearches(JSON.parse(this.store.meta('searches') ?? '[]'))
    } catch {
      return []
    }
  }

  /** A search was used: it goes first. */
  rememberSearch(text: string): string[] {
    return this.keepSearches(withSearch(this.searches(), text))
  }

  /** One search let go of, or with none named, all of them. */
  forgetSearch(text: string | null): string[] {
    return this.keepSearches(text === null ? [] : this.searches().filter((kept) => kept !== text))
  }

  private keepSearches(list: string[]): string[] {
    this.store.setMeta('searches', JSON.stringify(list))
    return list
  }

  /** Muted, a thread leaves the inbox, and what lands in it from then on is archived as it comes,
   *  unannounced (`ruled`). Like a pin it's kept here and shared with the phone; only the archive goes
   *  to the mail server, and the number undoes it as an action's does. Unmuting changes no mail. */
  mute(targets: ThreadRef[], on: boolean): number | null {
    const now = this.deps.now()
    let back: number | null = null
    if (on) {
      targets.forEach((ref) => this.store.mute(ref, now))
      const inbox = targets.filter((ref) => this.store.visibleMail(ref, now, false).some((mail) => mail.labels.includes(INBOX)) || this.store.reminder(ref)?.fired)
      if (inbox.length > 0) back = this.act(inbox, { kind: 'archive' }, true)
    } else {
      targets.forEach((ref) => this.store.unmute(ref))
    }
    this.sharing.changedHere()
    this.deps.changed()
    return back
  }

  /** Nothing goes to the mail server: a pin is a note about a thread, kept here and shared with the phone. */
  pin(targets: ThreadRef[], on: boolean): void {
    const now = this.deps.now()
    targets.forEach((ref) => (on ? this.store.pin(ref, now) : this.store.unpin(ref)))
    this.sharing.changedHere()
    this.deps.changed()
  }

  overview(): Overview {
    const now = this.deps.now()
    const settings = this.settings()
    const { summary } = settings
    const outside = this.outsideAll(settings)
    return {
      held: this.store.heldCount(now),
      nextBatch: this.nextBatch(now),
      earlyLeft: this.earlyLeft(),
      labels: this.store.labelCounts(now),
      otherUnread: this.store.unreadThreads(now, 'm.focus = 0'),
      today: this.store.unreadThreads(now, `m.arrived >= ?${notIn('m.account', outside)}`, new Date(now).setHours(0, 0, 0, 0), ...outside),
      spam: this.store.spamCount(now),
      assistant: this.store.assistantCounts(now),
      summary: {
        next: summary.senders.length > 0 || this.feedsSummary() ? nextSummaryAfter(now, summary) : null,
        held: this.store.summaryHeld(now),
        unread: this.store.summaryUnread(now),
        latest: this.store.latestSummary(now)
      },
      saved: Object.fromEntries((settings.sidebar.saved ?? []).map((search) => [search.id, this.store.searchUnread(search.text, now)])),
      newSenders: settings.newSenders ? this.store.newSendersCount(now) : 0
    }
  }

  /** A rule that's on can hold mail for the Summary with nobody in it. */
  private feedsSummary(): boolean {
    return this.activeRules().some((rule) => rule.actions.some((a) => a.kind === 'summary'))
  }

  private nextBatch(now: number): number | null {
    const { batch } = this.settings()
    if (batch.live) return null
    return this.store.nextRelease(now) ?? nextBatchAfter(now, batch.times)
  }

  /** A search shows what's kept here first, and below it what the servers find from before the
   *  keeping window, once they've answered. Leaving the search lets go of what they found. */
  list(query: ListQuery, limit = 200): ThreadRow[] {
    const found = this.store.list(query, this.deps.now(), limit, this.outsideAll())
    if (query.kind !== 'search') {
      this.old.leave()
      return found
    }
    return [...found, ...this.old.rows(query.text, found, found.length < limit)]
  }

  /** The accounts whose server couldn't be asked about [text]'s older mail. */
  unsearched(text: string): string[] {
    return this.old.unsearched(text)
  }

  /** The servers are asked again about the search on show, from the start. */
  searchAgain(): void {
    this.old.leave()
    this.deps.changed()
  }

  /** Threads a search found on the server, from before the keeping window, are fetched before
   *  they're opened or acted on. Anything else is here already, and this does nothing. */
  reach(targets: ThreadRef[]): Promise<void> {
    return this.old.bring(targets)
  }

  /** Whether there's a thread to show by that name, outside Trash and Spam. */
  hasThread(ref: ThreadRef): boolean {
    return this.store.hasThread(ref.account, ref.thread, this.deps.now())
  }

  /** Opening a thread reads it, here and on the server, unless [read] is false (Settings can ask for a
   *  wait first, or for nothing until it's marked read). Only what could be seen counts. It goes to the
   *  top of Recently Seen too, unless it was opened from there: that list keeps still while it's read. */
  thread(account: string, thread: string, bins = false, remember = true, read = true): MessageView[] {
    const now = this.deps.now()
    const messages = this.store.thread(account, thread, now, bins)
    if (remember && messages.length > 0) this.store.saw({ account, thread }, now)
    if (messages.length > 0) this.store.useOutside({ account, thread }, now)
    if (read) this.change(account, this.store.unreadMail({ account, thread }, now, bins), { kind: 'read' }, this.nextGroup(), 0)
    if (read) this.store.seeReminder({ account, thread })
    const cut = this.store.filesCut(messages.map((m) => m.id))
    // Opened, a thread's files are likely next: they're fetched while it's being read, newest first.
    const ahead = bins ? [] : messages.filter((m) => m.attachments.length > 0 && this.worthAhead(m.id)).map((m) => m.id).reverse()
    if (cut.length + ahead.length > 0) background(this.listFiles([...new Set([...cut, ...ahead])]))
    const remind = this.store.reminder({ account, thread })
    return remind ? messages.map((m) => ({ ...m, remind })) : messages
  }

  /** A message cut short when it was stored lists only the files in the part that was kept. Once
   *  it's opened, the list is made again from the whole message, so each file can be opened, saved
   *  and forwarded. Failing says nothing: the next look tries again. One message at a time: each
   *  opens a connection, and a thread of scans opening them all at once came near the fifteen
   *  Gmail allows, past which it turns sign-ins away. */
  private async listFiles(ids: number[]): Promise<void> {
    for (const id of ids) this.ahead.set(id, this.deps.now())
    const mine = ids.filter((id) => !this.listing.has(id))
    for (const id of mine) this.listing.add(id)
    for (const id of mine) {
      try {
        await this.wholeAttachments(id)
        this.deps.changed()
      } catch {
        // Tried again the next time it's opened.
      } finally {
        this.listing.delete(id)
      }
    }
  }

  /** What a message's details panel shows beyond the message. Mail kept before its headers were
   *  read has them read now, from the server and read-only, and kept, so it's asked once. Not being
   *  able to reach the server leaves them unknown, and they're tried again next time. */
  async details(id: number): Promise<MessageDetails> {
    const message = this.store.message(id, this.deps.now())
    if (!message) throw new Error("That message isn't here any more.")
    let found: HeaderDetails | null = this.store.details(id)
    if (!found) {
      let source: MailSource | null = null
      try {
        source = this.deps.openSource(this.config(message.account), await this.login(message.account))
        await source.connect()
        const box = source.mailboxes().find((b) => b.id === message.box)
        if (box) {
          await source.open(box)
          const header = await source.header(message.uid)
          if (header) {
            found = await detailsOf(header, receiverOf(this.config(message.account)).checks)
            this.store.saveDetails(id, found)
          }
        }
      } catch {
        // Unknown for now: the panel says so, and the next look tries again.
      } finally {
        await source?.close().catch(() => undefined)
      }
    }
    return { ...(found ?? NO_DETAILS), recorded: found !== null, wroteTo: this.store.wroteTo(message.account, message.from.address) }
  }

  contacts(text: string): Address[] {
    return text.trim() ? this.store.contacts(text, this.deps.now()) : []
  }

  async attachment(id: number, index: number): Promise<WholeAttachment> {
    const kept = this.store.message(id, this.deps.now()) ? await this.deps.kept?.read(this.keyOf(id), index) : null
    if (kept) return kept
    const found = (await this.wholeAttachments(id))[index]
    if (!found) throw new Error("That attachment isn't in the message any more.")
    return found
  }

  /** All of a message's files, in the order it lists them. */
  attachments(id: number): Promise<WholeAttachment[]> {
    return this.wholeAttachments(id)
  }

  /** What a file is called, as far as is known before it's here. */
  attachmentName(id: number, index: number): string | null {
    return this.store.message(id, this.deps.now())?.attachments[index]?.name ?? null
  }

  /** Every file of a message: from what's kept here, or fetched whole and kept from then on. Asked
   *  for again while it's coming, it's the same fetch: a file pressed while its thread's files are
   *  on their way opens when they land. If the list of them was made from a cut copy, it's made
   *  again from this. */
  private async wholeAttachments(id: number): Promise<WholeAttachment[]> {
    if (!this.store.message(id, this.deps.now())) throw new Error("That message isn't here any more.")
    const key = this.keyOf(id)
    const coming = this.coming.get(key)
    if (coming) return coming
    const work = (async () => {
      const kept = await this.deps.kept?.all(key)
      if (kept) return kept
      const { whole } = await this.wholeMessage(id)
      if (!whole) throw new Error("That attachment isn't in the message any more.")
      return this.unpack(id, key, whole)
    })()
    this.coming.set(key, work)
    try {
      return await work
    } finally {
      this.coming.delete(key)
    }
  }

  /** The files in a whole message, listed and kept. A full disk only means they're fetched again. */
  private async unpack(id: number, key: string, whole: Buffer): Promise<WholeAttachment[]> {
    const found = await (this.deps.parseFiles ?? attachmentsOf)(whole)
    this.store.wholeFiles(id, found.map(({ name, type, content }) => ({ name, type, size: content.length })))
    await this.deps.kept?.keep(key, found).catch(() => undefined)
    return found
  }

  /** Messages' files being fetched now, by their key. */
  private readonly coming = new Map<string, Promise<WholeAttachment[]>>()
  /** When each message's files were last fetched ahead of being asked for. */
  private readonly ahead = new Map<number, number>()
  /** Accounts whose older files are being brought in. */
  private readonly catching = new Set<string>()
  /** Accounts that had files to bring in when last looked at: there may be more. */
  private readonly behind = new Set<string>()

  private keyOf(id: number): string {
    const mail = this.store.fileMail(id)
    if (!mail) throw new Error("That message isn't here any more.")
    return fileKey(mail)
  }

  /** Whether a message's files are to be fetched before anyone asks: not here, not huge, and not
   *  just tried. */
  private worthAhead(id: number, mail = this.store.fileMail(id)): boolean {
    const { kept } = this.deps
    if (!kept || !mail || mail.size > MOST_AHEAD || kept.has(fileKey(mail)) || !kept.fits(mail.size)) return false
    return this.deps.now() - (this.ahead.get(id) ?? -Infinity) > AHEAD_AGAIN_MS
  }

  private async bring(source: MailSource, mail: MailWithFiles, key: string): Promise<WholeAttachment[]> {
    let whole: Buffer | null
    try {
      whole = await source.whole(mail.uid, MOST_AHEAD, (got) => this.deps.fetching?.(mail.id, Math.min(got, mail.size), mail.size))
    } catch (e) {
      throw e instanceof TooBig ? e : new Error(describeFailure(e, this.serviceName(mail.account)))
    }
    // Looked up again: the message can have gone, or the app be closing, since it was asked for.
    const now = this.ending ? null : this.store.fileMail(mail.id)
    if (!whole || !now || fileKey(now) !== key) throw new Gone()
    try {
      return await this.unpack(mail.id, key, whole)
    } catch {
      throw new Unreadable()
    }
  }

  /** After a pass: files of mail that's gone are let go, and those of mail that came before files
   *  were kept, or came too big to keep whole, are brought in, newest first and a few at a time.
   *  One connection does for all of them, beside the pass and never in its way. */
  private async catchUpFiles(email: string): Promise<void> {
    const { kept } = this.deps
    if (!kept || this.catching.has(email)) return
    const all = this.store.withFiles()
    kept.sweep(all.map(fileKey))
    const wanted = all.filter((mail) => mail.account === email && this.worthAhead(mail.id, mail)).slice(0, MOST_CATCH_UP)
    if (wanted.length === 0) return void this.behind.delete(email)
    this.behind.add(email)
    this.catching.add(email)
    let source: MailSource | null = null
    try {
      source = await this.openSource(email)
      let open = ''
      for (const mail of wanted) {
        if (this.ending || !this.emails().includes(email)) return
        const key = fileKey(mail)
        if (kept.has(key) || this.coming.has(key) || !this.store.fileMail(mail.id)) continue
        this.ahead.set(mail.id, this.deps.now())
        if (open !== mail.box) {
          const box = source.mailboxes().find((b) => b.id === mail.box)
          if (!box) continue
          await source.open(box)
          open = mail.box
        }
        const work = this.bring(source, mail, key)
        // Pressed meanwhile, a file waits for this and isn't fetched beside it.
        this.coming.set(key, work)
        try {
          await work
        } catch (e) {
          // It came whole and can't be read: fetching it again, every ten minutes, wouldn't change that.
          if (e instanceof Unreadable) this.ahead.set(mail.id, Infinity)
          else if (!(e instanceof TooBig || e instanceof Gone)) return // the connection went: the next pass goes on
        } finally {
          this.coming.delete(key)
        }
      }
    } finally {
      this.catching.delete(email)
      await source?.close().catch(() => undefined)
    }
  }

  /** A message as the server has it, every byte, for View original and Save as .eml. Only what's
   *  read from it is kept here, so it's fetched each time it's asked for. */
  async original(id: number): Promise<{ name: string; bytes: Buffer }> {
    const { message, whole } = await this.wholeMessage(id)
    if (!whole) throw new Error("That message isn't on the server any more.")
    return { name: `${message.subject.trim() || 'Message'}.eml`, bytes: whole }
  }

  private async wholeMessage(id: number): Promise<{ message: MessageDetail; whole: Buffer | null }> {
    const message = this.store.message(id, this.deps.now())
    if (!message) throw new Error("That message isn't here any more.")
    let source: MailSource | null = null
    let whole: Buffer | null = null
    try {
      source = this.deps.openSource(this.config(message.account), await this.login(message.account))
      await source.connect()
      const box = source.mailboxes().find((b) => b.id === message.box)
      if (box) {
        await source.open(box)
        // As much as a service takes in one message, and no more, whatever a server would send.
        const size = this.store.fileMail(id)?.size ?? 0
        whole = await source.whole(message.uid, MAX_WHOLE, (got) => this.deps.fetching?.(id, Math.min(got, size), size))
      }
    } catch (e) {
      if (e instanceof TooBig) throw e
      throw new Error(describeFailure(e, this.serviceName(message.account)))
    } finally {
      await source?.close().catch(() => undefined)
    }
    return { message, whole }
  }

  /** A stranger's header picks the address, so the app only ever sends the fixed request the
   *  standard defines, without credentials, and only because the person pressed the button. */
  async unsubscribe(id: number): Promise<UnsubscribeResult & { url?: string }> {
    const message = this.store.message(id, this.deps.now())
    const to = message?.unsubscribeTo
    if (!message || !to) throw new Error('This sender gives no way to unsubscribe.')
    if (to.oneClick && to.web && isPublicHttps(to.web) && (await this.leadsOut(new URL(to.web).hostname))) {
      try {
        const response = await this.post(to.web, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'List-Unsubscribe=One-Click',
          redirect: 'error',
          signal: AbortSignal.timeout(10_000)
        })
        if (response.ok) {
          this.leftBehind(message.from.address)
          return { kind: 'done' }
        }
      } catch {
        // Falls through to the sender's page, if there is one.
      }
    }
    if (to.web) return { kind: 'opened', url: to.web }
    const start = parseMailto(to.mail ?? '')
    const draft = await this.startDraft({ ...start, account: message.account, subject: start.subject || 'Unsubscribe' })
    return { kind: 'draft', draft }
  }

  /** Whether a public-looking name resolves only to public addresses: one leading to this laptop, its
   *  network or the tailnet gets no request from here. One that can't be resolved, or with nothing to
   *  resolve it with, gets none either. */
  private async leadsOut(host: string): Promise<boolean> {
    try {
      const found = (await this.deps.addresses?.(host)) ?? []
      return found.length > 0 && !found.some(isPrivateAddress)
    } catch {
      return false
    }
  }

  private leftBehind(address: string): void {
    const settings = this.settings()
    this.saveSettings({ ...settings, unsubscribed: lower([...new Set([...settings.unsubscribed, address])]) })
    this.deps.changed()
  }

  /** Senders mailing in bulk, other than the ones left behind and the ones in the Summary, which
   *  have sides of their own. */
  subscriptions(): Subscription[] {
    const { unsubscribed, summary } = this.settings()
    const left = new Set(unsubscribed)
    return this.store.subscriptions(this.deps.now()).filter((s) => !left.has(s.address) && !isVip(s.address, summary.senders))
  }

  /** The Summary's senders, with what's here from each, most first; then the ones with nothing here. */
  summarySenders(): Subscription[] {
    const { senders } = this.settings().summary
    const here = this.store.sendersOf(senders.filter((s) => !s.startsWith('@')), this.deps.now())
    const gone = senders.filter((address) => !here.some((s) => s.address === address)).sort()
    return [...here, ...gone.map((address) => ({ account: '', name: '', address, count: 0, latest: 0, message: 0, read: 0, week: 0 }))]
  }

  sender(account: string, address: string): Subscription | null {
    return this.store.sender(account, address, this.deps.now())
  }

  /** Senders left behind: first those with mail still here, biggest first, then the ones whose mail has gone. */
  unsubscribed(): Subscription[] {
    const left = this.settings().unsubscribed
    const here = this.store.subscriptions(this.deps.now()).filter((s) => left.includes(s.address))
    const gone = left.filter((address) => !here.some((s) => s.address === address)).sort()
    return [...here, ...gone.map((address) => ({ account: '', name: '', address, count: 0, latest: 0, message: 0, read: 0, week: 0 }))]
  }

  clearSender(account: string, address: string): number {
    return this.act(this.store.threadsFrom(account, address, this.deps.now()), { kind: 'trash' })
  }

  /** A person's say about a sender beats any guess, for what they've sent and what comes next. */
  setFocus(address: string, focused: boolean): void {
    const who = address.trim().toLowerCase()
    const settings = this.settings()
    const without = (list: string[]): string[] => list.filter((a) => a !== who)
    this.saveSettings({
      ...settings,
      alwaysFocused: focused ? [...without(settings.alwaysFocused), who] : without(settings.alwaysFocused),
      alwaysOther: focused ? without(settings.alwaysOther) : [...without(settings.alwaysOther), who]
    })
    this.store.setFocus(who, focused)
    this.deps.changed()
  }

  /** The answer is a draft like any other, so it waits out Undo and goes through the same door. The
   *  organizer's address comes from a stranger, which is why it takes a press of a button. */
  rsvp(id: number, answer: Rsvp): { id: number; when: number } {
    const message = this.store.message(id, this.deps.now())
    const facts = message?.facts
    const invite = facts?.type === 'event' ? facts.invite : null
    if (!message || !invite) throw new Error('This invitation has nothing to answer.')
    const words: Record<Rsvp, string> = { ACCEPTED: 'Accepted', TENTATIVE: 'Maybe', DECLINED: 'Declined' }
    const draft = this.store.addDraft({
      account: message.account, from: invite.attendee, to: invite.organizer, cc: '', bcc: '',
      subject: `${words[answer]}: ${invite.summary || message.subject}`,
      html: '', text: `${words[answer]}: ${invite.summary || message.subject}`,
      quote: null, inReplyTo: message.messageId, references: `${message.references} ${message.messageId}`.trim(),
      files: [], ical: replyIcs(invite, invite.attendee, answer, this.deps.now()), updated: this.deps.now()
    })
    return { id: draft, when: this.send(draft) }
  }

  drafts(): Draft[] {
    return this.store.drafts().filter((draft) => !this.discarding.has(draft.id)).map((draft) => this.offered(draft))
  }

  /** One draft as it's kept now: what a composer opens, rather than a list's copy from a moment ago. */
  draft(id: number): Draft | null {
    const draft = this.store.draft(id)
    return draft && !this.discarding.has(id) ? this.offered(draft) : null
  }

  /** What the composer is to offer: Send & Archive, while the thread it answers is in the inbox. */
  private offered(draft: Draft): Draft {
    return { ...draft, archivable: draft.about !== undefined && this.store.inInbox(draft.about, this.deps.now()) }
  }

  async startDraft(start: DraftStart): Promise<Draft> {
    const base = {
      from: '', to: '', cc: '', bcc: '', subject: '', html: '', text: '', quote: null, inReplyTo: '', references: '',
      files: [], updated: this.deps.now()
    }
    if (start.kind === 'new') {
      const account = start.account ?? this.emails()[0]
      if (!account) throw new Error('Add an account first.')
      const text = start.text ?? ''
      const html = text ? escapeForEditor(text) : ''
      return this.draftOrThrow(this.store.addDraft({
        ...base, account, to: start.to ?? '', cc: start.cc ?? '', bcc: start.bcc ?? '', subject: start.subject ?? '', text, html
      }))
    }
    const message = this.store.message(start.message, this.deps.now())
    if (!message) throw new Error("That message isn't here any more.")
    if (start.kind === 'again') return this.offered(await this.sendAgain(message))
    const about = { account: message.account, thread: message.thread }
    if (start.kind === 'forward') {
      const id = this.store.addDraft({
        ...base, account: message.account, subject: forwardSubject(message.subject), quote: quoteOf(message, 'forward'), about
      })
      // A cut message may have files its stored list doesn't know about.
      if (message.attachments.length > 0 || message.truncated) await this.carryAttachments(id, message.id)
      return this.offered(this.draftOrThrow(id))
    }
    const own = this.ownAddresses(message.account)
    return this.offered(this.draftOrThrow(this.store.addDraft({
      ...base,
      about,
      account: message.account,
      // Answered from whichever of your addresses it came to.
      from: [...message.to, ...message.cc].map((a) => a.address.toLowerCase()).find((a) => own.includes(a)) ?? '',
      ...replyTargets(message, own, start.kind === 'replyAll'),
      subject: replySubject(message.subject),
      // Settings can start a reply with nothing quoted. It still answers the message, threaded with it.
      quote: this.settings().quoteReplies ? quoteOf(message, 'reply') : null,
      inReplyTo: message.messageId,
      references: `${message.references} ${message.messageId}`.trim()
    })))
  }

  /** A message that was sent, as a new draft: who it went to, its words, its files and its pictures,
   *  read from the whole of it as a draft from the server is. It's a message of its own, with an ID
   *  of its own once it goes, and in a thread only if what was sent was an answer in one. It waits in
   *  the composer: nothing here sends it. */
  private async sendAgain(message: MessageDetail): Promise<Draft> {
    const own = this.ownAddresses(message.account)
    if (!wasSent(message.labels) || !own.includes(message.from.address.toLowerCase())) throw new Error("That isn't a message you sent.")
    const { bytes } = await this.original(message.id)
    const parsed = await parseDraft(bytes)
    if ([...parsed.files, ...parsed.pictures].reduce((sum, file) => sum + file.content.length, 0) > MAX_DRAFT_BYTES) throw new Error(TOO_BIG)
    if (!this.emails().includes(message.account)) throw new Error('That account is gone.')
    if (!parsed.inReplyTo) parsed.references = ''
    // Signed as it was: with the signature at its end, or with none if it had none of yours.
    const { signatures } = this.settings()
    const bare = importedDraft(parsed, message.account, own, []).text
    const signed = signatures.find((s) => importedDraft(parsed, message.account, own, s.text).text !== bare)
    const id = this.keepImported(message.account, parsed, undefined, this.deps.now(), own, signed ? [signed.text] : [])
    this.store.saveDraft({
      ...this.draftOrThrow(id), signature: signed?.id ?? '',
      ...(parsed.inReplyTo ? { about: { account: message.account, thread: message.thread } } : {})
    })
    return this.draftOrThrow(id)
  }

  private draftOrThrow(id: number): Draft {
    const draft = this.store.draft(id)
    if (!draft) throw new Error("That draft isn't here any more.")
    return draft
  }

  /** A forward takes every attachment the whole message has, not only those in the list kept here.
   *  Being offline loses them and says so. */
  private async carryAttachments(id: number, message: number): Promise<void> {
    const draft = this.draftOrThrow(id)
    try {
      for (const found of await this.wholeAttachments(message)) {
        draft.files.push(this.deps.files.fromBytes(id, found.name, found.type, found.content))
      }
      this.store.saveDraft(draft)
    } catch {
      this.store.saveDraft({ ...draft, error: "The attachments couldn't be fetched, so they're not on this forward." })
    }
  }

  /** A reply to, or a forward of, a message opened from a file, made as one kept here would make it:
   *  from the account it was sent to when that's yours, or the first. Nothing of it is kept, so a
   *  forward takes its files from [files]. */
  startDraftFromFile(message: MessageDetail, files: WholeAttachment[], kind: 'reply' | 'replyAll' | 'forward'): Draft {
    const sentTo = [...message.to, ...message.cc].map((a) => this.ownerOf(a.address)).find(Boolean)
    const account = sentTo ?? this.emails()[0]
    if (!account) throw new Error('Add an account first.')
    const base = {
      account, from: '', to: '', cc: '', bcc: '', subject: '', html: '', text: '', quote: null, inReplyTo: '', references: '',
      files: [], updated: this.deps.now()
    }
    if (kind === 'forward') {
      const id = this.store.addDraft({ ...base, subject: forwardSubject(message.subject), quote: quoteOf(message, 'forward') })
      const draft = this.draftOrThrow(id)
      for (const found of files) draft.files.push(this.deps.files.fromBytes(id, found.name, found.type, found.content))
      this.store.saveDraft(draft)
      return this.draftOrThrow(id)
    }
    const own = this.ownAddresses(account)
    return this.draftOrThrow(this.store.addDraft({
      ...base,
      from: [...message.to, ...message.cc].map((a) => a.address.toLowerCase()).find((a) => own.includes(a)) ?? '',
      ...replyTargets(message, own, kind === 'replyAll'),
      subject: replySubject(message.subject),
      quote: this.settings().quoteReplies ? quoteOf(message, 'reply') : null,
      inReplyTo: message.messageId,
      references: `${message.references} ${message.messageId}`.trim()
    }))
  }

  /** Kept here at once, and in the account's Drafts once it has been left alone a moment. Saving
   *  what's there already changes nothing, so a composer closed untouched sends nothing up.
   *  [base] is the draft's `updated` that the words being saved started from: the copy the composer
   *  opened, or what its last save returned. A draft changed since, elsewhere, isn't written over
   *  with words that never saw that change. Returns the draft's `updated` now, which no two saves
   *  share, for the next save to start from. */
  saveDraft(id: number, edit: DraftEdit, base?: number): number {
    const draft = this.draftOrThrow(id)
    if (draft.state === 'queued' || draft.state === 'sending') throw new Error('This is already on its way.')
    if (base !== undefined && base !== draft.updated) throw new Error(DRAFT_CHANGED)
    if (!this.emails().includes(edit.account)) throw new Error('That account is gone.')
    if (draft.state === 'draft' && draft.error === null && !changes(draft, edit)) return draft.updated
    // Moved to another account, its copy leaves the first one's Drafts.
    if (edit.account !== draft.account) this.letCopyGo(id)
    const now = Math.max(this.deps.now(), draft.updated + 1)
    this.store.saveDraft({ ...draft, ...edit, state: 'draft', error: null, updated: now })
    this.touched(id, now)
    this.deps.changed()
    return now
  }

  private touched(id: number, now: number): void {
    if (!this.dirtySince.has(id)) this.dirtySince.set(id, now)
  }

  /** A composer has the draft open, or has let it go. */
  holdDraft(id: number, on: boolean): void {
    const holding = (this.holds.get(id) ?? 0) + (on ? 1 : -1)
    if (holding > 0) this.holds.set(id, holding)
    else this.holds.delete(id)
  }

  /** Thrown away. With Undo on offer ([undoable]) it leaves Drafts at once and goes for good, its
   *  copy on the server too, once Undo has had its time; until then nothing of it changes anywhere,
   *  and a message waiting to go waits as a draft instead, so it can't leave meanwhile. */
  discardDraft(id: number, undoable = false): void {
    const draft = this.store.draft(id)
    if (draft?.state === 'sending') throw new Error('This is already on its way.')
    if (undoable && draft) {
      if (draft.state === 'queued') this.store.saveDraft({ ...draft, state: 'draft', sendAt: null })
      this.discarding.set(id, { at: this.deps.now() + this.settings().undoActionSeconds * 1000 + UNDO_GRACE_MS, was: draft })
      this.deps.changed()
      return
    }
    this.discarding.delete(id)
    this.letCopyGo(id)
    this.store.deleteDraft(id)
    this.deps.files.clear(id)
    this.dirtySince.delete(id)
    if (draft) this.sendFailureDealt(draft.account)
    this.deps.changed()
  }

  /** Undo for a draft thrown away: it's back as it was, waiting to go again if it was. */
  undiscardDraft(id: number): void {
    const thrown = this.discarding.get(id)
    if (!thrown) throw new Error('Too late: that draft has gone.')
    this.discarding.delete(id)
    const draft = this.store.draft(id)
    if (draft && thrown.was.state === 'queued') this.store.saveDraft({ ...draft, state: 'queued', sendAt: thrown.was.sendAt })
    this.deps.changed()
  }

  /** Drafts thrown away whose Undo has run out, or all of them when the app is closing. */
  private discardThrown(all = false): void {
    const now = this.deps.now()
    for (const [id, { at }] of this.discarding) if (all || at <= now) this.discardDraft(id)
  }

  /** The draft's copy on the server is to go, now or as soon as the server can be reached, and the
   *  draft goes up afresh if it's a draft again later. */
  private letCopyGo(id: number): void {
    const link = this.store.draftLink(id)
    if (!link?.copy) return
    this.store.queueDraftCopy(link.account, link.copy)
    this.store.linkDraft(id, null, 0)
    background(this.pushDrafts(link.account))
  }

  /** The drafts of an account that are due to go up: changed since they last did, and left alone
   *  for a moment or changing for a while. All of them when the app is closing. */
  private dueDrafts(email: string, all = false): DraftLink[] {
    const now = this.deps.now()
    return this.store.draftLinks(email).filter((d) => d.state === 'draft' && d.updated > d.pushed && !this.discarding.has(d.id) &&
      (all || now - d.updated >= DRAFT_QUIET_MS || now - (this.dirtySince.get(d.id) ?? d.updated) >= DRAFT_MOST_MS))
  }

  private draftsDue(email: string, all = false): boolean {
    if (!all && (this.draftsRetryAt.get(email) ?? 0) > this.deps.now()) return false
    return this.store.draftCopies(email).length > 0 || this.dueDrafts(email, all).length > 0
  }

  /** At most one waits behind the one running, as with changes to mail. */
  private async pushDrafts(email: string, all = false): Promise<void> {
    if (this.draftsQueued.has(email) || this.isRefused(email) || !this.draftsDue(email, all)) return
    this.draftsQueued.add(email)
    await this.inLane(email, () => {
      this.draftsQueued.delete(email)
      return this.pushDraftsNow(email, all)
    })
  }

  /** Copies that have to go go first, then drafts that changed go up. Not reaching the server loses
   *  nothing: it's all still here, and goes in a minute or with the next sync. */
  private async pushDraftsNow(email: string, all = false): Promise<void> {
    // Asked for before the last try failed, it waits for the time that try set.
    if (!this.emails().includes(email) || !this.draftsDue(email, all)) return
    const copies = this.store.draftCopies(email)
    const due = this.dueDrafts(email, all)
    if (copies.length === 0 && due.length === 0) return
    let writer: MailWriter | null = null
    const started = performance.now()
    try {
      writer = this.deps.openWriter(this.config(email), await this.login(email))
      await writer.connect()
      this.reached(email)
      for (const copy of copies) await this.deleteCopy(writer, email, copy)
      for (const { id } of due) await this.pushDraft(writer, email, id)
      this.draftsRetryAt.delete(email)
    } catch (e) {
      this.logFailure(email, 'drafts', e, started)
      this.draftsRetryAt.set(email, this.deps.now() + RETRY_MS)
    } finally {
      await writer?.close().catch(() => undefined)
    }
  }

  /** A copy the server keeps refusing to delete is let go of in the end, and said, rather than
   *  holding up every draft behind it. */
  private async deleteCopy(writer: MailWriter, email: string, copy: DraftCopy & { id: number }): Promise<void> {
    try {
      await writer.deleteDraft(copy)
    } catch (e) {
      if (!(e instanceof Refused)) throw e
      const refused = (this.copyRefusals.get(copy.id) ?? 0) + 1
      this.copyRefusals.set(copy.id, refused)
      if (refused < REFUSALS_ALLOWED) return
      this.note(email, `${this.serviceName(email)} wouldn't delete an old copy of a draft. It may still be in Drafts there.`)
    }
    this.copyRefusals.delete(copy.id)
    this.store.dropDraftCopy(copy.id)
  }

  /** The draft as it is now goes up, and then the copy it replaces goes. It's built from a reading
   *  taken here: what's typed meanwhile leaves it due again, and a draft sent, thrown away or moved
   *  to another account meanwhile takes the new copy straight back off. */
  private async pushDraft(writer: MailWriter, email: string, id: number): Promise<void> {
    const draft = this.store.draft(id)
    const link = this.store.draftLink(id)
    if (!draft || !link || draft.state !== 'draft' || draft.account !== email) return
    const old = link.copy
    if (isBlank(draft)) {
      if (old) await writer.deleteDraft(old)
      this.store.linkDraft(id, null, draft.updated)
      return
    }
    const from = (draft.from || draft.account).toLowerCase()
    const sender = this.ownAddresses(email).includes(from) ? from : email
    const messageId = draftMessageId(sender)
    let raw: Buffer
    try {
      raw = await draftRaw(draftCopy(draft, sender, this.identity(email), (file) => this.deps.files.path(id, file), this.deps.now(), this.signedWith(draft)), messageId)
    } catch {
      // Something of it can't be read here, a file gone from the profile say: trying again won't
      // help, and it mustn't hold up the drafts after it.
      this.store.linkDraft(id, old, draft.updated)
      return
    }
    let copy: DraftCopy
    try {
      copy = await writer.saveDraft(raw, messageId)
    } catch (e) {
      if (!(e instanceof Refused)) throw e
      // Asking again won't help this version. It stays here, and the next change tries again.
      this.store.linkDraft(id, old, draft.updated)
      this.note(email, `${this.serviceName(email)} wouldn't keep a draft in its Drafts. It's still here.`)
      return
    }
    const now = this.store.draft(id)
    if (!now || now.state !== 'draft' || now.account !== email) {
      await writer.deleteDraft(copy).catch(() => this.store.queueDraftCopy(email, copy))
      return
    }
    this.store.linkDraft(id, copy, draft.updated)
    if (now.updated === draft.updated) this.dirtySince.delete(id)
    if (old && !(old.uid === copy.uid && old.validity === copy.validity)) {
      await writer.deleteDraft(old).catch(() => this.store.queueDraftCopy(email, old))
    }
  }

  /** Drafts from the account's Drafts folder, read-only like the rest of a sync. A draft here whose
   *  copy has gone was sent or thrown away on another device, or replaced there by a newer version,
   *  which comes in as a draft of its own: so a draft changed in one place takes the other's place,
   *  and one changed in both is kept twice, since no one's typing is ever thrown away. A draft open
   *  in a composer, or changed here since it last went up, stays. Drafts saved before the keeping
   *  window began are left on the server. */
  private async readDrafts(email: string, source: MailSource, keepFrom: number, removed: () => boolean): Promise<void> {
    const box = source.drafts()
    if (!box) return
    try {
      const info = await source.open(box)
      const all = new Set(await source.uidsSince(new Date(0)))
      const recent = await source.uidsSince(new Date(keepFrom))
      const known = new Set<number>()
      let changed = false
      for (const link of this.store.draftLinks(email)) {
        const copy = link.copy
        if (!copy) continue
        if (copy.validity !== info.uidValidity) {
          this.store.loseDraftUid(link.id) // found again below by its Message-ID
          continue
        }
        known.add(copy.uid)
        if (all.has(copy.uid) || this.holds.has(link.id) || link.state !== 'draft') continue
        if (link.updated > link.pushed) {
          this.store.linkDraft(link.id, null, 0) // changed here as well: it goes up as a draft of its own
          continue
        }
        this.store.deleteDraft(link.id)
        this.deps.files.clear(link.id)
        this.dirtySince.delete(link.id)
        changed = true
      }
      const going = this.store.draftCopies(email)
      for (const copy of going) if (copy.validity === info.uidValidity) known.add(copy.uid)
      const goingIds = new Set(going.map((copy) => copy.messageId).filter(Boolean))
      const lost = new Map(this.store.draftLinks(email).filter((d) => !d.copy && d.messageId).map((d) => [d.messageId, d]))
      const unknown = recent.filter((uid) => !known.has(uid) && !this.tooBig.has(`${email}:${info.uidValidity}:${uid}`))
      const own = this.ownAddresses(email)
      // Any of them may be at the end of words that went up from here.
      const signature = this.settings().signatures.map((s) => s.text)
      for await (const remote of source.fetch(unknown, MAX_DRAFT_SOURCE)) {
        if (removed()) return
        const cut = remote.size > MAX_DRAFT_SOURCE
        const parsed = await parseDraft(remote.source, cut)
        // Bigger than can be sent from here, it stays where it is: brought in without its files and
        // changed here, it would go back up without them.
        if (cut || [...parsed.files, ...parsed.pictures].reduce((sum, file) => sum + file.content.length, 0) > MAX_DRAFT_BYTES) {
          this.tooBig.add(`${email}:${info.uidValidity}:${remote.uid}`)
          continue
        }
        const copy = { uid: remote.uid, validity: info.uidValidity, messageId: parsed.messageId }
        const again = lost.get(parsed.messageId)
        if (again) {
          this.store.linkDraft(again.id, copy, again.pushed)
          continue
        }
        if (goingIds.has(parsed.messageId)) continue
        this.keepImported(email, parsed, copy, remote.arrived, own, signature)
        changed = true
      }
      if (changed) this.deps.changed()
    } catch {
      // A Drafts folder that won't open or be searched is read again next time; the rest of the sync stands.
    } finally {
      source.done()
    }
  }

  private keepImported(email: string, parsed: Awaited<ReturnType<typeof parseDraft>>, copy: DraftCopy | undefined, saved: number,
    own: string[], signature: string[]): number {
    const { pictures, ...imported } = importedDraft(parsed, email, own, signature)
    const id = this.store.addDraft({ account: email, ...imported, files: [], updated: saved }, copy)
    const files = [
      ...parsed.files.map((file) => this.deps.files.fromBytes(id, safeFileName(file.name), file.type, file.content)),
      // Only a picture by its own bytes goes in the words.
      ...pictures.filter((picture) => pictureType(picture.content) === picture.type)
        .map((picture) => ({ ...this.deps.files.fromBytes(id, safeFileName(picture.name), picture.type, picture.content), cid: picture.cid }))
    ]
    if (files.length > 0) this.store.saveDraft({ ...this.draftOrThrow(id), files })
    return id
  }

  /** [size] is what the file is expected to add, so one that's too big is refused before it's copied. */
  private withFile(id: number, add: (draft: Draft) => Draft['files'][number], size = 0): Draft {
    const draft = this.draftOrThrow(id)
    const used = draft.files.reduce((sum, f) => sum + f.size, 0)
    if (used + size > MAX_DRAFT_BYTES) throw new Error(TOO_BIG)
    const file = add(draft)
    const files = [...draft.files, file]
    if (used + file.size > MAX_DRAFT_BYTES) {
      this.deps.files.remove(id, file)
      throw new Error(TOO_BIG)
    }
    this.store.saveDraft({ ...draft, files })
    this.deps.changed()
    return this.draftOrThrow(id)
  }

  /** Paths come from the system's file picker in the main process, never from the page. Each is
   *  measured first: copying a big one whole, on this process, only to refuse it, held everything up. */
  addFilesFromDisk(id: number, paths: string[]): Draft {
    paths.forEach((path) => this.withFile(id, () => this.deps.files.fromDisk(id, path), this.deps.files.sizeOf(path)))
    return this.draftOrThrow(id)
  }

  /** With [inline], a picture for the words, if its own bytes say it's one that goes there. */
  addFileBytes(id: number, name: string, type: string, bytes: Buffer, inline = false): Draft {
    const picture = inline ? pictureType(bytes) : null
    return this.withFile(id, () => {
      const file = this.deps.files.fromBytes(id, name, picture ?? type, bytes)
      return picture ? { ...file, cid: `${file.id}@xrnmail` } : file
    })
  }

  /** A picture in a draft's words, for the composer to show: only ever a picture, by its own bytes. */
  draftPicture(id: number, file: string): string {
    const found = this.draftOrThrow(id).files.find((f) => f.id === file && f.cid)
    const bytes = found ? this.deps.files.read(id, found) : null
    const type = bytes ? pictureType(bytes) : null
    if (!bytes || !type) throw new Error("That picture isn't here any more.")
    return `data:${type};base64,${bytes.toString('base64')}`
  }

  removeFile(id: number, file: string): Draft {
    const draft = this.draftOrThrow(id)
    const found = draft.files.find((f) => f.id === file)
    if (found) this.deps.files.remove(id, found)
    this.store.saveDraft({ ...draft, files: draft.files.filter((f) => f.id !== file) })
    return this.draftOrThrow(id)
  }

  /** A draft goes out only from an address that's yours, whatever the page sent. */
  private outgoingFrom(draft: Draft): ReturnType<typeof outgoing> {
    const from = (draft.from || draft.account).toLowerCase()
    if (!this.ownAddresses(draft.account).includes(from)) throw new Error('That address isn\'t on this account.')
    const mail = outgoing(draft, from, this.identity(draft.account), (file) => this.deps.files.path(draft.id, file), this.deps.now(), this.signedWith(draft))
    return this.settings().bccSelf && !draft.ical ? withBccSelf(mail) : mail
  }

  /** The one chosen for it, or the one its From address has. */
  private signedWith(draft: Draft): SignedWith {
    const settings = this.settings()
    const found = draft.signature !== undefined ? settings.signatures.find((s) => s.id === draft.signature) ?? null : signatureFor(settings, draft.account, draft.from)
    return found ? { html: found.html, text: found.text } : null
  }

  /** A picture taken out of the words stays on the draft while it's written, so Undo in the editor
   *  can put it back; once it's sent, only the ones the words show are kept. */
  private shownFiles(draft: Draft): Draft['files'] {
    const shown = new Set(placePictures(draft.html, draft.files, () => '').pictures.map((picture) => picture.cid))
    const [kept, gone] = [draft.files.filter((f) => !f.cid || shown.has(f.cid)), draft.files.filter((f) => f.cid && !shown.has(f.cid))]
    gone.forEach((file) => this.deps.files.remove(draft.id, file))
    return kept
  }

  /** Nothing leaves here: it waits in the queue so Undo has something to call back. */
  send(id: number, at?: number): number {
    const draft = this.draftOrThrow(id)
    if (draft.state === 'sending') throw new Error('This is already on its way.')
    this.outgoingFrom(draft) // says what's wrong with it now, not later
    const now = this.deps.now()
    if (at !== undefined && at <= now) throw new Error('Pick a time in the future.')
    const sendAt = at ?? now + this.settings().undoSeconds * 1000
    if (draft.remind !== undefined && draft.remind <= sendAt) throw new Error('Pick a reminder after it goes.')
    this.store.saveDraft({ ...draft, files: this.shownFiles(draft), state: 'queued', sendAt, error: null, updated: now })
    // A message on its way isn't a draft: left in Drafts, another device could send it as well.
    this.letCopyGo(id)
    this.dirtySince.delete(id)
    this.deps.changed()
    return sendAt
  }

  /** Sent as Send sends it, and the thread it's about archived at once here. The server hears of the
   *  archiving only once Undo of the send has run out too, so Undo can bring the thread back. */
  sendAndArchive(id: number): { when: number; undo: number } {
    const { about } = this.draftOrThrow(id)
    const when = this.send(id)
    if (!about) return { when, undo: 0 }
    const { undoSeconds, undoActionSeconds } = this.settings()
    return { when, undo: this.actAfter([about], { kind: 'archive' }, Math.max(undoSeconds, undoActionSeconds) * 1000 + UNDO_GRACE_MS) }
  }

  /** Back to being a draft, it goes up again as one. */
  unsend(id: number): void {
    const draft = this.draftOrThrow(id)
    if (draft.state !== 'queued') throw new Error('Too late: this one has gone.')
    const now = this.deps.now()
    this.store.saveDraft({ ...draft, state: 'draft', sendAt: null, updated: now })
    this.touched(id, now)
    this.deps.changed()
  }

  /** The app is closing for good. Mail that's only waiting out Undo goes now, and so do changes, or
   *  both would sit here until the next launch. Mail set for later is left to wait for its time. */
  async finishUp(): Promise<void> {
    this.ending = true
    const shared = this.sharing.finish()
    const now = this.deps.now()
    for (const draft of this.store.dueDrafts(now + this.settings().undoSeconds * 1000)) {
      this.store.saveDraft({ ...draft, sendAt: now })
    }
    this.store.hurryActions(now)
    this.discardThrown(true)
    await Promise.all(this.emails().map((email) => this.flush(email)))
    await this.sendDue()
    await Promise.all(this.emails().map((email) => this.pushDrafts(email, true)))
    await shared
  }

  /** Remakes the previews of mail stored by an older version, in small steps. The tag means it
   *  happens once, and the steps mean a large mailbox doesn't hold everything else up. */
  async refreshSnippets(version: string): Promise<void> {
    // Made again for each version, and when the way they're made changes in between.
    const tag = `${version}+${SNIPPET_RULES}`
    if (this.store.meta('snippets') === tag) return
    let after = 0
    for (;;) {
      const rows = this.store.staleSnippets(after, SNIPPET_STEP)
      if (rows.length === 0) break
      for (const row of rows) this.store.setSnippet(row.id, makeSnippet(row.html ? '' : row.text, row.html))
      after = rows.at(-1)?.id ?? after
      await new Promise((resolve) => setImmediate(resolve))
    }
    this.store.setMeta('snippets', tag)
    this.deps.changed()
  }

  private async sendDue(): Promise<void> {
    if (this.sending) return
    this.sending = true
    const sent = new Set<string>()
    try {
      // Only which ones: sending those before it can take a while, so each is read again at its turn.
      for (const { id } of this.store.dueDrafts(this.deps.now())) {
        const from = await this.sendOne(id)
        if (from) sent.add(from)
      }
    } finally {
      this.sending = false
    }
    await Promise.all([...sent].map((email) => this.syncOne(email))) // brings it into Sent
  }

  /** The account it went from, if it went. Until it's marked as sending, the person can call it
   *  back, change it or throw it away, so it's read again after every wait, and sent as it is then. */
  private async sendOne(id: number): Promise<string | null> {
    const due = (): Draft | null => {
      const draft = this.store.draft(id)
      return draft?.state === 'queued' && draft.sendAt !== null && draft.sendAt <= this.deps.now() ? draft : null
    }
    const account = due()?.account
    if (!account) return null
    const started = performance.now()
    let login: Login
    try {
      login = await this.login(account)
    } catch (e) {
      this.logFailure(account, 'send', e, started)
      const draft = due()
      if (!draft) return null
      // Nothing has left. A lost connection or a keyring not open yet can wait; a sign-in that's gone
      // needs the person. A password the server refused waits for Sign in again, and says so.
      const gone = (e as Error).message === SECRET_GONE || e instanceof SignInExpired
      const waiting = e instanceof LoginRefused ? e.message
        : keyringLocked(e) ? 'Waiting for the system keyring.' : 'Waiting for a connection.'
      this.store.saveDraft(gone
        ? { ...draft, state: 'failed', sendAt: null, error: describeFailure(e) }
        : { ...draft, state: 'queued', sendAt: this.deps.now() + RETRY_MS, error: waiting })
      if (gone) this.note(draft.account, SEND_FAILED)
      this.deps.changed()
      return null
    }
    // Signed in before it's marked as sending, since failing that proves nothing left: it stays as it
    // was, queued for the next try. Marked first, a quit during a slow connect came back as "check
    // Sent" with nothing sent. The same connection sends it.
    const sender = this.deps.openSender(this.config(account), login)
    try {
      await sender.check()
    } catch (e) {
      sender.close()
      this.logFailure(account, 'send', e, started)
      const draft = due()
      if (!draft) return null
      // Gmail wanting a sign-in on its website first is waited out, as it is for reading mail.
      const waits = e instanceof NeverLeft || webSignIn(e)
      this.store.saveDraft(waits
        ? { ...draft, state: 'queued', sendAt: this.deps.now() + RETRY_MS, error: e instanceof NeverLeft ? 'Waiting for a connection.' : webWords(this.serviceName(account)) }
        : { ...draft, state: 'failed', sendAt: null, error: describeSendFailure(e) })
      if (!waits) this.note(draft.account, SEND_FAILED)
      this.deps.changed()
      return null
    }
    this.reached(account)
    // Written down first: if the app dies here, this comes back as "check Sent", not sent twice. Moved
    // to another account meanwhile, it waits for the next turn and a sign-in of its own.
    const draft = this.store.claimDraft(id, account, this.deps.now())
    if (!draft) {
      sender.close()
      return null
    }
    this.deps.changed()
    const config = this.config(draft.account)
    try {
      const copy = await sender.send(this.outgoingFrom(draft))
      if (draft.remind !== undefined) {
        // A reply's thread is known; anything else's is, once its copy in Sent is here.
        const thread = draft.inReplyTo && draft.about?.account === draft.account ? draft.about.thread : ''
        this.store.remind({ account: draft.account, thread, messageId: copy.messageId }, this.deps.now(), draft.remind)
      }
      this.store.deleteDraft(draft.id)
      this.deps.files.clear(draft.id)
      this.sendFailureDealt(draft.account)
      if (!config.savesSent) await this.fileCopy(draft.account, copy.raw, copy.messageId)
      return draft.account
    } catch (e) {
      if (!(e instanceof Unmade)) this.logFailure(draft.account, 'send', e, started)
      if (e instanceof NeverLeft) {
        this.store.saveDraft({ ...draft, state: 'queued', sendAt: this.deps.now() + RETRY_MS, error: 'Waiting for a connection.' })
      } else if (e instanceof Unmade) {
        // Nothing was handed over, so it's said plainly, not as "check Sent".
        this.store.saveDraft({ ...draft, state: 'failed', sendAt: null, error: "One of its attachments can't be read on this laptop any more, so nothing was sent. Remove it and send again." })
        this.note(draft.account, SEND_FAILED)
      } else {
        this.store.saveDraft({ ...draft, state: 'failed', sendAt: null, error: describeSendFailure(e) })
        this.note(draft.account, SEND_FAILED)
      }
      return null
    } finally {
      sender.close()
      this.deps.changed()
    }
  }

  /** "Sending failed" stays beside the account while one of its drafts is still failed. */
  private sendFailureDealt(email: string): void {
    if (this.notes.get(email)?.text !== SEND_FAILED) return
    if (!this.store.drafts().some((d) => d.account === email && d.state === 'failed')) this.notes.delete(email)
  }

  /** The message has gone by now, so a failure here can only cost the copy, never send it again. */
  private async fileCopy(email: string, raw: Buffer, messageId: string): Promise<void> {
    await this.inLane(email, async () => {
      let writer: MailWriter | null = null
      const started = performance.now()
      try {
        writer = this.deps.openWriter(this.config(email), await this.login(email))
        await writer.connect()
        this.reached(email)
        await writer.fileSent(raw, messageId)
      } catch (e) {
        this.logFailure(email, 'sent', e, started)
        this.note(email, 'Sent, but no copy could be kept in Sent.')
      } finally {
        await writer?.close().catch(() => undefined)
      }
    })
  }

  threadUrl(email: string, thread: string): string {
    return gmailThreadUrl(email, thread)
  }

  /** The settings read last, with the stored text they were read from. They're asked for several
   *  times for each message stored, and a signature's pictures can make that text megabytes long, so
   *  they're read again only once it has changed. Nothing changes them in place. */
  private lastSettings: { from: string | null; settings: Settings } | null = null

  settings(): Settings {
    const stored = this.store.meta('settings')
    if (this.lastSettings && this.lastSettings.from === stored) return this.lastSettings.settings
    const settings = readSettings(stored)
    this.lastSettings = { from: stored, settings }
    return settings
  }

  private saveSettings(settings: Settings): void {
    this.store.setMeta('settings', JSON.stringify(settings))
    this.sharing.changedHere()
    // Accepted, blocked, let through, in the Summary, muted, an alias, or New senders switched: here
    // or on the phone, what waits is looked at again.
    if (screening(settings) !== this.lastScreening) this.rescreen()
  }

  /** The settings that decided who waited in New senders when it was last looked at. */
  private lastScreening: string | null = null

  /** Whether a message a sync is storing waits as from a new sender (`screener.ts`), with the labels
   *  the mail rules leave it with. One that doesn't makes its sender known, unless they're blocked,
   *  and a copy in Sent makes everyone it went to known, with New senders on or off, so that turned
   *  on, it holds only people who are new from then on. A rule that lets it straight through or
   *  holds it for the Summary has made it known. */
  private screens(email: string, mail: StoredMail, labels: string[], holdFrom: number, ruled: Ruled | null): boolean {
    const settings = this.settings()
    const held = !mail.summary && ruled?.hold == null &&
      heldAsNew({ from: mail.from.address, arrived: mail.arrived, inbox: inInbox(labels) }, holdFrom, this.ownAddresses(email), settings,
        () => this.store.knowsSender(email, mail.from.address) || this.store.threadReached(email, mail.thread))
    if (!held) {
      const known = [...(binOf(labels) === 0 && !isVip(mail.from.address, settings.blocked) ? [mail.from.address] : [])]
      if (wasSent(labels)) known.push(...mail.to.map((who) => who.address), ...mail.cc.map((who) => who.address))
      this.store.noteKnown(email, known)
    }
    return held
  }

  /** What waits in New senders, looked at again: mail whose sender is known now comes into the inbox,
   *  unannounced (it came before), and the sender is known from then on. One blocked meanwhile stays
   *  out of the inbox: blocked wins. With New senders off, everything comes in. Answers how many came. */
  rescreen(): number {
    const settings = this.settings()
    this.lastScreening = screening(settings)
    const rows = this.store.screenedRows()
    if (rows.length === 0) return 0
    const blocked = (from: string): boolean => isVip(from, settings.blocked)
    const free = rows.filter((m) => !settings.newSenders || (!blocked(m.from) && (namesSender(settings, m.from) ||
      this.ownAddresses(m.account).includes(m.from.toLowerCase()) || this.store.knowsSender(m.account, m.from) || this.store.threadReached(m.account, m.thread))))
    if (free.length === 0) return 0
    this.store.unscreen(free.map((m) => m.id))
    for (const m of free) if (m.bin === 0 && !blocked(m.from)) this.store.noteKnown(m.account, [m.from])
    this.deps.changed()
    return free.length
  }

  /** Who waits in New senders, each sender once on each account, newest first. */
  newSenders(): NewSender[] {
    return this.settings().newSenders ? this.store.newSenders(this.deps.now()) : []
  }

  /** Waiting mail moves to the next slot of the new timetable. Measuring from now, not from when it
   *  arrived, means changing the times can't deliver anything early by accident. Only what [patch]
   *  names changes: a page that's behind can't put back what it hasn't heard of yet. */
  saveBatch(patch: Partial<BatchSettings>): void {
    const settings = this.settings()
    const clean = cleanBatch({ ...settings.batch, ...patch })
    // Coming straight through and waiting for the Summary pull opposite ways, so a sender newly let
    // through leaves the Summary.
    const added = clean.vip.filter((v) => !settings.batch.vip.includes(v))
    const summary = { ...settings.summary, senders: settings.summary.senders.filter((s) => !added.includes(s)) }
    const next = { ...settings, batch: clean, summary }
    this.saveSettings(next)
    // Going live releases what was waiting; going back to batches holds only what comes next.
    this.retime(this.rules(next))
    background(this.reportHeld())
  }

  /** A sender added to the Summary waits for it from now on, and what it's sent that's waiting for a
   *  batch moves to the Summary. One taken out goes back to the batches. Moving the time moves what's
   *  waiting with it. Only what [patch] names changes, as with the batches. */
  saveSummary(patch: Partial<SummarySettings>): void {
    const settings = this.settings()
    const clean = cleanSummary({ ...settings.summary, ...patch })
    const added = clean.senders.filter((s) => !settings.summary.senders.includes(s))
    const batch = { ...settings.batch, vip: settings.batch.vip.filter((v) => !added.includes(v)) }
    const next = { ...settings, batch, summary: clean }
    this.saveSettings(next)
    this.retime(this.rules(next))
  }

  /** Waiting mail moves to its next moment under [rules], measured from now, not from when it
   *  arrived, so a change can't deliver anything early by accident. */
  private retime(rules: BatchRules): void {
    const now = this.deps.now()
    this.store.retime((mail) => holdOf({ ...mail, arrived: now }, mail.account, this.store.holdFrom(mail.account) ?? 0, rules), now)
    this.deps.changed()
  }

  /** Each account's identity in [patch] replaces that account's alone, and only for an account that's
   *  here: a page still showing one that was removed can't bring it back. */
  saveProfile(patch: ProfilePatch): void {
    const settings = this.settings()
    const accounts = this.emails()
    const identities = patch.identities
      ? Object.fromEntries(Object.entries({ ...settings.identities, ...patch.identities }).filter(([email]) => accounts.includes(email)))
      : settings.identities
    this.saveSettings({
      ...settings,
      identities,
      signatures: (patch.signatures ?? settings.signatures).slice(0, 50),
      signatureFor: patch.signatureFor ?? settings.signatureFor,
      templates: (patch.templates ?? settings.templates).slice(0, 50),
      blocked: patch.blocked ? cleanSenders(patch.blocked) : settings.blocked,
      muted: patch.muted ? cleanSenders(patch.muted) : settings.muted,
      notifyFocusedOnly: patch.notifyFocusedOnly ?? settings.notifyFocusedOnly,
      sound: patch.sound ?? settings.sound,
      quietElsewhere: patch.quietElsewhere ?? settings.quietElsewhere,
      undoSeconds: patch.undoSeconds === undefined ? settings.undoSeconds : clamp(patch.undoSeconds, 0, 30),
      undoActionSeconds: patch.undoActionSeconds === undefined ? settings.undoActionSeconds : clamp(patch.undoActionSeconds, 1, 30),
      defaultReply: patch.defaultReply ?? settings.defaultReply,
      quoteReplies: patch.quoteReplies ?? settings.quoteReplies,
      theme: patch.theme ?? settings.theme,
      darkMail: patch.darkMail ?? settings.darkMail,
      focused: patch.focused ?? settings.focused,
      layout: patch.layout ?? settings.layout,
      afterRemove: patch.afterRemove ?? settings.afterRemove,
      previewLines: patch.previewLines === undefined ? settings.previewLines : clamp(Math.round(patch.previewLines) || 0, 0, 4),
      attachmentCards: patch.attachmentCards ?? settings.attachmentCards,
      sidebar: patch.sidebar ? cleanSidebar(patch.sidebar) : settings.sidebar,
      sidebarIcons: patch.sidebarIcons ?? settings.sidebarIcons,
      importanceMarks: patch.importanceMarks ?? settings.importanceMarks,
      clock24: patch.clock24 ?? settings.clock24,
      keys: isKeySet(patch.keys) ? patch.keys : settings.keys,
      keyChanges: patch.keyChanges ? cleanAllChanges(patch.keyChanges) : settings.keyChanges,
      quickOn: patch.quickOn ?? settings.quickOn,
      quickActions: Array.isArray(patch.quickActions) ? cleanQuick(patch.quickActions) : settings.quickActions,
      swipes: patch.swipes ?? settings.swipes,
      swipeLeft: swipe(patch.swipeLeft, settings.swipeLeft),
      swipeLeftLong: swipe(patch.swipeLeftLong, settings.swipeLeftLong),
      swipeRight: swipe(patch.swipeRight, settings.swipeRight),
      swipeRightLong: swipe(patch.swipeRightLong, settings.swipeRightLong),
      background: patch.background ?? settings.background,
      startAtLogin: patch.startAtLogin ?? settings.startAtLogin,
      images: patch.images ?? settings.images,
      imagesFrom: patch.imagesFrom ? cleanSenders(patch.imagesFrom) : settings.imagesFrom,
      readAfter: patch.readAfter === undefined ? settings.readAfter : patch.readAfter < 0 ? -1 : clamp(Math.round(patch.readAfter), 0, 60),
      threadOrder: patch.threadOrder === 'oldest' || patch.threadOrder === 'newest' ? patch.threadOrder : settings.threadOrder,
      faces: patch.faces ?? settings.faces,
      hiddenFromAllInboxes: patch.hiddenFromAllInboxes ? cleanSenders(patch.hiddenFromAllInboxes).filter((who) => !who.startsWith('@')) : settings.hiddenFromAllInboxes,
      newSenders: patch.newSenders ?? settings.newSenders,
      bccSelf: patch.bccSelf ?? settings.bccSelf,
      accountNicknames: patch.accountNicknames ? cleanNicknames(patch.accountNicknames, true) : settings.accountNicknames,
      folderNicknames: patch.folderNicknames ? cleanNicknames(patch.folderNicknames, false) : settings.folderNicknames,
      quietHours: patch.quietHours ? cleanQuiet(patch.quietHours) : settings.quietHours,
      // Only the times named change, so two set one after the other both stay.
      later: patch.later ? cleanLater({ ...settings.later, ...patch.later }) : settings.later
    })
    this.deps.changed()
  }

  /** New mail from them goes to Trash from now on. */
  block(address: string): void {
    this.editSenders('blocked', [address], true)
  }

  /** Senders into one of the lists of them, or out of it, with the rest of that list as it is now.
   *  Built here, where nothing else changes the settings meanwhile: the page building the whole list
   *  from what it last read lost one of two senders added in quick succession. */
  editSenders(list: SenderList, addresses: string[], on: boolean): void {
    if (!addresses.some((a) => a.trim())) return
    // Your own mail blocked would go to Trash, and let through it never waits anyway.
    if (on && (list === 'blocked' || list === 'vip') && addresses.some((a) => this.ownerOf(a))) throw new Error("That's one of your own addresses.")
    const settings = this.settings()
    const edited = (from: string[]): string[] => editedSenders(from, addresses, on)
    // A full list kept its first ones and let the newest go, so a sender blocked looked blocked and wasn't.
    const before = cleanSenders(list === 'vip' ? settings.batch.vip : list === 'summary' ? settings.summary.senders : settings[list])
    const after = cleanSenders(edited(before))
    if (on && list !== 'accepted' && after.length > MOST_SENDERS && after.length > before.length) throw new Error(`${MOST_SENDERS} at most. Take one off first.`)
    if (list === 'vip') return this.saveBatch({ vip: edited(settings.batch.vip) })
    if (list === 'summary') return this.saveSummary({ senders: edited(settings.summary.senders) })
    this.saveSettings({ ...settings, [list]: cleanSenders(edited(settings[list])) })
    this.deps.changed()
  }

  saveBackfill(days: number): void {
    this.saveSettings({ ...this.settings(), backfillDays: clamp(days, 7, EVERYTHING_DAYS) })
    background(this.syncAll())
  }

  private earlyUsed(): number {
    try {
      const saved = JSON.parse(this.store.meta('early') ?? '{}') as { day?: string; used?: number }
      return saved.day === dayKey(this.deps.now()) ? (saved.used ?? 0) : 0
    } catch {
      return 0
    }
  }

  /** When today's Deliver nows were used, here or on the phone. */
  private earlyReleases(): number[] {
    try {
      const saved = JSON.parse(this.store.meta('early') ?? '{}') as { releases?: unknown }
      return Array.isArray(saved.releases) ? saved.releases.filter((at): at is number => Number.isInteger(at)) : []
    } catch {
      return []
    }
  }

  private earlyLeft(): number {
    return Math.max(0, this.settings().batch.earlyPerDay - this.earlyUsed())
  }

  /** Early delivery has a door: ask, wait, and only then does it open. */
  beginEarly(): number {
    if (this.earlyLeft() === 0) throw new Error('None left today.')
    this.earlyStarted = this.deps.now()
    return this.deps.earlyWaitSeconds ?? EARLY_WAIT_S
  }

  async finishEarly(): Promise<number> {
    const wait = (this.deps.earlyWaitSeconds ?? EARLY_WAIT_S) * 1000
    const now = this.deps.now()
    if (this.earlyStarted === null || now - this.earlyStarted < wait) throw new Error('Not yet.')
    if (this.earlyLeft() === 0) throw new Error('None left today.')
    this.earlyStarted = null
    const released = this.store.releaseAll(now)
    if (released > 0) {
      // When, as well as how many: the phone lets in what was waiting at each of these moments too.
      const day = dayKey(now)
      const releases = this.earlyUsed() > 0 ? [...this.earlyReleases(), now] : [now]
      this.store.setMeta('early', JSON.stringify({ day, used: this.earlyUsed() + 1, releases }))
      this.sharing.changedHere()
    }
    this.lastTick = now
    this.deps.changed()
    await this.report('early', released)
    return released
  }

  /** Sharing with the phone, as Settings shows it. */
  share(): ShareView {
    return this.sharing.view()
  }

  /** Signs in to xrnmail-sync with the sync password, or a device login in its place, and syncs. */
  connectShare(url: string, user: string, secret: string): Promise<void> {
    return this.sharing.connect(url, user, secret)
  }

  disconnectShare(): void {
    this.sharing.disconnect()
  }

  /** While [why] holds (the window being shown), the phone's changes are waited for and land at once. */
  holdShare(why: string): void {
    this.sharing.hold(why)
  }

  releaseShare(why: string): void {
    this.sharing.release(why)
  }

  /** Tells the phone, through the home server, that this laptop is in use. */
  sayInUse(): Promise<void> {
    return this.sharing.sayInUse()
  }

  /** How many milliseconds ago the phone said it was in use; null when it hasn't lately, or can't be told. */
  phoneInUse(): Promise<number | null> {
    return this.sharing.lastInUse('phone')
  }

  /** Shared settings the phone changed, each cleaned as the same change from this laptop's own page
   *  is. One that won't clean (a newer phone's value this version doesn't know) is left as it is
   *  here, and goes back up with the next sync. Mail waiting for a batch or the Summary moves to the
   *  new times, as it does when they're changed here. */
  private takeShared(part: JsonObject): void {
    const settings = this.settings()
    let next: Settings = settings
    const patch: ProfilePatch = {}
    let retime = false
    for (const [key, value] of Object.entries(part)) {
      try {
        if (key === 'batch') {
          next = { ...next, batch: cleanBatch({ ...next.batch, ...batchSettings(value) }) }
          retime = true
        } else if (key === 'summary') {
          next = { ...next, summary: cleanSummary({ ...next.summary, ...summarySettings(value) }) }
          retime = true
        } else if (key === 'unsubscribed' || key === 'accepted') {
          next = { ...next, [key]: cleanSenders(texts(value, MOST_LISTED, 320)) }
        } else if (key === 'identities') {
          if (!isObject(value)) continue
          const identities: Record<string, Identity> = {}
          // Each account's own entry, by its address as kept here, lower case. Failing that, one in
          // other letter case (the phone keeps an address as it was typed), but never a blank one:
          // that's one the phone made up, and it would wipe the name and aliases kept here.
          const entries = Object.entries(value)
          for (const email of this.emails()) {
            const exact = entries.find(([account]) => account === email)?.[1]
            const who = exact ?? entries.find(([account, other]) => account.toLowerCase() === email && !blankIdentity(other))?.[1]
            if (!isObject(who)) continue
            try {
              const own = settings.identities[email] ?? { name: '', signature: '', aliases: [], color: '', notify: true }
              identities[email] = checkedIdentity({ ...own, name: who['name'] as string, aliases: who['aliases'] as string[], color: who['color'] as string })
            } catch {
              // This account's stays as it is here.
            }
          }
          if (Object.keys(identities).length > 0) patch.identities = identities
        } else {
          Object.assign(patch, profile({ [key]: value }))
        }
      } catch {
        // Left as it is here.
      }
    }
    if (next !== settings) this.saveSettings(next)
    if (Object.keys(patch).length > 0) this.saveProfile(patch)
    if (retime) {
      this.retime(this.rules())
      background(this.reportHeld())
    }
    this.deps.changed()
  }

  async connectHub(rawUrl: string, user: string, secret: string): Promise<void> {
    const url = rawUrl.trim().replace(/\/+$/, '')
    if (!isSafeHubUrl(url)) throw new Error('Use an https address.')
    if (!user.trim() || !secret) throw new Error('Fill in the name and password.')
    await this.deps.secrets.readyForPerson()
    const ok = await this.postToHub(url, user.trim(), secret, 'state.connected', 0)
    if (!ok) throw new Error("xrnhub didn't accept that.")
    this.deps.secrets.set(HUB_SECRET, secret)
    this.saveSettings({ ...this.settings(), hub: { url, user: user.trim(), connected: true } })
    this.deps.changed()
  }

  disconnectHub(): void {
    this.deps.secrets.remove(HUB_SECRET)
    this.saveSettings({ ...this.settings(), hub: { url: '', user: '', connected: false } })
    this.deps.changed()
  }

  /** The hub's card shows how many are waiting, so it hears when that number changes. `state.`
   *  marks it as a standing report and not something that happened. */
  private async reportHeld(): Promise<void> {
    const held = this.store.heldCount(this.deps.now())
    if (held === this.lastHeld) return
    this.lastHeld = held
    await this.report('state.held', held)
  }

  private async report(kind: string, value: number): Promise<void> {
    const { hub } = this.settings()
    if (hub.connected) await this.deps.secrets.ready()
    const secret = hub.connected ? this.deps.secrets.get(HUB_SECRET) : null
    if (!secret) return
    this.lastHeld = this.store.heldCount(this.deps.now())
    await this.postToHub(hub.url, hub.user, secret, kind, value)
  }

  /** Counts and times only. Who wrote and what about stay on this laptop. */
  private async postToHub(url: string, user: string, secret: string, kind: string, value: number): Promise<boolean> {
    const now = this.deps.now()
    const event = {
      app: 'xrnmail', kind, at: now, value,
      detail: { held: this.store.heldCount(now), nextBatch: this.nextBatch(now) }
    }
    try {
      const response = await this.post(`${url}/api/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${Buffer.from(`${user}:${secret}`).toString('base64')}`
        },
        body: JSON.stringify({ events: [event] }),
        redirect: 'error', // a redirect would carry the password somewhere else
        signal: AbortSignal.timeout(10_000)
      })
      return response.ok
    } catch {
      return false
    }
  }
}
