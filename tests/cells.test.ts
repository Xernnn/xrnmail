import { describe, expect, it } from 'vitest'
import { builtInFormat, cellAt, columnName, decodeText, numberText, readTable } from '@shared/cells'

describe('how a cell reads', () => {
  it('numbers as their formats show them', () => {
    const cases: [number, string, string][] = [
      [1234.5, 'General', '1234.5'],
      [0.1 + 0.2, 'General', '0.3'],
      [1234.5, '#,##0.00', '1,234.50'],
      [1234.5, '0', '1,235'.replace(',', '')],
      [0.256, '0.0%', '25.6%'],
      [1234.5, '"$"#,##0.00', '$1,234.50'],
      [245000, '#,##0\\ "₫"', '245,000 ₫'],
      [245000, '#,##0 [$₫-42A]', '245,000 ₫'],
      [-12, '#,##0;(#,##0)', '(12)'],
      [-12, '#,##0', '-12'],
      [0, '0;-0;"none"', 'none'],
      [2500000, '0.0,,"M"', '2.5M'],
      [12345, '0.00E+00', '1.23E+04'],
      [7, '000', '007'],
      [3.5, '0.##', '3.5']
    ]
    for (const [value, format, shown] of cases) expect(numberText(value, format), format).toBe(shown)
  })

  it('days and times, with m read as minutes only beside hours or seconds', () => {
    const day = 46361.5625 // 5 December 2026, 13:30
    expect(numberText(day, 'yyyy-mm-dd')).toBe('2026-12-05')
    expect(numberText(day, 'd mmm yyyy')).toBe('5 Dec 2026')
    expect(numberText(day, 'dddd')).toBe('Saturday')
    expect(numberText(day, 'hh:mm')).toBe('13:30')
    expect(numberText(day, 'h:mm AM/PM')).toBe('1:30 PM')
    expect(numberText(day, 'dd/mm/yy hh:mm')).toBe('05/12/26 13:30')
    expect(numberText(1.5, '[h]:mm')).toBe('36:00')
    expect(numberText(day - 1462, 'yyyy-mm-dd', true)).toBe('2026-12-05')
    expect(numberText(1, builtInFormat(14))).toBe('1900-01-01')
  })

  it('names of cells and columns', () => {
    expect(cellAt('A1')).toEqual({ column: 0, row: 0 })
    expect(cellAt('BC12')).toEqual({ column: 54, row: 11 })
    expect(cellAt('nonsense')).toBeNull()
    for (const c of [0, 25, 26, 54, 701, 702]) expect(cellAt(`${columnName(c)}1`)?.column).toBe(c)
  })

  it('a CSV file, with quotes, commas and lines inside them, or semicolons between', () => {
    expect(readTable('a,b\r\n"1,5","say ""hi""\nthere"\r\n')).toEqual([['a', 'b'], ['1,5', 'say "hi"\nthere']])
    expect(readTable('name;cost\nTea;1,50')).toEqual([['name', 'cost'], ['Tea', '1,50']])
    expect(readTable('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']])
    expect(readTable('a,b\n1,')).toEqual([['a', 'b'], ['1', '']])
    expect(readTable('')).toEqual([])
  })

  it('text in whichever way it was written down', () => {
    expect(decodeText(new TextEncoder().encode('Lịch thi'))).toBe('Lịch thi')
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x41, 0, 0x42, 0]))).toBe('AB')
    expect(decodeText(new Uint8Array([0x63, 0x61, 0x66, 0xe9]))).toBe('café')
  })
})
