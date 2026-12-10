import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS, Store, type StoredMail } from '@main/store'

/** What docs/design.md, "Read by xrn-search", promises to a program outside this repo. */
const section = /### Read by xrn-search\n([\s\S]*?)\n## /.exec(readFileSync(new URL('../docs/design.md', import.meta.url), 'utf8'))?.[1] ?? ''
const VERSIONS = (/`user_version` \*\*([\d, ]+)\*\*/.exec(section)?.[1] ?? '').split(', ').map(Number)
const TABLES = [...section.matchAll(/^\| `(\w+)` \| (.+) \|$/gm)].map(([, table, columns]) => ({
  table: table as string, columns: [...(columns as string).matchAll(/`(\w+)`/g)].map((column) => column[1] as string)
}))

/** The query it finds mail with, by the same tables and columns. */
const FIND = `SELECT m.account, m.thread, m.arrived, m.subject, m.from_name, m.from_address FROM messages m
  WHERE m.id IN (SELECT rowid FROM search WHERE search MATCH ?) AND m.release_at <= ? AND m.hidden = 0 AND m.bin = 0
    AND m.id NOT IN (SELECT id FROM outside) ORDER BY m.arrived DESC`

describe('what xrn-search reads of this file', () => {
  it('is written down', () => {
    expect(TABLES.map((t) => t.table)).toEqual(['messages', 'search', 'outside'])
    expect(VERSIONS.length).toBeGreaterThan(0)
  })

  it('knows the version this makes: see "Read by xrn-search" in docs/design.md before changing this', () => {
    expect(VERSIONS).toContain(MIGRATIONS.length)
    expect(Math.max(...VERSIONS)).toBe(MIGRATIONS.length)
  })

  it('is there at every version it knows', () => {
    const db = new DatabaseSync(':memory:')
    MIGRATIONS.forEach((sql, i) => {
      db.exec(sql)
      if (!VERSIONS.includes(i + 1)) return
      for (const { table, columns } of TABLES) expect(() => db.prepare(`SELECT ${columns.join(', ')} FROM ${table}`).all(), `${table} at ${i + 1}`).not.toThrow()
      expect(() => db.prepare(FIND).all('subject : "a"*', 1), `the query at ${i + 1}`).not.toThrow()
    })
    db.close()
  })

  it('means what it says: what a search may show, with its words folded', () => {
    const store = new Store(':memory:')
    const mail = (uid: number, more: Partial<StoredMail>): StoredMail => ({
      account: 'alex@example.com', box: '@all', uid, thread: `t${uid}`, gmailId: '', messageId: `<${uid}@x>`, subject: 'Đà Lạt', from: { name: 'Mai', address: 'mai@example.com' },
      to: [], cc: [], replyTo: [], references: '', unsubscribe: null, arrived: uid, snippet: '', text: 'Phở at noon', html: null, attachments: [], labels: ['\\Inbox'],
      seen: false, flagged: false, truncated: false, size: 1, releaseAt: 100, summary: false, focused: true, facts: null, warnings: [], ...more
    })
    store.addMail(mail(1, {}))
    store.addMail(mail(2, { releaseAt: 5000 })) // waiting for its batch
    store.addMail(mail(3, { labels: ['\\Trash'] }))
    store.addMail(mail(4, { labels: ['\\Draft'] }))
    store.addOutside(mail(5, {}), 100)
    const { db } = store as unknown as { db: DatabaseSync }
    for (const match of ['"da"* "lat"*', 'sender : "mai"*', 'body : "pho"*', '"Đà"* OR "da"*']) {
      expect(db.prepare(FIND).all(match, 1000).map((r) => r['thread']), match).toEqual(['t1'])
    }
    store.close()
  })
})
