/** An address's @domain, lower-cased, as the blocked list takes a whole domain; null without one. */
export function domainOf(address: string): string | null {
  const at = address.trim().toLowerCase().lastIndexOf('@')
  const domain = at < 0 ? '' : address.trim().toLowerCase().slice(at + 1)
  return domain && domain.includes('.') && !domain.startsWith('.') ? `@${domain}` : null
}

/**
 * Block @domain beside Block, as the phone offers it: every sender at the address's domain, and not
 * its subdomains, which the blocked list names only when written. Unblock @domain where that domain
 * itself is blocked. Never the domain one of [own] is at, which would take your own mail and everyone
 * you share a mail service with. In Trash or Spam ([bins]) only Unblock. Null: nothing to offer.
 */
export function domainBlock(address: string, own: readonly string[], blocked: readonly string[], bins: boolean): { domain: string; blocked: boolean } | null {
  const domain = domainOf(address)
  if (!domain) return null
  if (own.some((mine) => mine.trim().toLowerCase() === address.trim().toLowerCase() || mine.trim().toLowerCase().endsWith(domain))) return null
  if (blocked.some((b) => b.trim().toLowerCase() === domain)) return { domain, blocked: true }
  return bins ? null : { domain, blocked: false }
}
