import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

const shown = vi.hoisted(() => [] as { title: string; body: string }[])
const menu = vi.hoisted(() => [] as { label?: string; role?: string; type?: string; click?: () => void }[])
const opened = vi.hoisted(() => [] as string[])

vi.mock('electron', () => ({
  Menu: { buildFromTemplate: (items: typeof menu) => (menu.splice(0, menu.length, ...items), { popup: () => undefined }) },
  shell: { openExternal: async (url: string) => void opened.push(url) },
  Notification: class {
    static isSupported(): boolean {
      return true
    }
    constructor(private options: { title: string; body: string }) {}
    on(): void {}
    show(): void {
      shown.push(this.options)
    }
  }
}))

const { addContextMenu, notify, ownCommand } = await import('@main/desktop')

const platform = process.platform
const on = (name: string): void => void Object.defineProperty(process, 'platform', { value: name })

afterEach(() => {
  on(platform)
  shown.length = 0
  menu.length = 0
  opened.length = 0
})

describe('the right-click menu on a link in mail', () => {
  const over = (linkURL: string, linkText: string): (string | undefined)[] => {
    const contents = new EventEmitter()
    addContextMenu(contents as unknown as WebContents)
    contents.emit('context-menu', {}, { linkURL, linkText, misspelledWord: '', isEditable: false, selectionText: '', editFlags: {} })
    return menu.map((item) => item.label)
  }

  // A click on such a link asks first; from here it opened as any other, with nothing said.
  it('names where a link goes when its words name another place', () => {
    expect(over('https://evil.example/login', 'https://paypal.com/login')).toEqual(['Go to evil.example', 'Copy Link'])
    menu[0]?.click?.()
    expect(opened).toEqual(['https://evil.example/login'])
    expect(over('https://paypal.com@evil.example/', 'Sign in')[0]).toBe('Go to evil.example')
  })

  it('opens any other as it always did, and only copies what may not be opened', () => {
    expect(over('https://links.shop.example/click', 'shop.example')).toEqual(['Open Link', 'Copy Link'])
    expect(over('file:///etc/passwd', 'Open')).toEqual(['Copy Link'])
  })
})

// Every command from the menu went to the main window: Ctrl+P in a thread's own window printed the
// main window, and F1 showed the keys there.
describe('the menu in a window of its own', () => {
  it('prints and shows the keys there, and leaves writing, Settings and search to the main window', () => {
    expect(['print', 'help'].every((c) => ownCommand(c as never))).toBe(true)
    expect(['compose', 'settings', 'about', 'search', 'summary'].some((c) => ownCommand(c as never))).toBe(false)
  })
})

describe('a notification', () => {
  const subject = '<b>You won</b> & <a href="https://claim.example/">claim it</a>'

  // A Linux notification server may read the body as markup, and some (mako, Quickshell's) do, links
  // and all, so a subject could style itself or turn into a link in the notice.
  it('shows the subject as the words it is, on Linux', () => {
    on('linux')
    notify(1, { from: 'Ada <ada@example.com>', subject }, () => undefined)
    expect(shown).toEqual([{ title: 'Ada <ada@example.com>', body: '&lt;b&gt;You won&lt;/b&gt; &amp; &lt;a href="https://claim.example/"&gt;claim it&lt;/a&gt;', icon: expect.any(String) }])
  })

  it('leaves it as it is where a body is never markup', () => {
    on('darwin')
    notify(1, { from: 'Ada', subject }, () => undefined)
    expect(shown[0]?.body).toBe(subject)
  })

  it('makes no sound when it should be quiet, and is as it always was otherwise', () => {
    notify(2, undefined, () => undefined, true)
    notify(2, undefined, () => undefined)
    expect(shown[0]).toMatchObject({ body: '2 new messages', silent: true, urgency: 'low' })
    expect(shown[1]).not.toHaveProperty('silent')
  })
})
