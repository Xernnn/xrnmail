import { useEffect, useState } from 'react'
import { plainName } from '@shared/names'
import { canOpenDirectly } from '@shared/openable'
import { looksHere } from '@shared/viewers'
import { problem } from './format'

/** How far along the files of a message are, from 0 to 1; null until any of it has come. Files kept
 *  on the laptop never say, as they're there at once. */
export function useFetching(message: number, on: boolean): number | null {
  const [share, setShare] = useState<number | null>(null)
  useEffect(() => {
    setShare(null)
    if (!on) return undefined
    // It never goes back: two fetches of one message could otherwise take turns.
    return window.mail.onFetching((id, got, size) => {
      if (id === message && size > 0 && got > 0) setShare((now) => Math.max(now ?? 0, Math.min(1, got / size)))
    })
  }, [message, on])
  return share
}

/** One of a message's files, pressed in the message or on its row in the list: a kind drawn here is
 *  looked at over the page, another goes to the app the system has for it, and what can't be opened is
 *  saved, to be opened from where it lands. */
export function useFile(
  file: { message: number; index: number; name: string },
  then: { look(): void; say(text: string): void; saved?(): void }
): { name: string; openable: boolean; busy: boolean; save(): void; open(): void } {
  const [busy, setBusy] = useState(false)
  const name = plainName(file.name)
  const openable = canOpenDirectly(name)
  const wait = (work: Promise<void>): void => {
    setBusy(true)
    work.catch((e: unknown) => then.say(problem(e))).finally(() => setBusy(false))
  }
  const save = (): void => wait(window.mail.saveAttachment(file.message, file.index).then((done) => {
    if (!done) return
    then.saved?.()
    then.say('Saved')
  }))
  const open = (): void => {
    if (!openable) save()
    else if (looksHere(name)) then.look()
    else wait(window.mail.openAttachment(file.message, file.index).then(() => undefined))
  }
  return { name, openable, busy, save, open }
}

export const percent = (share: number): number => Math.min(99, Math.floor(share * 100))
