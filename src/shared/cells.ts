/** How a spreadsheet's cells read: numbers as their formats say, dates, and lines of a CSV file.
 *  Kept apart from the viewer that draws them, so it can be tested without a page. */

/** The formats a workbook names only by number, as far as they matter to reading one. */
const BUILT_IN: Record<number, string> = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??',
  14: 'yyyy-mm-dd', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss',
  22: 'yyyy-mm-dd h:mm', 37: '#,##0;(#,##0)', 38: '#,##0;(#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;(#,##0.00)',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0', 48: '##0.0E+0', 49: '@'
}
export const builtInFormat = (id: number): string => BUILT_IN[id] ?? 'General'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** Quoted words, escaped characters, spacing and colours out of a format, leaving its codes. */
const bare = (format: string): string => format.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/_./g, '').replace(/\*./g, '').replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, '')

export const isDateFormat = (format: string): boolean => format !== 'General' && /[ymdhs]/i.test(bare(format).replace(/E[+-]/g, ''))

const two = (n: number): string => String(n).padStart(2, '0')

/** A day number, counted as a workbook counts them, as a date. */
export function serialDate(serial: number, from1904 = false): Date {
  // 1900 has a 29 February in workbooks, which it never had: days before 1 March are one out.
  const days = from1904 ? serial + 1462 : serial < 60 ? serial + 1 : serial
  return new Date(Math.round((days - 25569) * 86_400) * 1000)
}

function dateText(serial: number, format: string, from1904: boolean): string {
  const at = serialDate(serial, from1904)
  const half = /am\/pm|a\/p/i.test(format)
  const tokens = format.replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, '').match(/"[^"]*"|\\.|_.|\*.|\[(?:h+|m+|s+)\]|am\/pm|a\/p|y+|m+|d+|h+|s+(?:\.0+)?|./gi) ?? []
  /** The token before this one that means something: m after h, or before s, is minutes. */
  const near = (at: number, step: number): string => {
    for (let i = at + step; i >= 0 && i < tokens.length; i += step) if (/^\[?[ymdhs]/i.test(tokens[i] ?? '')) return (tokens[i] ?? '').replace('[', '').charAt(0).toLowerCase()
    return ''
  }
  return tokens.map((token, i) => {
    const t = token.toLowerCase()
    if (token.startsWith('"')) return token.slice(1, -1)
    if (token.startsWith('\\')) return token.slice(1)
    if (token.startsWith('_')) return ' '
    if (token.startsWith('*')) return ''
    if (/^\[h+\]$/.test(t)) return String(Math.floor(serial * 24 + 1e-9))
    if (/^\[m+\]$/.test(t)) return String(Math.floor(serial * 1440 + 1e-9))
    if (/^\[s+\]$/.test(t)) return String(Math.round(serial * 86_400))
    if (t === 'am/pm' || t === 'a/p') return at.getUTCHours() < 12 ? 'AM' : 'PM'
    if (/^y+$/.test(t)) return t.length > 2 ? String(at.getUTCFullYear()) : two(at.getUTCFullYear() % 100)
    if (/^d+$/.test(t)) {
      if (t.length > 2) return (DAYS[at.getUTCDay()] ?? '').slice(0, t.length > 3 ? undefined : 3)
      return t.length === 2 ? two(at.getUTCDate()) : String(at.getUTCDate())
    }
    if (/^h+$/.test(t)) {
      const hour = half ? at.getUTCHours() % 12 || 12 : at.getUTCHours()
      return t.length > 1 ? two(hour) : String(hour)
    }
    if (/^s+/.test(t)) return t.startsWith('ss') ? two(at.getUTCSeconds()) : String(at.getUTCSeconds())
    if (/^m+$/.test(t)) {
      if (t.length < 3 && (near(i, -1) === 'h' || near(i, 1) === 's')) return t.length > 1 ? two(at.getUTCMinutes()) : String(at.getUTCMinutes())
      if (t.length > 2) return (MONTHS[at.getUTCMonth()] ?? '').slice(0, t.length > 3 ? undefined : 3)
      return t.length === 2 ? two(at.getUTCMonth() + 1) : String(at.getUTCMonth() + 1)
    }
    return token
  }).join('')
}

/** As many figures as a cell shows by itself: enough to be right, without a sum's last-place dust. */
const general = (value: number): string => String(Number(value.toPrecision(11)))

/** A number as its cell's format shows it. Fractions, and anything stranger, read as plain numbers. */
export function numberText(value: number, format: string, from1904 = false): string {
  if (!Number.isFinite(value)) return String(value)
  if (isDateFormat(format)) return value < 0 ? general(value) : dateText(value, format.split(';')[0] ?? format, from1904)
  const parts = format.split(';')
  const negative = value < 0 && parts.length > 1
  const part = (value === 0 && parts.length > 2 ? parts[2] : negative ? parts[1] : parts[0]) ?? ''
  if (part === '' || /general|@|\?/i.test(part)) return general(value)
  const codes = bare(part)
  const size = negative ? -value : value
  // The digits are put where the format has them, among whatever words and signs stand round them.
  const pattern = /[#0][#0,]*(?:\.[#0]*,*)?(?:E[+-]0+)?/i
  const digits = pattern.exec(codes)?.[0]
  const words = part.replace(/\[\$([^\]-]*)(?:-[^\]]*)?\]/g, '"$1"').replace(/\[[^\]]*\]/g, '')
  const around = (text: string): string => text.replace(/"([^"]*)"/g, '$1').replace(/\\(.)/g, '$1').replace(/_./g, ' ').replace(/\*./g, '')
  if (!digits) return around(words).trim()
  const places = /\.([#0]*)/.exec(digits)?.[1] ?? ''
  const least = places.replace(/#/g, '').length
  let shown: string
  if (/E[+-]/i.test(digits)) {
    shown = size.toExponential(places.length).replace(/e([+-])(\d)$/, 'E$10$2').replace('e', 'E')
  } else {
    // Commas after the last digit divide by a thousand each; one among them groups.
    const thousands = /,+(?=\.|$)/.exec(digits)?.[0].length ?? 0
    const scaled = (size * (codes.includes('%') ? 100 : 1)) / 1000 ** thousands
    shown = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: least, maximumFractionDigits: places.length, useGrouping: /[#0],+[#0]/.test(digits),
      minimumIntegerDigits: Math.max(1, digits.split('.')[0]?.replace(/[^0]/g, '').length ?? 1)
    }).format(scaled)
  }
  const at = words.search(/[#0]/)
  const end = pattern.exec(words.slice(at))?.[0].length ?? 0
  return `${around(words.slice(0, at))}${shown}${around(words.slice(at + end))}`.trim()
}

/** "BC12" as a column and a row, both from 0; null for anything else. */
export function cellAt(ref: string): { column: number; row: number } | null {
  const found = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/.exec(ref)
  if (!found) return null
  let column = 0
  for (const letter of found[1] ?? '') column = column * 26 + letter.charCodeAt(0) - 64
  return { column: column - 1, row: Number(found[2]) - 1 }
}

/** 0 is A, 26 is AA. */
export function columnName(column: number): string {
  let name = ''
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}

/** The lines and cells of a CSV or TSV file, as RFC 4180 quotes them. What separates them is worked
 *  out from the first line: a comma, a semicolon (where a comma is the decimal point) or a tab. */
export function readTable(text: string): string[][] {
  const first = /^(?:"(?:[^"]|"")*"|[^"\r\n])*/.exec(text)?.[0].replace(/"(?:[^"]|"")*"/g, '') ?? ''
  const count = (mark: string): number => first.split(mark).length
  const mark = ['\t', ';', ','].reduce((best, each) => (count(each) > count(best) ? each : best), ',')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') {
        cell += '"'
        i++
      } else quoted = false
    } else if (c === '"' && cell === '') quoted = true
    else if (c === mark || c === '\n') {
      row.push(cell.endsWith('\r') && c === '\n' ? cell.slice(0, -1) : cell)
      cell = ''
      if (c === '\n') {
        rows.push(row)
        row = []
      }
    } else cell += c
  }
  if (cell !== '' || row.length > 0) rows.push([...row, cell.replace(/\r$/, '')])
  return rows
}

/** A text file's words, by the mark it starts with, or as UTF-8, or as old Windows files were. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}
