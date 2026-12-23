import JSZip from 'jszip'
import { builtInFormat, cellAt, numberText } from '@shared/cells'

/** A workbook as it's drawn: its sheets, each read only when it's looked at. */
export interface Cell {
  text: string
  /** Numbers and dates stand to the right, as in any spreadsheet. */
  number: boolean
  style: CellStyle | null
  /** How many columns and rows it covers, when it's merged with those after it. */
  across?: number
  down?: number
}

export interface CellStyle {
  bold: boolean
  italic: boolean
  color: string
  fill: string
  align: string
  wrap: boolean
}

export interface Sheet {
  rows: (Cell | null)[][]
  /** Column widths in characters, where the file gives them. */
  widths: Map<number, number>
  /** Cells covered by a merged one, "row:column". */
  covered: Set<string>
  /** There's more in it than is read. */
  cut: boolean
}

export interface Workbook {
  names: string[]
  sheet(index: number): Promise<Sheet>
}

/** More than anyone scrolls through, and a bound on what one file can have the page hold. */
const MOST_ROWS = 20_000
const MOST_COLUMNS = 256

const all = (node: Document | Element, name: string): Element[] => [...node.getElementsByTagNameNS('*', name)]
const one = (node: Document | Element, name: string): Element | undefined => node.getElementsByTagNameNS('*', name)[0]
const on = (node: Element | undefined): boolean => node !== undefined && !['0', 'false'].includes(node.getAttribute('val') ?? '1')

/** Words, with what's only there to say how they're pronounced left out. */
const words = (node: Element): string => all(node, 't').filter((t) => (t.parentNode as Element).localName !== 'rPh').map((t) => t.textContent ?? '').join('')

/** A theme's colours in the order cells number them, which swaps the first two pairs of the file's. */
const THEME = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']

/** A colour written out, or one of the theme's made lighter or darker, as "#rrggbb"; "" for none. */
function colorFrom(node: Element | undefined, theme: string[]): string {
  const rgb = node?.getAttribute('rgb') ?? ''
  const own = /^[0-9a-f]{8}$/i.test(rgb) ? rgb.slice(2) : theme[Number(node?.getAttribute('theme') ?? -1)] ?? ''
  if (!own) return ''
  const tint = Number(node?.getAttribute('tint') ?? 0)
  const parts = [0, 2, 4].map((at) => parseInt(own.slice(at, at + 2), 16)).map((c) => Math.round(tint < 0 ? c * (1 + tint) : c + (255 - c) * tint))
  return `#${parts.map((c) => c.toString(16).padStart(2, '0')).join('')}`
}

export async function openWorkbook(bytes: ArrayBuffer): Promise<Workbook> {
  const zip = await JSZip.loadAsync(bytes)
  const xml = async (path: string): Promise<Document | null> => {
    const text = await zip.file(path)?.async('string')
    return text === undefined ? null : new DOMParser().parseFromString(text, 'application/xml')
  }
  const [book, links, strings, styles, look] = await Promise.all(
    ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml', 'xl/styles.xml', 'xl/theme/theme1.xml'].map(xml))
  if (!book) throw new Error('No workbook')
  const targets = new Map(links ? all(links, 'Relationship').map((r) => [r.getAttribute('Id') ?? '', r.getAttribute('Target') ?? '']) : [])
  const sheets = all(book, 'sheet').filter((s) => !/hidden/i.test(s.getAttribute('state') ?? '')).map((s) => {
    const id = [...s.attributes].find((a) => a.localName === 'id' && a.name !== 'id')?.value ?? ''
    const target = targets.get(id) ?? ''
    return { name: s.getAttribute('name') ?? '', path: target.startsWith('/') ? target.slice(1) : `xl/${target}` }
  })
  const from1904 = ['1', 'true'].includes(one(book, 'workbookPr')?.getAttribute('date1904') ?? '')
  const shared = strings ? all(strings, 'si').map(words) : []

  const theme = THEME.map((name) => {
    const found = look && one(look, name)?.firstElementChild
    const hex = found?.getAttribute('lastClr') ?? found?.getAttribute('val') ?? ''
    return /^[0-9a-f]{6}$/i.test(hex) ? hex : ''
  })
  const color = (node: Element | undefined): string => colorFrom(node, theme)

  const formats = new Map(styles ? all(styles, 'numFmt').map((f) => [Number(f.getAttribute('numFmtId')), f.getAttribute('formatCode') ?? '']) : [])
  const within = (name: string, child: string): Element[] => {
    const parent = styles && one(styles, name)
    return parent ? [...parent.children].filter((c) => c.localName === child) : []
  }
  const [fonts, fills] = [within('fonts', 'font'), within('fills', 'fill')]
  const looks = within('cellXfs', 'xf').map((xf) => {
    const font = fonts[Number(xf.getAttribute('fontId') ?? 0)]
    const fill = fills[Number(xf.getAttribute('fillId') ?? 0)]
    const align = one(xf, 'alignment')
    const id = Number(xf.getAttribute('numFmtId') ?? 0)
    const style: CellStyle = {
      bold: on(font && one(font, 'b')),
      italic: on(font && one(font, 'i')),
      color: color(font && one(font, 'color')),
      fill: fill && one(fill, 'patternFill')?.getAttribute('patternType') === 'solid' ? color(one(fill, 'fgColor')) : '',
      align: /^(left|center|right)$/.exec(align?.getAttribute('horizontal') ?? '')?.[0] ?? '',
      wrap: ['1', 'true'].includes(align?.getAttribute('wrapText') ?? '')
    }
    const plain = !style.bold && !style.italic && !style.color && !style.fill && !style.align && !style.wrap
    return { format: formats.get(id) ?? builtInFormat(id), style: plain ? null : style }
  })

  const read = async (index: number): Promise<Sheet> => {
    const found = await xml(sheets[index]?.path ?? '')
    const sheet: Sheet = { rows: [], widths: new Map(), covered: new Set(), cut: false }
    if (!found) return sheet
    for (const col of all(found, 'col')) {
      const [from, to] = [Number(col.getAttribute('min')), Math.min(Number(col.getAttribute('max')), MOST_COLUMNS)]
      for (let c = from; c <= to; c++) sheet.widths.set(c - 1, col.getAttribute('hidden') === '1' ? 0 : Number(col.getAttribute('width')) || 9)
    }
    let below = 0
    for (const row of all(found, 'row')) {
      const r = Number(row.getAttribute('r') ?? below + 1) - 1
      below = r + 1
      if (r >= MOST_ROWS) {
        sheet.cut = true
        break
      }
      const cells: (Cell | null)[] = []
      let after = 0
      for (const c of row.children) {
        if (c.localName !== 'c') continue
        const column = cellAt(c.getAttribute('r') ?? '')?.column ?? after
        after = column + 1
        if (column >= MOST_COLUMNS) {
          sheet.cut = true
          break
        }
        const look = looks[Number(c.getAttribute('s') ?? 0)]
        const value = one(c, 'v')?.textContent ?? ''
        const kind = c.getAttribute('t') ?? 'n'
        let text = value
        if (kind === 's') text = shared[Number(value)] ?? ''
        else if (kind === 'inlineStr') text = words(c)
        else if (kind === 'b') text = value === '1' ? 'TRUE' : 'FALSE'
        else if (kind === 'n' && value !== '') text = numberText(Number(value), look?.format ?? 'General', from1904)
        if (text !== '' || look?.style?.fill) cells[column] = { text, number: kind === 'n' && value !== '', style: look?.style ?? null }
      }
      sheet.rows[r] = Array.from(cells, (cell) => cell ?? null)
    }
    sheet.rows = Array.from(sheet.rows, (row) => row ?? [])
    for (const merged of all(found, 'mergeCell')) {
      const [from, to] = (merged.getAttribute('ref') ?? '').split(':').map(cellAt)
      if (!from || !to || from.row >= sheet.rows.length) continue
      const [down, across] = [Math.min(to.row, sheet.rows.length - 1) - from.row + 1, Math.min(to.column, MOST_COLUMNS - 1) - from.column + 1]
      const row = sheet.rows[from.row] ?? []
      while (row.length <= from.column) row.push(null)
      const cell = row[from.column] ?? { text: '', number: false, style: null }
      row[from.column] = { ...cell, across, down }
      for (let r = 0; r < down; r++) for (let c = 0; c < across; c++) if (r + c > 0) sheet.covered.add(`${from.row + r}:${from.column + c}`)
    }
    return sheet
  }
  return { names: sheets.map((s) => s.name), sheet: read }
}
