import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { events, laptopInUse, powerInUse, request, waylandInUse, waylandSocket, type InUse, type Power } from '../src/main/in-use'

const power = (idle: number, state = 'active'): Power & { idle: number; state: string } => {
  const it = { idle, state, getSystemIdleTime: () => it.idle, getSystemIdleState: () => it.state }
  return it
}

describe("what Electron's powerMonitor says", () => {
  it('is in use until a minute without a touch, and never while locked', () => {
    const at = power(0)
    const inUse = powerInUse(at, 'darwin')
    expect(inUse.now()).toBe(true)
    at.idle = 59
    expect(inUse.now()).toBe(true)
    at.idle = 60
    expect(inUse.now()).toBe(false)
    at.idle = 0
    at.state = 'locked'
    expect(inUse.now()).toBe(false)
  })

  // On Hyprland and Sway it's 0 for ever. Believed, the laptop would always be in use, and the phone
  // silent however long no one had been at it.
  it('is nothing to go by on Linux until it has been something other than 0', () => {
    const at = power(0)
    const inUse = powerInUse(at, 'linux')
    expect(inUse.now()).toBeNull()
    at.idle = 3
    expect(inUse.now()).toBe(true)
    at.idle = 0
    expect(inUse.now()).toBe(true)
  })
})

/** A compositor, as far as an idle notice needs one: it tells of [globals], and notes what's asked. */
class Compositor {
  readonly asked: { object: number; opcode: number; body: Buffer }[] = []
  line: Socket | null = null
  connections = 0
  private server: Server

  constructor(path: string, globals: [string, number][]) {
    this.server = createServer((line) => {
      this.line = line
      this.connections++
      let waiting: Buffer = Buffer.alloc(0)
      line.on('error', () => undefined)
      line.on('data', (bytes) => {
        const { found, rest } = events(Buffer.concat([waiting, bytes as Buffer]))
        waiting = rest
        for (const each of found) {
          this.asked.push(each)
          if (each.object === 1 && each.opcode === 0) {
            const told = Buffer.concat([...globals.map(([name, version], i) => request(2, 0, i + 1, name, version)), request(3, 0, 7)])
            // In two pieces, cut inside a message, as a socket may hand them over.
            line.write(told.subarray(0, 13))
            setTimeout(() => line.write(told.subarray(13)), 5)
          }
        }
      })
    }).listen(path)
  }

  say(object: number, opcode: number, ...args: number[]): void {
    this.line?.write(request(object, opcode, ...args))
  }

  async stop(): Promise<void> {
    this.line?.destroy()
    await new Promise((done) => this.server.close(done))
  }
}

describe('what a Wayland compositor says', () => {
  const ALL: [string, number][] = [['wl_compositor', 6], ['wl_seat', 9], ['ext_idle_notifier_v1', 2], ['hyprland_lock_notifier_v1', 1]]
  const IDLE = 6
  const LOCK = 8
  let dir: string
  let path: string
  let compositor: Compositor | null
  let inUse: InUse | null
  const otherwise: InUse = { now: () => true, stop: () => undefined }
  const soon = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 5_000, interval: 5 })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xrnmail-wayland-'))
    path = join(dir, 'wayland-9')
    compositor = null
    inUse = null
  })

  afterEach(async () => {
    inUse?.stop()
    await compositor?.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  it('is asked for a notice after a minute without a touch, and followed', async () => {
    compositor = new Compositor(path, ALL)
    inUse = waylandInUse(path, otherwise)
    expect(inUse.now()).toBeNull()
    await soon(() => expect(inUse?.now()).toBe(true))
    await soon(() => expect(compositor?.asked).toHaveLength(7))
    // get_input_idle_notification(6, 60000 ms, the seat): a film playing isn't someone at the keyboard.
    expect(compositor.asked[4]).toMatchObject({ object: 5, opcode: 2 })
    expect(request(5, 2, 6, 60_000, 4).subarray(8).equals(compositor.asked[4]?.body ?? Buffer.alloc(0))).toBe(true)
    compositor.say(IDLE, 0)
    await soon(() => expect(inUse?.now()).toBe(false))
    compositor.say(IDLE, 1)
    await soon(() => expect(inUse?.now()).toBe(true))
  })

  it('is not in use while Hyprland is locked, however lately it was touched', async () => {
    compositor = new Compositor(path, ALL)
    inUse = waylandInUse(path, otherwise)
    await soon(() => expect(compositor?.asked).toHaveLength(7))
    compositor.say(LOCK, 0)
    await soon(() => expect(inUse?.now()).toBe(false))
    compositor.say(LOCK, 1)
    await soon(() => expect(inUse?.now()).toBe(true))
  })

  it('is asked the first version\'s way where that is all there is, with no lock to hear of', async () => {
    compositor = new Compositor(path, [['ext_idle_notifier_v1', 1], ['wl_seat', 7]])
    inUse = waylandInUse(path, otherwise)
    await soon(() => expect(compositor?.asked).toHaveLength(5))
    expect(compositor.asked[4]).toMatchObject({ object: 5, opcode: 1 })
  })

  it("is powerMonitor's to say where the compositor has no idle notice", async () => {
    compositor = new Compositor(path, [['wl_seat', 7]])
    inUse = waylandInUse(path, otherwise, 60_000, 10)
    await soon(() => expect(inUse?.now()).toBe(true))
    await new Promise((done) => setTimeout(done, 50))
    expect(compositor.connections).toBe(1)
  })

  it("isn't known while the compositor is gone, and is asked for again", async () => {
    inUse = waylandInUse(path, otherwise, 60_000, 10)
    await new Promise((done) => setTimeout(done, 30))
    expect(inUse.now()).toBeNull()
    compositor = new Compositor(path, ALL)
    await soon(() => expect(inUse?.now()).toBe(true))
    compositor.line?.destroy()
    await soon(() => expect(compositor?.connections).toBe(2))
  })
})

it('asks the compositor on Wayland only, and powerMonitor anywhere else', () => {
  expect(waylandSocket({ WAYLAND_DISPLAY: 'wayland-1', XDG_RUNTIME_DIR: '/run/user/1000' })).toBe('/run/user/1000/wayland-1')
  expect(waylandSocket({ WAYLAND_DISPLAY: '/tmp/way' })).toBe('/tmp/way')
  expect(waylandSocket({ WAYLAND_DISPLAY: 'wayland-1' })).toBeNull()
  expect(waylandSocket({ XDG_RUNTIME_DIR: '/run/user/1000' })).toBeNull()
  expect(laptopInUse(power(90), 'linux', {}).now()).toBe(false)
  expect(laptopInUse(power(90), 'win32', { WAYLAND_DISPLAY: 'wayland-1', XDG_RUNTIME_DIR: '/nowhere' }).now()).toBe(false)
})
