import { useEffect, useState, type ReactNode } from 'react'
import { Download, ExternalLink } from 'lucide-react'
import type { LookInfo } from '@shared/types'
import { KIND_ICONS } from './Common'
import { fileKind, fileSize, problem } from './format'

/**
 * The bar over an attachment being looked at in a window of the app's: what it is, Save, and the
 * app the system has for it. The file itself is a view of its own under this page, in a session
 * that answers it alone, so a stranger's PDF is never in the page that holds the bridge.
 */
export function Look({ token }: { token: string }): ReactNode {
  const [file, setFile] = useState<LookInfo | null>(null)
  const [said, setSaid] = useState('')

  useEffect(() => {
    window.mail.look(token).then(setFile, (e: unknown) => setSaid(problem(e)))
    void window.mail.settings().then((settings) => { document.documentElement.dataset['theme'] = settings.theme })
  }, [])
  useEffect(() => {
    document.title = file?.name ?? 'xrnmail'
  }, [file?.name])
  useEffect(() => {
    if (!said) return undefined
    const timer = setTimeout(() => setSaid(''), 4000)
    return () => clearTimeout(timer)
  }, [said])

  const save = (): void => {
    window.mail.saveLook(token).then((done) => { if (done) setSaid('Saved') }, (e: unknown) => setSaid(problem(e)))
  }
  // As in the file under the bar: Esc closes the window, Ctrl+S saves.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') window.close()
      else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        save()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const outside = (): void => {
    window.mail.openLookOutside(token).catch((e: unknown) => setSaid(problem(e)))
  }

  const kind = fileKind(file?.name ?? '')
  const Icon = KIND_ICONS[kind]
  return (
    <header className="look-bar">
      <span className={`file-tile file-${kind}`} aria-hidden="true"><Icon size={18} /></span>
      <span className="look-words grow">
        <span className="file-name">{file?.name ?? ''}</span>
        <span className="muted">{file ? fileSize(file.size) : ''}</span>
      </span>
      {said && <span className="look-said muted" role="status">{said}</span>}
      <button type="button" className="icon" aria-label="Open in another app" title="Open in another app" disabled={!file} onClick={outside}>
        <ExternalLink size={16} aria-hidden="true" />
      </button>
      <button type="button" className="pill strong" disabled={!file} onClick={save}>
        <Download size={15} aria-hidden="true" /> Save
      </button>
    </header>
  )
}
