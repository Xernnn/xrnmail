import { expect, test, type Page } from '@playwright/test'
import { rawMail } from '../tests/fake-gmail'
import { launch, signIn, type Running } from './app'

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
