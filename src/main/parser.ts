import type { Worker, WorkerOptions } from 'node:worker_threads'
import { attachmentsOf, parseMail, type ParsedMail, type WholeAttachment } from './parse'

interface Job {
  source: Buffer
  /** Its files are wanted, not the mail. */
  files: boolean
  resolve(answer: unknown): void
  reject(e: Error): void
}

/** The same work on this thread, for when there's no other. */
const readHere = (source: Buffer, files: boolean): Promise<unknown> => (files ? attachmentsOf(source) : parseMail(source))

/** How long a message may take to be read on the thread. A large newsletter takes a fraction of a
 *  second; past this the thread is taken to be stuck on it. */
export const PARSE_MS = 20_000

/** The memory the thread may fill, in MB: the largest message there is (64 MB) is read in half of it.
 *  A thread with no limit that runs out takes the whole app with it, and the message is there again at
 *  the next start; one with a limit is only stopped, which is told here as any other stop is. */
const THREAD_MB = 512

/**
 * Mail read on a thread of its own. The main process answers every request the windows make, and
 * reading a large newsletter there took a tenth of a second or more, so a first sync or a long
 * backfill, reading thousands, made typing and scrolling stutter. If the thread can't be started,
 * mail is read on the main process again, as it always was, so nothing is lost by it. One that stops
 * once it's going was stopped by the message it had, which isn't read here: it would stop the app.
 */
export class Parser {
  private worker: Worker | null = null
  private failed = false
  private next = 0
  /** What the thread hasn't answered, in the order it was given, which is the order it reads in: the
   *  first is the one it's reading. */
  private readonly waiting = new Map<number, Job>()
  /** Running out on the one it's reading. */
  private clock: NodeJS.Timeout | null = null

  constructor(
    private readonly start: (options: WorkerOptions) => Worker,
    private readonly limit = PARSE_MS,
    private readonly memory = THREAD_MB
  ) {}

  readonly parse = (source: Buffer): Promise<ParsedMail> => this.ask(source, false) as Promise<ParsedMail>

  /** A whole message's attachments. A big one's take most of a second to decode, which here would
   *  hold every window still while a file is being opened. */
  readonly files = async (source: Buffer): Promise<WholeAttachment[]> => {
    const found = (await this.ask(source, true)) as WholeAttachment[]
    // Bytes come back from the thread as plain arrays.
    return found.map((file) => ({ ...file, content: Buffer.from(file.content.buffer, file.content.byteOffset, file.content.byteLength) }))
  }

  private ask(source: Buffer, files: boolean): Promise<unknown> {
    const worker = this.ready()
    if (!worker) return readHere(source, files)
    const id = this.next++
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { source, files, resolve, reject })
      if (this.waiting.size === 1) this.startClock()
      worker.postMessage({ id, source, files })
    })
  }

  /** The time a message has starts as the thread comes to it, not while others are read before it. */
  private startClock(): void {
    if (this.clock) clearTimeout(this.clock)
    this.clock = null
    if (this.waiting.size === 0) return
    this.clock = setTimeout(() => this.stuck(), this.limit)
    this.clock.unref?.()
  }

  /** Everything that waited, none of it waiting any more. */
  private left(): Job[] {
    const jobs = [...this.waiting.values()]
    this.waiting.clear()
    this.startClock()
    return jobs
  }

  /** A message read for too long has the thread stuck on it, and every message after it waiting,
   *  which held its account's sync, and everything behind that, until the app was restarted. */
  private stuck(): void {
    const worker = this.worker
    if (worker) {
      worker.removeAllListeners()
      worker.on('error', () => undefined)
      void worker.terminate()
    }
    this.giveUp('This message took too long to read.')
  }

  /** The message the thread was stuck on, or stopped by, is kept as one that can't be read, as other
   *  failures are, and isn't tried here on the main process, where it would hang the app, or fill the
   *  memory there is and end it. What the thread had left goes to a new one. */
  private giveUp(why: string): void {
    this.worker = null
    const [reading, ...others] = this.left()
    reading?.reject(new Error(why))
    for (const other of others) this.ask(other.source, other.files).then(other.resolve, other.reject)
  }

  /** Lets the thread go, at quit, and what it hadn't read with it: the store it was for is closed. */
  async close(): Promise<void> {
    const worker = this.worker
    this.failed = true
    this.left()
    if (worker) await worker.terminate()
  }

  private ready(): Worker | null {
    if (this.failed) return null
    if (this.worker) return this.worker
    let worker: Worker
    try {
      worker = this.start({ resourceLimits: { maxOldGenerationSizeMb: this.memory } })
    } catch {
      this.failed = true
      return null
    }
    // It never keeps the app open by itself.
    worker.unref()
    let going = false
    worker.on('message', (answer: { id: number; answer?: unknown; error?: string; ready?: true }) => {
      going = true
      if (answer.ready) return
      const job = this.waiting.get(answer.id)
      if (!job) return
      this.waiting.delete(answer.id)
      this.startClock()
      if (answer.answer) job.resolve(answer.answer)
      else job.reject(new Error(answer.error ?? "This message couldn't be read."))
    })
    const lost = (): void => {
      if (this.worker !== worker) return // told twice, as an error and as its end
      if (going && !this.failed) return this.giveUp("This message couldn't be read.")
      this.failed = true
      this.worker = null
      // It never got going, so the next one wouldn't either: what it was given is read here instead.
      for (const job of this.left()) readHere(job.source, job.files).then(job.resolve, job.reject)
    }
    worker.on('error', lost)
    worker.on('exit', lost)
    this.worker = worker
    return worker
  }
}
