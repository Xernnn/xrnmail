import { createServer, type Server, type Socket } from 'node:net'

/**
 * A small IMAP server, so the real client library runs against something real over a real socket.
 * By default it speaks Gmail's dialect: everything in All Mail, with labels, and Trash, Spam and Drafts apart.
 * With `plain` it's any other mail service: real folders, and none of Gmail's extensions. The options
 * below turn off what servers differ on. `commands` keeps everything it was sent, which is how the
 * tests prove xrnmail never asks for a change.
 */

export interface FakeOptions {
  /** Not Gmail: folders, no labels, no threads. */
  plain?: boolean
  /** Extra folders on a plain server. */
  folders?: string[]
  /** RFC 6851. Without it the client copies and deletes. */
  move?: boolean
  /** RFC 4315. Without it a move doesn't say what the new UIDs are. */
  uidplus?: boolean
  /** RFC 7162. Without it there's no asking what changed. */
  condstore?: boolean
  /** RFC 2177. False: it doesn't have it; "refused": it says it has, and answers NO. */
  idle?: false | 'refused'
  /** No Archive folder, so the first thing archived has to make one. */
  noArchiveFolder?: boolean
  /** Takes a token instead of a password. */
  token?: string
  /** Refuses a longer command line, as servers do. RFC 7162 asks clients to stay under 8192 octets. */
  maxLine?: number
  /** A far or slow server: a message's bytes go out this many at a time, this many ms apart. */
  trickle?: { bytes: number; ms: number }
}

export interface FakeBox {
  path: string
  flag: string
  uidValidity: number
  nextUid: number
  mails: FakeMail[]
}

export interface FakeMail {
  uid: number
  raw: Buffer
  arrived: Date
  labels: string[]
  flags: string[]
  thread: bigint
  gmailId: bigint
  modseq: number
  /** On Gmail, a draft is in All Mail too, labelled \\Draft: its UID there, which goes when it does. */
  mirror?: number
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export const WRITE_COMMANDS = /^(SELECT|STORE|UID STORE|APPEND|COPY|UID COPY|MOVE|UID MOVE|EXPUNGE|UID EXPUNGE|DELETE|RENAME|CREATE|SUBSCRIBE|UNSUBSCRIBE)\b/

function imapDate(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  const offset = -d.getTimezoneOffset()
  const sign = offset < 0 ? '-' : '+'
  const zone = `${sign}${pad(Math.floor(Math.abs(offset) / 60))}${pad(Math.abs(offset) % 60)}`
  return `${pad(d.getDate())}-${MONTHS[d.getMonth()]}-${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${zone}`
}

function parseSearchDate(text: string): Date {
  const [day, month, year] = text.split('-')
  return new Date(Number(year), MONTHS.indexOf(month ?? ''), Number(day))
}

function inRange(uid: number, range: string, top: number): boolean {
  return range.split(',').some((part) => {
    const [lo, hi] = part.split(':')
    const start = lo === '*' ? top : Number(lo)
    if (hi === undefined) return uid === start
    const end = hi === '*' ? top : Number(hi)
    return uid >= Math.min(start, end) && uid <= Math.max(start, end)
  })
}

const quoted = (label: string): string => `"${label.replace(/\\/g, '\\\\')}"`
const bare = (label: string): string => (label.startsWith('\\') ? label : quoted(label))

export class FakeGmail {
  commands: string[] = []
  boxes: FakeBox[] = []
  modseq = 100
  secret = 'abcdabcdabcdabcd'
  allMail = '[Gmail]/All Mail'
  hasAllMail = true
  dropNextConnection = false
  /** Answers LOGIN with this, a busy server's NO say, whatever the password. */
  loginAnswer: string | null = null
  /** The most connections open at once, since it was last set. */
  most = 0
  /** Answer NO to anything that would change the mailbox. */
  refuseWrites = false
  /** Take a connection and say nothing on it, not even hello, as a server that has stopped answering. */
  silent = false
  /** Commands taken and never answered, as a server that goes quiet partway through. */
  stall: RegExp | null = null
  /** Commands taken and only acted on once [release] is called, as a server slow to answer. */
  hold: RegExp | null = null
  readonly holding: (() => void)[] = []
  /** Folders whose SEARCH is answered NO, as Gmail does when it's short of time. */
  refuseSearch = new Set<string>()
  /** Folders, by the name they're asked for by, that won't be opened just now. */
  refuseOpen = new Set<string>()
  /** What was moved out of All Mail, by the folder it went to. */
  moved: { uid: number; to: string }[] = []
  /** Gmail's documentation shows \\Inbox bare, and real sessions show it quoted. */
  bareLabels = false
  /** What the server thinks the time is, for mail it files itself. */
  now: () => Date = () => new Date()
  /** Gmail's own labels, which it lists as folders with nothing special about them. */
  labels: string[] = []
  options: FakeOptions
  private nextThread = 1n
  private server: Server | null = null
  /** Says nothing of what happens to connections waiting in IDLE, as when they have died unseen. */
  deaf = false
  private idlers = new Set<Socket>()
  private sockets = new Set<Socket>()

  constructor(options: FakeOptions = {}) {
    this.options = options
    const box = (path: string, flag = ''): FakeBox => ({ path, flag, uidValidity: 1, nextUid: 1, mails: [] })
    this.boxes = options.plain
      ? [
          box('INBOX'), box('Sent', '\\Sent'), box('Trash', '\\Trash'), box('Junk', '\\Junk'), box('Drafts', '\\Drafts'),
          ...(options.noArchiveFolder ? [] : [box('Archive', '\\Archive')]),
          ...(options.folders ?? []).map((path) => box(path))
        ]
      : [box('[Gmail]/All Mail', '\\All'), box('[Gmail]/Trash', '\\Trash'), box('[Gmail]/Spam', '\\Junk'), box('[Gmail]/Drafts', '\\Drafts')]
  }

  private get home(): FakeBox {
    return this.boxes[0] as FakeBox
  }

  /** All Mail on Gmail, the inbox anywhere else. */
  get mails(): FakeMail[] {
    return this.home.mails
  }

  set mails(mails: FakeMail[]) {
    this.home.mails = mails
  }

  get uidValidity(): number {
    return this.home.uidValidity
  }

  set uidValidity(value: number) {
    this.home.uidValidity = value
  }

  /** Where drafts are kept: [Gmail]/Drafts, or Drafts. */
  get draftBox(): FakeBox {
    return (this.boxes.find((b) => b.flag === '\\Drafts') ?? this.box('Drafts'))
  }

  /** As another device saving a draft. */
  draft(raw: string | Buffer, options: Partial<Pick<FakeMail, 'arrived' | 'thread'>> = {}): number {
    return this.add(raw, { ...options, box: this.draftBox.path, flags: ['\\Draft', '\\Seen'] })
  }

  /** The drafts kept on the server now, as their text. */
  drafts(): string[] {
    return this.draftBox.mails.map((m) => m.raw.toString('utf8'))
  }

  box(path: string): FakeBox {
    const found = this.boxes.find((b) => b.path === path)
    if (!found) throw new Error(`no folder ${path}`)
    return found
  }

  async listen(): Promise<number> {
    this.server = createServer((socket) => this.serve(socket))
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve))
    const address = this.server.address()
    if (typeof address === 'string' || !address) throw new Error('no port')
    return address.port
  }

  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy()
    await new Promise<void>((resolve) => this.server?.close(() => resolve()))
  }

  add(raw: string | Buffer, options: Partial<Pick<FakeMail, 'arrived' | 'labels' | 'flags' | 'thread'>> & { box?: string } = {}): number {
    const box = options.box ? this.box(options.box) : this.home
    const uid = box.nextUid++
    this.modseq++
    box.mails.push({
      uid,
      raw: Buffer.isBuffer(raw) ? raw : Buffer.from(raw.replace(/\r?\n/g, '\r\n')),
      arrived: options.arrived ?? this.now(),
      labels: options.labels ?? (options.box ? [] : ['\\Inbox']),
      flags: options.flags ?? [],
      thread: options.thread ?? 7_000_000_000_000_000_000n + this.nextThread,
      gmailId: 6_000_000_000_000_000_000n + this.nextThread++,
      modseq: this.modseq
    })
    this.tellIdlers(box, `* ${box.mails.length} EXISTS`)
    if (!this.options.plain && box.flag === '\\Drafts') {
      const saved = box.mails.at(-1) as FakeMail
      saved.mirror = this.add(saved.raw, { arrived: saved.arrived, labels: ['\\Draft'], flags: saved.flags, thread: saved.thread })
    }
    return uid
  }

  /** A mail leaving its folder takes its All Mail copy with it, as a Gmail draft does. */
  private gone(mail: FakeMail): void {
    if (mail.mirror !== undefined) this.remove(mail.mirror)
  }

  /** As another device changing a message: whoever waits in IDLE on its folder hears the new flags. */
  change(uid: number, labels: string[], flags: string[] = [], path?: string): void {
    const box = path ? this.box(path) : this.home
    const index = box.mails.findIndex((m) => m.uid === uid)
    const mail = box.mails[index]
    if (!mail) throw new Error('no such mail')
    mail.labels = labels
    mail.flags = flags
    mail.modseq = ++this.modseq
    this.tellIdlers(box, `* ${index + 1} FETCH (UID ${mail.uid} FLAGS (${mail.flags.join(' ')}))`)
  }

  /** As another device archiving or deleting a message: whoever waits in IDLE on its folder hears it go. */
  remove(uid: number, path?: string): void {
    const box = path ? this.box(path) : this.home
    const index = box.mails.findIndex((m) => m.uid === uid)
    const mail = box.mails[index]
    box.mails = box.mails.filter((m) => m.uid !== uid)
    if (mail) this.gone(mail)
    this.modseq++
    if (index >= 0) this.tellIdlers(box, `* ${index + 1} EXPUNGE`)
  }

  /** What's said to connections waiting in IDLE on one folder. On Gmail the inbox is All Mail here. */
  private tellIdlers(box: FakeBox, line: string): void {
    if (this.deaf) return
    for (const socket of this.idlers) if (this.selected(socket) === box) socket.write(`${line}\r\n`)
  }

  /** Ends every connection waiting in IDLE. */
  hangUp(): void {
    for (const socket of this.idlers) socket.destroy()
  }

  private selected(socket: Socket): FakeBox {
    return (socket as Socket & { selected?: FakeBox }).selected ?? this.home
  }

  private capabilities(): string {
    const { plain, move = true, uidplus = true, condstore = true, token } = this.options
    return [
      'IMAP4rev1', 'NAMESPACE', ...(this.options.idle === false ? [] : ['IDLE']), 'SPECIAL-USE',
      ...(uidplus ? ['UIDPLUS'] : []), ...(condstore ? ['ENABLE', 'CONDSTORE'] : []), ...(move ? ['MOVE'] : []),
      ...(plain ? [] : ['X-GM-EXT-1']), ...(token ? ['AUTH=XOAUTH2', 'SASL-IR'] : [])
    ].join(' ')
  }

  /** Connections open now. */
  get connections(): number {
    return this.sockets.size
  }

  /** Connections waiting in IDLE now. */
  get idling(): number {
    return this.idlers.size
  }

  /** What was asked of the mailbox that would have changed it. */
  writes(): string[] {
    return this.commands.filter((c) => WRITE_COMMANDS.test(c))
  }

  private serve(socket: Socket): void {
    this.sockets.add(socket)
    this.most = Math.max(this.most, this.sockets.size)
    socket.on('error', () => undefined)
    socket.on('close', () => {
      this.sockets.delete(socket)
      this.idlers.delete(socket)
    })
    if (this.dropNextConnection) {
      this.dropNextConnection = false
      socket.destroy()
      return
    }
    if (this.silent) return
    socket.write('* OK Gimap ready\r\n')
    let pending = ''
    let held = '' // a command so far, while its literal is on the way
    let spelled = '' // the same, with each literal written into it as a quoted string, for SEARCH
    let literal = 0
    let body: string | null = null
    socket.on('data', (chunk) => {
      pending += chunk.toString('latin1')
      for (;;) {
        if (literal > 0) {
          if (pending.length < literal) return
          body = pending.slice(0, literal)
          pending = pending.slice(literal)
          literal = 0
          spelled += `"${Buffer.from(body, 'latin1').toString('utf8').replace(/[\\"]/g, (c) => `\\${c}`)}"`
        }
        const at = pending.indexOf('\r\n')
        if (at < 0) return
        const line = pending.slice(0, at)
        pending = pending.slice(at + 2)
        const wants = /\{(\d+)(\+?)\}$/.exec(line)
        if (wants) {
          held += line.slice(0, wants.index)
          spelled += line.slice(0, wants.index)
          literal = Number(wants[1])
          if (!wants[2]) socket.write('+ go ahead\r\n')
          continue
        }
        const whole = `${held}${line}`
        const inline = `${spelled}${line}`
        held = ''
        spelled = ''
        if (whole.length > (this.options.maxLine ?? Infinity)) {
          socket.write(`${whole.slice(0, whole.indexOf(' '))} BAD Command line too long\r\n`)
          continue
        }
        this.line(socket, whole, body, inline)
        body = null
      }
    })
  }

  /** Acts on what [hold] kept back, and holds nothing more. */
  release(): void {
    this.hold = null
    for (const held of this.holding.splice(0)) held()
  }

  private line(socket: Socket, line: string, literal: string | null, inline = line): void {
    if (this.idlers.has(socket)) {
      if (line.trim().toUpperCase() === 'DONE') {
        this.idlers.delete(socket)
        socket.write(`${(socket as Socket & { idleTag?: string }).idleTag} OK IDLE terminated\r\n`)
      }
      return
    }
    const space = line.indexOf(' ')
    const tag = line.slice(0, space)
    const rest = line.slice(space + 1)
    const words = rest.split(' ')
    const verb = (words[0] ?? '').toUpperCase()
    const full = verb === 'UID' ? `UID ${(words[1] ?? '').toUpperCase()}` : verb
    if (this.hold?.test(full)) return void this.holding.push(() => this.line(socket, line, literal, inline))
    this.commands.push(verb === 'LOGIN' ? 'LOGIN' : `${full} ${rest.slice(full.length + 1)}`.trim())
    if (this.stall?.test(full)) return
    const ok = (text = 'OK'): void => void socket.write(`${tag} OK ${text}\r\n`)
    switch (full) {
      case 'CAPABILITY':
        socket.write(`* CAPABILITY ${this.capabilities()}\r\n`)
        return ok()
      case 'AUTHENTICATE': {
        const given = Buffer.from(words[2] ?? '', 'base64').toString()
        if (this.options.token && given.includes(`auth=Bearer ${this.options.token}`)) return ok('AUTHENTICATE completed')
        return void socket.write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`)
      }
      case 'ID':
        socket.write('* ID ("name" "GImap")\r\n')
        return ok()
      case 'LOGIN':
        if (this.loginAnswer) return void socket.write(`${tag} ${this.loginAnswer}\r\n`)
        if (!this.options.token && rest.includes(this.secret)) return ok('LOGIN completed')
        return void socket.write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`)
      case 'NAMESPACE':
        socket.write('* NAMESPACE (("" "/")) NIL NIL\r\n')
        return ok()
      case 'ENABLE':
        return ok()
      case 'LIST':
      case 'LSUB':
        if (this.options.plain) {
          for (const box of this.boxes) socket.write(`* ${full} (${[box.flag, '\\HasNoChildren'].filter(Boolean).join(' ')}) "/" "${box.path}"\r\n`)
          return ok()
        }
        socket.write(`* ${full} (\\HasNoChildren) "/" "INBOX"\r\n`)
        if (this.hasAllMail) socket.write(`* ${full} (\\All \\HasNoChildren) "/" "${this.allMail}"\r\n`)
        socket.write(`* ${full} (\\Sent \\HasNoChildren) "/" "[Gmail]/Sent Mail"\r\n`)
        socket.write(`* ${full} (\\Trash \\HasNoChildren) "/" "[Gmail]/Trash"\r\n`)
        socket.write(`* ${full} (\\Junk \\HasNoChildren) "/" "[Gmail]/Spam"\r\n`)
        socket.write(`* ${full} (\\Drafts \\HasNoChildren) "/" "[Gmail]/Drafts"\r\n`)
        socket.write(`* ${full} (\\HasChildren \\Noselect) "/" "[Gmail]"\r\n`)
        socket.write(`* ${full} (\\Flagged \\HasNoChildren) "/" "[Gmail]/Starred"\r\n`)
        for (const label of this.labels) socket.write(`* ${full} (\\HasNoChildren) "/" ${quoted(label)}\r\n`)
        return ok()
      case 'STATUS':
        socket.write(`* STATUS "${this.home.path}" (MESSAGES ${this.mails.length} UIDNEXT ${this.home.nextUid})\r\n`)
        return ok()
      case 'EXAMINE':
      case 'SELECT': {
        const name = /"([^"]+)"|(\S+)$/.exec(rest.slice(full.length + 1).replace(/ \(.*\)$/, ''))
        const path = name?.[1] ?? name?.[2] ?? ''
        if (this.refuseOpen.has(path)) return void socket.write(`${tag} NO [UNAVAILABLE] Try again later\r\n`)
        const box = path === this.allMail || (path === 'INBOX' && !this.options.plain) ? this.home : this.boxes.find((b) => b.path === path)
        if (!box) return void socket.write(`${tag} NO no such mailbox\r\n`)
        const session = socket as Socket & { readOnly?: boolean; selected?: FakeBox }
        session.readOnly = full === 'EXAMINE'
        session.selected = box
        socket.write('* FLAGS (\\Answered \\Flagged \\Draft \\Deleted \\Seen)\r\n')
        socket.write(`* OK [UIDVALIDITY ${box.uidValidity}] UIDs valid\r\n`)
        socket.write(`* ${box.mails.length} EXISTS\r\n* 0 RECENT\r\n`)
        socket.write(`* OK [UIDNEXT ${box.nextUid}] next\r\n`)
        if (this.options.condstore !== false) socket.write(`* OK [HIGHESTMODSEQ ${this.modseq}] modseq\r\n`)
        return ok(full === 'EXAMINE' ? '[READ-ONLY] opened' : '[READ-WRITE] opened')
      }
      case 'CREATE': {
        const path = /"?([^"]+)"?$/.exec(rest.slice('CREATE '.length))?.[1] ?? ''
        if (!this.mayWrite(socket, tag)) return undefined
        if (this.boxes.some((b) => b.path === path) || this.labels.includes(path)) return void socket.write(`${tag} NO [ALREADYEXISTS] Duplicate folder name\r\n`)
        if (this.options.plain) this.boxes.push({ path, flag: path === 'Archive' ? '\\Archive' : '', uidValidity: 1, nextUid: 1, mails: [] })
        else this.labels.push(path)
        return ok('CREATE done')
      }
      case 'APPEND': {
        const path = /^APPEND "?([^"\s]+)"?/.exec(rest)?.[1] ?? ''
        if (!this.mayWrite(socket, tag)) return undefined
        const box = this.box(path)
        const flags = /\(([^)]*)\)/.exec(rest)?.[1]?.split(' ').filter((flag) => flag.startsWith('\\')) ?? []
        const uid = this.add(Buffer.from(literal ?? '', 'latin1'), { box: path, flags })
        return ok(`[APPENDUID ${box.uidValidity} ${uid}] APPEND done`)
      }
      case 'EXPUNGE':
      case 'UID EXPUNGE': {
        const box = this.selected(socket)
        for (let index = box.mails.length - 1; index >= 0; index--) {
          const mail = box.mails[index]
          if (mail?.flags.includes('\\Deleted')) {
            box.mails.splice(index, 1)
            this.gone(mail)
            socket.write(`* ${index + 1} EXPUNGE\r\n`)
          }
        }
        return ok('EXPUNGE done')
      }
      case 'SEARCH':
      case 'UID SEARCH':
        return this.search(socket, tag, inline.slice(inline.indexOf(' ') + 1), full === 'UID SEARCH')
      case 'FETCH':
      case 'UID FETCH':
        return this.options.trickle ? this.trickle(socket, tag, rest, full === 'UID FETCH') : this.fetch(socket, tag, rest, full === 'UID FETCH')
      case 'UID STORE':
        return this.store(socket, tag, rest)
      case 'UID MOVE':
      case 'UID COPY':
        return this.move(socket, tag, rest, full === 'UID COPY')
      case 'NOOP':
        return ok()
      case 'IDLE':
        if (this.options.idle === 'refused') return void socket.write(`${tag} NO IDLE is off here\r\n`)
        ;(socket as Socket & { idleTag?: string }).idleTag = tag
        this.idlers.add(socket)
        socket.write('+ idling\r\n')
        return undefined
      case 'LOGOUT':
        socket.write('* BYE\r\n')
        ok()
        return void socket.end()
      default:
        return void socket.write(`${tag} NO not here\r\n`)
    }
  }

  /** As a real server: a mailbox opened read-only takes no writes. */
  private mayWrite(socket: Socket, tag: string): boolean {
    if ((socket as Socket & { readOnly?: boolean }).readOnly) {
      socket.write(`${tag} NO [READ-ONLY] mailbox is read-only\r\n`)
      return false
    }
    if (this.refuseWrites) {
      socket.write(`${tag} NO refused\r\n`)
      return false
    }
    return true
  }

  private store(socket: Socket, tag: string, rest: string): void {
    const parts = /^UID STORE (\S+) ([+-])(FLAGS(?:\.SILENT)?|X-GM-LABELS) \((.*)\)$/i.exec(rest)
    if (!parts) return void socket.write(`${tag} BAD store\r\n`)
    if (!this.mayWrite(socket, tag)) return undefined
    const [, range = '', sign, item = '', list = ''] = parts
    const values = list.split(' ').map((v) => v.replace(/^"|"$/g, '').replace(/\\\\/g, '\\')).filter(Boolean)
    const box = this.selected(socket)
    const top = box.mails.at(-1)?.uid ?? 0
    box.mails.forEach((mail, index) => {
      if (!inRange(mail.uid, range, top)) return
      const key = /LABELS/i.test(item) ? 'labels' : 'flags'
      mail[key] = sign === '+' ? [...new Set([...mail[key], ...values])] : mail[key].filter((v) => !values.includes(v))
      mail.modseq = ++this.modseq
      socket.write(`* ${index + 1} FETCH (UID ${mail.uid} FLAGS (${mail.flags.join(' ')}) MODSEQ (${mail.modseq}))\r\n`)
    })
    socket.write(`${tag} OK STORE done\r\n`)
  }

  /** As Gmail: moving to INBOX puts mail back in All Mail, under a new UID there, with its label. */
  private target(path: string): { box: FakeBox; labels: string[] } | null {
    if (!this.options.plain && path === 'INBOX') return { box: this.home, labels: ['\\Inbox'] }
    const box = this.boxes.find((b) => b.path === path)
    return box ? { box, labels: [] } : null
  }

  private move(socket: Socket, tag: string, rest: string, copy: boolean): void {
    const parts = /^UID (?:MOVE|COPY) (\S+) "?([^"]+)"?$/i.exec(rest)
    if (!parts) return void socket.write(`${tag} BAD move\r\n`)
    if (!this.mayWrite(socket, tag)) return undefined
    const [, range = '', to = ''] = parts
    const from = this.selected(socket)
    const destination = this.target(to)
    const top = from.mails.at(-1)?.uid ?? 0
    const pairs: [number, number][] = []
    for (let index = from.mails.length - 1; index >= 0; index--) {
      const mail = from.mails[index]
      if (!mail || !inRange(mail.uid, range, top)) continue
      if (destination) {
        const uid = destination.box.nextUid++
        destination.box.mails.push({ ...mail, uid, flags: [...mail.flags], labels: [...mail.labels.filter((l) => !destination.labels.includes(l)), ...destination.labels], modseq: ++this.modseq })
        pairs.push([mail.uid, uid])
      }
      if (copy) continue
      from.mails.splice(index, 1)
      this.gone(mail)
      this.moved.push({ uid: mail.uid, to })
      socket.write(`* ${index + 1} EXPUNGE\r\n`)
    }
    this.modseq++
    pairs.reverse()
    const code = this.options.uidplus !== false && destination && pairs.length > 0
      ? `[COPYUID ${destination.box.uidValidity} ${pairs.map((p) => p[0]).join(',')} ${pairs.map((p) => p[1]).join(',')}] `
      : ''
    socket.write(`${tag} OK ${code}done\r\n`)
  }

  /** As a real server reads SEARCH: the standard keys, nested with OR, NOT and parentheses, and on
   *  Gmail X-GM-THRID and X-GM-RAW, whose query is matched by [matchesGmail]. */
  private search(socket: Socket, tag: string, rest: string, byUid: boolean): void {
    if (this.refuseSearch.has(this.selected(socket).path)) return void socket.write(`${tag} NO [UNAVAILABLE] Temporary System Error\r\n`)
    const box = this.selected(socket)
    let keys: SearchKey[]
    try {
      const words = searchWords(rest.replace(/^(UID )?SEARCH\s*/i, '').replace(/^CHARSET \S+\s*/i, ''))
      keys = []
      while (words.length > 0) keys.push(searchKey(words, !this.options.plain))
    } catch {
      return void socket.write(`${tag} BAD Could not parse command\r\n`)
    }
    const top = box.mails.at(-1)?.uid ?? 0
    const hits = box.mails
      .map((mail, index) => ({ mail, seq: index + 1 }))
      .filter(({ mail, seq }) => keys.every((key) => key({ mail, seq, top, count: box.mails.length })))
      .map(({ mail, seq }) => (byUid ? mail.uid : seq))
    socket.write(`* SEARCH ${hits.join(' ')}\r\n${tag} OK SEARCH done\r\n`)
  }

  /** The same answer, sent in pieces. */
  private trickle(socket: Socket, tag: string, rest: string, byUid: boolean): void {
    const { bytes, ms } = this.options.trickle ?? { bytes: 1, ms: 0 }
    const parts: Buffer[] = []
    this.fetch(socket, tag, rest, byUid, (part) => void parts.push(Buffer.from(part)))
    const answer = Buffer.concat(parts)
    let at = 0
    const send = (): void => {
      if (socket.destroyed) return
      socket.write(answer.subarray(at, at + bytes))
      at += bytes
      if (at < answer.length) setTimeout(send, ms)
    }
    send()
  }

  private fetch(socket: Socket, tag: string, rest: string, byUid: boolean, write: (part: string | Buffer) => void = (part) => void socket.write(part)): void {
    const parts = /^(?:UID )?FETCH (\S+) \((.*?)\)(?: \(CHANGEDSINCE (\d+)\))?$/i.exec(rest)
    if (!parts) return write(`${tag} BAD fetch\r\n`)
    const [, range = '', items = '', changed] = parts
    const box = this.selected(socket)
    const top = box.mails.at(-1)?.uid ?? 0
    const peek = /BODY\.PEEK\[\](?:<(\d+)\.(\d+)>)?/i.exec(items)
    const header = /BODY\.PEEK\[HEADER\]/i.test(items)
    const fields = /BODY\.PEEK\[HEADER\.FIELDS \(([^)]*)\)\]/i.exec(items)?.[1]
    const silent = /\bBODY\[/i.test(items.replace(/BODY\.PEEK/gi, ''))
    if (silent) this.commands.push('TOUCHED-SEEN')
    const gmail = !this.options.plain
    box.mails.forEach((mail, index) => {
      const key = byUid ? mail.uid : index + 1
      if (!inRange(key, range, byUid ? top : box.mails.length)) return
      if (changed && mail.modseq <= Number(changed)) return
      const bits = [`UID ${mail.uid}`, `FLAGS (${mail.flags.join(' ')})`]
      if (this.options.condstore !== false) bits.push(`MODSEQ (${mail.modseq})`)
      if (/INTERNALDATE/i.test(items)) bits.push(`INTERNALDATE "${imapDate(mail.arrived)}"`)
      if (/RFC822\.SIZE/i.test(items)) bits.push(`RFC822.SIZE ${mail.raw.length}`)
      if (gmail && /X-GM-MSGID/i.test(items)) bits.push(`X-GM-MSGID ${mail.gmailId}`)
      if (gmail && /X-GM-THRID/i.test(items)) bits.push(`X-GM-THRID ${mail.thread}`)
      if (gmail && /X-GM-LABELS/i.test(items)) bits.push(`X-GM-LABELS (${mail.labels.map(this.bareLabels ? bare : quoted).join(' ')})`)
      const head = `* ${index + 1} FETCH (${bits.join(' ')}`
      if (fields !== undefined) {
        const names = new Set(fields.toLowerCase().split(' ').map((name) => name.replace(/"/g, '')))
        const end = mail.raw.indexOf('\r\n\r\n')
        const lines = mail.raw.subarray(0, end < 0 ? mail.raw.length : end).toString('latin1').split(/\r\n(?![ \t])/)
        const kept = Buffer.from(`${lines.filter((line) => names.has(line.slice(0, line.indexOf(':')).trim().toLowerCase())).map((line) => `${line}\r\n`).join('')}\r\n`, 'latin1')
        write(`${head} BODY[HEADER.FIELDS (${fields})] {${kept.length}}\r\n`)
        write(kept)
        write(')\r\n')
      } else if (header) {
        const end = mail.raw.indexOf('\r\n\r\n')
        const top = mail.raw.subarray(0, end < 0 ? mail.raw.length : end + 4)
        write(`${head} BODY[HEADER] {${top.length}}\r\n`)
        write(top)
        write(')\r\n')
      } else if (peek) {
        const start = Number(peek[1] ?? 0)
        const body = mail.raw.subarray(start, peek[2] ? start + Number(peek[2]) : undefined)
        write(`${head} BODY[]<${start}> {${body.length}}\r\n`)
        write(body)
        write(')\r\n')
      } else {
        write(`${head})\r\n`)
      }
    })
    write(`${tag} OK FETCH done\r\n`)
  }
}

interface Searched {
  mail: FakeMail
  seq: number
  top: number
  count: number
}

type SearchKey = (found: Searched) => boolean

/** A SEARCH command's arguments: atoms, quoted strings and parentheses. */
function searchWords(text: string): string[] {
  const words: string[] = []
  let at = 0
  while (at < text.length) {
    const c = text[at] ?? ''
    if (c === ' ') at++
    else if (c === '(' || c === ')') {
      words.push(c)
      at++
    } else if (c === '"') {
      let value = ''
      at++
      while (at < text.length && text[at] !== '"') {
        if (text[at] === '\\') at++
        value += text[at++] ?? ''
      }
      at++
      words.push(`"${value}`) // marked as a string, so it's never read as a key
    } else {
      let atom = ''
      while (at < text.length && !' ()'.includes(text[at] ?? '')) atom += text[at++]
      words.push(atom)
    }
  }
  return words
}

const valueOf = (word: string | undefined): string => {
  if (word === undefined || word === '(' || word === ')') throw new Error('missing value')
  return word.startsWith('"') ? word.slice(1) : word
}

/** A message's headers, unfolded and lowercased by name, and its text. */
function readable(mail: FakeMail): { header(name: string): string; body: string; all: string } {
  const all = mail.raw.toString('utf8')
  const end = all.indexOf('\r\n\r\n')
  const head = end < 0 ? all : all.slice(0, end)
  const headers = new Map<string, string>()
  for (const line of head.replace(/\r\n[ \t]+/g, ' ').split('\r\n')) {
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const name = line.slice(0, colon).trim().toLowerCase()
    headers.set(name, [headers.get(name), line.slice(colon + 1).trim()].filter(Boolean).join(', '))
  }
  return { header: (name) => headers.get(name.toLowerCase()) ?? '', body: end < 0 ? '' : all.slice(end + 4), all }
}

const has = (haystack: string, needle: string): boolean => haystack.toLowerCase().includes(needle.toLowerCase())

/** One search key, and what follows it, taken off the front of [words]. */
function searchKey(words: string[], gmail: boolean): SearchKey {
  const word = words.shift() ?? ''
  if (word === '(') {
    const inside: SearchKey[] = []
    while (words[0] !== ')') {
      if (words.length === 0) throw new Error('unclosed')
      inside.push(searchKey(words, gmail))
    }
    words.shift()
    return (found) => inside.every((key) => key(found))
  }
  if (word.startsWith('"') || word === ')') throw new Error('not a key')
  const header = (name: string): SearchKey => {
    const value = valueOf(words.shift())
    return ({ mail }) => has(readable(mail).header(name), value)
  }
  const date = (test: (arrived: Date, day: Date) => boolean): SearchKey => {
    const day = parseSearchDate(valueOf(words.shift()))
    return ({ mail }) => test(mail.arrived, day)
  }
  const flag = (name: string, on: boolean): SearchKey => ({ mail }) => mail.flags.includes(name) === on
  switch (word.toUpperCase()) {
    case 'ALL': return () => true
    case 'SEEN': return flag('\\Seen', true)
    case 'UNSEEN': return flag('\\Seen', false)
    case 'FLAGGED': return flag('\\Flagged', true)
    case 'UNFLAGGED': return flag('\\Flagged', false)
    case 'DELETED': return flag('\\Deleted', true)
    case 'UNDELETED': return flag('\\Deleted', false)
    case 'DRAFT': return flag('\\Draft', true)
    case 'UNDRAFT': return flag('\\Draft', false)
    case 'FROM': return header('from')
    case 'TO': return header('to')
    case 'CC': return header('cc')
    case 'BCC': return header('bcc')
    case 'SUBJECT': return header('subject')
    case 'HEADER': {
      const name = valueOf(words.shift())
      const value = valueOf(words.shift())
      return ({ mail }) => {
        const found = readable(mail).header(name)
        return value === '' ? found !== '' : has(found, value)
      }
    }
    case 'TEXT': {
      const value = valueOf(words.shift())
      return ({ mail }) => has(readable(mail).all, value)
    }
    case 'BODY': {
      const value = valueOf(words.shift())
      return ({ mail }) => has(readable(mail).body, value)
    }
    case 'SINCE': return date((arrived, day) => arrived >= day)
    case 'BEFORE': return date((arrived, day) => arrived < day)
    case 'ON': return date((arrived, day) => arrived >= day && arrived.getTime() < day.getTime() + 86_400_000)
    case 'LARGER': {
      const size = Number(valueOf(words.shift()))
      return ({ mail }) => mail.raw.length > size
    }
    case 'SMALLER': {
      const size = Number(valueOf(words.shift()))
      return ({ mail }) => mail.raw.length < size
    }
    case 'UID': {
      const range = valueOf(words.shift())
      return ({ mail, top }) => inRange(mail.uid, range, top)
    }
    case 'NOT': {
      const key = searchKey(words, gmail)
      return (found) => !key(found)
    }
    case 'OR': {
      const a = searchKey(words, gmail)
      const b = searchKey(words, gmail)
      return (found) => a(found) || b(found)
    }
    case 'X-GM-THRID': {
      if (!gmail) throw new Error('not Gmail')
      const thread = BigInt(valueOf(words.shift()))
      return ({ mail }) => mail.thread === thread
    }
    case 'X-GM-MSGID': {
      if (!gmail) throw new Error('not Gmail')
      const id = BigInt(valueOf(words.shift()))
      return ({ mail }) => mail.gmailId === id
    }
    case 'X-GM-RAW': {
      if (!gmail) throw new Error('not Gmail')
      const query = valueOf(words.shift())
      return ({ mail }) => matchesGmail(mail, query)
    }
    default:
      if (/^[\d*:,]+$/.test(word)) return ({ seq, count }) => inRange(seq, word, count)
      throw new Error(`unknown key ${word}`)
  }
}

/** A day in Gmail's search, 2026/11/01, or seconds since 1970, at midnight here. */
function gmailDay(value: string): Date | null {
  if (/^\d{9,}$/.test(value)) return new Date(Number(value) * 1000)
  const parts = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(value)
  return parts ? new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])) : null
}

/** Enough of Gmail's search for the tests: words and "phrases" anywhere in the message, from:, to:,
 *  subject:, before:, after:, label:, in:inbox, is:unread, is:read, is:starred, has:attachment, -
 *  for not, and OR between two terms. Parentheses only group. Anything else is a word. */
export function matchesGmail(mail: FakeMail, query: string): boolean {
  const text = readable(mail)
  const pieces = query.replace(/[()]/g, ' ').match(/-?(?:[a-z_]+:)?(?:"[^"]*"|\S+)/gi) ?? []
  const test = (piece: string): boolean => {
    const not = piece.startsWith('-') && piece.length > 1
    const bare = not ? piece.slice(1) : piece
    const scoped = /^([a-z_]+):(.*)$/i.exec(bare)
    const op = scoped?.[1]?.toLowerCase() ?? ''
    const value = (scoped ? scoped[2] ?? '' : bare).replace(/"/g, '')
    const day = gmailDay(value)
    let found: boolean
    if (op === 'from' || op === 'to' || op === 'subject') found = has(text.header(op), value)
    else if (op === 'before' && day) found = mail.arrived < day
    else if (op === 'after' && day) found = mail.arrived >= day
    else if (op === 'label') found = mail.labels.some((label) => label.toLowerCase() === value.toLowerCase())
    else if (op === 'in' && value.toLowerCase() === 'inbox') found = mail.labels.includes('\\Inbox')
    else if (op === 'is' && value === 'unread') found = !mail.flags.includes('\\Seen')
    else if (op === 'is' && value === 'read') found = mail.flags.includes('\\Seen')
    else if (op === 'is' && value === 'starred') found = mail.flags.includes('\\Flagged')
    else if (op === 'has' && value === 'attachment') found = /Content-Disposition: attachment/i.test(text.all)
    else found = has(`${text.header('subject')} ${text.header('from')} ${text.header('to')} ${text.body}`, scoped ? bare : value)
    return not ? !found : found
  }
  // OR binds the terms either side of it, before the rest are taken together.
  const groups: string[][] = []
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i] ?? ''
    if (piece === 'OR' && groups.length > 0 && i + 1 < pieces.length) groups.at(-1)?.push(pieces[++i] ?? '')
    else groups.push([piece])
  }
  return groups.every((group) => group.some(test))
}

/** A plain email as it would arrive. */
export function rawMail(options: {
  from?: string
  to?: string
  subject?: string
  text?: string
  html?: string
  date?: Date
  attachment?: { name: string; type: string; body: string | Buffer }
  /** More of them, after [attachment]. */
  attachments?: { name: string; type: string; body: string | Buffer }[]
  headers?: string[]
}): string {
  const boundary = 'BOUNDARY-xrn'
  const lines = [
    `From: ${options.from ?? 'Ada Lovelace <ada@example.com>'}`,
    `To: ${options.to ?? 'me@example.com'}`,
    `Subject: ${options.subject ?? 'Hello'}`,
    `Date: ${(options.date ?? new Date()).toUTCString()}`,
    `Message-ID: <${Math.random().toString(36).slice(2)}@example.com>`,
    ...(options.headers ?? []),
    'MIME-Version: 1.0'
  ]
  const parts: string[] = []
  if (options.text !== undefined || !options.html) {
    parts.push(`Content-Type: text/plain; charset=utf-8\n\n${options.text ?? 'Hi there'}`)
  }
  if (options.html) parts.push(`Content-Type: text/html; charset=utf-8\n\n${options.html}`)
  for (const { name, type, body } of [...(options.attachment ? [options.attachment] : []), ...(options.attachments ?? [])]) {
    parts.push(
      `Content-Type: ${type}; name="${name}"\nContent-Disposition: attachment; filename="${name}"\n` +
        `Content-Transfer-Encoding: base64\n\n${Buffer.from(body).toString('base64')}`
    )
  }
  if (parts.length === 1) return `${lines.join('\n')}\n${parts[0]}\n`
  const body = parts.map((p) => `--${boundary}\n${p}\n`).join('')
  return `${lines.join('\n')}\nContent-Type: multipart/mixed; boundary="${boundary}"\n\n${body}--${boundary}--\n`
}
