import { parentPort } from 'node:worker_threads'
import { attachmentsOf, parseMail } from './parse'

/** Reads mail on a thread of its own (see parser.ts). Each message comes with its number, and its
 *  answer goes back with the same number: the mail, or its files when those were asked for. */
parentPort?.on('message', (job: { id: number; source: Uint8Array; files?: boolean }) => {
  const source = Buffer.from(job.source.buffer, job.source.byteOffset, job.source.byteLength)
  const read: Promise<unknown> = job.files ? attachmentsOf(source) : parseMail(source)
  read.then(
    (answer) => parentPort?.postMessage({ id: job.id, answer }),
    (e: unknown) => parentPort?.postMessage({ id: job.id, error: e instanceof Error ? e.message : String(e) })
  )
})
