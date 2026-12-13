import type { Settings } from '@shared/types'
import { INBOX, SENT, binOf } from './actions'
import { closeness } from './batches'

/**
 * New senders: with `newSenders` on, new inbox mail from someone an account has never had to do
 * with waits out of the inbox, unannounced, until the person accepts the sender (their mail comes
 * into the inbox, now and from then on) or blocks them (Blocked, and their mail to Trash). It's a
 * view, not a folder: nothing is moved on the server, so the phone and webmail see the mail where
 * it is, and search finds it. The phone's rule (xrnmail-android `domain/Screener.kt`), case for case:
 *
 * 1. Blocked wins: a blocked sender's mail goes to Trash as it lands, never to New senders.
 * 2. A muted thread's new mail is archived as it lands, whoever sent it (a thread here already, so known).
 * 3. A sender the settings already name is known: Accepted, Straight through, the Summary, or Muted,
 *    by the address or its @domain. So is one a mail rule lets straight through or holds for the Summary.
 * 4. A sender the account has had to do with is known: mail from them reached it (outside Trash and
 *    Spam, and not held as new), or it wrote to them (To or Cc of mail in its Sent). Kept in
 *    `known_senders`, after the mail itself is let go of.
 * 5. A reply in a thread that already has mail here that isn't held as new is known.
 * 6. Everyone else is new. Batches and the Summary still say when: new mail waits for its batch,
 *    then for New senders, and neither tells of it.
 */

/** What deciding needs to know of one message: [inbox] is in the inbox and in neither Trash nor Spam. */
export interface Newcomer {
  from: string
  arrived: number
  inbox: boolean
}

/** Whether the settings' own lists name [address], by itself or its @domain. */
export function namesSender(settings: Pick<Settings, 'accepted' | 'batch' | 'summary' | 'muted'>, address: string): boolean {
  return closeness(address, settings.accepted) > 0 || closeness(address, settings.batch.vip) > 0 ||
    closeness(address, settings.summary.senders) > 0 || closeness(address, settings.muted) > 0
}

/**
 * Whether [mail] waits as from a new sender. Only new incoming inbox mail can: nothing from before
 * the account was first read here ([holdFrom]), nothing from the account's own addresses ([own],
 * lower-cased), nothing from a blocked sender, and nothing with no sender to accept or block.
 * [known] (4 and 5 above) is asked only when the rest leaves it open.
 */
export function heldAsNew(mail: Newcomer, holdFrom: number, own: readonly string[], settings: Settings, known: () => boolean): boolean {
  if (!settings.newSenders) return false
  if (mail.arrived <= holdFrom || !mail.inbox) return false
  const from = mail.from.trim().toLowerCase()
  if (!from.includes('@') || own.includes(from)) return false
  if (closeness(from, settings.blocked) > 0) return false
  if (namesSender(settings, from)) return false
  return !known()
}

/** Whether [labels] put a message in the inbox, and in neither Trash nor Spam. */
export const inInbox = (labels: readonly string[]): boolean => labels.includes(INBOX) && binOf([...labels]) === 0

/** Whether [labels] are those of mail the account sent. */
export const wasSent = (labels: readonly string[]): boolean => labels.includes(SENT)

/** The settings that decide who is new: when any of them changes, what waits is looked at again. */
export function screening(settings: Settings): string {
  return JSON.stringify([settings.newSenders, settings.accepted, settings.blocked, settings.muted, settings.batch.vip, settings.summary.senders,
    Object.entries(settings.identities).map(([email, who]) => [email, who.aliases])])
}
