import { decodeText, readTable } from '@shared/cells'
import type { Viewer } from '@shared/viewers'
import './viewer.css'

/**
 * Draws one document: a Word file, a spreadsheet, a table or plain text. This page is a view of its
 * own with no bridge and no network (main/look.ts): it can ask for the document it was opened with
 * and nothing else, and says how it went by its title, which is all the app reads from it.
 */

const query = new URLSearchParams(location.search)
const page = document.getElementById('page') as HTMLElement
if (query.has('dark')) document.documentElement.classList.add('dark')

/** Zoomed with Ctrl and +, - or 0, or the wheel; 1 is the document's own size, or the window's width
 *  when that's narrower. */
let zoom = 1
let fit = (): number => 1
const scale = (): void => void page.style.setProperty('--zoom', String(zoom * fit()))
const zoomBy = (by: number): void => {
  zoom = Math.min(4, Math.max(0.4, zoom * by))
  scale()
}

async function drawDocument(bytes: ArrayBuffer): Promise<void> {
  const { renderAsync } = await import('docx-preview')
  await renderAsync(bytes, page, undefined, { className: 'paper', useBase64URL: true, renderAltChunks: false, ignoreLastRenderedPageBreak: true })
  const paper = page.querySelector<HTMLElement>('section.paper')
  if (!paper) throw new Error('Nothing in it')
  const width = paper.offsetWidth
  fit = () => Math.min(1, (window.innerWidth - 32) / width)
}

async function drawWorkbook(bytes: ArrayBuffer): Promise<void> {
  const [{ openWorkbook }, { drawSheet }] = await Promise.all([import('./workbook'), import('./grid')])
  const book = await openWorkbook(bytes)
  const grid = document.createElement('div')
  grid.className = 'grid'
  const tabs = document.createElement('nav')
  let asked = 0
  const show = async (index: number): Promise<void> => {
    const mine = ++asked
    const sheet = await book.sheet(index)
    if (mine !== asked) return // another was picked meanwhile
    drawSheet(grid, sheet)
    ;[...tabs.children].forEach((tab, i) => tab.setAttribute('aria-pressed', String(i === index)))
  }
  book.names.forEach((name, index) => {
    const tab = document.createElement('button')
    tab.type = 'button'
    tab.textContent = name
    tab.onclick = () => void show(index)
    tabs.append(tab)
  })
  page.append(grid)
  if (book.names.length > 1) page.append(tabs)
  await show(0)
}

async function drawTable(bytes: ArrayBuffer): Promise<void> {
  const { drawSheet, tableSheet } = await import('./grid')
  const grid = document.createElement('div')
  grid.className = 'grid'
  page.append(grid)
  drawSheet(grid, tableSheet(readTable(decodeText(new Uint8Array(bytes)))))
}

async function drawText(bytes: ArrayBuffer): Promise<void> {
  const text = document.createElement('pre')
  text.textContent = decodeText(new Uint8Array(bytes))
  page.append(text)
}

const DRAW: Record<Viewer, (bytes: ArrayBuffer) => Promise<void>> = { document: drawDocument, workbook: drawWorkbook, table: drawTable, text: drawText }

async function draw(): Promise<void> {
  const as = (Object.keys(DRAW) as Viewer[]).find((kind) => kind === query.get('as'))
  if (!as) throw new Error('Not a kind that is drawn')
  document.body.classList.add(as)
  await DRAW[as](await (await fetch('/file')).arrayBuffer())
  scale()
  await document.fonts.ready
}

window.addEventListener('resize', scale)
window.addEventListener('wheel', (event) => {
  if (!event.ctrlKey) return
  event.preventDefault()
  zoomBy(Math.exp(-event.deltaY / 400))
}, { passive: false })
window.addEventListener('keydown', (event) => {
  if (!event.ctrlKey && !event.metaKey) return
  if (event.key === '+' || event.key === '=') zoomBy(1.15)
  else if (event.key === '-') zoomBy(1 / 1.15)
  else if (event.key === '0') zoomBy(1 / zoom)
  else return
  event.preventDefault()
})

draw().then(() => { document.title = 'drawn' }, () => { document.title = 'not drawn' })
