import type { LookupAddress } from 'node:dns'
import { createServer, request, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import { connect, isIP, type LookupFunction, type Socket } from 'node:net'
import { isPrivateAddress } from './safe-url'

/**
 * Everything the window fetches goes through here: Chromium hands each request to this proxy instead
 * of looking the name up itself. Checking a name and then letting Chromium look it up again to fetch
 * it left a gap: a name that answered a public address to the check and 127.0.0.1 a moment later got
 * one request through, to the xrnrule daemon or the router's page. Here a name is looked up once,
 * every address it has must be on the internet, and the connection is made to one of those very
 * addresses, so what was checked is what's reached.
 */

/** A connection's own business between Chromium and this proxy, not the picture host's. */
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'te', 'trailer', 'transfer-encoding', 'upgrade'])

export interface ProxyOptions {
  /** Every address a name has. */
  addresses: (host: string) => Promise<string[]>
  /** Whether an address may be reached: one on the internet, not this laptop, its network or the tailnet. */
  reachable?: (address: string) => boolean
}

export interface Proxy {
  port: number
  close(): Promise<void>
}

const refusal = (host: string): NodeJS.ErrnoException => Object.assign(new Error(`${host} isn't on the internet`), { code: 'EREFUSED' })

/** Looks a name up once and gives only what it found, and nothing unless every address may be
 *  reached. A socket given this connects to an address that was checked: nothing looks it up again. */
export function checkedLookup(addresses: (host: string) => Promise<string[]>, reachable: (address: string) => boolean): LookupFunction {
  return (host, options, callback) => {
    const family = options.family === 'IPv4' ? 4 : options.family === 'IPv6' ? 6 : (options.family ?? 0)
    addresses(host).then((found) => {
      if (found.length === 0 || !found.every((address) => isIP(address) !== 0 && reachable(address))) return callback(refusal(host), '')
      const listed: LookupAddress[] = found.map((address) => ({ address, family: isIP(address) })).filter((one) => !family || one.family === family)
      const first = listed[0]
      if (!first) return callback(refusal(host), '')
      if (options.all) callback(null, listed)
      else callback(null, first.address, first.family)
    }, (e: NodeJS.ErrnoException) => callback(e, ''))
  }
}

/** A host as a URL writes it, as an address or a name to look up. */
const bare = (host: string): string => host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')

function onward(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP_BY_HOP.has(name)))
}

function refuse(answer: ServerResponse, status: number): void {
  answer.writeHead(status, { 'Content-Type': 'text/plain', Connection: 'close' }).end()
}

function refuseTunnel(client: Socket, status: number): void {
  client.end(`HTTP/1.1 ${status} ${status === 403 ? 'Forbidden' : 'Bad Gateway'}\r\nContent-Length: 0\r\n\r\n`)
}

/** Where a CONNECT goes: `name:port` or `[address]:port`, and nothing else. */
function tunnelTarget(target: string): { host: string; port: number } | null {
  try {
    const url = new URL(`http://${target}`)
    if (url.username || url.password || url.pathname !== '/' || url.search || !url.hostname) return null
    return { host: bare(url.hostname), port: Number(url.port) || 80 }
  } catch {
    return null
  }
}

/** The proxy, on this laptop only, on a port of its own. It only fetches (GET and HEAD over plain
 *  http, CONNECT for https), and only from addresses on the internet. */
export async function startProxy(options: ProxyOptions): Promise<Proxy> {
  const reachable = options.reachable ?? ((address: string) => !isPrivateAddress(address))
  const lookup = checkedLookup(options.addresses, reachable)
  /** An address written out isn't looked up, so it's checked as it stands. */
  const allowed = (host: string): boolean => host !== '' && (isIP(host) === 0 || reachable(host))
  const tunnels = new Set<Socket>()

  const server = createServer((asked, answer) => {
    let url: URL
    try {
      url = new URL(asked.url ?? '')
    } catch {
      return refuse(answer, 400) // a request for this proxy itself, not one it should pass on
    }
    const host = bare(url.hostname)
    if (url.protocol !== 'http:' || url.username || url.password || !['GET', 'HEAD'].includes(asked.method ?? '') || !allowed(host)) return refuse(answer, 403)
    const fetching = request({ host, port: Number(url.port) || 80, method: asked.method, path: `${url.pathname}${url.search}`, headers: onward(asked.headers), lookup, agent: false })
    fetching.on('response', (back) => {
      answer.writeHead(back.statusCode ?? 502, back.statusMessage, onward(back.headers))
      back.pipe(answer)
    })
    fetching.on('error', () => (answer.headersSent ? answer.destroy() : refuse(answer, 502)))
    answer.on('close', () => fetching.destroy())
    fetching.end()
  })

  server.on('connect', (asked, client: Socket, head: Buffer) => {
    client.on('error', () => client.destroy())
    const target = tunnelTarget(asked.url ?? '')
    if (!target || !allowed(target.host)) return refuseTunnel(client, 403)
    tunnels.add(client)
    let open = false
    const far = connect({ host: target.host, port: target.port, lookup })
    far.once('connect', () => {
      open = true
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) far.write(head)
      far.pipe(client)
      client.pipe(far)
    })
    far.on('error', () => (open ? client.destroy() : refuseTunnel(client, 502)))
    far.on('close', () => { if (open) client.destroy() })
    client.on('close', () => {
      tunnels.delete(client)
      far.destroy()
    })
  })
  server.on('clientError', (_e, socket) => socket.destroy())

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const bound = server.address()
  return {
    port: typeof bound === 'object' && bound ? bound.port : 0,
    close: () => new Promise<void>((resolve) => {
      for (const tunnel of tunnels) tunnel.destroy()
      server.closeAllConnections()
      server.close(() => resolve())
    })
  }
}
