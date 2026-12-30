import { expect, test, type Page } from '@playwright/test'
import { rawMail } from '../tests/fake-gmail'
import { later, launch, signIn, type Running } from './app'

const earlier = (hours: number): Date => new Date(Date.now() - hours * 3_600_000)

let run: Running

test.afterEach(async () => run?.stop())

/** The page told it's out of sight, as closing to the tray tells it, or in sight again. Really hiding
 *  the window wouldn't: Playwright keeps every page it drives awake. */
const putAway = (page: Page, hidden: boolean): Promise<void> => page.evaluate((away) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => away })
  document.dispatchEvent(new Event('visibilitychange'))
}, hidden)

/** Starts counting what the page asks the main process for. */
const countCalls = (running: Running): Promise<void> => running.app.evaluate(({ ipcMain }) => {
  const calls: string[] = []
  Object.assign(globalThis, { calls })
  const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
  for (const [name, handler] of handlers) {
    handlers.set(name, (...args) => {
      calls.push(name)
      return handler(...args)
    })
  }
})

/** What it has asked for since the last look. */
const callsMade = (running: Running): Promise<string[]> => running.app.evaluate(() => (globalThis as unknown as { calls: string[] }).calls.splice(0))

/** Says something changed, as each pass through the mail does, and waits for the page to be done with it. */
async function change(running: Running, times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    await running.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.send('changed'))
    await running.page.waitForTimeout(400)
  }
}

test('in the tray the page asks for nothing, and mail coming into the open thread stays unread until it is shown', async () => {
  run = await launch({ size: [1400, 900] })
  const { page, gmail } = run
  gmail.add(rawMail({ subject: 'Lunch on Friday', text: 'Are you in?' }), { arrived: earlier(3), thread: 77n })
  await signIn(run)
  await page.evaluate(() => window.mail.saveBatch({ live: true })) // nothing waits for a delivery
  await page.locator('.threads').getByText('Lunch on Friday').click()
  await expect(page.locator('.body-text').getByText('Are you in?')).toBeVisible()
  await page.waitForTimeout(1500) // read, and everything that followed from it done
  await countCalls(run)

  await putAway(page, true)
  gmail.add(rawMail({ subject: 'Re: Lunch on Friday', text: 'Half past twelve then.' }), { thread: 77n })
  await page.evaluate(() => window.mail.syncNow())
  await expect.poll(async () => (await page.evaluate(() => window.mail.list({ kind: 'inbox' }, 10)))[0]?.unread).toBe(1)
  await callsMade(run)
  await change(run, 3)
  expect(await callsMade(run)).toEqual([])
  expect(gmail.mails.at(-1)?.flags).toEqual([])

  await putAway(page, false)
  await expect(page.locator('.messages').getByText('Half past twelve then.')).toBeVisible()
  await expect.poll(() => gmail.mails.at(-1)?.flags).toEqual(['\\Seen'])
})

test('a thread slow to come does not take the place of the one opened after it', async () => {
  run = await launch({ size: [1400, 900] })
  const { page, gmail, app } = run
  gmail.add(rawMail({ subject: 'Slow to come', text: 'From the first thread' }), { arrived: earlier(3), thread: 77n, flags: ['\\Seen'] })
  gmail.add(rawMail({ subject: 'Opened after it', text: 'From the second thread' }), { arrived: earlier(2), thread: 88n, flags: ['\\Seen'] })
  await signIn(run)
  await expect(page.locator('.threads').getByText('Slow to come')).toBeVisible()
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const thread = handlers.get('thread') as (...args: unknown[]) => unknown
    handlers.set('thread', async (...args) => {
      if (args[2] === '77') await new Promise((done) => setTimeout(done, 1500))
      return thread(...args)
    })
  })
  await page.locator('.threads').getByText('Slow to come').click()
  await page.locator('.threads').getByText('Opened after it').click()
  await expect(page.locator('.thread-subject')).toHaveText('Opened after it')
  await page.waitForTimeout(2500)
  await expect(page.locator('.thread-subject')).toHaveText('Opened after it')
  await expect(page.locator('.body-text').getByText('From the second thread')).toBeVisible()
})

test('a refresh with a read thread open asks for the list once', async () => {
  run = await launch({ size: [1400, 900] })
  const { page, gmail } = run
  gmail.add(rawMail({ subject: 'Lunch on Friday', text: 'Are you in?' }), { arrived: earlier(3), thread: 77n })
  await signIn(run)
  await page.locator('.threads').getByText('Lunch on Friday').click()
  await expect(page.locator('.body-text').getByText('Are you in?')).toBeVisible()
  await page.waitForTimeout(1500)
  await countCalls(run)
  // Slower than the list's own wait, as a long thread is, so the read of it can't hide in that wait.
  await run.app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const thread = handlers.get('thread') as (...args: unknown[]) => unknown
    handlers.set('thread', async (...args) => {
      await new Promise((done) => setTimeout(done, 200))
      return thread(...args)
    })
  })
  await change(run)
  await page.waitForTimeout(400)
  expect((await callsMade(run)).filter((name) => name === 'list')).toEqual(['list'])
})

test('a window shown again reads all mail at once, whether or not it is given the keyboard', async () => {
  run = await launch({ size: [1400, 900] })
  const { page, gmail, app } = run
  gmail.add(rawMail({ subject: 'Lunch on Friday', text: 'Are you in?' }), { arrived: earlier(3) })
  await signIn(run)
  await expect(page.locator('.threads').getByText('Lunch on Friday')).toBeVisible()
  await page.waitForTimeout(1500) // the first pass done
  /** Every pass through an account starts with its folders. */
  const passes = (): number => gmail.commands.filter((command) => command.startsWith('LIST')).length

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.hide())
  await later(run, 2 * 60_000)
  const before = passes()
  await page.waitForTimeout(500)
  expect(passes()).toBe(before)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.showInactive())
  // Sooner than the three minutes between passes, which run on the real clock.
  await expect.poll(passes, { timeout: 5000 }).toBeGreaterThan(before)
})
