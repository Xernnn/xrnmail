import { randomUUID } from 'node:crypto'
import { familyOfName } from '@shared/openable'
import { viewerOfName, type Viewer } from '@shared/viewers'
import { mayOpen, zipEntries } from './opening'

/**
 * Looking at an attachment inside the app, as Apple Mail's Quick Look does: a PDF in Chromium's own
 * viewer, a picture as Chromium draws one, and a Word document, a spreadsheet or plain text in a
 * small viewer of the app's (renderer/viewer). The file is a stranger's, so it
 * isn't the app's page that shows it but a view of its own beside the bar: in a session of its own,
 * kept in memory, which answers nothing but the file itself and Chromium's PDF viewer. Nothing it
 * asks for reaches the network, nothing in it reaches the bridge, and nothing in it opens a link.
 */

/** The address the file is served at, in the look window's own session only. */
export const LOOK_SCHEME = 'xrnlook'
/** The look windows' session, kept in memory: nothing they're asked to show lasts past a quit. */
export const LOOK_PARTITION = 'xrnmail-look'
/** Chromium's PDF viewer, which shows a PDF in an extension's page of its own, and the scripts and
 *  styles that page takes from Chromium itself. Both are in Electron's own files, not on any network. */
export const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/'
export const CHROMIUM_RESOURCES = 'chrome://resources/'
/** More than anyone reads at once, and a bound on what's held in memory: a file can be 64 MB. */
export const MOST_LOOKS = 8

/** Pictures Chromium draws, by their own first bytes. TIFF and HEIC it doesn't, and SVG can run
 *  scripts, so those open as before, in another app. */
function pictureType(bytes: Buffer): string | null {
  const starts = (text: string, at = 0): boolean => bytes.subarray(at, at + text.length).toString('latin1') === text
  if (starts('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (starts('GIF87a') || starts('GIF89a')) return 'image/gif'
  if (starts('RIFF') && starts('WEBP', 8)) return 'image/webp'
  if (starts('BM') && bytes.length > 14 && bytes.readUInt32LE(6) === 0) return 'image/bmp'
  return null
}

/** What a file is shown as here, when its name and its own bytes both say it's a PDF or a picture
 *  Chromium draws; null for anything else, which opens as it always did. */
export function lookType(name: string, bytes: Buffer): string | null {
  const family = familyOfName(name)
  if (family === 'pdf') return bytes.subarray(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf' : null
  return family === 'image' ? pictureType(bytes) : null
}

/** The viewer a document is drawn by here, when its name and its own bytes agree on what it is.
 *  Anything that could run was refused by `mayOpen` already, files with macros among them. */
export function viewerFor(name: string, bytes: Buffer): Viewer | null {
  const viewer = viewerOfName(name)
  if (!viewer || !mayOpen(name, bytes)) return null
  if (viewer !== 'document' && viewer !== 'workbook') return viewer
  const part = viewer === 'document' ? 'word/document.xml' : 'xl/workbook.xml'
  return zipEntries(bytes)?.some((entry) => entry.name === part) ? viewer : null
}

/** A file being looked at. */
export interface LookFile {
  name: string
  type: string
  /** Drawn by the app's viewer, and which part of it; null for what Chromium draws itself. */
  viewer: Viewer | null
  bytes: Buffer
}

const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** What a view is sent to: the file itself, by its token and then its name, which the PDF viewer
 *  shows; or the viewer's page, told what it's to draw. */
export function lookUrl(token: string, file: Pick<LookFile, 'name' | 'viewer'>, dark = false): string {
  if (!file.viewer) return `${LOOK_SCHEME}://${token}/${encodeURIComponent(file.name)}`
  return `${LOOK_SCHEME}://${token}/${VIEWER}?as=${file.viewer}${dark ? '&dark' : ''}`
}

/** The viewer's page, and the folder the build puts its scripts, styles and fonts in. */
const VIEWER = 'viewer.html'
const ASSET = /^\/assets\/([\w-]+(?:\.[\w-]+)*\.(js|css|woff2|ttf))$/
const ASSET_TYPES: Record<string, string> = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', ttf: 'font/ttf' }

/** The app's own file a viewer's request names, or null: for the document it's drawing. */
export function viewerAsset(pathname: string): { path: string; type: string } | null {
  if (pathname === `/${VIEWER}`) return { path: VIEWER, type: 'text/html; charset=utf-8' }
  const [, name = '', kind = ''] = ASSET.exec(pathname) ?? []
  return name ? { path: `assets/${name}`, type: ASSET_TYPES[kind] ?? 'application/octet-stream' } : null
}

/** What the viewer's page may do: run the app's own script, and draw. Whatever a document manages to
 *  put into the page, no script of its runs and nothing it names is fetched. */
export const VIEWER_POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'"

/** The token a look address names, or null when it isn't one. */
export function lookToken(url: string): string | null {
  try {
    const parsed = new URL(url)
    return parsed.protocol === `${LOOK_SCHEME}:` && TOKEN.test(parsed.hostname) ? parsed.hostname : null
  } catch {
    return null
  }
}

/** The files open in look windows, by a token nobody can guess. Each goes when its window does. */
export class Looks {
  private files = new Map<string, LookFile>()

  add(file: LookFile): string {
    if (this.files.size >= MOST_LOOKS) throw new Error('Close one of the open windows first.')
    const token = randomUUID()
    this.files.set(token, file)
    return token
  }

  get(token: string): LookFile | undefined {
    return this.files.get(token)
  }

  forget(token: string): void {
    this.files.delete(token)
  }

  /** Whether the look session may ask for [url]: a file open now, and Chromium's PDF viewer showing
   *  it. Anything else, the network above all, is refused, whatever a file says to fetch. */
  mayLoad(url: string): boolean {
    const token = lookToken(url)
    if (token) return this.files.has(token)
    return url.startsWith(PDF_VIEWER) || url.startsWith(CHROMIUM_RESOURCES)
  }
}
