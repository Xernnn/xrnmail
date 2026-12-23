import { app, BrowserWindow, dialog, nativeTheme, session, WebContentsView, type WebContents } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LookInfo } from '@shared/types'
import { LOOK_PARTITION, LOOK_SCHEME, lookToken, lookUrl, Looks, viewerAsset, VIEWER_POLICY, type LookFile } from './look'
import { safeFileName } from './safe-url'

/**
 * The views attachments are looked at in. The file is drawn by a view of its own, in the look
 * session, over the window it was opened from and under a bar the app's page draws; the bar's
 * button moves it to a window of its own. Either way the view has no bridge, no Node and no network.
 */

/** The bar over the file: its name, Save, and the rest. In the page's pixels, before any zoom. */
const LOOK_BAR = 52
/** How long a file may take to be drawn before it's said that it couldn't be. */
const DRAW_MS = 30_000
/** What the viewer's page calls itself once the document is drawn, or can't be (viewer/main.ts). */
const DRAWN = 'drawn'
const NOT_DRAWN = 'not drawn'
const CANT_DRAW = "This file couldn't be shown here."

/** The name a save suggests is a stranger's, in Downloads, and GTK's dialog writes over a file of that
 *  name there without asking unless it's told to. */
export const SAVING: ('showOverwriteConfirmation' | 'createDirectory')[] = ['showOverwriteConfirmation', 'createDirectory']

const looks = new Looks()
/** The window each file is on show in, with its view. */
const shown = new Map<string, { host: BrowserWindow; view: WebContentsView; let: () => void }>()
/** Windows that are nothing but a file, by its token. */
const lookWindows = new Map<string, BrowserWindow>()

/** Whether the app is dark now, as its own setting has it: the system's word until it's told. */
let dark = (): boolean => nativeTheme.shouldUseDarkColors
export const lookIsDark = (asked: () => boolean): void => void (dark = asked)

const GONE = "That file isn't open any more."

function fileOf(token: string): LookFile {
  const file = looks.get(token)
  if (!file) throw new Error(GONE)
  return file
}

export const addLook = (file: LookFile): string => looks.add(file)
export const lookedAt = (token: string): LookFile => fileOf(token)
export function lookInfo(token: string): LookInfo {
  const file = fileOf(token)
  return { token, name: file.name, type: file.type, size: file.bytes.length }
}

/** A file being looked at, saved where the person picks. False when they picked nowhere. */
export async function saveLook(token: string): Promise<boolean> {
  const file = fileOf(token)
  const parent = lookWindows.get(token) ?? shown.get(token)?.host
  const options = { defaultPath: join(app.getPath('downloads'), safeFileName(file.name)), properties: SAVING }
  const choice = await (parent && !parent.isDestroyed() ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options))
  if (choice.canceled || !choice.filePath) return false
  writeFileSync(choice.filePath, file.bytes, { mode: 0o600 })
  return true
}

/** What shows the file may only show it: no window, no page, no link followed, not even in the
 *  system's browser, whatever a PDF asks. */
export function lockDownLook(contents: WebContents): void {
  if (contents.session !== lookSession) return
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-frame-navigate', (event) => {
    if (!looks.mayLoad(event.url) && !event.url.startsWith('about:')) event.preventDefault()
  })
  contents.on('will-redirect', (event) => event.preventDefault())
  contents.on('will-attach-webview', (event) => event.preventDefault())
}

/** The look views' session: it answers the files open in them, and the viewer's own page, and
 *  nothing else. Set up once. */
let lookSession: Electron.Session | null = null
function lookSessionReady(): Electron.Session {
  if (lookSession) return lookSession
  const ses = session.fromPartition(LOOK_PARTITION)
  ses.protocol.handle(LOOK_SCHEME, (request) => {
    const file = looks.get(lookToken(request.url) ?? '')
    if (!file) return new Response(null, { status: 404 })
    const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': VIEWER_POLICY }
    if (file.viewer) {
      // The viewer's page and what it's made of come from the app itself, by names from a short list.
      const asset = viewerAsset(new URL(request.url).pathname)
      if (asset) {
        try {
          return new Response(new Uint8Array(readFileSync(join(__dirname, '../renderer', asset.path))), { headers: { ...headers, 'content-type': asset.type } })
        } catch {
          return new Response(null, { status: 404 })
        }
      }
      return new Response(new Uint8Array(file.bytes), { headers: { ...headers, 'content-type': 'application/octet-stream' } })
    }
    const { 'content-security-policy': _viewers, ...plain } = headers
    return new Response(new Uint8Array(file.bytes), { headers: { ...plain, 'content-type': file.type } })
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

/** Draws a file in [host], under the bar, and resolves once it can be seen. Esc and Ctrl+W ask to
 *  [leave], Ctrl+S saves; the bar has the same keys of its own. */
async function drawIn(host: BrowserWindow, token: string, leave: () => void): Promise<void> {
  const file = fileOf(token)
  const ses = lookSessionReady()
  const pdf = file.type === 'application/pdf'
  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      // Chromium's PDF viewer is a plugin with a page of its own, and a document is drawn by the
      // app's viewer; a picture needs neither.
      plugins: pdf,
      javascript: pdf || file.viewer !== null,
      spellcheck: false,
      webgl: false,
      navigateOnDragDrop: false,
      disableDialogs: true,
      // Drawn before it's shown, so what's under the bar goes from the loading page to the file.
      backgroundThrottling: false
    }
  })
  const { webContents: contents } = view
  view.setBackgroundColor(dark() ? '#111214' : '#f4f5f7')
  view.setVisible(false)
  const place = (): void => {
    if (host.isDestroyed()) return
    const [width = 0, height = 0] = host.getContentSize()
    const bar = Math.round(LOOK_BAR * host.webContents.getZoomFactor())
    view.setBounds({ x: 0, y: bar, width, height: Math.max(0, height - bar) })
  }
  const letGo = (): void => {
    shown.delete(token)
    if (!host.isDestroyed()) {
      host.removeListener('resize', place)
      host.contentView.removeChildView(view)
    }
    if (!contents.isDestroyed()) contents.close()
  }
  shown.get(token)?.let() // moving from one window to another
  shown.set(token, { host, view, let: letGo })
  host.contentView.addChildView(view)
  place()
  host.on('resize', place)
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const key = input.key.toLowerCase()
    const held = input.control || input.meta
    if (key === 'escape' || (held && key === 'w')) {
      event.preventDefault()
      leave()
    } else if (held && key === 's') {
      event.preventDefault()
      void saveLook(token).catch(() => undefined)
    }
  })
  const drawn = new Promise<void>((resolve, reject) => {
    const failed = (): void => reject(new Error(CANT_DRAW))
    const timer = setTimeout(failed, DRAW_MS)
    contents.once('destroyed', () => {
      clearTimeout(timer)
      reject(new Error(GONE))
    })
    // A document that takes the viewer down with it takes nothing else.
    contents.once('render-process-gone', failed)
    if (file.viewer) contents.on('page-title-updated', (_event, title) => (title === DRAWN ? resolve() : title === NOT_DRAWN ? failed() : undefined))
    else contents.once('did-finish-load', () => resolve())
    contents.once('did-fail-load', failed)
  })
  contents.loadURL(lookUrl(token, file, dark())).catch(() => undefined)
  try {
    await drawn
  } catch (e) {
    if (shown.get(token)?.view === view) letGo()
    throw e
  }
  if (shown.get(token)?.view !== view || host.isDestroyed()) return
  place()
  view.setVisible(true)
  if (host.isFocused()) contents.focus()
}

const watched = new WeakSet<WebContents>()
/** A page that goes, or is drawn again, leaves nothing over what comes after it. */
function watch(sender: WebContents, host: BrowserWindow): void {
  if (watched.has(sender)) return
  watched.add(sender)
  const gone = (): void => {
    for (const [token, on] of [...shown]) if (on.host === host) closeLook(token)
  }
  sender.once('destroyed', gone)
  sender.on('did-start-navigation', (event) => { if (event.isMainFrame && !event.isSameDocument) gone() })
}

/** Shows a file over the page that asked, in its own window. */
export async function showLook(sender: WebContents, token: string): Promise<void> {
  const host = BrowserWindow.fromWebContents(sender)
  if (!host) throw new Error(GONE)
  // One at a time in a window, and none left behind by a page that's gone or was drawn again.
  for (const [other, { host: at }] of [...shown]) if (at === host && other !== token) closeLook(other)
  watch(sender, host)
  await drawIn(host, token, () => {
    closeLook(token)
    if (!sender.isDestroyed()) sender.send('look-closed', token)
  })
}

/** Takes a file off the window it's over, and lets go of it. One in a window of its own stays. */
export function closeLook(token: string): void {
  if (lookWindows.has(token)) return
  const on = shown.get(token)
  on?.let()
  if (on && !on.host.isDestroyed()) on.host.webContents.focus()
  looks.forget(token)
}

/** The window's own page, for a file that has one. */
export interface LookPage {
  options(): Electron.BrowserWindowConstructorOptions
  load(shown: BrowserWindow, token: string): void
  lockDown(contents: WebContents): void
}

/** Moves a file to a window of its own: the bar is the app's own page, the file a view under it. */
export function popLook(token: string, page: LookPage): void {
  const file = fileOf(token)
  const own = new BrowserWindow({ ...page.options(), minWidth: 420, minHeight: 320, show: false, title: file.name })
  lookWindows.set(token, own)
  page.lockDown(own.webContents)
  own.on('ready-to-show', () => own.show())
  own.on('closed', () => {
    lookWindows.delete(token)
    closeLook(token)
  })
  page.load(own, token)
  // The bar's page asks for what it's called; the file under it is drawn from here.
  void drawIn(own, token, () => own.close()).catch(() => undefined)
}

/** Every file let go of, wherever it's shown, before the app quits. A window destroyed by the quit with
 *  a PDF still over it never finishes going, and the app hung there until it was killed. */
export async function letLooksGo(): Promise<void> {
  const going = [...shown].map(([token, { view, let: letGo }]) => {
    const contents = view.webContents
    const gone = new Promise<void>((resolve) => {
      if (contents.isDestroyed()) resolve()
      else contents.once('destroyed', () => resolve())
    })
    letGo()
    looks.forget(token)
    return gone
  })
  // One that won't go doesn't keep the app open by itself.
  await Promise.race([Promise.all(going), new Promise((resolve) => setTimeout(resolve, 2000))])
}

/** The windows that are a file's own, closed with the main one. */
export function closeLookWindows(): void {
  for (const look of [...lookWindows.values()]) if (!look.isDestroyed()) look.close()
}
