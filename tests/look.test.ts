import { describe, expect, it } from 'vitest'
import { Looks, lookToken, lookType, lookUrl, MOST_LOOKS } from '@main/look'
import { jar, pagePdf, pdf, png } from './files'

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46])
const gif = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1')
const webp = Buffer.concat([Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1'), Buffer.alloc(8)])
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
const tiff = Buffer.from('II*\0\x08\0\0\0', 'latin1')

describe('what is looked at here', () => {
  it('a PDF or a picture Chromium draws, when the name and the bytes both say so', () => {
    expect(lookType('report.pdf', pdf())).toBe('application/pdf')
    expect(lookType('Lich Thi.PDF', pagePdf(['A']))).toBe('application/pdf')
    expect(lookType('photo.png', png())).toBe('image/png')
    expect(lookType('photo.JPG', jpeg)).toBe('image/jpeg')
    expect(lookType('photo.jpeg', jpeg)).toBe('image/jpeg')
    expect(lookType('wave.gif', gif)).toBe('image/gif')
    expect(lookType('cat.webp', webp)).toBe('image/webp')
  })

  it('opens as before anything else: what the name and bytes disagree on, what runs, and what Chromium does not draw', () => {
    expect(lookType('invoice.pdf', jar())).toBeNull() // a Java program named as a PDF
    expect(lookType('invoice.pdf', png())).toBeNull()
    expect(lookType('photo.png', pdf())).toBeNull()
    expect(lookType('photo.png', svg)).toBeNull()
    expect(lookType('logo.svg', svg)).toBeNull()
    expect(lookType('scan.tiff', tiff)).toBeNull()
    expect(lookType('report.pdf.exe', pdf())).toBeNull()
    expect(lookType('notes.txt', Buffer.from('%PDF-1.4'))).toBeNull()
    expect(lookType('empty.pdf', Buffer.alloc(0))).toBeNull()
  })
})

describe('the look session', () => {
  it('serves a file open now, by a token nobody can guess, and nothing once its window has gone', () => {
    const looks = new Looks()
    const token = looks.add({ name: 'report.pdf', type: 'application/pdf', bytes: pdf() })
    const url = lookUrl(token, 'Lịch thi (1).pdf')
    expect(url).toMatch(/^xrnlook:\/\/[0-9a-f-]{36}\/L/)
    expect(lookToken(url)).toBe(token)
    expect(looks.get(token)?.name).toBe('report.pdf')
    expect(looks.mayLoad(url)).toBe(true)
    expect(looks.mayLoad(lookUrl('0f8fad5b-d9cb-469f-a165-70867728950e', 'x.pdf'))).toBe(false) // not one open here
    looks.forget(token)
    expect(looks.mayLoad(url)).toBe(false)
    expect(looks.get(token)).toBeUndefined()
  })

  it('lets the PDF viewer have its own page, and refuses everything else whatever its scheme', () => {
    const looks = new Looks()
    expect(looks.mayLoad('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html')).toBe(true)
    expect(looks.mayLoad('chrome://resources/js/assert.js')).toBe(true)
    for (const url of [
      'https://example.com/', 'http://127.0.0.1:8080/', 'ws://example.com/', 'file:///etc/passwd', 'ftp://example.com/', 'data:text/html,<b>hi</b>',
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop/x.js', 'chrome://settings/', 'devtools://devtools/', 'xrnlook://not-a-token/x.pdf', 'xrnlook:', 'nonsense'
    ]) expect(looks.mayLoad(url), url).toBe(false)
  })

  it('holds a few at once, and says to close one past that', () => {
    const looks = new Looks()
    const tokens = Array.from({ length: MOST_LOOKS }, () => looks.add({ name: 'a.png', type: 'image/png', bytes: png() }))
    expect(new Set(tokens).size).toBe(MOST_LOOKS)
    expect(() => looks.add({ name: 'b.png', type: 'image/png', bytes: png() })).toThrow('Close one of the open windows first.')
    looks.forget(tokens[0] ?? '')
    expect(() => looks.add({ name: 'b.png', type: 'image/png', bytes: png() })).not.toThrow()
  })
})
