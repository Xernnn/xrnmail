/**
 * The sign-in code a message carries, or null. Two things follow from one: the mail is delivered at
 * once (`batches.ts`), and its notice has the code on a button. So it's strict: a voucher let through
 * as a code is worse than a code that waits. It takes both a phrase that names one (a verification
 * code, a mã xác minh, a 認証コード) and a number that phrase leads to, never a number that only shares
 * the message with it. The phone's (xrnmail-android `domain/Codes.kt`) has the same rules, and both
 * test suites hold the same samples (`tests/sign-in-code-cases.json`), so change them together.
 * A code is never logged.
 *
 * Every pattern reads the message with its Latin letters plain and small and its white space a single
 * space or line break, so "Mã xác minh" is `ma xac minh` here.
 */

/** How far into a message a code is looked for. */
const READ = 10_000
/** How far a number may be from the phrase that leads to it. */
const REACH = 160

const LINK = /https?:\/\/\S{1,2000}|www\.\S{1,2000}|\S{1,100}@\S{1,200}/gi
const INVISIBLE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g
/** Plain text's bold: *123456*. A card's ****1234 isn't. */
const BOLD = /(?<!\*)\*{1,2}([^*\n]{1,40})\*{1,2}(?!\*)/g
/** Where what's quoted starts: a reply that quotes a code isn't one. */
const QUOTED = /^(?:on [^\n]{1,300} wrote:|-{2,} ?original message)/i

const IN = '(?:sign(?:ing)?[ -]?in|log(?:ging)?[ -]?(?:in|on))'
/** What a code is asked for: "to sign in", "to verify your email". */
const PURPOSE = `(?:(?:finish|complete|continue|securely|help(?: us)?) ){0,2}(?:${IN}|(?:verify|confirm|authenticate) (?:(?:your|this|the) (?:new )?(?:e-?mail|identity|account|address|device|${IN})|it's you))`

/** Names a sign-in code by itself. */
const STRONG = new RegExp(
  `(?<![a-z])(?:(?:verification|security|authentication|${IN}|one[- ]time|single[- ]use|two[- ]factor|(?:2|two)[- ]step|2fa|mfa)` +
  '(?: (?:verification|security|authentication|login))? (?:code|passcode|pin)(?!s?[a-z])|one[- ]time password(?![a-z])|otp(?![a-z])' +
  '|ma (?:so )?(?:xac (?:minh|thuc)|otp|dang nhap)(?![a-z])(?: otp(?![a-z]))?)' +
  '|(?:認証|検証|ログイン)用?コード|認証番号|ワンタイム(?:パスワード|コード)', 'g')
/** Names one too, but a booking's or an order's is called the same. */
const CONFIRMATION = /(?<![a-z])(?:confirmation code(?![a-z])|ma xac nhan(?![a-z]))|確認コード/g
const BOOKED = /(?<![a-z])(?:flight|booking|booked|reservation|itinerary|hotel|check[- ]?in|your (?:stay|trip)|order|ticket|appointment|delivery|dat (?:cho|phong|ve|ban|hang|lich)|chuyen bay|khach san|don hang|giao hang)(?![a-z])|予約|注文|配送|搭乗|宿泊/
/** "Code" alone, with signing in said in the same breath: "enter this code to log in". */
const WEAK = new RegExp(
  `(?<![a-z])(?:code(?: is)?(?:[ ,:]{1,2}[^ ,:.!?\\n]{1,20}){0,6} to ${PURPOSE}` +
  `|to ${PURPOSE}[^.!?\\n]{0,80}(?:use|enter|type)[^.!?\\n]{0,30} code(?![a-z])|code for (?:signing|logging) (?:in|on))(?![a-z])`, 'g')
const PROMOTION = /(?<![a-z])(?:discount|promo(?:tion)?|voucher|coupon|checkout|free (?:shipping|delivery)|gift card|giam gia|khuyen mai|uu dai)(?![a-z])|% ?(?:off|discount)|クーポン|割引/

/** A code for something else, named straight before the phrase: "voucher code to log in". */
const OTHERS_CODE = /(?<![a-z])(?:promo|promotion|discount|voucher|coupon|gift|offer|referral|invite|invitation|order|booking|reservation|tracking|invoice|post|postal|zip|area|country|dial(?:ling)?|qr|bar|source|access|approval|product|item|reference|activation|license|licence|meeting|dress|error|status|pickup|collection)[ -]$|(?:予約|注文|配送|クーポン)$/
/** The sentence says not to share it, or that it wasn't asked for: no code follows. */
const REFUSED = /(?<![a-z])(?:never|not|ignore|without|khong|dung)(?![a-z])|n't(?![a-z])/

/** Between the phrase and a number, these say the number is theirs. */
const NOT_ITS = /(?<![a-z])(?:(?<!in )orders?|invoices?|bookings?|reservations?|tracking|parcels?|shipments?|reference|ref|receipts?|vouchers?|coupons?|promo|discount|postcode|postal|zip|call|hotline|tel|sent to your (?:phone|mobile)|was used|don hang|hoa don|van don|giam gia|khuyen mai|dat cho|dat phong|tong dai|goi|buu chinh)(?![a-z])|注文|予約|追跡|伝票|請求|郵便|電話|クーポン|割引|教え/
/** Straight before a number, these say what it is instead: "Member no: 12345678". */
const LABELLED = /(?<![a-z])(?:number|no|nr|id|total|amount|balance|price|cost|paid|due|year|since|until|expires|date|time|at|on|by|ending(?: in)?|usd|aud|eur|gbp|vnd|jpy|rs|so|so du|so tien|tong|ngay|luc|nam)[ .:=#\n]{0,4}$|番号[ :\n]{0,3}$|[$€£¥₫#+/]$/
/** Straight after one: an amount of something. */
const COUNTED = /^ ?(?:%|[$€£¥₫]|(?:vnd|dong|usd|aud|eur|gbp|jpy|yen|dollars?|euros?|points?|people|items?|minutes?|mins?|hours?|days?|years?|phut|gio|ngay|nam|km|kg|gb|mb)(?![a-z])|円|年|分|時間|日|ポイント|名|件)/

const DIGITS = /(?:g-)?(?:[0-9]{3}[ -][0-9]{3}|[0-9]{4,8})(?![0-9])/g
const MIXED = /[A-Z0-9]{5,8}/g
/** Neither side may touch what makes a longer number, a word, an amount, a date or a time of it. */
const JOINED_BEFORE = /(?:[a-z0-9.,/+*#$€£¥₫%&_@~-]|[0-9][ :])$/
const JOINED_AFTER = /^(?:[a-z0-9/$€£¥₫%*_@#]|[.,:][0-9]|[ -][0-9]|-[a-z])/
const YEAR = /^(?:19|20)[0-9]{2}$/
const DATE = /^(?:(?:19|20)[0-9]{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])|(?:0[1-9]|[12][0-9]|3[01])(?:0[1-9]|1[0-2])(?:19|20)[0-9]{2})$/

/** "code is 1234", "code: 1234", "code 1234", or on the line under it. */
const STRAIGHT_AFTER = /^(?: (?:is|la|cua (?:ban|quy khach)(?: la)?)|は)?[ :=\n("'「【[-]{0,6}$/
/** What a number is led to by, further on in the sentence. */
const LED = /(?:(?<![a-z])(?:is|la)|は|[:=])[ :("'「【[]{0,4}$/
const SENTENCE_END = /[.!?] |[。！？\n]/
const LINE_BEFORE = /(?:^|\n)[ ("'「【[<]{0,3}$/
const LINE_AFTER = /^[ )"'」】\].>]{0,3}(?:\n|$)/
/** After its line has ended and another sentence too, a number on a line of its own could be a
 *  postcode: something has to say the code is there. */
const POINTED_TO = /(?<![a-z])(?:enter|use|type|copy|paste|here|below|following|nhap|sau day|duoi day|ben duoi)(?![a-z])|以下|下記|入力/
/** "1234 is your … code". */
const NAMED_AFTER = /^[)"'」】\]]?(?: is| as| la|は|が)[^.!?。\n0-9]{0,60}$/
/** "1234 - your … code", which has to open its line: "Webinar 1234 - your login code follows". */
const DASHED_AFTER = /^[)"'」】\]]? ?[-–—:] ?(?:your|the|ma)(?![a-z])[^.!?。\n0-9]{0,60}$/
const NEXT_LINE = /^[ )"'」】\].>]{0,3}\n[^.!?。\n0-9]{0,80}$/
const TOLD_TO = /(?<![a-z])(?:use|enter|type|nhap) $/
const TO_SIGN_IN = new RegExp(`^ (?:to ${PURPOSE}|de (?:xac (?:minh|thuc)|dang nhap))(?![a-z])`)

interface Phrase {
  from: number
  to: number
  /** Whether letters among the digits can follow it. */
  mixed: boolean
}

/** What of a message is read: its words, without links and what it quotes, evenly spaced. */
function wordsOf(subject: string, text: string): string {
  const kept: string[] = []
  for (const line of text.slice(0, READ).split(/\r\n|\r|\n/)) {
    const bare = line.trim()
    if (bare.startsWith('>')) continue
    if (QUOTED.test(bare)) break
    kept.push(line)
  }
  return `${subject.slice(0, 500)}\n${kept.join('\n')}`.normalize('NFC')
    // Full-width figures and letters are figures and letters.
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(INVISIBLE, '').replace(LINK, ' ').replace(BOLD, '$1').replace(/[’‘]/g, "'")
    .replace(/[^\S\n]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim()
}

/** [words] with each Latin letter as its plain small one, the same length, so places in one are
 *  places in the other. Japanese is left alone: ド without its mark is another letter. */
const plainly = (words: string): string => words.replace(/[\u00C0-\u024F\u1E00-\u1EFF]/g, (c) =>
  (c === 'đ' || c === 'Đ' ? 'd' : c.normalize('NFD').charAt(0))).replace(/[A-Z]/g, (c) => c.toLowerCase())

export function signInCode(subject: string, text: string): string | null {
  const words = wordsOf(subject, text)
  const plain = plainly(words)
  const phrases = phrasesIn(plain)
  for (const match of plain.matchAll(DIGITS)) {
    const from = match.index
    const code = match[0].replace(/[^0-9]/g, '')
    if (YEAR.test(code) || DATE.test(code)) continue
    if (standsAlone(plain, from, from + match[0].length) && isLedTo(plain, from, from + match[0].length, phrases)) return code
  }
  for (const match of words.matchAll(MIXED)) {
    const from = match.index
    const code = match[0]
    if (!/[A-Z]/.test(code) || !/[0-9]/.test(code) || !standsAlone(plain, from, from + code.length)) continue
    if (phrases.some((p) => p.mixed && p.to <= from && from - p.to <= REACH && STRAIGHT_AFTER.test(plain.slice(p.to, from)))) return code
  }
  return null
}

/** Every phrase in [plain] that a code may go with, in order. */
function phrasesIn(plain: string): Phrase[] {
  const found: Phrase[] = []
  const add = (pattern: RegExp, mixed: boolean): void => {
    for (const match of plain.matchAll(pattern)) {
      const from = match.index
      if (OTHERS_CODE.test(plain.slice(Math.max(0, from - 20), from))) continue
      const before = plain.slice(Math.max(0, from - REACH), from)
      if (REFUSED.test(before.slice(sentenceStart(before)))) continue
      found.push({ from, to: from + match[0].length, mixed })
    }
  }
  add(STRONG, true)
  if (!BOOKED.test(plain)) add(CONFIRMATION, true)
  if (!PROMOTION.test(plain)) add(WEAK, false)
  return found
}

/** Where the last sentence of [text] starts. */
function sentenceStart(text: string): number {
  let start = 0
  for (const end of text.matchAll(new RegExp(SENTENCE_END, 'g'))) start = end.index + end[0].length
  return start
}

const standsAlone = (plain: string, from: number, to: number): boolean => {
  const after = plain.slice(to, to + 20)
  return !JOINED_BEFORE.test(plain.slice(Math.max(0, from - 2), from)) && !JOINED_AFTER.test(after) && !COUNTED.test(after)
}

/** Whether the number at [from] is the one a phrase is about. */
function isLedTo(plain: string, from: number, to: number, phrases: Phrase[]): boolean {
  const close = plain.slice(Math.max(0, from - 30), from)
  if (LABELLED.test(close)) return false
  const line = close.slice(close.lastIndexOf('\n') + 1)
  const opens = LINE_BEFORE.test(plain.slice(Math.max(0, from - 5), from))
  const alone = opens && LINE_AFTER.test(plain.slice(to, to + 5))
  if (!NOT_ITS.test(line) && TOLD_TO.test(line) && TO_SIGN_IN.test(plain.slice(to, to + 80)) && !PROMOTION.test(plain)) return true
  return phrases.some((p) => {
    // The phrase can hold the number itself: "code 1234 to sign in".
    if (p.from < from && p.to > to) return !NOT_ITS.test(plain.slice(p.from, from)) && /code(?: is)?[ :]{1,2}$/.test(plain.slice(p.from, from))
    if (p.to <= from) {
      const gap = plain.slice(p.to, from)
      if (gap.length > REACH || NOT_ITS.test(gap)) return false
      if (alone) return !/[.!?。！？]/.test(gap) || POINTED_TO.test(plain.slice(Math.max(0, p.from - 40), from))
      return STRAIGHT_AFTER.test(gap) || (LED.test(gap) && !SENTENCE_END.test(gap))
    }
    if (p.from < to || p.from - to > REACH || NOT_ITS.test(line)) return false
    const gap = plain.slice(to, p.from)
    return NAMED_AFTER.test(gap) || (opens && DASHED_AFTER.test(gap)) || (alone && !NOT_ITS.test(close) && NEXT_LINE.test(gap))
  })
}
