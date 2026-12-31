import type { MailAction } from '@shared/types'
import { applied, INBOX, labelsOf } from './actions'
import type { Sorted } from './assistant'
import { holdOf, type BatchRules } from './batches'
import { signInCode } from './codes'
import { NO_DETAILS } from './details'
import { checkedBy, MAX_SOURCE, parseMail, type ParsedMail, type Receiver } from './parse'
import { threadOf, type MailboxInfo, type MailboxRef, type MailSource, type RemoteMail } from './source'
import { HAS_CODE, RULE_QUIET, RULE_STRAIGHT, RULE_SUMMARY, type Store, type StoredMail } from './store'

const CHUNK = 40
const DAY_MS = 86_400_000
/** SINCE compares dates in the server's zone, so the window's edge is fuzzy by up to a day either
 *  way. Mail near it is neither fetched again nor taken for deleted. */
const EDGE_MS = 2 * DAY_MS
/** A folder that says it hasn't changed is still read in full this often, in case it's wrong. */
const LOOK_AGAIN_MS = 60 * 60_000

/** A folder as it was when a pass last read it to the end, and the window it was read for. */
export interface Looked extends MailboxInfo {
  days: number
  at: number
}

export interface SyncOptions {
  account: string
  email: string
  backfillDays: number
  /** When mail lands. As a function, it's asked again for each message, so a change made while the
   *  pass is under way holds what the pass stores after it. */
  rules: BatchRules | (() => BatchRules)
  now: number
  /** Told after each chunk, so the list fills as it goes on a first sync. */
  progress?: (done: number, total: number) => void
  /** Told about each new message, except when a folder is starting over, with what the mail rules
   *  asked of the server for it. */
  added?: (mail: StoredMail, id: number, holdFrom: number, ruled: Ruled | null) => void
  /** Given a new message that came whole with files on it, as the server has it, so the files are
   *  kept while they're here instead of being fetched again to be opened. */
  files?: (id: number, source: Buffer) => Promise<void>
  /** What the mail rules make of a new message, asked before its moment is worked out, so a rule
   *  that files it away, lets it through or holds it for the Summary decides that; null when they
   *  have nothing to say. Not asked when a folder is starting over. */
  ruling?: (mail: ParsedMail, remote: RemoteMail, labels: string[], holdFrom: number) => Ruled | null
  /** Whether a new message waits as one from a new sender (New senders), with the labels the rules
   *  leave it with. Not asked when a folder is starting over. */
  screens?: (mail: StoredMail, labels: string[], holdFrom: number, ruled: Ruled | null) => boolean
  /** Messages in a folder with a change on its way. What the server says about them is out of date. */
  busy?: (box: string) => Set<number>
  /** Which side of the inbox it goes, and what the Assistant makes of it. */
  sort?: (mail: ParsedMail) => Sorted
  /** How a message is read; parseMail, here, unless it's given somewhere better (parser.ts). */
  parse?: (source: Buffer) => Promise<ParsedMail>
  /** Which Authentication-Results the account's server wrote, and the account's addresses, so its
   *  warnings and checks come from those alone. */
  receiver?: Receiver
  /** The account's folders as its earlier passes left them, by id. One that hasn't changed since is
   *  opened and nothing more is asked about it. */
  looked?: Map<string, Looked>
  /** True once the account has been removed. Asked before every folder, batch and message, so a
   *  pass that's under way stops instead of putting the mail back. */
  stopped?: () => boolean
}

/** What the mail rules made of a message as it arrived. */
export interface Ruled {
  /** What names it on the server, so it's looked at once. */
  key: string
  /** For the server, in order, through the queue like any change. */
  changes: MailAction[]
  hold: 'summary' | 'straight' | null
  quiet: boolean
}

/** What the rules asked of the server for a message being stored, until it's stored. */
const rulings = new WeakMap<StoredMail, Ruled>()

/** The account was removed while its pass was running. */
class SyncStopped extends Error {}

function goOn(options: SyncOptions): void {
  if (options.stopped?.()) throw new SyncStopped('The account was removed.')
}

export interface SyncResult {
  added: number
  changed: number
  removed: number
}

const UNREADABLE: ParsedMail = {
  subject: "(This message couldn't be read here)",
  from: { name: '', address: '' },
  to: [],
  cc: [],
  replyTo: [],
  messageId: '',
  inReplyTo: '',
  references: '',
  unsubscribe: null,
  text: 'Open it in your mail service to read it.',
  html: null,
  cut: false,
  snippet: 'Open it in your mail service to read it.',
  attachments: [],
  bulk: false,
  warnings: [],
  authentication: [],
  invite: null,
  details: NO_DETAILS
}

export async function toStored(remote: RemoteMail, box: MailboxRef, gmail: boolean, options: SyncOptions, holdFrom: number): Promise<StoredMail> {
  let mail = UNREADABLE
  try {
    mail = await (options.parse ?? parseMail)(remote.source)
  } catch {
    // A mail that won't parse still arrived, so it stays listed.
  }
  const checked = options.receiver && mail !== UNREADABLE ? checkedBy(mail, options.receiver) : mail
  const labels = labelsOf(box, remote.labels, gmail)
  const sorted = options.sort?.(mail) ?? { focused: true, facts: null }
  const rules = typeof options.rules === 'function' ? options.rules() : options.rules
  const ruled = mail === UNREADABLE ? null : options.ruling?.(mail, remote, labels, holdFrom) ?? null
  // Filed away by a rule, it's there at once, as what a filter on the server files away is.
  const state = { id: 0, box: box.id, labels, seen: remote.seen, flagged: remote.flagged, hidden: false }
  const after = (ruled?.changes ?? []).reduce(applied, state).labels
  // Only new mail in the inbox can wait, so only that is read for a code.
  const code = mail !== UNREADABLE && remote.arrived > holdFrom && after.includes(INBOX) && signInCode(mail.subject, mail.text) !== null
  const hold = holdOf({ arrived: remote.arrived, fromAddress: mail.from.address, labels: after, rule: ruled?.hold, code }, options.email, holdFrom, rules)
  const byRule = !ruled ? 0 : (ruled.quiet ? RULE_QUIET : 0) | (ruled.hold === 'summary' ? RULE_SUMMARY : ruled.hold === 'straight' ? RULE_STRAIGHT : 0)
  const stored: StoredMail = {
    account: options.account,
    box: box.id,
    uid: remote.uid,
    thread: remote.thread || threadOf(mail.references, mail.inReplyTo, mail.messageId, `${box.id}:${remote.uid}`),
    gmailId: remote.gmailId,
    messageId: mail.messageId,
    subject: mail.subject,
    from: mail.from,
    to: mail.to,
    cc: mail.cc,
    replyTo: mail.replyTo,
    references: mail.references,
    unsubscribe: mail.unsubscribe,
    arrived: remote.arrived,
    snippet: mail.snippet,
    text: mail.text,
    html: mail.html,
    attachments: mail.attachments,
    labels,
    seen: remote.seen,
    flagged: remote.flagged,
    // Its HTML cut short is as much not here as a source that was.
    truncated: remote.size > MAX_SOURCE || mail.cut,
    size: remote.size,
    releaseAt: hold.at,
    summary: hold.summary,
    focused: sorted.focused,
    facts: sorted.facts,
    warnings: checked.warnings,
    details: mail === UNREADABLE ? null : checked.details,
    byRule: byRule | (code ? HAS_CODE : 0)
  }
  if (ruled) rulings.set(stored, ruled)
  if (options.screens?.(stored, after, holdFrom, ruled)) stored.screened = true
  return stored
}

/** Whether everything in a folder is as it was: nothing came (UIDNEXT), went (how many there are) or
 *  was flagged (HIGHESTMODSEQ, which a server that only has CONDSTORE needn't raise when mail goes). */
function unchanged(info: MailboxInfo, before: Looked | undefined, options: SyncOptions): boolean {
  if (!before || info.modseq === null || info.uidNext === null || before.days !== options.backfillDays) return false
  const since = options.now - before.at
  return since >= 0 && since < LOOK_AGAIN_MS &&
    before.uidValidity === info.uidValidity && before.modseq === info.modseq && before.exists === info.exists && before.uidNext === info.uidNext
}

async function syncBox(source: MailSource, store: Store, options: SyncOptions, box: MailboxRef, holdFrom: number): Promise<SyncResult> {
  const info = await source.open(box)
  const { account } = options
  try {
    let state = store.boxState(account, box.id)
    const startingOver = state !== null && state.uidValidity !== info.uidValidity
    if (startingOver) {
      store.wipeBox(account, box.id)
      state = null
    }
    // Its state here goes when the account is wiped, and then there's everything to fetch.
    if (state?.modseq === info.modseq && unchanged(info, options.looked?.get(box.id), options)) return { added: 0, changed: 0, removed: 0 }
    options.looked?.delete(box.id)
    const since = options.now - options.backfillDays * DAY_MS
    const remoteUids = await source.uidsSince(new Date(since))
    const have = store.uids(account, box.id)
    // Newest first, so the top of the inbox is there straight away on a first sync.
    const missing = remoteUids.filter((uid) => !have.has(uid)).reverse()
    let added = 0
    for (let i = 0; i < missing.length; i += CHUNK) {
      goOn(options)
      const wanted = new Set(missing.slice(i, i + CHUNK))
      for await (const remote of source.fetch([...wanted], MAX_SOURCE)) {
        if (!wanted.has(remote.uid)) continue
        const stored = await toStored(remote, box, source.gmail, startingOver ? { ...options, ruling: undefined, screens: undefined } : options, holdFrom)
        goOn(options)
        const id = store.addMail(stored)
        added++
        if (id !== null && stored.attachments.length > 0 && remote.size <= MAX_SOURCE) await options.files?.(id, remote.source)
        if (id !== null && !startingOver) options.added?.(stored, id, holdFrom, rulings.get(stored) ?? null)
      }
      options.progress?.(Math.min(i + CHUNK, missing.length), missing.length)
    }
    let changed = 0
    const busy = options.busy?.(box.id)
    let skipped = false
    if (state?.modseq && info.modseq) {
      for await (const header of source.changesSince(state.modseq)) {
        if (!have.has(header.uid)) continue
        if (busy?.has(header.uid)) {
          skipped = true
          continue
        }
        const labels = source.gmail ? labelsOf(box, header.labels, true) : null
        if (store.applyChange(account, box.id, header.uid, labels, header.seen, header.flagged)) changed++
      }
    } else if (state) {
      // No way to ask what changed, so look at the flags of everything held.
      for await (const header of source.flagsOf(remoteUids.filter((uid) => have.has(uid)))) {
        if (!have.has(header.uid) || busy?.has(header.uid)) continue
        if (store.applyChange(account, box.id, header.uid, null, header.seen, header.flagged)) changed++
      }
    }
    const removed = store.removeMissing(account, box.id, new Set(remoteUids), since + EDGE_MS)
    // What a message with a change on its way was passed over for is asked for again: undone or turned
    // away, that change never makes the server name the message by itself.
    store.saveBoxState(account, box.id, { uidValidity: info.uidValidity, modseq: skipped ? state?.modseq ?? null : info.modseq })
    // So is anything listed that didn't come, by the next pass.
    if (added === missing.length && !skipped) options.looked?.set(box.id, { ...info, days: options.backfillDays, at: options.now })
    return { added, changed, removed }
  } finally {
    source.done()
  }
}

/** A folder an account lists but won't open or search shouldn't stop the rest being read, and is
 *  left as it was. Anything else ends the pass, including one that didn't open read-only. */
const refusedFolder = (e: unknown, box: MailboxRef): boolean =>
  box.role === 'folder' && (e as { responseStatus?: string })?.responseStatus === 'NO'

/** One pass over every folder: new mail, changed flags, mail that's gone. Safe to stop anywhere:
 *  what's stored stays right, and the next pass carries on from what's still missing. */
export async function syncAccount(source: MailSource, store: Store, options: SyncOptions): Promise<SyncResult> {
  const holdFrom = store.holdFrom(options.account) ?? options.now
  const total: SyncResult = { added: 0, changed: 0, removed: 0 }
  const boxes = source.mailboxes()
  for (const box of boxes) {
    goOn(options)
    try {
      const result = await syncBox(source, store, options, box, holdFrom)
      total.added += result.added
      total.changed += result.changed
      total.removed += result.removed
    } catch (e) {
      if (!refusedFolder(e, box)) throw e
    }
  }
  goOn(options)
  store.keepBoxes(options.account, boxes.map((box) => box.id))
  store.dropOlderThan(options.account, options.now - options.backfillDays * DAY_MS - EDGE_MS, options.now)
  store.saveHoldFrom(options.account, holdFrom)
  return total
}
