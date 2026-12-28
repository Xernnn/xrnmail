import { expect, test, type Page } from '@playwright/test'
import { rawMail } from '../tests/fake-gmail'
import { launch, signIn, type Running } from './app'

const earlier = (hours: number): Date => new Date(Date.now() - hours * 3_600_000)

let run: Running

test.afterEach(async () => run?.stop())

const heightOf = (page: Page): Promise<number> => page.locator('.body-frame').evaluate((frame) => (frame as HTMLElement).offsetHeight)

/** The frame's height twice, long enough apart that one growing with each picture drawn would show it. */
async function heights(page: Page): Promise<[number, number]> {
  await page.waitForTimeout(1500)
  const first = await heightOf(page)
  await page.waitForTimeout(1500)
  return [first, await heightOf(page)]
}

test('a message as tall as its window is given one height, and does not grow for as long as it is open', async () => {
  run = await launch({ size: [1400, 900] })
  const { page, gmail } = run
  gmail.add(rawMail({ subject: 'Welcome aboard', html: '<div style="min-height:100vh;background:#f6f6f6"><p>Good to have you.</p></div>' }), { arrived: earlier(2), thread: 77n })
  gmail.add(rawMail({ subject: 'Your receipt', html: '<style>html,body{height:100%}table{height:100%}</style><table width="100%"><tr><td>Thank you.</td></tr></table><p>Questions? Write to us.</p>' }), { arrived: earlier(3), thread: 88n })
  await signIn(run)

  await page.locator('.threads').getByText('Welcome aboard').click()
  await expect(page.frameLocator('.body-frame').getByText('Good to have you.')).toBeVisible()
  const [first, then] = await heights(page)
  expect(then).toBe(first)
  expect(first).toBeLessThan(1000)

  await page.locator('.threads').getByText('Your receipt').click()
  await expect(page.frameLocator('.body-frame').getByText('Thank you.')).toBeVisible()
  const [once, later] = await heights(page)
  expect(later).toBe(once)
  expect(once).toBeLessThan(1000)
  // What's under a table as tall as the frame can still be reached.
  await page.frameLocator('.body-frame').getByText('Questions? Write to us.').scrollIntoViewIfNeeded()
  await expect(page.frameLocator('.body-frame').getByText('Questions? Write to us.')).toBeInViewport()
})

test('a link drawn on a part of a picture opens, as any link does', async () => {
  run = await launch({ size: [1400, 900] })
  const { page, gmail } = run
  const picture = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='
  gmail.add(rawMail({
    subject: 'The spring sale',
    html: `<table width="400"><tr><td><img src="${picture}" width="400" height="200" usemap="#parts" alt="Sale"><map name="parts"><area shape="rect" coords="0,0,200,200" href="https://shop.example/shoes"><area shape="rect" coords="200,0,400,200" href="https://shop.example/hats"></map></td></tr></table>`
  }), { arrived: earlier(2), thread: 77n })
  await signIn(run)
  await page.locator('.threads').getByText('The spring sale').click()
  const image = page.frameLocator('.body-frame').locator('img')
  await expect(image).toBeVisible()
  await image.click({ position: { x: 300, y: 100 }, force: true })
  await expect.poll(() => run.opened()).toEqual(['https://shop.example/hats'])
})
