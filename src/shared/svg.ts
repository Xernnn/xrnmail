/**
 * SVG pictures in a message. One is a page of drawing orders rather than a picture: two thousand bytes
 * can ask for a shape a million times over, and drawing it holds the whole window still, with no way to
 * close the message. No mail service that matters sends or shows them, so a message's are taken out
 * (MailBody.tsx) and one fetched for a message is refused (guard.ts). A sender's logo, which is one,
 * is checked line by line instead (avatars.ts).
 */

/** An SVG written in the address itself. Chromium also takes the type from `data://image/svg+xml`,
 *  whatever stands before or after that "image"; nothing honest is written so. */
const INLINE = /data:\s*(?:image\/svg|\/\/)/i
const EVERY_INLINE = new RegExp(INLINE, 'gi')

/** Whether a picture's address holds an SVG. An address may have tabs and line breaks anywhere. */
export function inlineSvg(address: string): boolean {
  const type = address.slice(0, address.indexOf(',') + 1).replace(/[\0-\x20]/g, '')
  return /^data:/i.test(type) && INLINE.test(type)
}

/** CSS as a browser reads it: its escapes and the line breaks inside its strings gone. */
const unescaped = (css: string): string => css
  .replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|\r\n|([^]))/gi, (_whole, code?: string, letter?: string) => {
    if (!code) return letter && !/[\n\r\f]/.test(letter) ? letter : ''
    const point = parseInt(code, 16)
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '\ufffd'
  })
  .replace(/[\t\n\r\f]/g, '')

/** [css] with no SVG in any address. One hidden behind escapes takes the whole style with it: writing
 *  the CSS out again without them could make something of it that it wasn't. */
export function withoutSvg(css: string): string {
  const plain = css.replace(EVERY_INLINE, 'data:x')
  return INLINE.test(unescaped(plain)) ? '' : plain
}
