import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { NICKNAME_MOST } from '@shared/nicknames'
import type { SavedSearch } from '@shared/sidebar'
import type { AccountView } from '@shared/types'
import { problem } from './format'

/** What an account files mail under: a Gmail account's labels, any other's folders. */
export const kindOf = (account: AccountView | undefined): 'label' | 'folder' => (account?.labels ? 'label' : 'folder')

/** Edison's New Label… and New Folder…, from Edit Menu: which account it belongs to, and its name. A
 *  slash in the name puts it inside the one before. It's made on the server there and then. */
export function NewFolderDialog(props: { accounts: AccountView[]; account: string; done(made: { path: string; kind: 'label' | 'folder' } | null): void }): ReactNode {
  const dialog = useRef<HTMLDialogElement>(null)
  const [account, setAccount] = useState(props.account)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [making, setMaking] = useState(false)
  useEffect(() => dialog.current?.showModal(), [])
  const chosen = props.accounts.find((a) => a.email === account)
  const kind = kindOf(chosen)
  const title = kind === 'label' ? 'New Label' : 'New Folder'

  const create = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    setError('')
    setMaking(true)
    try {
      const path = await window.mail.createFolder(account, name)
      props.done({ path, kind })
    } catch (e) {
      setError(problem(e))
      setMaking(false)
    }
  }

  return (
    <dialog ref={dialog} className="confirm new-folder" aria-label={title} onCancel={(e) => { e.preventDefault(); props.done(null) }}>
      <form onSubmit={(e) => void create(e)}>
        <h2>{title}</h2>
        {props.accounts.length > 1 && (
          <label>
            <span className="muted">Where does this {kind} belong?</span>
            <select value={account} onChange={(e) => setAccount(e.target.value)}>
              {props.accounts.map((a) => <option key={a.email} value={a.email}>{a.email}</option>)}
            </select>
          </label>
        )}
        <label>
          <span className="muted">Name</span>
          <input autoFocus required value={name} maxLength={200} placeholder="Receipts, or Work/Plans"
            onChange={(e) => setName(e.target.value)} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="confirm-end">
          <button type="button" className="quiet" onClick={() => props.done(null)}>Cancel</button>
          <button type="submit" className="primary" disabled={making || !name.trim()}>{making ? 'Making it…' : 'Create New'}</button>
        </div>
      </form>
    </dialog>
  )
}

/** An account or a folder whose nickname is being changed: [key] names it as the settings keep it. */
export interface Renaming {
  key: string
  account: boolean
  /** Its real name: the account's address, or the folder's path. */
  real: string
  nickname: string
}

/** A nickname for an account or a folder, shown in its place here and on the phone. The real name
 *  stays under it, and blank, or Reset name, shows the real one again. */
export function RenameDialog(props: { real: string; nickname: string; done(nickname: string | null): void }): ReactNode {
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(props.nickname)
  useEffect(() => dialog.current?.showModal(), [])
  return (
    <dialog ref={dialog} className="confirm new-folder" aria-label="Rename" onCancel={(e) => { e.preventDefault(); props.done(null) }}>
      <form onSubmit={(e) => { e.preventDefault(); props.done(name) }}>
        <h2>Rename</h2>
        <label>
          <span className="muted">{props.real}</span>
          <input autoFocus aria-label="Nickname" value={name} maxLength={NICKNAME_MOST} placeholder={props.real} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="confirm-end">
          {props.nickname && <button type="button" className="quiet" onClick={() => props.done('')}>Reset name</button>}
          <span className="grow" />
          <button type="button" className="quiet" onClick={() => props.done(null)}>Cancel</button>
          <button type="submit" className="primary">Save</button>
        </div>
      </form>
    </dialog>
  )
}

/** A search kept in the sidebar, named, or one kept already changed. Saved, it's a place among the
 *  folders, which Edit Menu arranges with the rest. */
export function SavedSearchDialog(props: { search: SavedSearch; isNew: boolean; done(search: SavedSearch | null): void; remove?(): void }): ReactNode {
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(props.search.name)
  const [text, setText] = useState(props.search.text)
  useEffect(() => dialog.current?.showModal(), [])
  const title = props.isNew ? 'Save Search' : 'Edit Search'
  const save = (event: FormEvent): void => {
    event.preventDefault()
    props.done({ id: props.search.id, name: name.trim() || text.trim(), text: text.trim() })
  }
  return (
    <dialog ref={dialog} className="confirm new-folder" aria-label={title} onCancel={(e) => { e.preventDefault(); props.done(null) }}>
      <form onSubmit={save}>
        <h2>{title}</h2>
        <label>
          <span className="muted">Name</span>
          <input autoFocus value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          <span className="muted">Search</span>
          <input required value={text} maxLength={500} spellCheck={false} onChange={(e) => setText(e.target.value)} />
        </label>
        <div className="confirm-end">
          {props.remove && <button type="button" className="quiet danger" onClick={props.remove}>Delete</button>}
          <span className="grow" />
          <button type="button" className="quiet" onClick={() => props.done(null)}>Cancel</button>
          <button type="submit" className="primary" disabled={!text.trim()}>Save</button>
        </div>
      </form>
    </dialog>
  )
}
