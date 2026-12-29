import { parentPort } from 'node:worker_threads'
import { attachmentsOf, parseMail } from './parse'

/** The message before, being read: one is read at a time, in the order they came, so that parser.ts
 *  knows which one the thread is stuck on, or was stopped by. */
let before: Promise<void> = Promise.resolve()

/** Reads mail on a thread of its own (see parser.ts). Each message comes with its number, and its
 *  answer goes back with the same number: the mail, or its files when those were asked for. */
parentPort?.on('message', (job: { id: number; source: Uint8Array; files?: boolean }) => {
  const source = Buffer.from(job.source.buffer, job.source.byteOffset, job.source.byteLength)
  before = before.then((): Promise<unknown> => (job.files ? attachmentsOf(source) : parseMail(source))).then(
    (answer) => parentPort?.postMessage({ id: job.id, answer }),
    (e: unknown) => parentPort?.postMessage({ id: job.id, error: e instanceof Error ? e.message : String(e) })
  )
})

// A thread that stops from here on was stopped by a message; before it, by something that would stop
// the next one too.
parentPort?.postMessage({ ready: true })
