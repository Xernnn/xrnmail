import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AppWindow, Download, FileWarning, SquareArrowOutUpRight, X } from 'lucide-react'
import type { LookInfo } from '@shared/types'
import { Empty, KIND_ICONS } from './Common'
import { percent, useFetching } from './files'
import { fileKind, fileSize, problem } from './format'

/** Something said for a moment, on the bar. */
function useSaid(): [string, (text: string) => void] {
  const [said, setSaid] = useState('')
  useEffect(() => {
    if (!said) return undefined
    const timer = setTimeout(() => setSaid(''), 4000)
    return () => clearTimeout(timer)
  }, [said])
  return [said, setSaid]
}

/**
 * The bar over an attachment being looked at: what it is, Save, and the app the system has for it.
 * The file itself is a view of its own under this, in a session that answers it alone, so a
 * stranger's PDF is never in the page that holds the bridge.
 */
function Bar(props: {
  name: string
  size: number | null
  /** Set once the file is here: nothing can be done with it before. */
  token: string | null
  close?: () => void
  pop?: () => void
  closeButton?: RefObject<HTMLButtonElement | null>
}): ReactNode {
  const { name, size, token } = props
  const [said, setSaid] = useSaid()
  const save = (): void => {
    if (token) window.mail.saveLook(token).then((done) => { if (done) setSaid('Saved') }, (e: unknown) => setSaid(problem(e)))
  }
  // As in the file under the bar: Ctrl+S saves.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return
      event.preventDefault()
      save()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [token])
  const outside = (): void => {
    if (token) window.mail.openLookOutside(token).catch((e: unknown) => setSaid(problem(e)))
  }
  const kind = fileKind(name)
  const Icon = KIND_ICONS[kind]
  return (
    <header className="look-bar">
      <span className={`file-tile file-${kind}`} aria-hidden="true"><Icon size={18} /></span>
      <span className="look-words grow">
        <span className="file-name">{name}</span>
        <span className="muted">{size === null ? '' : fileSize(size)}</span>
      </span>
      {said && <span className="look-said muted" role="status">{said}</span>}
      <button type="button" className="icon" aria-label="Open in another app" title="Open in another app" disabled={!token} onClick={outside}>
        <AppWindow size={16} aria-hidden="true" />
      </button>
      {props.pop && (
        <button type="button" className="icon" aria-label="Open in a window" title="Open in a window" disabled={!token} onClick={props.pop}>
          <SquareArrowOutUpRight size={16} aria-hidden="true" />
        </button>
      )}
      <button type="button" className="pill strong" disabled={!token} onClick={save}>
        <Download size={15} aria-hidden="true" /> Save
      </button>
      {props.close && (
        <button ref={props.closeButton} type="button" className="icon" aria-label="Close" title="Close (Esc)" onClick={props.close}>
          <X size={18} aria-hidden="true" />
        </button>
      )}
    </header>
  )
}

/** The lines of writing on the sheet, as wide as writing is: a heading, then paragraphs. */
const LINES = [46, 88, 94, 72, 0, 90, 84, 95, 58]

/**
 * What's shown while a file comes: a sheet of paper whose writing fills in with the kind's colour as
 * the file arrives, and how much of it has, in the family's handwritten figures. Until anything has
 * come, and while the file is being drawn, the lines are written over and over instead.
 */
function Loading({ name, share, drawing }: { name: string; share: number | null; drawing: boolean }): ReactNode {
  const kind = fileKind(name)
  const Icon = KIND_ICONS[kind]
  const filled = drawing ? 1 : share ?? 0
  const counted = share !== null && !drawing
  return (
    <div className="look-loading" role="progressbar" aria-label={`Loading ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={counted ? percent(share) : undefined}>
      <div className={`paper file-${kind}${counted ? '' : ' writing'}`} aria-hidden="true">
        <Icon size={22} />
        {LINES.map((width, i) => {
          // Each line takes its turn: the first is full before the second starts.
          const part = Math.max(0, Math.min(1, filled * LINES.length - i))
          return <span key={i} className="paper-line" style={{ '--w': `${width}%`, '--part': part, '--i': i } as CSSProperties}><i /></span>
        })}
      </div>
      <div className="look-share">
        {counted && <strong>{percent(share)}<small>%</small></strong>}
      </div>
    </div>
  )
}

/** An attachment over the window it's opened from, from the moment it's pressed until it's closed. */
export function FileLook(props: { message: number; index: number; name: string; size: number; close(said?: string): void }): ReactNode {
  const { message, index, name } = props
  const [file, setFile] = useState<LookInfo | null>(null)
  const [drawn, setDrawn] = useState(false)
  const [failed, setFailed] = useState('')
  const share = useFetching(message, file === null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const leave = useRef(props.close)
  leave.current = props.close

  useEffect(() => {
    let here = true
    let token: string | null = null
    window.mail.openAttachment(message, index).then(async (info) => {
      // Its bytes weren't what its name said, and it was opened in the system's app instead.
      if (!info) return here && leave.current()
      token = info.token
      if (!here) return window.mail.closeLook(token)
      setFile(info)
      await window.mail.showLook(token).then(() => { if (here) setDrawn(true) }, (e: unknown) => { if (here) setFailed(problem(e)) })
    }).catch((e: unknown) => { if (here) leave.current(problem(e)) })
    return () => {
      here = false
      if (token) void window.mail.closeLook(token)
    }
  }, [message, index])

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    closeButton.current?.focus()
    const close = (): void => leave.current()
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    // Whatever else asks for the window, a new message or a thread from a notice, gets it.
    const stop = [window.mail.onLookClosed(close), window.mail.onCompose(close), window.mail.onOpenThread(close), window.mail.onLink(close), window.mail.onCommand(close)]
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      for (const each of stop) each()
      before?.focus()
    }
  }, [])

  const pop = useCallback((): void => {
    if (file) window.mail.popLook(file.token).then(() => leave.current(), (e: unknown) => setFailed(problem(e)))
  }, [file])

  return createPortal(
    <div className="look-over" role="dialog" aria-modal="true" aria-label={name}>
      <Bar name={file?.name ?? name} size={file?.size ?? props.size} token={file?.token ?? null} close={() => props.close()} pop={failed ? undefined : pop} closeButton={closeButton} />
      {failed ? <div className="look-failed" role="alert"><Empty icon={FileWarning} title={failed} /></div>
        : !drawn && <Loading name={name} share={share} drawing={file !== null} />}
    </div>,
    document.body
  )
}

/** The page of a window that is one file: the bar, with the file drawn under it by the main process. */
export function Look({ token }: { token: string }): ReactNode {
  const [file, setFile] = useState<LookInfo | null>(null)
  const [failed, setFailed] = useState('')
  useEffect(() => {
    window.mail.look(token).then(setFile, (e: unknown) => setFailed(problem(e)))
    void window.mail.settings().then((settings) => { document.documentElement.dataset['theme'] = settings.theme })
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') window.close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    document.title = file?.name ?? 'xrnmail'
  }, [file?.name])
  if (failed) return <div className="look-failed" role="alert"><Empty icon={FileWarning} title={failed} /></div>
  return <Bar name={file?.name ?? ''} size={file?.size ?? null} token={file ? token : null} />
}
