import { test } from '@playwright/test'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { FakeGmail, rawMail } from '../tests/fake-gmail'
import { pagePdf } from '../tests/files'
import { launch, signIn } from './app'

/** How long a file takes from the press to being on show, over a line as slow as a far VPN's:
 *  SPEED=1 npx playwright test speed. It prints figures and fails nothing. */
test.skip(!process.env['SPEED'], 'only when SPEED is set')

const ONE_WAY_MS = 150
const BYTES_A_SECOND = 2_000_000

/** A server reached over a slow line, once [slow] is on: everything arrives late, and no faster than the line. */
class FarGmail extends FakeGmail {
  slow = false
  private wire = createServer((near) => {
    const far = connect(this.port)
    const carry = (from: Socket, to: Socket): void => {
      let free = 0
      from.on('data', (part) => {
        const now = Date.now()
        if (this.slow) free = Math.max(free, now) + (part.length / BYTES_A_SECOND) * 1000
        setTimeout(() => { if (!to.destroyed) to.write(part) }, this.slow ? free - now + ONE_WAY_MS : 0)
      })
      from.on('close', () => setTimeout(() => to.destroy(), ONE_WAY_MS))
      from.on('error', () => undefined)
    }
    carry(near, far)
    carry(far, near)
  })
  private port = 0

  override async listen(): Promise<number> {
    this.port = await super.listen()
    return new Promise((resolve) => this.wire.listen(0, '127.0.0.1', () => resolve((this.wire.address() as AddressInfo).port)))
  }

  override async stop(): Promise<void> {
    this.wire.close()
    await super.stop()
  }
}

for (const megabytes of [0.5, 2.5, 8]) {
  test(`a ${megabytes} MB PDF`, async () => {
    const gmail = new FarGmail()
    const body = Buffer.concat([pagePdf(['A page']), Buffer.alloc(megabytes * 1024 * 1024, '%')])
    gmail.add(rawMail({ subject: 'Paper', attachment: { name: 'paper.pdf', type: 'application/pdf', body } }), { arrived: new Date(Date.now() - 3_600_000) })
    const run = await launch({ gmail })
    const { page } = run
    await signIn(run)
    const row = page.locator('.threads').getByText('Paper', { exact: true })
    await row.waitFor()
    await page.waitForTimeout(2500) // the pass ends, and whatever follows it
    gmail.slow = true
    await row.click()
    const file = page.getByRole('button', { name: /^paper\.pdf/ })
    await file.waitFor()
    const times: number[] = []
    for (let i = 0; i < 3; i++) {
      const start = Date.now()
      await file.click()
      await run.app.evaluate(async ({ webContents, BrowserWindow }) => {
        for (;;) {
          const shown = webContents.getAllWebContents().find((c) => c.getURL().startsWith('xrnlook:') && !c.isLoading())
          const host = BrowserWindow.getAllWindows().find((w) => w.isVisible() && w.contentView.children.some((v) => 'webContents' in v && (v as Electron.WebContentsView).webContents === shown && v.getVisible()))
          if (shown && host) return
          await new Promise((resolve) => setTimeout(resolve, 5))
        }
      })
      times.push(Date.now() - start)
      await run.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().startsWith('xrnlook:'))?.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }))
      await page.waitForTimeout(400)
    }
    console.log(`${megabytes} MB: ${times.join(', ')} ms`)
    await run.stop()
  })
}
