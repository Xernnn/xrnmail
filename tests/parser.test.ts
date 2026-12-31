import { Worker, type WorkerOptions } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { parseMail } from '@main/parse'
import { Parser } from '@main/parser'
import { rawMail } from './fake-gmail'

const RAW = Buffer.from(rawMail({
  from: 'Mai Tran <mai@example.com>',
  subject: 'Plans',
  html: '<p>Thursday works.</p>',
  attachment: { name: 'plan.pdf', type: 'application/pdf', body: 'x'.repeat(100) },
  headers: ['List-Unsubscribe: <https://shop.example/u>', 'Authentication-Results: mx.example.net; dmarc=fail']
}).replace(/\r?\n/g, '\r\n'))

/** A thread that answers as the real one does, with what it's told to. */
const answering = (mail: unknown): Worker => new Worker(
  `const { parentPort } = require('node:worker_threads')
   parentPort.on('message', (job) => parentPort.postMessage({ id: job.id, answer: ${JSON.stringify(mail)} }))`,
  { eval: true }
)

/** A thread that hangs on the first message it's given, as on one built to trip the parser. */
const hanging = (): Worker => new Worker(
  `const { parentPort } = require('node:worker_threads')
   parentPort.on('message', () => { for (;;) {} })`,
  { eval: true }
)

/** A thread that takes [ms] over each message, one after another, and is stopped by one that says so. */
const slow = (ms: number): Worker => new Worker(
  `const { parentPort } = require('node:worker_threads')
   parentPort.on('message', (job) => {
     if (Buffer.from(job.source).includes('stop the thread')) process.exit(134)
     Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms})
     parentPort.postMessage({ id: job.id, answer: { subject: 'From the thread' } })
   })
   parentPort.postMessage({ ready: true })`,
  { eval: true }
)

/** A thread that fills 200 MB over the first message it's given, and then answers it. */
const filling = (options: WorkerOptions): Worker => new Worker(
  `const { parentPort } = require('node:worker_threads')
   parentPort.on('message', (job) => {
     const kept = []
     if (Buffer.from(job.source).includes('fill the thread')) for (let n = 0; n < 200; n++) kept.push(Array.from({ length: 131072 }, (_, i) => n + i + 0.5))
     parentPort.postMessage({ id: job.id, answer: { subject: 'From the thread' + (kept.length ? ', filled' : '') } })
   })
   parentPort.postMessage({ ready: true })`,
  { ...options, eval: true }
)

describe('reading mail off the main process', () => {
  it('gives what the thread read, for each message asked for', async () => {
    const parser = new Parser(() => answering({ subject: 'From the thread' }))
    const [one, two] = await Promise.all([parser.parse(RAW), parser.parse(RAW)])
    expect(one.subject).toBe('From the thread')
    expect(two.subject).toBe('From the thread')
    await parser.close()
  })

  it('reads here instead when the thread stops, without losing what it had been given', async () => {
    const parser = new Parser(() => new Worker('process.exit(1)', { eval: true }))
    const read = await Promise.all([parser.parse(RAW), parser.parse(RAW)])
    const here = await parseMail(RAW)
    expect(read).toEqual([here, here])
    expect((await parser.parse(RAW)).subject).toBe('Plans')
  })

  it('gives up on a message that takes too long, as one that can\'t be read, and reads the rest on a new thread', async () => {
    let started = 0
    const parser = new Parser(() => (++started === 1 ? hanging() : answering({ subject: 'From the thread' })), 300)
    const [stuck, behind] = [parser.parse(RAW), parser.parse(RAW)]
    await expect(stuck).rejects.toThrow()
    expect((await behind).subject).toBe('From the thread')
    expect((await parser.parse(RAW)).subject).toBe('From the thread')
    expect(started).toBe(2)
    await parser.close()
  })

  // It was read again on the main process, which a message that fills the memory there is ends as well.
  it('gives up on a message that stops the thread, never reading it here, and reads the rest on a new one', async () => {
    let started = 0
    const parser = new Parser(() => (started++, slow(0)))
    const bad = Buffer.from('Subject: stop the thread\r\n\r\nHi')
    const read = await Promise.allSettled([parser.parse(RAW), parser.parse(bad), parser.parse(RAW), parser.parse(bad), parser.parse(RAW)])
    expect(read.map((one) => (one.status === 'fulfilled' ? one.value.subject : 'unread'))).toEqual(
      ['From the thread', 'unread', 'From the thread', 'unread', 'From the thread']
    )
    expect(started).toBe(3)
    await parser.close()
  })

  // With no limit of its own, a thread that ran out of memory ended the whole app.
  it('stops the thread at a message that fills the memory it may have, and reads the rest on a new one', async () => {
    const parser = new Parser((options) => filling(options), undefined, 48)
    const full = Buffer.from('Subject: fill the thread\r\n\r\nHi')
    const read = await Promise.allSettled([parser.parse(full), parser.parse(RAW)])
    expect(read.map((one) => (one.status === 'fulfilled' ? one.value.subject : 'unread'))).toEqual(['unread', 'From the thread'])
    await parser.close()
  })

  it('counts a message\'s time from when the thread comes to it, not while others are read before it', async () => {
    const parser = new Parser(() => slow(250), 700)
    const read = await Promise.allSettled(Array.from({ length: 5 }, () => parser.parse(RAW)))
    expect(read.map((one) => one.status)).toEqual(Array.from({ length: 5 }, () => 'fulfilled'))
    await parser.close()
  })

  it('reads here when no thread can be started', async () => {
    const parser = new Parser(() => {
      throw new Error('no threads')
    })
    expect((await parser.parse(RAW)).subject).toBe('Plans')
  })

  // The thread hands back a copy, so what it read must come through copying whole.
  it('reads mail into what a copy between threads keeps whole', async () => {
    const mail = await parseMail(RAW)
    expect(mail.warnings).toEqual(['forged'])
    expect(structuredClone(mail)).toEqual(mail)
  })

  it('reads a message\'s files there too, their bytes as they were, and here when there\'s no thread', async () => {
    const there = new Parser(() => new Worker(
      `const { parentPort } = require('node:worker_threads')
       parentPort.on('message', (job) => parentPort.postMessage({ id: job.id, answer: job.files ? [{ name: 'a.pdf', type: 'application/pdf', content: Buffer.from('%PDF-1.4') }] : null }))`,
      { eval: true }
    ))
    const [file] = await there.files(RAW)
    expect(Buffer.isBuffer(file?.content)).toBe(true)
    expect(file?.content.toString()).toBe('%PDF-1.4')
    await there.close()
    const here = new Parser(() => { throw new Error('no threads') })
    expect((await here.files(RAW)).map((f) => [f.name, f.content.length])).toEqual([['plan.pdf', 100]])
  })
})
