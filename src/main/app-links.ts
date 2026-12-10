import type { AppLink, ThreadRef } from '@shared/types'

/**
 * `xrnmail:` links, which a search outside the app (xrnhub's) opens a thread or a search with:
 *
 *     xrnmail://thread/<account>/<thread>
 *     xrnmail://search?q=<words>
 *
 * Any web page can open one too, so a link only ever shows something: a thread that's here, as a
 * click on its notice would, or the search box filled in. Nothing here writes, sends, moves or
 * deletes, and nothing is answered to whoever opened it. One that doesn't fit, or names a thread or an
 * account that isn't here, brings the window up and no more.
 */

const SCHEME = /^xrnmail:/i
/** The whole start of one, so there's no port and nobody's login before the first part. */
const FORMS = /^xrnmail:\/\/(thread|search)[/?]/
const MOST_LINK = 4000
const MOST_ACCOUNT = 320
const MOST_THREAD = 64
const MOST_WORDS = 200
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

/** The first `xrnmail:` link of a command line, whatever is in it. */
export const appLinkIn = (argv: string[]): string | undefined => argv.find((arg) => SCHEME.test(arg))

const part = (text: string, most: number): string | null => {
  try {
    const value = decodeURIComponent(text)
    return value && value.length <= most && !CONTROL.test(value) ? value : null
  } catch {
    return null // a stray percent sign
  }
}

/** What a link asks for, or null when it isn't one of the two. Whether the thread is here isn't known yet. */
export function readAppLink(link: string): AppLink | null {
  if (link.length > MOST_LINK) return null
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return null
  }
  if (!FORMS.test(url.href)) return null
  if (url.hostname === 'thread') {
    const [, account = '', thread = '', ...more] = url.pathname.split('/')
    const ref = { account: part(account, MOST_ACCOUNT), thread: part(thread, MOST_THREAD) }
    return ref.account && ref.thread && more.length === 0 ? { kind: 'thread', ref: ref as ThreadRef } : null
  }
  if (url.hostname === 'search' && (url.pathname === '' || url.pathname === '/')) {
    const text = (url.searchParams.get('q') ?? '').split(CONTROL).join(' ').trim()
    return text && text.length <= MOST_WORDS ? { kind: 'search', text } : null
  }
  return null
}

/** The link waiting for the window's page, the last one opened: the page takes it once it's up, or as
 *  it's told of it, so a link the app was started with isn't lost while the page loads. */
export class AppLinks {
  private waiting: AppLink | null = null

  /** [here] says whether a thread can be shown; [tell] tells the page there's a link to take. */
  constructor(private readonly here: (ref: ThreadRef) => boolean, private readonly tell: () => void) {}

  open(link: string): void {
    const asked = readAppLink(link)
    if (!asked || (asked.kind === 'thread' && !this.here(asked.ref))) return
    this.waiting = asked
    this.tell()
  }

  take(): AppLink | null {
    const link = this.waiting
    this.waiting = null
    return link
  }
}
