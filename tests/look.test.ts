import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Looks, lookToken, lookType, lookUrl, MOST_LOOKS, viewerAsset, viewerFor } from '@main/look'
import { docx, jar, pagePdf, pdf, png, xlsx, zip } from './files'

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

describe('what the app\'s own viewer draws', () => {
  it('a Word document, a workbook, a table or text, when the name and the bytes both say so', () => {
    expect(viewerFor('Minutes.DOCX', docx())).toBe('document')
    expect(viewerFor('costs.xlsx', xlsx())).toBe('workbook')
    expect(viewerFor('costs.csv', Buffer.from('a,b\n1,2'))).toBe('table')
    expect(viewerFor('notes.txt', Buffer.from('step one'))).toBe('text')
  })

  it('nothing else: a workbook named as a document, one with macros, a program, a page, old Office files', () => {
    expect(viewerFor('minutes.docx', xlsx())).toBeNull()
    expect(viewerFor('minutes.docx', docx([{ name: 'word/vbaProject.bin', data: 'x' }]))).toBeNull()
    expect(viewerFor('minutes.docx', jar())).toBeNull()
    expect(viewerFor('minutes.docx', zip([{ name: 'a.txt', data: 'x' }]))).toBeNull()
    expect(viewerFor('notes.txt', Buffer.from('<script>alert(1)</script>'))).toBeNull()
    expect(viewerFor('notes.txt', Buffer.from('#!/bin/sh\n'))).toBeNull()
    expect(viewerFor('old.doc', Buffer.from('d0cf11e0a1b11ae1', 'hex'))).toBeNull()
  })

  it('with a page of the app\'s that names nothing outside its own folder', () => {
    const token = randomUUID()
    const url = new URL(lookUrl(token, { name: 'a.docx', viewer: 'document' }, true))
    expect(viewerAsset(url.pathname)).toEqual({ path: 'viewer.html', type: 'text/html; charset=utf-8' })
    expect(viewerAsset('/assets/viewer-CV2rR1uY.css')?.type).toBe('text/css')
    expect(viewerAsset('/assets/jszip.min-C9S00GsJ.js')?.path).toBe('assets/jszip.min-C9S00GsJ.js')
    for (const path of ['/file', '/index.html', '/assets/../index.html', '/assets/..%2findex.html', '/assets/a/b.js', '/assets/.js', '/../../main/index.js', '/assets/x.html']) {
      expect(viewerAsset(path), path).toBeNull()
    }
  })
})

describe('the look session', () => {
  it('serves a file open now, by a token nobody can guess, and nothing once its window has gone', () => {
    const looks = new Looks()
    const token = looks.add({ name: 'report.pdf', type: 'application/pdf', viewer: null, bytes: pdf() })
    const url = lookUrl(token, { name: 'Lịch thi (1).pdf', viewer: null })
    expect(url).toMatch(/^xrnlook:\/\/[0-9a-f-]{36}\/L/)
    expect(lookToken(url)).toBe(token)
    expect(looks.get(token)?.name).toBe('report.pdf')
    expect(looks.mayLoad(url)).toBe(true)
    expect(looks.mayLoad(lookUrl(randomUUID(), { name: 'x.pdf', viewer: null }))).toBe(false) // not one open here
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
    const tokens = Array.from({ length: MOST_LOOKS }, () => looks.add({ name: 'a.png', type: 'image/png', viewer: null, bytes: png() }))
    expect(new Set(tokens).size).toBe(MOST_LOOKS)
    expect(() => looks.add({ name: 'b.png', type: 'image/png', viewer: null, bytes: png() })).toThrow('Close one of the open windows first.')
    looks.forget(tokens[0] ?? '')
    expect(() => looks.add({ name: 'b.png', type: 'image/png', viewer: null, bytes: png() })).not.toThrow()
  })
})
