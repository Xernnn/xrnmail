import { Fragment, useEffect, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import {
  BellRing, CalendarDays, Check, ChevronDown, ChevronRight, ChevronUp, Clock, DollarSign, EyeOff, FileText, Flag, Folder, GripHorizontal, History, ListChecks, Mail, Mails, Newspaper, OctagonAlert,
  Paperclip, Pencil, Pin, Plane, RotateCw, Search, Send, Settings as Gear, Tag, Ticket, Trash2, Truck, UserCheck, type LucideIcon
} from 'lucide-react'
import { accountName, folderNicknameOf } from '@shared/nicknames'
import { arranged, arrangedLabels, cleanSidebar, isSaved, moved, movedLabel, savedAt, shownLabel, siblingsOf, SIDEBAR_GROUPS, type SidebarChoice, type SidebarEntry, type SidebarPlace } from '@shared/sidebar'
import { allInboxesUnread, type AccountView, type AssistantSection, type Draft, type ListQuery, type Overview, type ThreadRef } from '@shared/types'
import { ago, mailbox } from './format'
import { useFace } from './pictures'

export type View = ListQuery | { kind: 'drafts'; account?: string } | { kind: 'subscriptions'; side?: 'left' | 'summary' }

export const sameView = (a: View, b: View): boolean => JSON.stringify(a) === JSON.stringify(b)

/** What a thread carries when it's dragged. */
export const THREADS = 'application/x-xrnmail-threads'

const BIGGEST_COUNT = 999
const showCount = (count: number): string => (count > BIGGEST_COUNT ? `${BIGGEST_COUNT}+` : String(count))

/** What accounts and folders are called here: their nicknames, shared with the phone. */
export interface Names {
  accountNicknames: Record<string, string>
  folderNicknames: Record<string, string>
}
export const NO_NAMES: Names = { accountNicknames: {}, folderNicknames: {} }

/** The special folders under an account, by the names the phone keys their nicknames with. */
const SPECIAL_KEYS: Record<string, string> = { drafts: '\\Draft', sent: '\\Sent', all: '\\All', spam: '\\Spam', trash: '\\Trash' }

/** A folder of an account as the sidebar, the band and the menus name it: its nickname, or [real]. */
export function folderName(names: Names, account: string, label: string, real: string): string {
  return folderNicknameOf(names, account, label) ?? real
}

/** Beside an account kept out of All Inboxes, here and in Settings: a glyph, no words. */
export function OutsideAll(props: { account: AccountView }): ReactNode {
  return props.account.inAllInboxes ? null : <EyeOff className="outside-all" size={13} strokeWidth={2.2} role="img" aria-label="Not in All Inboxes" />
}

/** In the order the sidebar lists them. */
export const ASSISTANT: [AssistantSection, string, LucideIcon][] = [
  ['travel', 'Travel', Plane], ['packages', 'Packages', Truck], ['money', 'Bills & Receipts', DollarSign], ['events', 'Events', Ticket]
]

/** The entries of the two lists that can be edited. With several accounts, [gathered] ones are "All …". */
const ENTRIES: Record<SidebarEntry, { label: string; icon: LucideIcon; target: View; gathered?: boolean }> = {
  today: { label: 'Today', icon: CalendarDays, target: { kind: 'today' } },
  unread: { label: 'Unread', icon: Mail, target: { kind: 'unread' } },
  starred: { label: 'Flagged', icon: Flag, target: { kind: 'starred' } },
  pinned: { label: 'Pinned', icon: Pin, target: { kind: 'pinned' } },
  summary: { label: 'Summary', icon: Newspaper, target: { kind: 'summary' } },
  snoozed: { label: 'Snoozed', icon: Clock, target: { kind: 'snoozed' } },
  reminders: { label: 'Reminders', icon: BellRing, target: { kind: 'reminders' } },
  attachments: { label: 'Attachments', icon: Paperclip, target: { kind: 'attachments' } },
  drafts: { label: 'Drafts', icon: FileText, target: { kind: 'drafts' }, gathered: true },
  spam: { label: 'Spam', icon: OctagonAlert, target: { kind: 'spam' } },
  trash: { label: 'Trash', icon: Trash2, target: { kind: 'trash' } },
  archive: { label: 'Archive', icon: Check, target: { kind: 'archive' }, gathered: true },
  sent: { label: 'Sent', icon: Send, target: { kind: 'sent' }, gathered: true },
  recent: { label: 'Recently Seen', icon: History, target: { kind: 'recent' } },
  newSenders: { label: 'New Senders', icon: UserCheck, target: { kind: 'newSenders' } },
  subscriptions: { label: 'Subscriptions', icon: ListChecks, target: { kind: 'subscriptions' } },
  ...Object.fromEntries(ASSISTANT.map(([section, label, icon]) => [section, { label, icon, target: { kind: 'assistant', section } }])) as
    Record<AssistantSection, { label: string; icon: LucideIcon; target: View }>
}
const GROUP_NAMES = ['Folders', 'Assistant']

/** What an entry carries while it's dragged to another place in its list. */
const ENTRY = 'application/x-xrnmail-entry'
/** And a label, by its account and path. */
const LABEL = 'application/x-xrnmail-label'

/** An account's own labels or folders: what the server lists, and any found on mail that it doesn't. */
export const labelsOf = (a: AccountView, overview: Overview | null): string[] =>
  [...new Set([...a.folders, ...(overview?.labels ?? []).filter((l) => l.account === a.email).map((l) => l.label)])]

/** Dragging something onto a place in the list does what going there would mean. */
const DROPS = new Set(['inbox', 'starred', 'pinned', 'all', 'archive', 'spam', 'trash', 'label'])

/** The accounts whose folders aren't as they start out: folded, or with several accounts unfolded. */
const CLOSED_KEY = 'xrnmail.sidebar.closed'

const savedClosed = (): Set<string> => {
  try {
    const saved = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]') as unknown
    return new Set(Array.isArray(saved) ? saved.filter((s): s is string => typeof s === 'string') : [])
  } catch {
    return new Set()
  }
}

/** An account's photo, ringed in its colour, or its first letter on its colour. */
export function AccountFace({ account, size = 18 }: { account: AccountView; size?: number }): ReactNode {
  const face = useFace(account.email, true)
  const style = { background: account.color, width: size, height: size, '--ring': account.color } as CSSProperties
  return (
    <span className={face ? 'account-face photo' : 'account-face'} style={style} aria-hidden="true">
      {face ? <img src={face.url} alt="" draggable={false} /> : account.email.slice(0, 1).toUpperCase()}
    </span>
  )
}

/** Up and down for an entry being arranged, one over the other, so they take the room of one
 *  button and leave the rest to its name. Side by side, with the scrollbar a long list has, they
 *  cut "Recently Seen" and "Bills & Receipts" short at the sidebar's own width. */
function MoveButtons(props: { name: string; first: boolean; last: boolean; up(): void; down(): void }): ReactNode {
  return (
    <span className="nav-move">
      <button className="icon" aria-label={`Move ${props.name} up`} disabled={props.first} onClick={props.up}><ChevronUp size={13} aria-hidden="true" /></button>
      <button className="icon" aria-label={`Move ${props.name} down`} disabled={props.last} onClick={props.down}><ChevronDown size={13} aria-hidden="true" /></button>
    </span>
  )
}

export function Sidebar(props: {
  accounts: AccountView[]
  overview: Overview | null
  view: View
  drafts: Draft[]
  go(view: View): void
  compose(): void
  settings(): void
  drop(target: View, refs: ThreadRef[]): void
  /** Right-clicked: a list of mail, or none when it was somewhere else on the sidebar, and where the pointer was. */
  menu(target: ListQuery | null, x: number, y: number): void
  /** Which entries show, and in what order. */
  choice: SidebarChoice
  /** Being edited: the entries turn into switches that can be moved. */
  editing: boolean
  /** Editing is over, with what was chosen, or with nothing when it was called off. */
  edited(choice: SidebarChoice | null): void
  /** Edit Menu's New Label… or New Folder…, for an account. */
  newFolder(account: string): void
  /** The key for a new message in the set in use, beside the menu's own. */
  composeKey?: string
  /** Nicknames for accounts and folders. */
  names?: Names
  /** New senders is on: its entry shows, with how many wait. */
  newSenders?: boolean
}): ReactNode {
  const { accounts, overview, view, go, drafts } = props
  const names = props.names ?? NO_NAMES
  const many = accounts.length > 1
  /** Entries that are there just now: New Senders only while it's on. */
  const present = (entry: SidebarPlace): boolean => entry !== 'newSenders' || props.newSenders === true
  const [closed, setClosed] = useState(savedClosed)
  const [draft, setDraft] = useState(() => cleanSidebar(props.choice))

  // Each time editing starts, it starts from what's saved.
  useEffect(() => {
    if (props.editing) setDraft(cleanSidebar(props.choice))
  }, [props.editing])

  useEffect(() => {
    if (!props.editing) return undefined
    const onKey = (event: KeyboardEvent): void => {
      // Esc in New Label closes that alone.
      if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return
      event.stopPropagation()
      props.edited(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [props.editing])

  const toggle = (id: string): void => {
    const next = new Set(closed)
    if (!next.delete(id)) next.add(id)
    setClosed(next)
    try {
      localStorage.setItem(CLOSED_KEY, JSON.stringify([...next]))
    } catch {
      // Only a convenience: next time every account starts unfolded.
    }
  }

  const dropping = (target: View) => DROPS.has(target.kind) ? {
    onDragOver: (event: DragEvent) => {
      if (!event.dataTransfer.types.includes(THREADS)) return
      event.preventDefault()
      event.currentTarget.classList.add('drop')
    },
    onDragLeave: (event: DragEvent) => event.currentTarget.classList.remove('drop'),
    onDrop: (event: DragEvent) => {
      event.preventDefault()
      event.currentTarget.classList.remove('drop')
      const refs = JSON.parse(event.dataTransfer.getData(THREADS) || '[]') as ThreadRef[]
      if (refs.length > 0) props.drop(target, refs)
    }
  } : {}

  /** An inbox stays lit on either side of Focused and Other, Subscriptions on any of its sides and a
   *  sender's page, and a saved search whatever it searches for now. */
  const isOn = (target: View): boolean => {
    if (target.kind === 'inbox' && view.kind === 'inbox') return view.account === target.account
    if (target.kind === 'saved') return view.kind === 'saved' && view.id === target.id
    return target.kind === 'subscriptions' ? view.kind === 'subscriptions' || view.kind === 'from' : sameView(view, target)
  }

  const item = (label: string, target: View, options: { icon?: LucideIcon; count?: number; extra?: string; lead?: ReactNode; mark?: ReactNode; pill?: boolean; title?: string } = {}): ReactNode => {
    const Icon = options.icon
    const count = options.count ?? 0
    return (
      <button className={`nav-item ${options.extra ?? ''} ${isOn(target) ? 'on' : ''}`} aria-current={isOn(target) ? 'page' : undefined}
        onClick={() => go(target)} {...dropping(target)}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          props.menu(target.kind === 'drafts' || target.kind === 'subscriptions' ? null : target, e.clientX, e.clientY)
        }}>
        {options.lead}
        {Icon && <Icon className="nav-icon" size={16} aria-hidden="true" />}
        <span className="grow" title={options.title}>{label}</span>
        {options.mark}
        {count > 0 && <span className={options.pill ? 'nav-count pill' : 'nav-count'}>{showCount(count)}</span>}
      </button>
    )
  }

  const syncing = accounts.some((a) => a.syncing)
  const unread = allInboxesUnread(accounts)
  const lastSync = Math.max(0, ...accounts.map((a) => a.syncedAt ?? 0))

  /** What belongs to one account alone: its own folders when there are several accounts, and its labels. */
  const folders = (a: AccountView): ReactNode => {
    const labels = arrangedLabels(labelsOf(a, overview), choice.labels?.[a.email]).filter((row) => !row.hidden)
    const scope = { account: a.email }
    const special = (kind: keyof typeof SPECIAL_KEYS, real: string): string => folderName(names, a.email, SPECIAL_KEYS[kind] ?? '', real)
    // Unread threads under each label, as the phone's drawer shows them.
    const unread = new Map((overview?.labels ?? []).filter((l) => l.account === a.email).map((l) => [l.label, l.unread ?? 0]))
    return (
      <div className="nav-folders">
        {many && item(special('drafts', 'Drafts'), { kind: 'drafts', ...scope }, { icon: FileText, count: drafts.filter((d) => d.account === a.email).length })}
        {many && item(special('sent', 'Sent'), { kind: 'sent', ...scope }, { icon: Send })}
        {item(special('all', 'All Mail'), many ? { kind: 'all', ...scope } : { kind: 'all' }, { icon: Mails })}
        {many && item(special('spam', 'Spam'), { kind: 'spam', ...scope }, { icon: OctagonAlert })}
        {many && item(special('trash', 'Trash'), { kind: 'trash', ...scope }, { icon: Trash2 })}
        {labels.length > 0 && <h2 className="nav-head">{a.labels ? 'Labels' : 'Folders'}</h2>}
        {labels.map((row) => {
          const nickname = folderNicknameOf(names, a.email, row.path)
          return (
            <div key={row.path} style={{ paddingLeft: row.depth * 14 }}>
              {item(nickname ?? row.name, { kind: 'label', account: a.email, label: row.path }, { icon: a.labels ? Tag : Folder, count: unread.get(row.path), title: nickname ? row.path : undefined })}
            </div>
          )
        })}
      </div>
    )
  }

  /** An account: its inbox when there are several, and an arrow that unfolds what's its own. */
  const account = (a: AccountView): ReactNode => {
    const id = `account:${a.email}`
    // One account shows its labels from the start; several start folded, or the list would never end.
    const open = closed.has(id) === many
    const face = <AccountFace account={a} />
    const arrow = <ChevronRight className="nav-chevron" size={14} aria-hidden="true" />
    return (
      <div className="nav-account" key={a.id}>
        {many ? (
          <div className="nav-account-row">
            {item(accountName(names, a.email), { kind: 'inbox', account: a.email }, { extra: 'account', count: a.unread, lead: face, mark: <OutsideAll account={a} />, pill: true, title: a.email })}
            <button className="nav-fold" aria-expanded={open} aria-label={`Folders of ${a.email}`} onClick={() => toggle(id)}>{arrow}</button>
          </div>
        ) : (
          <button className="nav-item account" aria-expanded={open} aria-label={`Folders of ${a.email}`} onClick={() => toggle(id)}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              props.menu({ kind: 'inbox', account: a.email }, e.clientX, e.clientY)
            }}>
            {face}
            <span className="grow" title={a.email}>{accountName(names, a.email)}</span>
            {arrow}
          </button>
        )}
        {open && folders(a)}
      </div>
    )
  }

  /** A place in the two lists: one of the entries, or a saved search, as the sidebar shows it. */
  const placeOf = (place: SidebarPlace, within: SidebarChoice): { label: string; icon: LucideIcon; target: View; count?: number } | null => {
    if (isSaved(place)) {
      const search = savedAt(within, place)
      return search ? { label: search.name, icon: Search, target: { kind: 'saved', id: search.id, text: search.text }, count: overview?.saved?.[search.id] } : null
    }
    const entry: SidebarEntry = place
    return { label: `${many && ENTRIES[entry].gathered ? 'All ' : ''}${ENTRIES[entry].label}`, icon: ENTRIES[entry].icon, target: ENTRIES[entry].target, count: countOf(entry) }
  }
  const countOf = (entry: SidebarEntry): number | undefined =>
    entry === 'newSenders' ? overview?.newSenders : entry === 'drafts' ? drafts.length : entry === 'today' ? overview?.today : entry === 'spam' ? overview?.spam : entry === 'summary' ? overview?.summary.unread : entry in (overview?.assistant ?? {}) ? overview?.assistant[entry as AssistantSection] : undefined

  if (props.editing) {
    const toggleEntry = (entry: SidebarPlace): void =>
      setDraft({ ...draft, hidden: draft.hidden.includes(entry) ? draft.hidden.filter((e) => e !== entry) : [...draft.hidden, entry] })
    return (
      <nav className="sidebar editing" aria-label="Mailboxes">
        <div className="sidebar-top">
          <button className="link" onClick={() => props.edited(null)}>Cancel</button>
          <span className="grow" />
          <button className="pill strong" onClick={() => props.edited(draft)}>Done</button>
        </div>
        <div className="sidebar-scroll">
          {accounts.map((a) => {
            const names = labelsOf(a, overview)
            const mine = draft.labels?.[a.email]
            const rows = arrangedLabels(names, mine)
            const setMine = (next: NonNullable<typeof mine>): void => setDraft({ ...draft, labels: { ...draft.labels, [a.email]: next } })
            const kind = a.labels ? 'Label' : 'Folder'
            return (
              <Fragment key={a.email}>
                <h2 className="nav-head">{many ? accountName(props.names ?? NO_NAMES, a.email) : a.labels ? 'Labels' : 'Folders'}</h2>
                <ul className="nav-group nav-editing" aria-label={`${a.labels ? 'Labels' : 'Mailboxes'} on ${a.email}`}>
                  {rows.map((row) => {
                    const siblings = siblingsOf(names, mine, row.path)
                    const at = siblings.indexOf(row.path)
                    const Icon = a.labels ? Tag : Folder
                    return (
                      <li className="nav-edit" key={row.path} style={{ paddingLeft: 16 + row.depth * 14 }} draggable
                        onDragStart={(e) => { e.stopPropagation(); e.dataTransfer.setData(LABEL, JSON.stringify([a.email, row.path])); e.dataTransfer.effectAllowed = 'move' }}
                        onDragOver={(e) => {
                          if (!e.dataTransfer.types.includes(LABEL)) return
                          e.preventDefault()
                          e.currentTarget.classList.add('drop')
                        }}
                        onDragLeave={(e) => e.currentTarget.classList.remove('drop')}
                        onDrop={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          e.currentTarget.classList.remove('drop')
                          const [account, path] = JSON.parse(e.dataTransfer.getData(LABEL) || '[]') as [string?, string?]
                          if (account === a.email && path) setMine(movedLabel(names, mine, path, row.path))
                        }}>
                        <label className="grow" title={row.path}>
                          <input type="checkbox" checked={row.shown} onChange={() => setMine(shownLabel(mine, row.path, !row.shown))} aria-label={`Show ${row.path}`} />
                          <Icon className="nav-icon" size={16} aria-hidden="true" />
                          <span className={row.hidden && row.shown ? 'grow muted' : 'grow'}>{folderNicknameOf(props.names ?? NO_NAMES, a.email, row.path) ?? row.name}</span>
                        </label>
                        <MoveButtons name={row.path} first={at <= 0} last={at === siblings.length - 1}
                          up={() => setMine(movedLabel(names, mine, row.path, siblings[at - 1] ?? row.path))}
                          down={() => setMine(movedLabel(names, mine, row.path, siblings[at + 1] ?? row.path))} />
                        <GripHorizontal className="nav-grip" size={15} aria-hidden="true" />
                      </li>
                    )
                  })}
                </ul>
                <button className="link nav-new" aria-label={`New ${kind} on ${a.email}`} onClick={() => props.newFolder(a.email)}>New {kind}…</button>
                <hr />
              </Fragment>
            )
          })}
          {SIDEBAR_GROUPS.map((group, g) => {
            const list = arranged(group, draft).filter(present)
            return (
              <Fragment key={g}>
                {g > 0 && <hr />}
                <ul className="nav-group nav-editing" aria-label={GROUP_NAMES[g]}>
                  {list.map((entry, at) => {
                    const place = placeOf(entry, draft)
                    if (!place) return null
                    const { icon: Icon, label } = place
                    return (
                      <li className="nav-edit" key={entry} draggable
                        onDragStart={(e) => { e.dataTransfer.setData(ENTRY, entry); e.dataTransfer.effectAllowed = 'move' }}
                        onDragOver={(e) => {
                          if (!e.dataTransfer.types.includes(ENTRY)) return
                          e.preventDefault()
                          e.currentTarget.classList.add('drop')
                        }}
                        onDragLeave={(e) => e.currentTarget.classList.remove('drop')}
                        onDrop={(e) => {
                          e.preventDefault()
                          e.currentTarget.classList.remove('drop')
                          const from = e.dataTransfer.getData(ENTRY) as SidebarPlace
                          if (from in ENTRIES || savedAt(draft, from)) setDraft(moved(draft, from, entry))
                        }}>
                        <label className="grow">
                          <input type="checkbox" checked={!draft.hidden.includes(entry)} onChange={() => toggleEntry(entry)} aria-label={`Show ${label}`} />
                          <Icon className="nav-icon" size={16} aria-hidden="true" />
                          <span className="grow">{label}</span>
                        </label>
                        <MoveButtons name={label} first={at === 0} last={at === list.length - 1}
                          up={() => setDraft(moved(draft, entry, list[at - 1] ?? entry))}
                          down={() => setDraft(moved(draft, entry, list[at + 1] ?? entry))} />
                        <GripHorizontal className="nav-grip" size={15} aria-hidden="true" />
                      </li>
                    )
                  })}
                </ul>
              </Fragment>
            )
          })}
        </div>
      </nav>
    )
  }

  const choice = cleanSidebar(props.choice)

  return (
    <nav className="sidebar" aria-label="Mailboxes"
      onContextMenu={(e) => {
        e.preventDefault()
        props.menu(null, e.clientX, e.clientY)
      }}>
      <div className="sidebar-top">
        <button className="compose" title={`New message (${props.composeKey ?? 'Ctrl+N'})`} onClick={props.compose}><Pencil size={15} aria-hidden="true" /> Compose</button>
        <span className="grow" />
        <button className="icon" aria-label={syncing ? 'Syncing' : 'Sync'} title="Check for mail (F5)" onClick={() => void window.mail.syncNow()}>
          <RotateCw className={syncing ? 'spin' : ''} size={17} aria-hidden="true" />
        </button>
      </div>
      <div className="sidebar-scroll">
        <div className="nav-group">
          {item(many ? 'All Inboxes' : 'Inbox', { kind: 'inbox' }, {
            count: unread, pill: true, lead: <span className="inbox-mark" aria-hidden="true"><Mail size={12} /></span>
          })}
        </div>
        <hr />
        <div className="nav-group">{accounts.map(account)}</div>
        {accounts.map((a) => a.error && <div className="nav-error" role="alert" key={a.id}>{many ? `${mailbox(a.email)}: ` : ''}{a.error}</div>)}
        {SIDEBAR_GROUPS.map((group, g) => {
          const shown = arranged(group, choice).filter((entry) => present(entry) && !choice.hidden.includes(entry))
          return shown.length > 0 && (
            <Fragment key={g}>
              <hr />
              <div className="nav-group">
                {shown.map((entry) => {
                  const place = placeOf(entry, choice)
                  return place && <Fragment key={entry}>{item(place.label, place.target, { icon: place.icon, count: place.count, extra: isSaved(entry) ? 'saved' : '' })}</Fragment>
                })}
              </div>
            </Fragment>
          )
        })}
      </div>
      <div className="sidebar-foot">
        <span className="muted grow status">{syncing ? 'Checking for mail' : lastSync > 0 ? `Updated ${ago(lastSync)}` : ''}</span>
        <button className="icon" aria-label="Settings" title="Settings (Ctrl+,)" onClick={props.settings}><Gear size={16} aria-hidden="true" /></button>
      </div>
    </nav>
  )
}
