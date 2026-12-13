import type { ReactNode } from 'react'
import { Ban, UserCheck } from 'lucide-react'
import type { ThreadRow } from '@shared/types'

/**
 * New senders on the page: the inbox's line saying how many wait, and in the list of what waits, a
 * head over each sender's threads with Accept and Block. Reading a thread accepts no one.
 */

/** Who a row of New senders is waiting from: its account and its sender, lower-cased. */
export const senderKey = (row: Pick<ThreadRow, 'account' | 'fromAddress'>): string => `${row.account}\n${row.fromAddress.toLowerCase()}`

/** Every sender waiting in [rows], each once. */
export const waitingSenders = (rows: readonly ThreadRow[]): string[] => [...new Set(rows.map((row) => row.fromAddress.toLowerCase()).filter(Boolean))]

/** "3 senders", for the line over the list. */
export function senderCount(rows: readonly ThreadRow[]): string {
  const n = new Set(rows.map(senderKey)).size
  return n === 1 ? '1 sender' : `${n} senders`
}

/** [rows] with each sender's threads together, in the order their newest came. */
export function bySender(rows: readonly ThreadRow[]): ThreadRow[] {
  const groups = new Map<string, ThreadRow[]>()
  for (const row of rows) {
    const key = senderKey(row)
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  return [...groups.values()].flat()
}

/** Over a sender's first thread in New senders: who, how many threads, Accept and Block. */
export function NewSenderHead(props: { row: ThreadRow; rows: readonly ThreadRow[]; accept(address: string): void; block(address: string): void }): ReactNode {
  const { row } = props
  const address = row.fromAddress.toLowerCase()
  const threads = props.rows.filter((r) => senderKey(r) === senderKey(row)).length
  return (
    <div className="summary-head new-sender-head" role="group" aria-label={row.fromName || address}>
      <span className="grow new-sender-who">
        {row.fromName && <strong>{row.fromName} </strong>}
        <span className="selectable">{address}</span>
        {threads > 1 && <span> · {threads}</span>}
      </span>
      <button className="link" aria-label={`Accept ${address}`} onClick={() => props.accept(address)}><UserCheck size={13} aria-hidden="true" /> Accept</button>
      <button className="link danger" aria-label={`Block ${address}`} onClick={() => props.block(address)}><Ban size={13} aria-hidden="true" /> Block</button>
    </div>
  )
}

/** At the top of All Inboxes while anyone waits: how many, and the way to them. */
export function NewSendersNotice(props: { count: number; open(): void }): ReactNode {
  return (
    <button className="summary-notice new-senders-notice" onClick={props.open}>
      <span className="summary-notice-mark" aria-hidden="true"><UserCheck size={18} /></span>
      <span className="grow summary-notice-words"><strong>New Senders</strong> <span className="muted">· {props.count}</span></span>
      <span className="link">Open</span>
    </button>
  )
}
