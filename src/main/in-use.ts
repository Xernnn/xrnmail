import { connect } from 'node:net'
import { endianness } from 'node:os'
import { isAbsolute, join } from 'node:path'

/**
 * Whether someone is at this laptop: it isn't locked, and a key or the pointer moved within the last
 * minute. Null is "can't be told", which is never taken for either.
 *
 * Electron's powerMonitor knows on macOS, Windows and X11. On Wayland it only knows where the
 * desktop is GNOME or an older KDE: anywhere else (Hyprland, Sway) it answers 0 seconds idle for ever,
 * which would read as a laptop always in use, and a phone left silent all day. So on Wayland the
 * compositor is asked itself, through the protocol idle daemons use.
 */
export interface InUse {
  now(): boolean | null
  stop(): void
}

/** As long as this without a touch, the laptop isn't in use. */
export const IDLE_MS = 60_000

/** The part of Electron's powerMonitor this needs. */
export interface Power {
  getSystemIdleTime(): number
  getSystemIdleState(seconds: number): string
}

/** What powerMonitor says. On Linux an idle time of 0 may be all it can ever say, so it's believed only
 *  once it has said something else. */
export function powerInUse(power: Power, platform: string): InUse {
  let believed = platform !== 'linux'
  return {
    now: () => {
      const idle = power.getSystemIdleTime()
      if (power.getSystemIdleState(IDLE_MS / 1000) === 'locked') return false
      believed ||= idle > 0
      return believed ? idle * 1000 < IDLE_MS : null
    },
    stop: () => undefined
  }
}

const LITTLE = endianness() === 'LE' // Wayland speaks the machine's own

/** One Wayland request: the object it's for, its opcode, and its arguments, each a number or a string. */
export function request(object: number, opcode: number, ...args: (number | string)[]): Buffer {
  const word = (value: number): Buffer => {
    const bytes = Buffer.alloc(4)
    if (LITTLE) bytes.writeUInt32LE(value)
    else bytes.writeUInt32BE(value)
    return bytes
  }
  const body = Buffer.concat(args.flatMap((arg) => {
    if (typeof arg === 'number') return [word(arg)]
    const text = Buffer.from(`${arg}\0`)
    return [word(text.length), text, Buffer.alloc(-text.length & 3)]
  }))
  return Buffer.concat([word(object), word((8 + body.length) * 0x10000 + opcode), body])
}

interface WaylandEvent { object: number; opcode: number; body: Buffer }

const number = (body: Buffer, at: number): number => (LITTLE ? body.readUInt32LE(at) : body.readUInt32BE(at))

/** Every whole event at the front of [bytes], and what's left after them. */
export function events(bytes: Buffer): { found: WaylandEvent[]; rest: Buffer } {
  const found: WaylandEvent[] = []
  let rest = bytes
  while (rest.length >= 8) {
    const word = number(rest, 4)
    const size = Math.floor(word / 0x10000)
    if (size < 8) throw new Error(`a Wayland message of ${size} bytes`)
    if (rest.length < size) break
    found.push({ object: number(rest, 0), opcode: word & 0xffff, body: rest.subarray(8, size) })
    rest = rest.subarray(size)
  }
  return { found, rest }
}

// Our objects, in the order they're made; the display is always 1.
const DISPLAY = 1
const REGISTRY = 2
const LISTED = 3
const SEAT = 4
const NOTIFIER = 5
const IDLE = 6
const LOCK_NOTIFIER = 7
const LOCK = 8

const IDLE_NOTIFIER = 'ext_idle_notifier_v1'
const HYPRLAND_LOCK = 'hyprland_lock_notifier_v1'

/** The session's Wayland socket, or null where there's none. */
export function waylandSocket(env: NodeJS.ProcessEnv): string | null {
  const name = env['WAYLAND_DISPLAY']
  if (!name) return null
  if (isAbsolute(name)) return name
  return env['XDG_RUNTIME_DIR'] ? join(env['XDG_RUNTIME_DIR'], name) : null
}

/**
 * A Wayland client of the smallest kind: it asks the compositor to say when the seat has gone
 * [idleMs] without a touch and when it's touched again (`ext-idle-notify-v1`), and on Hyprland when
 * the session locks, and listens. It makes no window and draws nothing. A compositor with no idle
 * notice leaves it to [otherwise]; one that goes away is tried again every [retryMs], unknown meanwhile.
 */
export function waylandInUse(socket: string, otherwise: InUse, idleMs = IDLE_MS, retryMs = 30_000): InUse {
  let idle: boolean | null = null
  let locked = false
  let unsupported = false
  let stopped = false
  let retry: NodeJS.Timeout | null = null
  let current: ReturnType<typeof connect> | null = null

  const start = (): void => {
    retry = null
    const line = connect(socket)
    current = line
    line.unref()
    const globals = new Map<string, { name: number; version: number }>()
    let waiting: Buffer = Buffer.alloc(0)
    line.on('connect', () => {
      // get_registry, and a sync, whose answer says every global has been told of.
      line.write(Buffer.concat([request(DISPLAY, 1, REGISTRY), request(DISPLAY, 0, LISTED)]))
    })
    const listed = (): void => {
      const seat = globals.get('wl_seat')
      const notifier = globals.get(IDLE_NOTIFIER)
      if (!seat || !notifier) {
        unsupported = true
        line.destroy()
        return
      }
      const bind = (name: number, type: string, version: number, id: number): Buffer => request(REGISTRY, 0, name, type, version, id)
      // From version 2 it can be asked about touches alone (get_input_idle_notification): a film playing,
      // or a "keep awake" switch, isn't someone at the keyboard.
      const version = Math.min(notifier.version, 2)
      const ask = [
        bind(seat.name, 'wl_seat', 1, SEAT),
        bind(notifier.name, IDLE_NOTIFIER, version, NOTIFIER),
        request(NOTIFIER, version >= 2 ? 2 : 1, IDLE, idleMs, SEAT)
      ]
      const lock = globals.get(HYPRLAND_LOCK)
      if (lock) ask.push(bind(lock.name, HYPRLAND_LOCK, 1, LOCK_NOTIFIER), request(LOCK_NOTIFIER, 1, LOCK))
      line.write(Buffer.concat(ask))
      idle = false // until it says otherwise, at most a minute from now
    }
    line.on('data', (bytes) => {
      try {
        const { found, rest } = events(Buffer.concat([waiting, bytes as Buffer]))
        waiting = rest
        for (const { object, opcode, body } of found) {
          if (object === REGISTRY && opcode === 0) {
            const length = number(body, 4)
            const type = body.toString('utf8', 8, 8 + length - 1)
            if (!globals.has(type)) globals.set(type, { name: number(body, 0), version: number(body, 8 + ((length + 3) & ~3)) })
          } else if (object === LISTED) listed()
          else if (object === IDLE) idle = opcode === 0 // idled, or resumed
          else if (object === LOCK) locked = opcode === 0 // locked, or unlocked
          else if (object === DISPLAY && opcode === 0) line.destroy() // an error, which ends the connection
        }
      } catch {
        line.destroy()
      }
    })
    line.on('error', () => undefined) // closes next
    line.on('close', () => {
      idle = null
      locked = false
      current = null
      if (stopped || unsupported) return
      retry = setTimeout(start, retryMs)
      retry.unref()
    })
  }
  start()
  return {
    now: () => (unsupported ? otherwise.now() : idle === null ? null : !idle && !locked),
    stop: () => {
      stopped = true
      if (retry) clearTimeout(retry)
      current?.destroy()
      otherwise.stop()
    }
  }
}

/** Whether this laptop is in use, the way its desktop can tell. */
export function laptopInUse(power: Power, platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): InUse {
  const electrons = powerInUse(power, platform)
  const socket = platform === 'linux' ? waylandSocket(env) : null
  return socket ? waylandInUse(socket, electrons) : electrons
}
