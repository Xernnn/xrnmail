import { describe, expect, it } from 'vitest'
import { sha256, SharedFailure, type SharedCopy, type SharedPut, type SharedServer } from '@main/shared-server'
import type { JsonObject } from '@main/shared-state'
import { MemorySecrets } from '@main/secrets'
import { Sharing, SharedSync, type SharedMeta, type SharedMetaStore, type SharedPlace } from '@main/shared-sync'

/** The sync's own steps, against a server kept in memory that can lose an answer or be put back
 *  from a backup, which the real one can't be made to do on cue. */

class MemoryServer implements SharedServer {
  version = 0
  tag = ''
  doc: JsonObject = {}
  body = ''
  follows = true
  writes = 0
  /** The next write lands, and its answer never comes back. */
  loseNextAnswer = false

  async current(): Promise<SharedCopy> {
    return { version: this.version, tag: this.tag, doc: this.doc, follows: this.follows }
  }

  async newerThan(version: number, tag: string): Promise<SharedCopy | null> {
    return version === this.version && tag === this.tag ? null : this.current()
  }

  async put(body: string, version: number, tag: string): Promise<SharedPut> {
    if (version !== this.version || (version !== 0 && tag !== this.tag)) return { kind: 'stale', version: this.version, tag: this.tag, hash: sha256(this.body) }
    this.writes++
    this.version++
    this.tag = `t${this.version}`
    this.doc = JSON.parse(body) as JsonObject
    this.body = body
    if (this.loseNextAnswer) {
      this.loseNextAnswer = false
      throw new Error('the answer was lost')
    }
    return { kind: 'accepted', version: this.version, tag: this.tag }
  }

  async sayInUse(): Promise<void> {}

  async lastInUse(): Promise<number | null> {
    return null
  }

  abort(): void {}
}

class MemoryMeta implements SharedMetaStore {
  meta: SharedMeta | null = null
  load = (): SharedMeta | null => this.meta
  save = (meta: SharedMeta | null): void => void (this.meta = meta)
}

/** A device whose whole document is [doc]. */
class Place implements SharedPlace {
  constructor(public doc: JsonObject) {}
  document = (): JsonObject => this.doc
  chosen = (doc: JsonObject): JsonObject => doc
  take = (_was: JsonObject, merged: JsonObject): void => void (this.doc = merged)
}

describe('keeping the shared copy in step', () => {
  it('takes a write whose answer was lost as made, and makes it no second time', async () => {
    const server = new MemoryServer()
    const meta = new MemoryMeta()
    const place = new Place({ schema: 1, settings: { faces: false }, threads: {} })
    const sync = new SharedSync(server, place, meta)
    await sync.sync()
    place.doc = { schema: 1, settings: { faces: true }, threads: {} }
    server.loseNextAnswer = true
    await expect(sync.sync()).rejects.toThrow('lost')
    expect(await sync.sync()).toBe('up to date')
    expect(server.writes).toBe(2) // the lost one, not a third on top of it
    expect(meta.meta?.version).toBe(server.version)
  })

  it("merges a copy put back from a backup with no base, so nothing either side holds is lost", async () => {
    const server = new MemoryServer()
    const meta = new MemoryMeta()
    const place = new Place({ schema: 1, settings: { blocked: ['a@x.example'] }, threads: {} })
    const sync = new SharedSync(server, place, meta)
    await sync.sync()
    // Restored from an older backup, then written to by the phone: the version number goes on, the line doesn't.
    server.doc = { schema: 1, settings: { blocked: ['b@x.example'] }, threads: {} }
    server.version = 5
    server.tag = 'restored'
    server.follows = false
    await sync.sync()
    expect(server.doc['settings']).toEqual({ blocked: ['a@x.example', 'b@x.example'] })
  })
})

// Five lost races in a row threw a 412, which wasn't counted as temporary: sharing stopped until the
// app restarted, the page offering only Disconnect, though the contract says wait for the next try.
describe('losing the race to the other device', () => {
  it('five times in a row is waited out and tried again, not taken for a refused login', async () => {
    let version = 1
    let asks = 0
    const racing: SharedServer = {
      current: async () => ({ version: ++version, tag: `t${version}`, doc: { schema: 1, settings: { x: version } }, follows: true }),
      newerThan: async () => {
        asks++
        return { version: ++version, tag: `t${version}`, doc: { schema: 1, settings: { x: version } }, follows: true }
      },
      put: async () => {
        asks++
        return { kind: 'stale', version, tag: `t${version}`, hash: '' }
      },
      sayInUse: async () => undefined,
      lastInUse: async () => null,
      abort: () => undefined
    }
    const kept = new Map<string, string>([
      ['share:login', JSON.stringify({ url: 'https://example.invalid/xrnmail', user: 'alex' })],
      ['share:agreed', JSON.stringify({ version: 1, tag: 't1', agreed: { schema: 1 } })]
    ])
    const store = { meta: (k: string) => kept.get(k) ?? null, setMeta: (k: string, v: string) => void kept.set(k, v), deleteMeta: (k: string) => void kept.delete(k) }
    const secrets = new MemorySecrets()
    secrets.set('share', 'pw')
    let doc: JsonObject = { schema: 1, settings: { mine: 1 } }
    const place: SharedPlace = { document: () => doc, chosen: (d) => d, take: (_was, merged) => void (doc = merged) }
    const sharing = new Sharing({ store, secrets, place, serverFor: () => racing, changed: () => undefined, settleMs: 10 })
    await sharing.check()
    // Said, and not as one that asks for the login again.
    expect(sharing.view()).toMatchObject({ problem: 'Busy', stopped: false })
    const first = asks
    await sharing.check()
    expect(asks).toBeGreaterThan(first)
  })
})

describe('asking which device is in use', () => {
  const signedIn = (over: Partial<SharedServer>) => {
    const server = Object.assign(new MemoryServer(), over)
    const kept = new Map<string, string>([['share:login', JSON.stringify({ url: 'https://example.invalid/xrnmail', user: 'alex' })]])
    const store = { meta: (k: string) => kept.get(k) ?? null, setMeta: (k: string, v: string) => void kept.set(k, v), deleteMeta: (k: string) => void kept.delete(k) }
    const secrets = new MemorySecrets()
    secrets.set('share', 'pw')
    const clock = { now: 1_000_000 }
    const sharing = new Sharing({ store, secrets, place: new Place({ schema: 1 }), serverFor: () => server, changed: () => undefined, now: () => clock.now, settleMs: 10 })
    return { sharing, clock }
  }
  const failing = (status: number, retryAfter: number | null = null) => {
    const calls: string[] = []
    const fail = (what: string) => async (): Promise<never> => {
      calls.push(what)
      throw new SharedFailure(status, retryAfter)
    }
    return { calls, over: { sayInUse: fail('say'), lastInUse: fail('ask') } }
  }

  // Each wrong login counts towards the server's lockout, and this one would be made every minute.
  it('stops with the rest of sharing at a login the server refuses, until it is entered again', async () => {
    for (const [status, problem] of [[401, 'Sign in again'], [403, "Device login doesn't reach xrnmail"]] as const) {
      const { calls, over } = failing(status)
      const { sharing } = signedIn(over)
      await sharing.sayInUse()
      expect(sharing.view()).toMatchObject({ problem, stopped: true })
      await sharing.sayInUse()
      expect(await sharing.lastInUse('phone')).toBeNull()
      expect(calls).toEqual(['say'])
    }
  })

  it('leaves an older server alone for ten minutes, and shares with it as before', async () => {
    const { calls, over } = failing(404)
    const { sharing, clock } = signedIn(over)
    expect(await sharing.lastInUse('phone')).toBeNull()
    await sharing.sayInUse()
    expect(calls).toEqual(['ask'])
    expect(sharing.view()).toMatchObject({ problem: null, stopped: false })
    await sharing.check()
    expect(sharing.view()).toMatchObject({ problem: null, syncedAt: clock.now })
    clock.now += 10 * 60_000
    await sharing.sayInUse()
    expect(calls).toEqual(['ask', 'say'])
  })

  it('waits as long as a server turning it away asks', async () => {
    const { calls, over } = failing(429, 300)
    const { sharing, clock } = signedIn(over)
    await sharing.sayInUse()
    clock.now += 299_000
    await sharing.sayInUse()
    expect(calls).toHaveLength(1)
    clock.now += 1_000
    await sharing.sayInUse()
    expect(calls).toHaveLength(2)
  })

  it("isn't sharing's problem when there's no answer, and asks nothing with no login", async () => {
    const { calls, over } = failing(0)
    const { sharing } = signedIn(over)
    expect(await sharing.lastInUse('phone')).toBeNull()
    expect(await sharing.lastInUse('phone')).toBeNull()
    expect(calls).toHaveLength(2)
    expect(sharing.view()).toMatchObject({ problem: null, stopped: false })
    sharing.disconnect()
    expect(await sharing.lastInUse('phone')).toBeNull()
    expect(calls).toHaveLength(2)
  })
})
