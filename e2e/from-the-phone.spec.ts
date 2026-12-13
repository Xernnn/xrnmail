import { expect, test } from '@playwright/test'
import { rawMail } from '../tests/fake-gmail'
import { launch, ME, signIn, syncAndSettle, type Running } from './app'

let run: Running

test.afterEach(async () => run?.stop())

const earlier = (hours: number): Date => new Date(Date.now() - hours * 3_600_000)

/** Signed in, with mail landing as it comes and New senders on. */
async function screening(): Promise<Running> {
  run = await launch()
  run.gmail.add(rawMail({ subject: 'Lunch?', from: 'Ada Lovelace <ada@example.com>' }), { arrived: earlier(3) })
  await signIn(run)
  await run.page.getByText('Lunch?').waitFor()
  await run.page.evaluate(() => window.mail.saveBatch({ live: true, times: [], vip: [], earlyPerDay: 1 }))
  await run.page.evaluate(() => window.mail.saveProfile({ newSenders: true }))
  // Mail from before the account was first read is never held, and the server's clock counts in
  // whole seconds.
  await new Promise((resolve) => setTimeout(resolve, 1500))
  return run
}

test('mail from someone new waits under New Senders, out of the inbox, until they are accepted', async () => {
  const { page, gmail } = await screening()
  gmail.add(rawMail({ subject: 'Hello from the shop', from: 'Shop News <news@shop.example>' }))
  gmail.add(rawMail({ subject: 'Again, Ada', from: 'Ada Lovelace <ada@example.com>' }))
  await syncAndSettle(page)
  const list = page.locator('.threads')
  await expect(list.getByText('Again, Ada')).toBeVisible()
  await expect(list.getByText('Hello from the shop')).toHaveCount(0)
  const entry = page.locator('.sidebar').getByRole('button', { name: /^New Senders/ })
  await expect(entry).toContainText('1')
  await page.getByRole('button', { name: /New Senders · 1/ }).click()
  await expect(page.locator('.view-title')).toHaveText('New Senders')
  await expect(list.getByText('Hello from the shop')).toBeVisible()
  await page.getByRole('button', { name: 'Accept news@shop.example' }).click()
  await expect(page.getByText('No one new')).toBeVisible()
  await page.locator('.sidebar').getByRole('button', { name: /^Inbox/ }).first().click()
  await expect(list.getByText('Hello from the shop')).toBeVisible()
  await expect(entry).toHaveCount(1)
  await expect(entry.locator('.nav-count')).toHaveCount(0)
  expect(await page.evaluate(() => window.mail.settings().then((s) => s.accepted))).toEqual(['news@shop.example'])
})

test('Block from New Senders blocks the sender and sends what waits to Trash; switched off, the entry goes', async () => {
  const { page, gmail } = await screening()
  gmail.add(rawMail({ subject: 'Win big', from: 'Promo <promo@junk.example>' }))
  await syncAndSettle(page)
  await page.locator('.sidebar').getByRole('button', { name: /^New Senders/ }).click()
  await page.getByRole('button', { name: 'Block promo@junk.example' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Block' }).click()
  await expect(page.getByText('Blocked promo@junk.example')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.mail.settings().then((s) => s.blocked))).toEqual(['promo@junk.example'])
  await expect.poll(() => gmail.moved.map((m) => m.to), { timeout: 30_000 }).toEqual(['[Gmail]/Trash'])

  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'New Senders' }).click()
  await page.getByLabel('Hold new senders').uncheck()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.locator('.sidebar').getByRole('button', { name: /^New Senders/ })).toHaveCount(0)
})

test('an account and a folder renamed show their nicknames in the sidebar and the title, and Reset name takes them back', async () => {
  run = await launch()
  const { page, gmail } = run
  gmail.add(rawMail({ subject: 'Your receipt', from: 'Coffee House <orders@coffee.example>' }), { arrived: earlier(2), labels: ['\\Inbox', 'Receipts'] })
  await signIn(run)
  const sidebar = page.locator('.sidebar')
  await sidebar.getByRole('button', { name: /^Receipts/ }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename…' }).click()
  await page.getByRole('dialog', { name: 'Rename' }).getByLabel('Nickname').fill('Paid')
  await page.getByRole('dialog', { name: 'Rename' }).getByRole('button', { name: 'Save' }).click()
  await expect(sidebar.getByRole('button', { name: /^Paid/ })).toBeVisible()
  await sidebar.getByRole('button', { name: /^Paid/ }).click()
  await expect(page.locator('.view-title')).toHaveText('Paid')
  // The figure beside it: one unread thread.
  await expect(sidebar.getByRole('button', { name: /^Paid/ }).locator('.nav-count')).toHaveText('1')
  expect(await page.evaluate(() => window.mail.settings().then((s) => s.folderNicknames))).toEqual({ [`${'me@example.com'}\nReceipts`]: 'Paid' })

  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Accounts' }).click()
  await page.getByLabel(`Nickname for ${ME}`).fill('Uni')
  await page.getByLabel(`Nickname for ${ME}`).press('Enter')
  await expect.poll(() => page.evaluate(() => window.mail.settings().then((s) => s.accountNicknames))).toEqual({ [ME]: 'Uni' })
  await page.getByRole('button', { name: 'Done' }).click()

  await sidebar.getByRole('button', { name: /^Paid/ }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename…' }).click()
  await page.getByRole('dialog', { name: 'Rename' }).getByRole('button', { name: 'Reset name' }).click()
  await expect(sidebar.getByRole('button', { name: /^Receipts/ })).toBeVisible()
})

test('Block @domain from the sender in the details blocks the whole domain, and never offers your own', async () => {
  run = await launch()
  const { page, gmail } = run
  gmail.add(rawMail({ subject: 'Big sale', from: 'Deals <deals@shop.example>' }), { arrived: earlier(2) })
  await signIn(run)
  await page.locator('.threads').getByText('Big sale').click()
  await page.locator('.message.open').last().getByRole('button', { name: /^To:/ }).click()
  const details = page.getByRole('dialog', { name: 'Message details' })
  await details.getByRole('button', { name: 'Actions for deals@shop.example' }).click()
  await expect(details.getByRole('menuitem', { name: 'Block @example.com' })).toHaveCount(0) // never your own domain
  await details.getByRole('menuitem', { name: 'Block @shop.example' }).click()
  await page.locator('dialog.confirm', { hasText: 'Block @shop.example?' }).getByRole('button', { name: 'Block' }).click()
  await expect.poll(() => page.evaluate(() => window.mail.settings().then((s) => s.blocked))).toEqual(['@shop.example'])
  await expect.poll(() => gmail.moved.map((m) => m.to), { timeout: 30_000 }).toEqual(['[Gmail]/Trash'])
})

test('Remind me on a thread from someone else marks it, and the reminder can be removed', async () => {
  run = await launch()
  const { page, gmail } = run
  gmail.add(rawMail({ subject: 'Lease renewal', from: 'Ada Lovelace <ada@example.com>' }), { arrived: earlier(2) })
  await signIn(run)
  await page.locator('.threads').getByText('Lease renewal').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remind me' }).click()
  await page.locator('.row-snooze').getByRole('button', { name: /^Tomorrow/ }).click()
  await expect(page.getByText(/^Reminder /)).toBeVisible()
  await page.locator('.sidebar').getByRole('button', { name: /^Reminders/ }).click()
  await expect(page.locator('.threads').getByText('Lease renewal')).toBeVisible()
  await page.locator('.threads').getByText('Lease renewal').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove reminder' }).click()
  await expect(page.locator('.threads').getByText('Lease renewal')).toHaveCount(0)
})

test('Always Bcc myself puts the sender in Bcc of what goes', async () => {
  run = await launch()
  const { page, smtp } = run
  await signIn(run)
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByLabel('Always Bcc myself').check()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect.poll(() => page.evaluate(() => window.mail.settings().then((s) => s.bccSelf))).toBe(true)
  const sent = await page.evaluate(async () => {
    const draft = await window.mail.startDraft({ kind: 'new' })
    await window.mail.saveDraft(draft.id, { account: 'me@example.com', from: '', to: 'sam@example.org', cc: '', bcc: '', subject: 'Notes', html: 'Notes', text: 'Notes', quote: null })
    return window.mail.send(draft.id)
  })
  expect(sent).toBeGreaterThan(0)
  expect(await page.evaluate(() => window.mail.settings().then((s) => s.undoSeconds))).toBeLessThan(30)
  await expect.poll(() => smtp.sent.map((m) => m.to), { timeout: 30_000 }).toEqual([['sam@example.org', ME]])
})
