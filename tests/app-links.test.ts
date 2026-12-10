import { afterEach, describe, expect, it } from 'vitest'
import { appLinkIn, AppLinks, readAppLink } from '@main/app-links'
import { Store, type StoredMail } from '@main/store'

const ME = 'alex@example.com'

describe('reading an xrnmail: link', () => {
  it('takes a thread and a search, each part percent-encoded', () => {
    expect(readAppLink('xrnmail://thread/alex%40example.com/1790000000000000001')).toEqual({ kind: 'thread', ref: { account: ME, thread: '1790000000000000001' } })
    expect(readAppLink('xrnmail://thread/alex@example.com/%3Ca%2Fb%40x%3E')).toEqual({ kind: 'thread', ref: { account: ME, thread: '<a/b@x>' } })
    expect(readAppLink('xrnmail://search?q=%C4%90%C3%A0%20L%E1%BA%A1t%20%26%20caf%C3%A9')).toEqual({ kind: 'search', text: 'Đà Lạt & café' })
    expect(readAppLink('xrnmail://search/?q=dent')).toEqual({ kind: 'search', text: 'dent' })
  })

  it('takes line breaks and other control characters out of a search', () => {
    expect(readAppLink('xrnmail://search?q=%20one%0Atwo%00%1b%20')).toEqual({ kind: 'search', text: 'one two' })
  })

  it('takes nothing else, whatever it asks for', () => {
    for (const link of [
      'xrnmail:', 'xrnmail://', 'xrnmail://thread', 'xrnmail://thread/', 'xrnmail://thread/alex%40example.com', 'xrnmail://thread//t1',
      'xrnmail://thread/alex%40example.com/', 'xrnmail://thread/alex%40example.com/t1/archive', 'xrnmail://thread/a%0Ab/t1', 'xrnmail://thread/a%zz/t1',
      `xrnmail://thread/${'a'.repeat(321)}/t1`, `xrnmail://thread/a/${'t'.repeat(65)}`,
      'xrnmail://search', 'xrnmail://search?q=', 'xrnmail://search?q=%20%0A', `xrnmail://search?q=${'a'.repeat(201)}`, `xrnmail://search?q=a&x=${'a'.repeat(5000)}`,
      'xrnmail://search/inbox?q=a', 'xrnmail://delete/alex%40example.com/t1', 'xrnmail://send?to=a%40b.example', 'xrnmail://compose?to=a',
      'xrnmail://alex:pw@thread/a/t1', 'xrnmail://thread:99/a/t1', 'xrnmail:thread/a/t1', 'xrnmail:///thread/a/t1',
      'mailto:a@b.example', 'https://thread/a/t1', 'file:///thread/a/t1', 'javascript:alert(1)', 'not a link'
    ]) expect(readAppLink(link), link).toBeNull()
  })

  it('is found on a command line by its scheme alone', () => {
    expect(appLinkIn(['xrnmail', '--appimage-extract-and-run', 'XRNMAIL://search?q=a'])).toBe('XRNMAIL://search?q=a')
    expect(appLinkIn(['xrnmail', 'letter.eml', 'mailto:a@b.example', '--x=xrnmail://search?q=a'])).toBeUndefined()
  })
})

describe('the link waiting for the page', () => {
  let store: Store | null = null
  afterEach(() => { store?.close(); store = null })

  const mail = (thread: string, more: Partial<StoredMail> = {}): StoredMail => ({
    account: ME, box: '@all', uid: Number(thread), thread, gmailId: thread, messageId: `<${thread}@x>`, subject: 'Dentist', from: { name: 'Reception', address: 'hi@dent.example' },
    to: [], cc: [], replyTo: [], references: '', unsubscribe: null, arrived: 100, snippet: '', text: '', html: null, attachments: [], labels: ['\\Inbox'],
    seen: false, flagged: false, truncated: false, size: 1, releaseAt: 100, summary: false, focused: true, facts: null, warnings: [], ...more
  })

  it('is one that can be shown, taken once, and the last one opened', () => {
    store = new Store(':memory:')
    const kept = store
    kept.addMail(mail('1'))
    kept.addMail(mail('2', { releaseAt: 5000 })) // waiting for its batch: not to be seen before it, a link or not
    kept.addMail(mail('3', { labels: ['\\Trash'] }))
    const told: string[] = []
    const links = new AppLinks((ref) => kept.hasThread(ref.account, ref.thread, 1000), () => told.push('link'))
    for (const link of ['xrnmail://thread/alex%40example.com/2', 'xrnmail://thread/alex%40example.com/3', 'xrnmail://thread/alex%40example.com/9', 'xrnmail://thread/lee%40example.com/1', 'xrnmail://nothing']) links.open(link)
    expect(told).toEqual([])
    expect(links.take()).toBeNull()
    links.open('xrnmail://search?q=dent')
    links.open('xrnmail://thread/alex%40example.com/1')
    expect(told).toEqual(['link', 'link'])
    expect(links.take()).toEqual({ kind: 'thread', ref: { account: ME, thread: '1' } })
    expect(links.take()).toBeNull()
  })
})
