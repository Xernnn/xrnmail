/**
 * Quiet on the device that isn't in use (docs/design.md, "Which device is in use"). While this laptop
 * is in use it says so to the home server once a minute; and new mail that lands while it isn't, and
 * the phone is, is shown without a sound. A notice is never held back for it: whatever can't be told
 * (no answer within two seconds, an error, an older server) makes it an ordinary one.
 */
export interface PresenceDeps {
  /** The switch in Settings. Off, nothing is said to the server or asked of it. */
  on(): boolean
  /** Whether this laptop is in use; null when its desktop can't say. */
  inUse(): boolean | null
  /** Says this laptop is in use. */
  say(): Promise<unknown>
  /** How many milliseconds ago the phone said it was in use; null if it hasn't, or that can't be told. */
  phone(): Promise<number | null>
  /** Milliseconds that only go forward. */
  now?(): number
}

/** How often the laptop says it's in use. */
export const SAY_EVERY_MS = 60_000
/** How often it's looked at whether it is, so coming back to it counts within seconds. */
export const LOOK_MS = 10_000
/** The phone counts as in use this long after it last said so: a minute, and time to be late. */
export const SEEN_WITHIN_MS = 90_000
/** How long a notice waits to hear of the phone. */
export const ASK_MS = 2_000

export class Presence {
  private timer: NodeJS.Timeout | null = null
  private said = -Infinity

  constructor(private readonly deps: PresenceDeps) {}

  private now(): number {
    return (this.deps.now ?? (() => performance.now()))()
  }

  start(): void {
    this.stop()
    this.timer = setInterval(() => this.look(), LOOK_MS)
    this.timer.unref?.()
    this.look()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private look(): void {
    if (!this.deps.on() || this.deps.inUse() !== true) return
    const now = this.now()
    // Half a look early rather than one late: the timer isn't exact.
    if (now - this.said < SAY_EVERY_MS - LOOK_MS / 2) return
    this.said = now
    void this.deps.say().catch(() => undefined)
  }

  /** Whether a notice for new mail should make no sound. False at once when there's nothing to ask:
   *  the switch is off, or the laptop is in use itself, when it sounds here whatever the phone is
   *  doing (both silent, nobody would hear of it). */
  quiet(): false | Promise<boolean> {
    if (!this.deps.on() || this.deps.inUse() !== false) return false
    return new Promise((resolve) => {
      const late = setTimeout(() => resolve(false), ASK_MS)
      this.deps.phone().then((ago) => ago !== null && ago <= SEEN_WITHIN_MS, () => false).then((quiet) => {
        clearTimeout(late)
        resolve(quiet)
      })
    })
  }
}
