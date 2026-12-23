/**
 * Whether the words of a message say a file comes with it, in English or Vietnamese, for asking
 * before one goes without. The phone has the same rules (`domain/Attached.kt`), held to the same
 * samples: change both together.
 */

/** As matching sees them: lower case, without accents, đ as d, and one kind of apostrophe. */
const fold = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/đ/g, 'd').replace(/[\u2018\u2019\u02bc]/g, "'")

const REPLY = /^ *(?:re|fwd?|tl|tra loi|chuyen tiep) *:/
const DIVIDER = /^ *-{3,}[^-]*(?:message|tin nhan|thu)[^-]*-{3,} *$/
const WROTE = /(?:wrote|da viet) *: *$/

/** What was typed: not what's quoted, forwarded, or signed. [folded] is folded already. */
function typed(folded: string): string[] {
  const lines = folded.replace(/\r\n?/g, '\n').split('\n')
  const own: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').replace(/\u00a0/g, ' ')
    if (/^-- ?$/.test(line) || DIVIDER.test(line)) break
    // "On Tuesday, Mai wrote:", which a mail app may have broken over two lines.
    if (/^ *(?:on|vao|luc|ngay) /.test(line) && (WROTE.test(line) || WROTE.test(lines[i + 1] ?? ''))) break
    if (/^ *>/.test(line)) continue
    own.push(line)
  }
  return own
}

/** A word before "attached" that turns it round: no file attached, haven't attached it. */
const NOT = / (?:no|not|never|none|nothing|without|cannot|dont|didnt|cant|[a-z]+n't)(?: [a-z0-9']+){0,3} $/
/** Someone else's file: you attached, your attached list, thanks for the attached. */
const THEIRS =
  / (?:(?:you|they|he|she|who)(?:'ve|'d|'re)?(?: (?:have|had|has|already|just|also|only))*|your|(?:got|received|opened|read|saw)(?: [a-z0-9']+){0,2}|(?:thanks|thank you) for(?: [a-z0-9']+){0,3}) $/
/** Asked of someone: please send it as an attachment. */
const ASKED = / (?:please|pls|kindly|(?:can|could|would|will) you)(?: [a-z0-9']+){0,2} (?:re)?(?:send|attach|add|upload|forward|share|include) /
const TO_OTHER = /^ to (?!(?:this|the|my) (?:e?mail|e mail|message|note|letter) )/
const THEY_SENT = /^ (?:that |which )?(?:you|they|he|she) (?:have |had |just )?(?:sent|shared|attached|mentioned|forwarded|added|gave) /
/** Only "attach" said of oneself is a file on its way: I'll attach, forgot to attach. */
const MINE = / (?:i|i'll|i will|we|we'll|we will|let me|(?:forgot|wanted|meant) to)(?: (?:also|just|now))? $/

const KHONG = / (?:khong|chua|dung|chang)(?: (?:co|can|the|phai|duoc|thay|nhan|bi|tep|file|tap|tin|anh|gi|kem))* $/
const CUA_HO = / (?:cam on|nhan duoc|da nhan|da xem|da doc)(?: [a-z0-9']+){0,3} $/
const NHO = / (?:vui long|lam on|hay|nho|nho ban) $/
const BAN_GUI = /^ (?:giup|dum|cho minh|cho toi|cua ban|(?:ma )?ban (?:da |vua )?gui) /

/** Whether [clause], a few words between commas, says a file is with it. */
function says(clause: string): boolean {
  const words = clause.match(/[a-z0-9']+/g) ?? []
  return words.some((word, i) => {
    const near = (from: number, to: number): string => ` ${words.slice(Math.max(0, from), to).join(' ')} `
    if (word === 'dinh' && words[i + 1] === 'kem') {
      const before = near(i - 8, i)
      return !KHONG.test(before) && !CUA_HO.test(before) && !NHO.test(before) && !BAN_GUI.test(near(i + 2, i + 6))
    }
    if (!/^attach(?:ed|ing|ments?)?$/.test(word)) return false
    const before = near(i - 8, i)
    const after = near(i + 1, i + 6)
    if (NOT.test(before) || THEIRS.test(before) || ASKED.test(before)) return false
    if (word === 'attach') return MINE.test(before)
    if (word === 'attaching') return !/ (?:by|for|before|when|while) $/.test(before)
    if (word === 'attached') return !TO_OTHER.test(after)
    return !THEY_SENT.test(after)
  })
}

/** Whether a message says it has a file with it. An answer's subject is the other person's. */
export function saysAttached(subject: string, text: string): boolean {
  const about = fold(subject)
  const lines = typed(fold(text))
  if (!REPLY.test(about)) lines.unshift(about)
  return lines.some((line) => line.split(/[.,;:!?()]| (?:but|so|because|and|nhung|nen|va) /).some(says))
}
