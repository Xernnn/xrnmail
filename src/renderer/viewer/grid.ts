import { columnName } from '@shared/cells'
import type { Cell, Sheet } from './workbook'

/** Rows drawn at a time: the first screen comes at once, however long the sheet is. */
const STEP = 200
const PIXELS_A_CHARACTER = 7.2

const plain = (text: string): Cell => ({ text, number: text !== '' && /^[-+]?[\d.,]*\d%?$/.test(text), style: null })

/** Dark or light, whichever reads on [fill], for a cell that doesn't say. */
const inkOn = (fill: string): string => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => parseInt(fill.slice(at, at + 2), 16))
  return r * 0.299 + g * 0.587 + b * 0.114 > 140 ? '#1c1f24' : '#ffffff'
}

/** A table read from a CSV file, as a sheet. */
export const tableSheet = (rows: string[][]): Sheet => ({ rows: rows.map((row) => row.map(plain)), widths: new Map(), covered: new Set(), cut: false })

/** Draws a sheet into [box], more of it as it's scrolled to. Everything goes in as text. */
export function drawSheet(box: HTMLElement, sheet: Sheet): void {
  const dark = document.documentElement.classList.contains('dark')
  const columns = Math.max(1, sheet.rows.reduce((most, row) => Math.max(most, row.length), 0))
  const table = document.createElement('table')
  const head = table.createTHead().insertRow()
  head.append(document.createElement('th'))
  const shown: number[] = []
  for (let c = 0; c < columns; c++) {
    const width = sheet.widths.get(c)
    if (width === 0) continue // hidden in the file
    shown.push(c)
    const th = document.createElement('th')
    th.textContent = columnName(c)
    if (width) th.style.minWidth = th.style.maxWidth = `${Math.round(Math.min(width, 80) * PIXELS_A_CHARACTER + 12)}px`
    head.append(th)
  }
  const body = table.createTBody()
  let next = 0
  const more = (): void => {
    const until = Math.min(next + STEP, sheet.rows.length)
    for (; next < until; next++) {
      const row = body.insertRow()
      const number = document.createElement('th')
      number.textContent = String(next + 1)
      row.append(number)
      for (const c of shown) {
        if (sheet.covered.has(`${next}:${c}`)) continue
        const cell = sheet.rows[next]?.[c]
        const td = row.insertCell()
        if (!cell) continue
        td.textContent = cell.text
        if (cell.number) td.className = 'number'
        if (cell.across && cell.across > 1) td.colSpan = cell.across
        if (cell.down && cell.down > 1) td.rowSpan = cell.down
        const { style } = cell
        if (!style) continue
        if (style.bold) td.style.fontWeight = '600'
        if (style.italic) td.style.fontStyle = 'italic'
        if (style.fill) td.style.backgroundColor = style.fill
        // Ink meant for a white cell is kept only where the file gives the cell its own colour.
        if (style.fill) td.style.color = style.color || inkOn(style.fill)
        else if (style.color && !dark) td.style.color = style.color
        if (style.align) td.style.textAlign = style.align
        if (style.wrap) td.classList.add('wrap')
      }
    }
  }
  more()
  box.replaceChildren(table)
  box.scrollTo(0, 0)
  box.onscroll = () => { if (next < sheet.rows.length && box.scrollTop + box.clientHeight > box.scrollHeight - 1200) more() }
}
