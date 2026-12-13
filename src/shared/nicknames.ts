/**
 * Nicknames for accounts and folders: "Uni" for an address, "Bills" for a folder. Shared with the
 * phone (`accountNicknames` and `folderNicknames` in the shared document), and only ever shown: a
 * message's From name is the identity's, and the server's folder keeps its real name, which moves
 * and labels go by. The phone keeps them under the same keys (xrnmail-android `model/Names.kt`).
 */

/** The longest nickname kept: a word or two, as the sidebar and the phone's drawer have room for. */
export const NICKNAME_MOST = 40

/** What names a folder's nickname: the account, lower-cased, and the folder's real name as the store
 *  has it (its path, Gmail's label, or one of the special ones: `\Inbox`, `\Draft`, `\Sent`, `\All`,
 *  `\Archive`, `\Spam`, `\Trash`, as the phone names them too). */
export const folderKey = (account: string, label: string): string => `${account.toLowerCase()}\n${label}`

/** A nickname as it's kept: trimmed, runs of spaces made one, at most [NICKNAME_MOST] characters. */
export const cleanNickname = (nickname: string): string =>
  [...nickname.trim().replace(/\s+/g, ' ')].slice(0, NICKNAME_MOST).join('').trim()

/** [names] with [key]'s nickname set; a blank one takes it away, so the real name shows again. */
export function withNickname(names: Readonly<Record<string, string>>, key: string, nickname: string): Record<string, string> {
  const clean = cleanNickname(nickname)
  const { [key]: _gone, ...rest } = names
  return clean ? { ...rest, [key]: clean } : rest
}

/** A map of nicknames from anywhere (the page, the phone), cleaned: string keys and values only,
 *  blanks gone, at most [most] of them. [lower] lower-cases the keys, as account addresses are kept. */
export function cleanNicknames(value: unknown, lower: boolean, most = 2000): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, nickname] of Object.entries(value as Record<string, unknown>).slice(0, most)) {
    if (typeof nickname !== 'string' || !key || key.length > 1200) continue
    const clean = cleanNickname(nickname)
    if (clean) Object.defineProperty(out, lower ? key.toLowerCase() : key, { value: clean, enumerable: true, writable: true, configurable: true })
  }
  return out
}

interface Named {
  accountNicknames: Record<string, string>
  folderNicknames: Record<string, string>
}

const own = (names: Record<string, string> | undefined, key: string): string | undefined =>
  names && Object.hasOwn(names, key) ? names[key] : undefined

/** The account's nickname, or nothing while it has none. */
export const nicknameOf = (named: Named, email: string): string | undefined => own(named.accountNicknames, email.toLowerCase()) || undefined

/** An account as a list names it: its nickname, or its address. */
export const accountName = (named: Named, email: string): string => nicknameOf(named, email) ?? email

/** The folder's nickname, or nothing while it has none. */
export const folderNicknameOf = (named: Named, account: string, label: string): string | undefined =>
  own(named.folderNicknames, folderKey(account, label)) || undefined
